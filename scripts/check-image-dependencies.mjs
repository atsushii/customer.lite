#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Checks the Node image's dependencies (apps/node/Dockerfile): every package the
// bundle in apps/node/dist imports by name is installed once, in the root
// node_modules, where the bundle finds it. A workspace package that needs another
// version of one gets it in a nested node_modules, which the bundle never reads,
// so such a package fails the check: bundle it, or align the versions.
//
//   node scripts/check-image-dependencies.mjs <root of the installed tree>
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";

const root = process.argv[2] ?? ".";
const dist = join(root, "apps/node/dist");

/** The package a bare specifier names: `a/b/c` is `a`, `@s/a/b` is `@s/a`. */
const packageOf = (specifier) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

const imported = new Set();
for (const file of readdirSync(dist).filter((name) => name.endsWith(".js"))) {
  const text = readFileSync(join(dist, file), "utf8");
  const specifiers = [
    ...text.matchAll(/^(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)";?$/gm),
    ...text.matchAll(/^import\s+"([^"]+)";?$/gm),
    ...text.matchAll(/\bimport\("([^"]+)"\)/g),
  ].map((match) => match[1]);
  for (const specifier of specifiers) {
    if (specifier.startsWith(".") || specifier.startsWith("/")) continue;
    if (specifier.startsWith("node:") || builtinModules.includes(packageOf(specifier))) continue;
    imported.add(packageOf(specifier));
  }
}

/** Every node_modules below `dir` other than the root's, and the packages in each. */
function nestedPackages(dir, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(dir, entry.name);
    if (entry.name === "node_modules") {
      if (path === join(root, "node_modules")) continue;
      for (const name of readdirSync(path)) {
        if (name.startsWith("@")) {
          for (const scoped of readdirSync(join(path, name))) found.push(`${name}/${scoped}`);
        } else found.push(name);
      }
    } else {
      nestedPackages(path, found);
    }
  }
  return found;
}

const problems = [];
for (const name of imported) {
  if (!existsSync(join(root, "node_modules", name, "package.json"))) {
    problems.push(`${name}: imported by the bundle, not installed in node_modules`);
  }
}
for (const name of nestedPackages(root)) {
  if (imported.has(name))
    problems.push(`${name}: a second version is installed, which the bundle never reads`);
}
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`The bundle's ${String(imported.size)} packages are installed once.`);
