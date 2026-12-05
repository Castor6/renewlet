import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const workspaceInputs = ["package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml", "tsconfig.json"];

export function isReleasable(path) {
  if (/^scripts\/deploy\/test_[^/]+\.py$/.test(path) || /\.(md|(?:test|spec)\.[cm]?[jt]sx?)$|_test\.go$/.test(path) ||
      /\/(?:__tests__|testdata|test-fixtures)\//.test(path)) return false;
  return ["apps/web/", "apps/docker-server/", "packages/shared/", "scripts/deploy/", "deploy/"].some((dir) => path.startsWith(dir)) ||
    ["Dockerfile", ".dockerignore", "scripts/build.mjs", "docker-compose.yml", "docker-compose.ghcr.yml", "pnpm-lock.yaml"].includes(path);
}

export function classify(paths, { full = false, versionPR = false } = {}) {
  paths = paths.filter((path) => !path.endsWith(".md"));
  const workflow = paths.some((path) => path.startsWith(".github/workflows/"));
  const both = full || workflow || (versionPR && paths.includes("package.json")) ||
    paths.some((path) => workspaceInputs.includes(path));
  return {
    frontend: both || paths.some((path) => path.startsWith("apps/web/") || path.startsWith("packages/shared/") || path === ".node-version"),
    backend: both || paths.some((path) => path.startsWith("apps/docker-server/") || path.startsWith("packages/shared/data/")),
    upgrade: full || paths.some((path) => /^apps\/docker-server\/cmd\/renewlet\/(?:schema[^/]*|[^/]*migration[^/]*|main)\.go$/.test(path) ||
      path.startsWith("apps/docker-server/cmd/container-init/") ||
      ["Dockerfile", "scripts/release_smoke_test.sh", ".github/workflows/upgrade-smoke.yml"].includes(path)),
    workflow,
  };
}

export function validateResults(needs) {
  for (const required of ["changes", "infrastructure"]) {
    if (needs[required]?.result !== "success") throw new Error(`${required} did not succeed`);
  }
  for (const job of ["frontend", "backend", "upgrade"]) {
    const flag = needs.changes.outputs[job];
    if (!["true", "false"].includes(flag)) throw new Error(`${job}: missing change classification`);
    const required = flag === "true";
    const result = needs[job]?.result;
    if (required ? result !== "success" : !["success", "skipped"].includes(result)) {
      throw new Error(`${job}: expected ${required ? "success" : "success or skipped"}, got ${result}`);
    }
  }
}

function plan() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const pr = event.pull_request;
  const manual = process.env.GITHUB_EVENT_NAME === "workflow_dispatch";
  const branch = pr?.head.ref ?? process.env.GITHUB_REF_NAME;
  const sameRepo = !pr || pr.head.repo?.full_name === process.env.GITHUB_REPOSITORY;
  let versionPR = sameRepo && branch === "changeset-release/main";
  let base = manual ? "origin/main" : event.before;
  if (pr) {
    base = versionPR ? pr.base.sha : execFileSync("git", ["merge-base", pr.base.sha, pr.head.sha], { encoding: "utf8" }).trim();
  }
  const head = pr?.head.sha ?? execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const missingBase = !base || /^0+$/.test(base);
  const full = missingBase || (manual && !versionPR);
  const paths = missingBase ? [] : execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", base, head], { encoding: "utf8" }).split("\0").filter(Boolean);
  // A merged version PR arrives as an ordinary push to main. Validate that push
  // against the same generated diff instead of rejecting its version update.
  if (!pr && !manual && !missingBase && paths.includes("package.json")) {
    const tracked = execFileSync("git", ["ls-tree", base, "--", "package.json"], { encoding: "utf8" }).trim();
    const hadChangesets = execFileSync("git", ["ls-tree", base, "--", ".changeset/config.json"], { encoding: "utf8" }).trim();
    if (tracked && hadChangesets) {
      const before = JSON.parse(execFileSync("git", ["show", base + ":package.json"]));
      const after = JSON.parse(readFileSync("package.json", "utf8"));
      versionPR = Boolean(before.version) && before.version !== after.version;
    }
  }
  const outputs = { ...classify(paths, { full, versionPR }), base: missingBase ? "" : base, head, version_pr: versionPR };
  appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`).join(""));
  console.log(JSON.stringify({ paths, ...outputs }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "gate") validateResults(JSON.parse(process.env.NEEDS_JSON));
  else plan();
}
