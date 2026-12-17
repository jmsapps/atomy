/**
 * Build a self-contained install of the editor under dist/atomy.
 *
 * Everything the editor serves is copied in, so it can be started from any
 * directory with no checkout of either practice application present (GUI-01).
 */
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const OUT = "dist/atomy";

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

await cp("packages/backend/dist", join(OUT, "server"), { recursive: true });
// @atomy/core ships inside the install as a local package, declared as a file:
// dependency so it survives `npm install` in the install directory.
await cp("packages/core/dist", join(OUT, "core", "dist"), { recursive: true });
await writeFile(
  join(OUT, "core", "package.json"),
  `${JSON.stringify(
    {
      name: "@atomy/core",
      version: "0.1.0",
      type: "module",
      main: "./dist/index.js",
      types: "./dist/index.d.ts",
      exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
    },
    null,
    2,
  )}\n`,
);

await cp("packages/gui/dist", join(OUT, "gui"), { recursive: true });

// The server imports "@atomy/core"; inside the install that resolves to ./core.
const manifest = JSON.parse(await readFile("package.json", "utf8"));
// Derive the install's dependencies from the backend's own manifest, so adding a
// backend dependency can never leave the packaged editor unable to start.
const backend = JSON.parse(await readFile("packages/backend/package.json", "utf8"));
const dependencies = {
  ...backend.dependencies,
  // Shipped alongside the server rather than fetched.
  "@atomy/core": "file:./core",
};
await writeFile(
  join(OUT, "package.json"),
  `${JSON.stringify(
    {
      name: "atomy",
      version: manifest.version,
      private: true,
      type: "module",
      bin: { atomy: "./server/cli.js" },
      dependencies,
    },
    null,
    2,
  )}\n`,
);

await writeFile(
  join(OUT, "README.md"),
  [
    "# Atomy (early build)",
    "",
    "Start it from any directory:",
    "",
    "    npm install --omit=dev        # once, in this folder",
    "    node <path-to-this-folder>/server/cli.js --url http://127.0.0.1:8751/login",
    "",
    "The editor prints its own URL, including the session token for this run.",
    "Nothing here depends on a checkout of the application under test.",
    "",
  ].join("\n"),
);

console.log(`Packaged the editor into ${OUT}`);
