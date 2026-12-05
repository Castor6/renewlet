import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";

const projectSources = new Map([
  ["packages/shared/tsconfig.json", ["packages/shared/src"]],
  ["apps/web/tsconfig.json", ["apps/web/src", "apps/web/vite", "apps/web/scripts", "apps/web"]],
]);

function sourceFiles(root, directory) {
  const recursive = directory !== "apps/web";
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const name = join(directory, entry.name);
    if (entry.isDirectory()) return recursive ? sourceFiles(root, name) : [];
    return /\.(?:ts|tsx)$/.test(entry.name) ? [resolve(root, name)] : [];
  });
}

export function checkTypeScriptProjects(root) {
  const seen = new Set();
  const caches = new Set();
  const host = { ...ts.sys, onUnRecoverableConfigFileDiagnostic: fail };
  function fail(diagnostic) {
    throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
  }
  function visit(configFile) {
    if (seen.has(configFile)) throw new Error(`Duplicate TypeScript project: ${configFile}`);
    seen.add(configFile);
    const config = ts.getParsedCommandLineOfConfigFile(resolve(root, configFile), {}, host);
    if (!config) throw new Error(`Missing TypeScript config: ${configFile}`);
    if (config.errors.length) fail(config.errors[0]);
    const directories = projectSources.get(configFile);
    if (directories) {
      const { strict, incremental, noEmit, tsBuildInfoFile } = config.options;
      if (!strict || !incremental || !noEmit || !tsBuildInfoFile || caches.has(tsBuildInfoFile)) {
        throw new Error(`${configFile} must be strict, noEmit and incremental with its own cache`);
      }
      caches.add(tsBuildInfoFile);
      const files = new Set(config.fileNames);
      for (const directory of directories) {
        for (const file of sourceFiles(root, directory)) {
          if (!files.has(file)) throw new Error(`${configFile} excludes ${file}`);
        }
      }
    } else if (config.fileNames.length || !config.projectReferences?.length) {
      throw new Error(`${configFile} must only coordinate project references`);
    }
    for (const reference of config.projectReferences ?? []) {
      const referencedFile = ts.resolveProjectReferencePath(reference);
      visit(referencedFile.slice(resolve(root).length + 1));
    }
  }
  visit("tsconfig.json");
  for (const project of projectSources.keys()) {
    if (!seen.has(project)) throw new Error(`Root TypeScript solution excludes ${project}`);
  }
}
