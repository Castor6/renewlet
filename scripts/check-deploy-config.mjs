#!/usr/bin/env node
/**
 * Deployment configuration contract checks for the Docker runtime.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkCustomHeadHTMLDeployContract } from "./check-custom-head-html-deploy-contract.mjs";
import { checkDockerBuildContract } from "./check-docker-build-contract.mjs";
import { checkDockerProxyContract } from "./check-docker-proxy-contract.mjs";
import { checkTypeScriptProjects } from "./check-typescript-projects.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const deployScript = join(repoRoot, "deploy/docker-deploy.sh");

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
    ...options,
  });

  if (result.status !== 0) {
    throw new Error(
      [
        `Command failed: ${command} ${args.join(" ")}`,
        result.stdout.trim(),
        result.stderr.trim(),
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }

  return result;
}

function commandWorks(command, args) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
  });
  return result.status === 0;
}

function parseEnvValue(path, key) {
  const content = readFileSync(path, "utf8");
  const line = content
    .split(/\r?\n/)
    .find((entry) => entry.startsWith(`${key}=`));
  if (!line) {
    throw new Error(`Missing ${key} in ${path}`);
  }
  return line.slice(key.length + 1).replace(/^['"]|['"]$/g, "");
}

function prepareFakeDocker(tempDir) {
  const binDir = join(tempDir, "bin");
  mkdirSync(binDir, { recursive: true });

  const dockerPath = join(binDir, "docker");
  writeFileSync(
    dockerPath,
    [
      "#!/usr/bin/env sh",
      'if [ "$1" = "compose" ] && [ "$2" = "version" ]; then',
      "  exit 0",
      "fi",
      'echo "unexpected docker invocation: $*" >&2',
      "exit 1",
      "",
    ].join("\n"),
  );
  chmodSync(dockerPath, 0o755);
  return binDir;
}

function runDeployScript(tempDir) {
  const binDir = prepareFakeDocker(tempDir);
  return spawnSync("bash", [deployScript], {
    cwd: tempDir,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
    },
  });
}

function checkGeneratedSecrets() {
  const tempDir = mkdtempSync(join(tmpdir(), "renewlet-deploy-ok-"));
  try {
    copyFileSync(join(repoRoot, "deploy/docker-compose.yml"), join(tempDir, "docker-compose.yml"));
    copyFileSync(join(repoRoot, "deploy/env.example"), join(tempDir, ".env"));

    const result = runDeployScript(tempDir);
    if (result.status !== 0) {
      throw new Error(`docker-deploy.sh failed unexpectedly:\n${result.stderr || result.stdout}`);
    }

    const envPath = join(tempDir, ".env");
    const pbKey = parseEnvValue(envPath, "PB_ENCRYPTION_KEY");
    if (pbKey.length !== 32) {
      throw new Error(`Expected generated PB_ENCRYPTION_KEY length 32, got ${pbKey.length}`);
    }

    const cronSecret = parseEnvValue(envPath, "CRON_SECRET");
    if (cronSecret.length === 0) {
      throw new Error("Expected generated CRON_SECRET to be non-empty");
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function checkInvalidExistingPBKeyIsRejected() {
  const tempDir = mkdtempSync(join(tmpdir(), "renewlet-deploy-bad-"));
  try {
    copyFileSync(join(repoRoot, "deploy/docker-compose.yml"), join(tempDir, "docker-compose.yml"));

    const envPath = join(tempDir, ".env");
    const invalidEnv = [
      'PB_ENCRYPTION_KEY="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"',
      'CRON_SECRET="existing-cron-secret"',
      "",
    ].join("\n");
    writeFileSync(envPath, invalidEnv);

    const result = runDeployScript(tempDir);
    if (result.status === 0) {
      throw new Error("Expected docker-deploy.sh to reject invalid PB_ENCRYPTION_KEY");
    }
    if (!result.stderr.includes("PB_ENCRYPTION_KEY must be exactly 32 characters; got 44")) {
      throw new Error(`Expected clear PB_ENCRYPTION_KEY length error, got:\n${result.stderr}`);
    }
    if (readFileSync(envPath, "utf8") !== invalidEnv) {
      throw new Error("Invalid existing PB_ENCRYPTION_KEY was modified");
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function checkComposeConfig() {
  if (!commandWorks("docker", ["compose", "version"])) {
    console.warn("Skipping docker compose config checks because Docker Compose v2 is unavailable.");
    return;
  }

  run("docker", ["compose", "-f", "docker-compose.yml", "config"]);
  run("docker", ["compose", "-f", "deploy/docker-compose.yml", "--env-file", "deploy/env.example", "config"]);
  run("docker", ["compose", "-f", "docker-compose.ghcr.yml", "config"]);
}

function checkGoToolchainConsistency() {
  const goModPath = join(repoRoot, "apps/docker-server/go.mod");
  const goDirectives = [...readFileSync(goModPath, "utf8").matchAll(/^go\s+(\d+\.\d+\.\d+)\s*$/gm)];
  if (goDirectives.length !== 1) {
    throw new Error("apps/docker-server/go.mod must contain exactly one patch-level Go directive.");
  }
  const goVersion = goDirectives[0][1];

  const dockerfile = readFileSync(join(repoRoot, "Dockerfile"), "utf8");
  const dockerBuilder = /^FROM(?:\s+--platform=\S+)?\s+golang:(?<version>\d+\.\d+\.\d+)-\S+\s+AS\s+server-builder\s*$/m.exec(
    dockerfile,
  );
  if (!dockerBuilder?.groups?.version) {
    throw new Error("Dockerfile must keep a patch-pinned golang server-builder image.");
  }
  if (dockerBuilder.groups.version !== goVersion) {
    throw new Error(
      `Dockerfile Go version ${dockerBuilder.groups.version} must match go.mod ${goVersion}.`,
    );
  }

  const workflowDir = join(repoRoot, ".github/workflows");
  const workflowFiles = readdirSync(workflowDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.ya?ml$/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  let setupGoCount = 0;

  for (const workflowFile of workflowFiles) {
    const lines = readFileSync(join(workflowDir, workflowFile), "utf8").split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const usesMatch = /^(?<indent>\s*)(?:-\s+)?uses:\s*actions\/setup-go@\S+\s*$/.exec(
        lines[index],
      );
      if (!usesMatch?.groups) {
        continue;
      }

      setupGoCount += 1;
      const usesIndent = usesMatch.groups.indent.length;
      let stepEnd = lines.length;
      for (let candidate = index + 1; candidate < lines.length; candidate += 1) {
        const nextStep = /^(?<indent>\s*)-\s+/.exec(lines[candidate]);
        if (nextStep?.groups && nextStep.groups.indent.length <= usesIndent) {
          stepEnd = candidate;
          break;
        }
      }

      const stepLines = lines.slice(index, stepEnd);
      const versionFileValues = stepLines.flatMap((line) => {
        const match = /^\s*go-version-file:\s*(?<value>.+?)\s*$/.exec(line);
        return match?.groups ? [match.groups.value.replace(/^['"]|['"]$/g, "")] : [];
      });
      if (stepLines.some((line) => /^\s*go-version:\s*/.test(line))) {
        throw new Error(`${workflowFile} setup-go step must not hardcode go-version.`);
      }
      if (
        versionFileValues.length !== 1 ||
        versionFileValues[0] !== "apps/docker-server/go.mod"
      ) {
        throw new Error(
          `${workflowFile} setup-go step must use go-version-file: apps/docker-server/go.mod.`,
        );
      }
    }
  }

  if (setupGoCount === 0) {
    throw new Error("At least one GitHub Actions workflow must configure actions/setup-go.");
  }
}

function checkContainerInitLayout() {
  const containerInit = readFileSync(join(repoRoot, "apps/docker-server/cmd/container-init/main.go"), "utf8");
  const compose = readFileSync(join(repoRoot, "deploy/docker-compose.yml"), "utf8");

  for (const { pattern, label } of [
    { pattern: /stableBinaryPath\s*=\s*"\/renewlet"/, label: "stable /renewlet path" },
    { pattern: /renewletBinaryPath\s*=\s*"\/opt\/renewlet\/current\/renewlet"/, label: "binary path" },
    { pattern: /dataPath\s*=\s*"\/pb_data"/, label: "PocketBase data path" },
    { pattern: /os\.Symlink\(targetPath, linkPath\)/, label: "stable symlink creation" },
    { pattern: /os\.Lchown/, label: "symlink-safe ownership" },
    { pattern: /syscall\.Setgroups/, label: "all-thread supplementary group cleanup" },
    { pattern: /syscall\.Setgid/, label: "all-thread gid drop" },
    { pattern: /syscall\.Setuid/, label: "all-thread uid drop" },
    { pattern: /unix\.Exec/, label: "PID 1 exec" },
  ]) {
    if (!pattern.test(containerInit)) {
      throw new Error(`container-init must keep runtime ownership and exec contract: ${label}`);
    }
  }
  if (existsSync(join(repoRoot, "deploy/docker-entrypoint.sh"))) {
    throw new Error("The removed shell Docker entrypoint must not return alongside container-init.");
  }
  if (!compose.includes('test: [ "CMD", "/renewlet", "healthcheck" ]')) {
    throw new Error("Docker healthcheck must keep /renewlet as the stable entrypoint");
  }
  if (!compose.includes('${BIND_HOST:-127.0.0.1}:${PORT:-3000}:3000')) {
    throw new Error("deploy/docker-compose.yml must default published ports to loopback");
  }
  const envExampleImage = parseEnvValue(join(repoRoot, "deploy/env.example"), "RENEWLET_IMAGE");
  if (envExampleImage !== "ghcr.io/castor6/renewlet:stable") {
    throw new Error(`deploy/env.example RENEWLET_IMAGE must default to ghcr.io/castor6/renewlet:stable, got ${envExampleImage}`);
  }
}

run("bash", ["-n", deployScript]);
checkGeneratedSecrets();
checkInvalidExistingPBKeyIsRejected();
checkGoToolchainConsistency();
checkContainerInitLayout();
checkDockerBuildContract(repoRoot);
checkCustomHeadHTMLDeployContract(repoRoot);
checkDockerProxyContract(repoRoot);
checkTypeScriptProjects(repoRoot);
checkComposeConfig();

console.log("Deployment configuration checks passed.");
