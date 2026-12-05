import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { checkRelease } from "./release-check.mjs";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "renewlet-release-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "--initial-branch=main");
  git("config", "user.name", "Release Test");
  git("config", "commit.gpgsign", "false");
  git("config", "user.email", "release-test@example.invalid");
  const write = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  const commit = () => { git("add", "--all", "--", ".", ":!node_modules"); git("commit", "-m", "test: record fixture"); return git("rev-parse", "HEAD"); };
  write("package.json", JSON.stringify({ name: "renewlet", version: "0.0.0", private: true }, null, 2) + "\n");
  write(".gitignore", "node_modules/\n");
  write(".changeset/config.json", readFileSync(join(project, ".changeset/config.json"), "utf8"));
  write(".changeset/changelog.mjs", readFileSync(join(project, ".changeset/changelog.mjs"), "utf8"));
  write("pnpm-workspace.yaml", 'packages:\n  - "."\n  - "apps/*"\n  - "packages/*"\n');
  for (const [folder, name] of [["apps/web", "client"], ["apps/docker-server", "server"], ["packages/shared", "shared"]]) {
    write(folder + "/package.json", JSON.stringify({ name: "@renewlet/" + name, version: "1.0.0", private: true }));
  }
  symlinkSync(join(project, "node_modules"), join(root, "node_modules"), "dir");
  const base = commit();
  return { root, git, write, commit, base };
}
const note = (level, summary) => `---\n"renewlet": ${level}\n---\n\n${summary}\n`;
test("ordinary docs pass; behavior changes require their own new note", (t) => {
  const f = fixture(t);
  f.write("README.md", "Documentation\n"); f.commit();
  checkRelease({ root: f.root, base: f.base });
  f.write("apps/web/src/App.tsx", "export default 1;\n"); f.commit();
  assert.throws(() => checkRelease({ root: f.root, base: f.base }), /add a new/);
  f.write(".changeset/fix.md", note("patch", "Fix the application")); f.commit();
  checkRelease({ root: f.root, base: f.base });
  const releasedBase = f.git("rev-parse", "HEAD");
  f.write("apps/web/src/App.tsx", "export default 2;\n"); f.commit();
  assert.throws(() => checkRelease({ root: f.root, base: releasedBase }), /add a new/);
});

test("ordinary PRs cannot manually bump versions", (t) => {
  const f = fixture(t);
  const pkg = JSON.parse(readFileSync(join(f.root, "package.json"), "utf8"));
  f.write("package.json", JSON.stringify({ ...pkg, version: "0.1.0" })); f.commit();
  assert.throws(() => checkRelease({ root: f.root, base: f.base }), /Only Version/);
});

test("two changesets aggregate into one minor version; forged version diffs fail", (t) => {
  const f = fixture(t);
  f.write(".changeset/one.md", note("patch", "Fix one issue")); f.commit();
  f.write(".changeset/two.md", note("minor", "Add one feature"));
  const base = f.commit();
  execFileSync(join(project, "node_modules/.bin/changeset"), ["version"], { cwd: f.root, stdio: "pipe" });
  f.commit();
  assert.equal(JSON.parse(readFileSync(join(f.root, "package.json"))).version, "0.1.0");
  const changelog = readFileSync(join(f.root, "CHANGELOG.md"), "utf8");
  assert.match(changelog, /Fix one issue/); assert.match(changelog, /Add one feature/);
  f.git("checkout", "--detach");
  f.git("branch", "-D", "main");
  checkRelease({ root: f.root, base, versionPR: true });
  // Exercise the real event planner for the post-merge push and for explicit
  // CI dispatches, including the base used to enforce version ownership.
  const eventDir = mkdtempSync(join(tmpdir(), "renewlet-ci-event-"));
  t.after(() => rmSync(eventDir, { recursive: true, force: true }));
  const eventPath = join(eventDir, "event.json");
  const outputPath = join(eventDir, "outputs");
  f.git("update-ref", "refs/remotes/origin/main", base);
  for (const [name, branch, event, expectedVersion, expectedBase] of [
    ["push", "main", { before: base }, true, base],
    ["workflow_dispatch", "changeset-release/main", {}, true, "origin/main"],
    ["workflow_dispatch", "feature/manual-check", {}, false, "origin/main"],
  ]) {
    writeFileSync(eventPath, JSON.stringify(event)); writeFileSync(outputPath, "");
    execFileSync(process.execPath, [join(project, "scripts/ci.mjs")], { cwd: f.root, stdio: "pipe", env: {
      ...process.env, GITHUB_EVENT_NAME: name, GITHUB_REF_NAME: branch, GITHUB_REPOSITORY: "Castor6/renewlet",
      GITHUB_EVENT_PATH: eventPath, GITHUB_OUTPUT: outputPath,
    } });
    const outputs = Object.fromEntries(readFileSync(outputPath, "utf8").trim().split("\n").map((line) => line.split("=")));
    assert.equal(outputs.version_pr, String(expectedVersion));
    assert.equal(outputs.base, expectedBase);
    assert.equal(outputs.frontend, "true");
  }
  f.write("CHANGELOG.md", changelog + "forged\n"); f.commit();
  assert.throws(() => checkRelease({ root: f.root, base, versionPR: true }), /unexpected content/);
  f.write("apps/web/src/App.tsx", "unexpected change\n"); f.commit();
  assert.throws(() => checkRelease({ root: f.root, base, versionPR: true }), /file set differs/);
});


test("only absent previous metadata or initial changesets setup permits bootstrapping the placeholder", (t) => {
  const f = fixture(t);
  f.git("rm", "package.json");
  const base = f.commit();
  f.write("package.json", JSON.stringify({ name: "renewlet", version: "0.0.0", private: true }));
  f.commit();
  checkRelease({ root: f.root, base });
  assert.throws(() => checkRelease({ root: f.root, base, versionPR: true }), /initialized metadata/);
  f.write("package.json", JSON.stringify({ name: "renewlet", version: "1.0.0", private: true }));
  f.commit();
  assert.throws(() => checkRelease({ root: f.root, base }), /Bootstrap/);

  // Upstream migration: package.json already existed (0.3.40), .changeset/config.json did not.
  const migration = fixture(t);
  migration.git("rm", ".changeset/config.json");
  migration.write("package.json", JSON.stringify({ name: "renewlet", version: "0.3.40", private: true }));
  const upstreamBase = migration.commit();
  migration.write(".changeset/config.json", readFileSync(join(project, ".changeset/config.json"), "utf8"));
  migration.write("package.json", JSON.stringify({ name: "renewlet", version: "0.0.0", private: true }));
  migration.commit();
  checkRelease({ root: migration.root, base: upstreamBase });
});

test("hidden dotfiles under .changeset do not satisfy release note requirements", (t) => {
  const f = fixture(t);
  f.write("apps/web/src/App.tsx", "export default 1;\n");
  f.write(".changeset/.hidden.md", note("patch", "Ignored by changesets"));
  f.commit();
  assert.throws(() => checkRelease({ root: f.root, base: f.base }), /add a new/);
});

test("ordinary PRs can only add valid notes and cannot author the changelog", (t) => {
  const f = fixture(t);
  const path = ".changeset/change.md";
  for (const content of [note("skip", "wrong bump"), note("major", ""), note("patch", "x").replace("renewlet", "other")]) {
    f.write(path, content);
    assert.throws(() => checkRelease({ root: f.root }), /Invalid release note/);
  }
  f.write(path, note("patch", "original"));
  const base = f.commit();
  f.write(path, note("minor", "rewritten")); f.commit();
  assert.throws(() => checkRelease({ root: f.root, base }), /consume existing/);
  f.git("rm", path); f.commit();
  assert.throws(() => checkRelease({ root: f.root, base }), /consume existing/);
  f.write("CHANGELOG.md", "manually generated"); f.commit();
  assert.throws(() => checkRelease({ root: f.root, base }), /update CHANGELOG/);
});
