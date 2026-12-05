import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import ts from "typescript";
import { checkTypeScriptProjects } from "./check-typescript-projects.mjs";

const repository = resolve(import.meta.dirname, "..");

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "renewlet-typescript-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of [
    "tsconfig.json",
    "packages/shared/tsconfig.json",
    "apps/web/tsconfig.json",
    "apps/web/tsconfig.base.json",
  ]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    cpSync(join(repository, file), join(root, file));
  }
  for (const source of [
    "packages/shared/src",
    "packages/shared/data",
    "apps/web/src",
    "apps/web/vite",
    "apps/web/scripts",
    "apps/web/lingui.config.ts",
    "apps/web/vite.config.ts",
    "apps/web/vitest.config.ts",
  ]) symlinkSync(join(repository, source), join(root, source));
  return root;
}

function changeConfig(root, file, change) {
  const path = join(root, file);
  const { config, error } = ts.parseConfigFileTextToJson(path, readFileSync(path, "utf8"));
  assert.equal(error, undefined);
  change(config);
  writeFileSync(path, JSON.stringify(config));
}

test("the real solution checks every owned TypeScript source with isolated incremental caches", () => {
  checkTypeScriptProjects(repository);
});

test("removing a workspace from the solution cannot turn the root gate into a no-op", (t) => {
  const root = fixture(t);
  changeConfig(root, "tsconfig.json", (config) => {
    config.references = config.references.filter((reference) => reference.path !== "./apps/web");
  });
  assert.throws(() => checkTypeScriptProjects(root), /excludes apps\/web\/tsconfig.json/);
});

test("workspace strictness and cache isolation cannot be relaxed", (t) => {
  const root = fixture(t);
  changeConfig(root, "packages/shared/tsconfig.json", (config) => {
    config.compilerOptions.strict = false;
  });
  assert.throws(() => checkTypeScriptProjects(root), /must be strict/);
  changeConfig(root, "packages/shared/tsconfig.json", (config) => {
    config.compilerOptions.strict = true;
    config.compilerOptions.tsBuildInfoFile = "./node_modules/.cache/typescript/shared-conflict.tsbuildinfo";
  });
  changeConfig(root, "apps/web/tsconfig.json", (config) => {
    config.compilerOptions.tsBuildInfoFile = "../../packages/shared/node_modules/.cache/typescript/shared-conflict.tsbuildinfo";
  });
  assert.throws(() => checkTypeScriptProjects(root), /with its own cache/);
});
