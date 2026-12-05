// Root build entrypoint delegating directly to the Docker client/server build chain.
import { spawnSync } from "node:child_process";

const result = spawnSync("pnpm", ["run", "build:docker"], {
  stdio: "inherit",
  shell: process.platform === "win32",
});

process.exit(result.status ?? 1);
