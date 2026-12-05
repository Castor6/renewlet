import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

// Guards Dockerfile builder ownership, distroless runner isolation, security scan contract, and bundle budgets.

const CLIENT_CHECK_SCRIPTS = [
  "scripts/check-client-csp.mjs",
  "scripts/check-client-bundle-budget.mjs",
];
const DOCKER_SIDECAR_SCRIPT = "node scripts/generate-static-sidecars.mjs";
const BUNDLE_BUDGET_VALUES = ["400000", "344000"];
const DISTROLESS_RUNTIME = "gcr.io/distroless/static-debian13@sha256:9197324ba51d9cd071af8505989365c006adf9d6d2067eada25aef00abbb5278";
const GRYPE_ACTION_COMMIT = "27805bf3b4e84b4a5c980df22ed233c00390a439";

function readRepoFile(repoRoot, relativePath) {
  return readFileSync(join(repoRoot, relativePath), "utf8");
}

function dockerStage(dockerfile, stageName) {
  const lines = dockerfile.split(/\r?\n/);
  const stagePattern = new RegExp(
    `^FROM(?:\\s+--platform=\\S+)?\\s+\\S+\\s+AS\\s+${stageName}\\s*$`,
    "i",
  );
  const start = lines.findIndex((line) => stagePattern.test(line.trim()));
  if (start < 0) {
    throw new Error(`Dockerfile must define the ${stageName} stage.`);
  }
  const next = lines.findIndex((line, index) => index > start && /^FROM\s+/i.test(line.trim()));
  return lines.slice(start, next < 0 ? lines.length : next).join("\n");
}

function assertOrdered(content, snippets, context) {
  let cursor = -1;
  for (const snippet of snippets) {
    const index = content.indexOf(snippet, cursor + 1);
    if (index < 0) {
      throw new Error(`${context} must contain: ${snippet}`);
    }
    cursor = index;
  }
}

function checkClientBuildScripts(repoRoot, buildCommand) {
  const webRoot = resolve(repoRoot, "apps/web");
  const scriptPaths = [...buildCommand.matchAll(/(?:^|&&)\s*node\s+(?:"([^"]+)"|'([^']+)'|([^\s&]+))/g)]
    .map((match) => match[1] ?? match[2] ?? match[3]);

  for (const requiredScript of CLIENT_CHECK_SCRIPTS) {
    if (!scriptPaths.includes(requiredScript)) {
      throw new Error(`Client build must run ${requiredScript}.`);
    }
  }

  for (const scriptPath of scriptPaths) {
    const absolutePath = resolve(webRoot, scriptPath);
    const workspaceRelativePath = relative(webRoot, absolutePath);
    if (
      isAbsolute(scriptPath) ||
      workspaceRelativePath === ".." ||
      workspaceRelativePath.startsWith(`..${sep}`) ||
      isAbsolute(workspaceRelativePath)
    ) {
      throw new Error(`Client build script must stay inside apps/web: ${scriptPath}`);
    }
    if (!existsSync(absolutePath)) {
      throw new Error(`Client build script does not exist: apps/web/${scriptPath}`);
    }
  }
}

function checkSecurityScanWorkflow(repoRoot) {
  const securityScan = readRepoFile(repoRoot, ".github/workflows/security-scan.yml");
  const lines = securityScan.split(/\r?\n/);
  const actionIndexes = lines.flatMap((line, index) =>
    /uses:\s*docker\/build-push-action@\S+/.test(line) ? [index] : [],
  );
  if (actionIndexes.length === 0) {
    throw new Error(".github/workflows/security-scan.yml must keep a docker/build-push-action step.");
  }
  for (const actionIndex of actionIndexes) {
    const actionLine = lines[actionIndex];
    const actionIndent = /^\s*/.exec(actionLine)?.[0].length ?? 0;
    const stepIndent = /^\s*-\s+uses:/.test(actionLine) ? actionIndent : Math.max(0, actionIndent - 2);
    let stepEnd = lines.length;
    for (let index = actionIndex + 1; index < lines.length; index += 1) {
      const nextStep = /^(\s*)-\s+/.exec(lines[index]);
      if (nextStep && nextStep[1].length <= stepIndent) {
        stepEnd = index;
        break;
      }
    }
    const step = lines.slice(actionIndex, stepEnd).join("\n");
    if (!/^\s*context:\s*\.\s*$/m.test(step) || !/^\s*file:\s*\.\/Dockerfile\s*$/m.test(step)) {
      throw new Error(".github/workflows/security-scan.yml must build the shared root Dockerfile.");
    }
  }

  const imageScanIndex = securityScan.indexOf("  image-scan:");
  if (imageScanIndex < 0) {
    throw new Error("Security Scan must keep the image-scan job.");
  }
  const imageScan = securityScan.slice(imageScanIndex);
  for (const redundantStep of ["Set up Node.js", "Enable Corepack", "Install dependencies"]) {
    if (imageScan.includes(redundantStep)) {
      throw new Error(`Security Scan image-scan must not repeat host dependency setup: ${redundantStep}`);
    }
  }

  const grypeAction = `anchore/scan-action/download-grype@${GRYPE_ACTION_COMMIT}`;
  if (!securityScan.includes(`uses: ${grypeAction}`)) {
    throw new Error(`Security Scan must use the pinned Anchore Grype downloader: ${grypeAction}`);
  }
  for (const snippet of [
    "grype-version: v0.119.0",
    "--fail-on high --scope all-layers",
  ]) {
    if (!securityScan.includes(snippet)) {
      throw new Error(`Security Scan must keep scanner contract: ${snippet}`);
    }
  }
}

/** Verifies builder ownership boundaries, distroless runner isolation, smoke workflow hooks, and bundle budgets. */
export function checkDockerBuildContract(repoRoot) {
  const dockerfile = readRepoFile(repoRoot, "Dockerfile");
  const rootPackage = JSON.parse(readRepoFile(repoRoot, "package.json"));
  const clientPackage = JSON.parse(readRepoFile(repoRoot, "apps/web/package.json"));
  const clientBuild = clientPackage.scripts?.build;
  if (typeof clientBuild !== "string") {
    throw new Error("apps/web package must define a build script.");
  }
  if (clientPackage.scripts?.["build:docker-sidecars"] !== DOCKER_SIDECAR_SCRIPT) {
    throw new Error("apps/web must own the Docker static sidecar build command.");
  }
  if (!existsSync(join(repoRoot, "apps/web/scripts/generate-static-sidecars.mjs"))) {
    throw new Error("Docker static sidecar generator must exist inside apps/web.");
  }

  if (!dockerfile.startsWith("# syntax=docker/dockerfile:1.8\n# check=error=true\n")) {
    throw new Error("Dockerfile must pin syntax 1.8 and fail all stable build checks.");
  }
  checkClientBuildScripts(repoRoot, clientBuild);
  if (!rootPackage.scripts?.["test:all"]?.includes("pnpm check:i18n")) {
    throw new Error("Root test:all must keep the same i18n gate as CI.");
  }

  const clientBuilder = dockerStage(dockerfile, "client-builder");
  assertOrdered(
    clientBuilder,
    [
      "COPY apps/web apps/web",
      "COPY packages/shared packages/shared",
      "RUN pnpm --filter @renewlet/client build",
      "RUN pnpm --filter @renewlet/client build:docker-sidecars",
    ],
    "Docker client-builder",
  );
  if (/^\s*(?:COPY|ADD)\s+.*\bscripts\//m.test(clientBuilder)) {
    throw new Error("Docker client-builder must receive Web build guards through the apps/web ownership boundary.");
  }

  const serverBuilder = dockerStage(dockerfile, "server-builder");
  const serverBuildCommands = serverBuilder
    .replace(/\\\r?\n\s*/g, " ")
    .split("&&")
    .map((command) => command.trim());
  for (const artifact of [
    { source: "./cmd/renewlet", output: "/out/renewlet" },
    { source: "./cmd/container-init", output: "/out/container-init" },
  ]) {
    const buildCommand = serverBuildCommands.find((command) => command.includes(artifact.source));
    if (!buildCommand?.includes("CGO_ENABLED=0") || !buildCommand.includes(`-o ${artifact.output}`)) {
      throw new Error(`Docker server-builder must build ${artifact.source} as the static artifact ${artifact.output}.`);
    }
  }
  if (!existsSync(join(repoRoot, "apps/docker-server/cmd/container-init/main.go"))) {
    throw new Error("Docker static container init source must exist.");
  }

  const runner = dockerStage(dockerfile, "runner");
  if (runner.split(/\r?\n/, 1)[0]?.trim() !== `FROM ${DISTROLESS_RUNTIME} AS runner`) {
    throw new Error(`Docker runner must pin the approved distroless runtime: ${DISTROLESS_RUNTIME}`);
  }
  for (const forbidden of [
    { pattern: /^\s*RUN\s+/im, label: "RUN instructions" },
    { pattern: /\b(?:apk|apt-get|apt|dnf|yum)\b/i, label: "package managers" },
    { pattern: /\/bin\/(?:ba)?sh/i, label: "shell entrypoints" },
    { pattern: /^\s*USER\s+/im, label: "a USER override that bypasses root volume initialization" },
    { pattern: /RENEWLET_SELF_UPDATE_/, label: "removed in-app self-update environment variables" },
  ]) {
    if (forbidden.pattern.test(runner)) {
      throw new Error(`Docker distroless runner must not contain ${forbidden.label}.`);
    }
  }
  for (const snippet of [
    "COPY --from=server-builder --chown=1000:1000 /out/renewlet /opt/renewlet/current/renewlet",
    "COPY --from=server-builder --chown=0:0 /out/container-init /container-init",
    "COPY --from=server-builder --chown=0:0 /out/container-init /docker-entrypoint.sh",
    'ENTRYPOINT ["/container-init"]',
  ]) {
    if (!runner.includes(snippet)) {
      throw new Error(`Docker distroless runner must keep runtime contract: ${snippet}`);
    }
  }
  const runnerCopies = runner
    .split(/\r?\n/)
    .filter((line) => /^\s*(?:COPY|ADD)\s+/i.test(line));
  if (runnerCopies.some((line) => /\s\/renewlet\s*$/.test(line))) {
    throw new Error("Docker runner must let container-init own the stable /renewlet symlink.");
  }
  for (const line of runnerCopies) {
    if (/client-builder|node_modules|apps\/web|packages\/shared|scripts\/|deploy\//.test(line)) {
      throw new Error(`Docker runner must not receive build-time files: ${line.trim()}`);
    }
  }

  checkSecurityScanWorkflow(repoRoot);

  const upgradeSmoke = readRepoFile(repoRoot, ".github/workflows/upgrade-smoke.yml");
  if (!upgradeSmoke.includes("./scripts/release_smoke_test.sh")) {
    throw new Error("Upgrade Smoke must run ./scripts/release_smoke_test.sh.");
  }

  const releaseCandidate = readRepoFile(repoRoot, ".github/workflows/release-candidate.yml");
  if (!releaseCandidate.includes("publish-image.py prepare")) {
    throw new Error("Publish Release must prepare an immutable image via publish-image.py prepare.");
  }

  const ci = readRepoFile(repoRoot, ".github/workflows/ci.yml");
  for (const snippet of ["pnpm check:i18n", "node scripts/ci.mjs gate"]) {
    if (!ci.includes(snippet)) {
      throw new Error(`CI must keep required gate: ${snippet}`);
    }
  }

  const viteConfig = readRepoFile(repoRoot, "apps/web/vite.config.ts");
  if (!viteConfig.includes("manifest: true")) {
    throw new Error("Vite build must emit a manifest for deterministic bundle accounting.");
  }
  const budgetScript = readRepoFile(repoRoot, "apps/web/scripts/check-client-bundle-budget.mjs");
  for (const value of BUNDLE_BUDGET_VALUES) {
    if (!budgetScript.includes(value)) {
      throw new Error(`Client bundle budget must keep baseline byte value: ${value}`);
    }
  }
}
