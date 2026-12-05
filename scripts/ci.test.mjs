import assert from "node:assert/strict";
import test from "node:test";
import { classify, isReleasable, validateResults } from "./ci.mjs";

test("route changes to the jobs that exercise them", () => {
  for (const [path, jobs] of [
    ["apps/web/index.html", ["frontend"]],
    ["apps/docker-server/go.mod", ["backend"]],
    ["packages/shared/data/icons.json", ["frontend", "backend"]],
    [".node-version", ["frontend"]],
    ["apps/docker-server/cmd/renewlet/schema_v2.go", ["backend", "upgrade"]],
    ["apps/docker-server/cmd/renewlet/account_migration.go", ["backend", "upgrade"]],
    ["apps/docker-server/cmd/renewlet/main.go", ["backend", "upgrade"]],
    ["apps/docker-server/cmd/container-init/main.go", ["backend", "upgrade"]],
    ["Dockerfile", ["upgrade"]],
    ["scripts/release_smoke_test.sh", ["upgrade"]],
    [".github/workflows/ci.yml", ["frontend", "backend", "workflow"]],
    [".github/workflows/upgrade-smoke.yml", ["frontend", "backend", "upgrade", "workflow"]],
    ["apps/web/README.md", []],
  ]) {
    assert.deepEqual(Object.keys(classify([path])).filter((job) => classify([path])[job]), jobs, path);
  }
  assert.deepEqual(classify(["package.json"], { versionPR: true }), {
    frontend: true, backend: true, upgrade: false, workflow: false,
  });
  assert.equal(classify([], { full: true }).upgrade, true);
  assert.equal(isReleasable("apps/web/src/filter.test.ts"), false);
  assert.equal(isReleasable("apps/docker-server/cmd/renewlet/schema.go"), true);
});

test("validate requires a successful classified job and an explicit reason for a skip", () => {
  const needs = {
    changes: { result: "success", outputs: { frontend: "true", backend: "false", upgrade: "false" } },
    infrastructure: { result: "success" },
    frontend: { result: "success" }, backend: { result: "skipped" }, upgrade: { result: "skipped" },
  };
  validateResults(needs);
  for (const [job, result] of [["frontend", "skipped"], ["backend", "failure"], ["upgrade", "cancelled"],
    ["infrastructure", "skipped"], ["changes", "failure"]]) {
    assert.throws(() => validateResults({ ...needs, [job]: { result } }), new RegExp(job));
  }
  delete needs.changes.outputs.backend;
  assert.throws(() => validateResults(needs), /missing change classification/);
});
