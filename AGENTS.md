# AGENTS.md

- Use focused branches and PRs targeting `main` for all changes, including documentation.
- For shipped behavior changes, add a new `.changeset/*.md` using root `corepack pnpm changeset`. Select `renewlet`, choose `patch`/`minor`/`major`, and write a concise Chinese user-facing summary. Docs, tests, and internal tooling changes that do not affect shipped behavior do not need a changeset. Do not manually edit the root `package.json` version, `CHANGELOG.md`, or consume existing changesets—only the generated `Version Packages` PR updates them.
