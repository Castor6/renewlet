import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isReleasable } from "./ci.mjs";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(project, "node_modules/.bin/changeset");
const note = (path) => /^\.changeset\/[^./][^/]*\.md$/.test(path) && path !== ".changeset/README.md";
const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const files = (root, base, head) => git(root, "diff", "--name-only", "--no-renames", "-z", base, head).split("\0").filter(Boolean);

// Changesets CLI can leave a blank line before the closing YAML delimiter.
function validateNote(path, content) {
  assert.match(content, /^---\r?\n(["']?)renewlet\1: (?:patch|minor|major)\r?\n(?:\r?\n)*---\r?\n\s*\S/, `Invalid release note: ${path}`);
}

function checkStagedNotes(root) {
  const paths = git(root, "diff", "--cached", "--name-only", "--no-renames", "--diff-filter=AMT", "-z", "--", ".changeset");
  for (const path of paths.split("\0").filter(note)) {
    validateNote(path, git(root, "show", `:${path}`));
  }
}

export function checkRelease({ root = process.cwd(), base = "", head = "HEAD", versionPR = false } = {}) {
  if (base) head = git(root, "rev-parse", head).trim();
  const read = (path) => base ? git(root, "show", `${head}:${path}`) : readFileSync(join(root, path), "utf8");
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.name, "renewlet");
  assert.equal(pkg.private, true, "Version metadata must never become an npm publication");
  assert.match(pkg.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  const pathsAtHead = base ? git(root, "ls-tree", "-r", "--name-only", "-z", head, "--", ".changeset").split("\0") :
    readdirSync(join(root, ".changeset")).map((name) => ".changeset/" + name);
  const notes = new Set(pathsAtHead.filter(note));
  for (const path of notes) validateNote(path, read(path));
  if (!base) return;
  const paths = files(root, base, head);
  const tracked = git(root, "ls-tree", base, "--", "package.json").trim();
  const hadChangesets = git(root, "ls-tree", base, "--", ".changeset/config.json").trim();
  const previous = tracked && JSON.parse(git(root, "show", base + ":package.json"));
  if (!previous || !hadChangesets) {
    assert.ok(!versionPR, "Version PR needs initialized metadata on main");
    assert.equal(pkg.version, "0.0.0", "Bootstrap must start at the unpublished placeholder");
    return;
  }
  if (!versionPR) {
    assert.equal(pkg.version, previous.version, "Only Version Packages PRs update the version");
    assert.ok(!paths.includes("CHANGELOG.md"), "Only Version Packages PRs update CHANGELOG.md");
    const added = git(root, "diff", "--name-only", "--no-renames", "--diff-filter=A", "-z", base, head).split("\0");
    assert.ok(paths.filter(note).every((path) => added.includes(path)), "Only Version Packages PRs consume existing release notes");
    if (paths.some(isReleasable)) {
      assert.ok(added.some((path) => notes.has(path)), "Application behavior changed: add a new renewlet release note");
    }
    return;
  }

  // Rebuild the entire expected version diff from main. A branch name alone never
  // grants permission to smuggle application, dependency, or workflow changes.
  const scratch = mkdtempSync(join(tmpdir(), "renewlet-version-check-"));
  const worktree = join(scratch, "source");
  try {
    git(root, "worktree", "add", "--detach", worktree, base);
    symlinkSync(join(project, "node_modules"), join(worktree, "node_modules"), "dir");
    execFileSync(cli, ["version"], { cwd: worktree, stdio: "inherit" });
    rmSync(join(worktree, "node_modules"));
    // Stage generated files to compare blobs and modes, including the first changelog.
    git(worktree, "add", "-A");
    const expected = git(worktree, "diff", "--cached", "--no-renames", "--name-only", "-z", base).split("\0").filter(Boolean);
    assert.ok(expected.includes("package.json"), "No pending release exists on main");
    assert.deepEqual(paths.sort(), expected.sort(), "Version PR file set differs from Changesets output");
    assert.equal(git(worktree, "diff", "--cached", "--name-only", head), "", "Version PR has unexpected content or file mode");
  } finally {
    if (existsSync(worktree)) git(root, "worktree", "remove", "--force", worktree);
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "--staged") {
    checkStagedNotes(process.cwd());
  } else {
    checkRelease({ base: process.env.RELEASE_BASE ?? process.argv[2] ?? "", head: process.env.RELEASE_HEAD ?? "HEAD", versionPR: process.env.VERSION_PR === "true" });
    console.log("Release metadata and changesets passed.");
  }
}
