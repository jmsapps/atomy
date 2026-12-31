/**
 * Build a self-contained install of the editor under dist/atomy.
 *
 * Everything the editor serves is copied in, so it can be started from any
 * directory with no checkout of the practice application present (GUI-01).
 */
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import { basename, join } from "node:path";

const OUT = "dist/atomy";

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

function compiledFrom(sources) {
  return (path) => {
    if (statSync(path).isDirectory()) return true;
    const name = basename(path).replace(/(\.d\.ts|\.js)(\.map)?$/, "");
    return !name.endsWith(".test") && existsSync(join(sources, `${name}.ts`));
  };
}

await cp("packages/backend/dist", join(OUT, "server"), { recursive: true, filter: compiledFrom("packages/backend/src") });
// @atomy/core ships inside the install as a local package, declared as a file:
// dependency so it survives `npm install` in the install directory.
await cp("packages/core/dist", join(OUT, "core", "dist"), { recursive: true, filter: compiledFrom("packages/core/src") });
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

await cp("docs", join(OUT, "docs"), { recursive: true });
// main.tsx reaches up to ../../shared, so the kit keeps that relative layout.
await cp("fixtures/shared", join(OUT, "practice", "shared"), { recursive: true });
await cp("fixtures/vite-react-app", join(OUT, "practice", "vite-react-app"), {
  recursive: true,
  filter: (path) =>
    !path.includes("node_modules") && basename(path) !== "dist" && !path.endsWith(".test.ts"),
});

await cp("fixtures/m7/seed-practice-library.mjs", join(OUT, "practice", "m7", "seed-practice-library.mjs"));

// Its tsconfig extends one that only exists in the checkout, so the kit carries a
// self-contained copy with the same compiler settings.
const base = JSON.parse(await readFile("tsconfig.base.json", "utf8"));
const practiceTsconfig = JSON.parse(
  await readFile("fixtures/vite-react-app/tsconfig.json", "utf8"),
);
delete practiceTsconfig.extends;
await writeFile(
  join(OUT, "practice", "vite-react-app", "tsconfig.json"),
  `${JSON.stringify(
    {
      ...practiceTsconfig,
      compilerOptions: { ...base.compilerOptions, ...practiceTsconfig.compilerOptions },
    },
    null,
    2,
  )}\n`,
);

// The practice app is a workspace member here and inherits its build tooling from
// the root manifest. Inside the kit it is on its own, so it declares that tooling.
const practiceManifest = JSON.parse(
  await readFile("fixtures/vite-react-app/package.json", "utf8"),
);
const root = JSON.parse(await readFile("package.json", "utf8")).devDependencies;
await writeFile(
  join(OUT, "practice", "vite-react-app", "package.json"),
  `${JSON.stringify(
    {
      name: practiceManifest.name,
      version: practiceManifest.version,
      private: true,
      type: "module",
      scripts: { dev: "vite", build: "vite build", preview: "vite preview" },
      dependencies: practiceManifest.dependencies,
      devDependencies: {
        vite: root.vite,
        "@vitejs/plugin-react": root["@vitejs/plugin-react"],
      },
    },
    null,
    2,
  )}\n`,
);

await writeFile(
  join(OUT, "README.md"),
  [
    "# Atomy practice kit",
    "",
    "Everything the editor serves is in this folder. Nothing here depends on a",
    "checkout of the application under test.",
    "",
    "## What you need",
    "",
    "- Node.js 22 or newer (`node --version`).",
    "- A Chromium browser for Playwright. If one is not already installed:",
    "",
    "      npx playwright install chromium",
    "",
    "  Playwright opens the application under test in its own window. The editor",
    "  itself runs in whatever browser you point at the address it prints.",
    "",
    "## Install",
    "",
    "    npm install --omit=dev        # once, in this folder",
    "",
    "## Launch",
    "",
    "    node ./server/cli.js",
    "",
    "No address or file is needed. Atomy asks where the project runs the first time you open",
    "the browser or run a case.",
    "",
    "The editor prints its own address, including the session token for this run.",
    "It serves on loopback only and mints a new token every time it starts.",
    "",
    "Options:",
    "",
    "    --workspace <file>   open this library (default ~/.atomy/workspace.sqlite)",
    "    --port <number>      serve on this port instead of a free one",
    "    --headless           open the target without a visible window",
    "",
    "A run writes its evidence to `./artifacts`, relative to the directory you",
    "launched from. Nothing else is written there.",
    "",
    "## The practice application",
    "",
    "A copy of the Vite React practice app ships in `practice/vite-react-app`.",
    "Start it in its own terminal:",
    "",
    "    cd practice/vite-react-app",
    "    npm install",
    "    npm run dev -- --port 5174 --strictPort --host 127.0.0.1",
    "",
    "Sign in with the documented practice account. It holds synthetic data only.",
    "",
    "To practise with two environments, start the same app a second time with",
    "`--port 5175` and add it to your project as SIT.",
    "",
    "## Reset",
    "",
    "- **The practice application** keeps its state in the browser profile that",
    "  opened it. Open `/fixtures` in that window and choose *Reset practice data*.",
    "- **Your library** is `~/.atomy/workspace.sqlite`. To practise in a separate,",
    "  empty one, launch with `--workspace ./practice-library.sqlite`.",
    "- **Evidence** is the `artifacts` folder next to where you launched.",
    "",
    "## Stop",
    "",
    "Ctrl-C in the terminal running the editor. It closes the target window, stops",
    "serving and releases its port. The session token does not survive a restart.",
    "",
    "## Guides",
    "",
    "- `docs/mvp-practice.md` — the acceptance walkthrough, practice data and resets",
    "- `docs/practice-apps.md` — the practice application and what it is for",
    "- `docs/quickstart-login-001.md` — the first case, start to finish",
    "- `docs/walkthrough-customer-evidence.md` — recording, screenshots and evidence",
    "- `docs/practice-results-guide.md` — reading a result and taking it offline",
    "- `docs/case-exchange.md` — sharing a project with a teammate and getting it back",
    "",
    "After installing, authoring, reviewing and exchanging all work offline.",
    "",
  ].join("\n"),
);

console.log(`Packaged the editor into ${OUT}`);
