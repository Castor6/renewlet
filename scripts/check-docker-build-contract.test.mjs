import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { checkDockerBuildContract } from "./check-docker-build-contract.mjs";

const clientBuild = [
  "tsc --noEmit --project tsconfig.app.json",
  "vite build",
  "node scripts/check-client-csp.mjs",
  "node scripts/check-client-bundle-budget.mjs",
].join(" && ");

const dockerfile = `# syntax=docker/dockerfile:1.8
# check=error=true

FROM node:24.19.0-alpine AS client-deps
FROM client-deps AS client-builder
COPY apps/web apps/web
COPY packages/shared packages/shared
RUN pnpm --filter @renewlet/client build
RUN pnpm --filter @renewlet/client build:docker-sidecars
FROM golang:1.27.4-alpine AS server-builder
COPY --from=client-builder /app/apps/web/dist ./internal/static/public
RUN CGO_ENABLED=0 go build -o /out/renewlet ./cmd/renewlet \\
  && CGO_ENABLED=0 go build -o /out/container-init ./cmd/container-init
FROM gcr.io/distroless/static-debian13@sha256:9197324ba51d9cd071af8505989365c006adf9d6d2067eada25aef00abbb5278 AS runner
COPY --from=server-builder --chown=1000:1000 /out/renewlet /opt/renewlet/current/renewlet
COPY --from=server-builder --chown=0:0 /out/container-init /container-init
COPY --from=server-builder --chown=0:0 /out/container-init /docker-entrypoint.sh
ENTRYPOINT ["/container-init"]
`;

const scanStep = `jobs:
  image-scan:
    steps:
      - uses: docker/build-push-action@v7
        with:
          context: .
          file: ./Dockerfile
      - uses: anchore/scan-action/download-grype@27805bf3b4e84b4a5c980df22ed233c00390a439
        with:
          grype-version: v0.119.0
      - run: anchore-grype renewlet:security-scan --fail-on high --scope all-layers
`;

function writeFixtureFile(root, relativePath, content) {
  const path = join(root, relativePath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "renewlet-docker-contract-"));
  writeFixtureFile(root, "Dockerfile", dockerfile);
  writeFixtureFile(root, "package.json", JSON.stringify({ scripts: { "test:all": "pnpm check:i18n" } }));
  writeFixtureFile(
    root,
    "apps/web/package.json",
    JSON.stringify({
      scripts: {
        build: clientBuild,
        "build:docker-sidecars": "node scripts/generate-static-sidecars.mjs",
      },
    }),
  );
  writeFixtureFile(root, "apps/web/scripts/check-client-csp.mjs", "export {};\n");
  writeFixtureFile(root, "apps/web/scripts/generate-static-sidecars.mjs", "export {};\n");
  writeFixtureFile(root, "apps/web/scripts/check-client-bundle-budget.mjs", "400000 344000\n");
  writeFixtureFile(root, "apps/web/vite.config.ts", "export default { build: { manifest: true } };\n");
  writeFixtureFile(root, "apps/docker-server/cmd/container-init/main.go", "package main\n");
  writeFixtureFile(root, ".github/workflows/ci.yml", "run: pnpm check:i18n\nrun: node scripts/ci.mjs gate\n");
  writeFixtureFile(root, ".github/workflows/upgrade-smoke.yml", "run: ./scripts/release_smoke_test.sh\n");
  writeFixtureFile(root, ".github/workflows/release-candidate.yml", "run: python3 .publication-tools/scripts/publish-image.py prepare\n");
  writeFixtureFile(root, ".github/workflows/security-scan.yml", scanStep);
  return root;
}

function withFixture(run) {
  const root = createFixture();
  try {
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("accepts the workspace-owned client build contract", () => {
  withFixture((root) => assert.doesNotThrow(() => checkDockerBuildContract(root)));
});

test("rejects client build scripts outside apps/web", () => {
  withFixture((root) => {
    writeFixtureFile(root, "scripts/external.mjs", "export {};\n");
    const packagePath = join(root, "apps/web/package.json");
    const packageJson = JSON.parse(readFileSync(packagePath, "utf8"));
    packageJson.scripts.build += " && node ../../scripts/external.mjs";
    writeFileSync(packagePath, JSON.stringify(packageJson));
    assert.throws(() => checkDockerBuildContract(root), /must stay inside apps\/web/);
  });
});

test("rejects workflows that build a divergent Dockerfile", () => {
  withFixture((root) => {
    const workflowPath = join(root, ".github/workflows/security-scan.yml");
    const content = readFileSync(workflowPath, "utf8").replaceAll("file: ./Dockerfile", "file: ./Dockerfile.scan");
    writeFileSync(workflowPath, content);
    assert.throws(() => checkDockerBuildContract(root), /shared root Dockerfile/);
  });
});

test("rejects unpinned or shell-based runners and restored self-update env vars", () => {
  withFixture((root) => {
    const dockerfilePath = join(root, "Dockerfile");
    const original = readFileSync(dockerfilePath, "utf8");
    writeFileSync(dockerfilePath, original.replace(/@sha256:[a-f0-9]+/, ":latest"));
    assert.throws(() => checkDockerBuildContract(root), /approved distroless runtime/);

    writeFileSync(dockerfilePath, original.replace('ENTRYPOINT ["/container-init"]', 'ENV RENEWLET_SELF_UPDATE_ENABLED=true\nENTRYPOINT ["/container-init"]'));
    assert.throws(() => checkDockerBuildContract(root), /self-update environment variables/);
  });
});

test("rejects build-time files or direct /renewlet copy in runner", () => {
  withFixture((root) => {
    const dockerfilePath = join(root, "Dockerfile");
    const original = readFileSync(dockerfilePath, "utf8");
    writeFileSync(dockerfilePath, original.replace('ENTRYPOINT ["/container-init"]', 'COPY --from=client-builder /app/apps/web/scripts /scripts\nENTRYPOINT ["/container-init"]'));
    assert.throws(() => checkDockerBuildContract(root), /must not receive build-time files/);

    writeFileSync(dockerfilePath, original.replace('ENTRYPOINT ["/container-init"]', 'COPY --from=server-builder /out/renewlet /renewlet\nENTRYPOINT ["/container-init"]'));
    assert.throws(() => checkDockerBuildContract(root), /container-init own the stable \/renewlet symlink/);
  });
});
