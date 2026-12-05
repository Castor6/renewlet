# Contributing to Renewlet

Thanks for helping improve Renewlet. Issues, documentation fixes, tests, and pull requests are welcome.

## Local Setup

Renewlet (`Castor6/renewlet`) is a pnpm workspace with a React/Vite client, a Go/PocketBase Docker server, and shared TypeScript schemas.

Requirements:

- Node.js `>=24.19.0 <25` or `>=26.5.0 <27`.
- pnpm 11.20.0 via Corepack.
- Go matching `apps/docker-server/go.mod`.
- Docker Compose v2 for Docker deployment checks.

Node 24.19.0 LTS (`.node-version`) is the reproducible Docker and release baseline. See [docs/release.md](docs/release.md) and [docs/deployment.md](docs/deployment.md) for Changesets release and host auto-deployment procedures.

Check the toolchain before installing dependencies:

```bash
node --version       # v24.19.x or >=v26.5.0 <v27
corepack pnpm --version  # 11.20.0
go version           # go1.26.6
```

Install dependencies from the repository root:

```bash
corepack enable
pnpm install --frozen-lockfile
```

Useful development commands:

```bash
pnpm --filter @renewlet/client dev
pnpm --dir apps/docker-server start
```

## Quality Checks

Use the narrowest check that covers your change:

```bash
pnpm check:file-lines
pnpm check:deploy
pnpm check:release
pnpm check:public-api-docs
pnpm lint
pnpm check:i18n
pnpm --filter @renewlet/shared test:run
pnpm --filter @renewlet/client test:run
pnpm --dir apps/docker-server test
pnpm test:scripts
pnpm test:perf
pnpm build:all
pnpm typecheck:all
python3 -m unittest discover -s scripts -p 'test_publish*.py'
python3 -m unittest discover -s scripts/deploy -p 'test_*.py'
./scripts/release_smoke_test.sh
```

Before opening a pull request, run the relevant type checks and tests. If your change affects shipped application behavior, add a Chinese release note with `pnpm changeset`.

Performance changes must report the affected dataset size and operation count. Client builds enforce the committed gzip/brotli budgets; do not raise a budget without attaching the new build output and explaining the user-visible tradeoff.

## Public API Docs

The Public API documentation is generated. Do not edit `docs/public-api.openapi.json` or `docs/public-api.md` by hand.

When Public API schemas or routes change, update the shared endpoint registry and run:

```bash
pnpm generate:public-api-docs
pnpm check:public-api-docs
```

The generator compares the registry with Go `/api/public/v1/*` route registrations so the runtime cannot drift from the documented contract.

## Code Style

- Keep API contracts in shared Zod schemas when they cross the client, Go server, and Worker runtimes.
- Keep user-visible client text in Lingui catalogs.
- Do not hard-code secrets, real credentials, or private deployment data.
- Add comments only for business intent, historical workarounds, implicit constraints, or core state transitions. Avoid comments that restate ordinary syntax.
- Document exported Go APIs with Go doc comments and cross-module TypeScript helpers with TSDoc when callers need non-obvious guarantees, side effects, or failure behavior.
- Explain Cloudflare/D1/R2, Docker, retry, concurrency, and recovery ordering at the boundary where the platform constraint matters; test names should describe behavior without line-by-line fixture narration.
- Do not weaken strict JSON parsing, user isolation, CSRF/session boundaries, private asset checks, or Public API bearer-token separation.

## Pull Requests

For larger changes, open an issue first with the goal, user-facing behavior, and rough approach. Keep pull requests focused on one problem area, include tests for behavior changes, and mention any checks you could not run.
