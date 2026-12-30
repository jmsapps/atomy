# Atomy

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="designs/brand/atomy-mark-dark.svg">
  <img src="designs/brand/atomy-logo.svg" alt="Atomy" height="96">
</picture>

Record, edit and replay browser test cases.

## Quickstart

Requires Node 22 or later.

```sh
npm install
npx playwright install chromium
npm run build
npm start
```

Open the full link printed in the terminal.

`npm start` runs the compiled app, so run `npm run build` again after pulling or
changing code.

To record your first test, follow the [LOGIN-001 walkthrough](docs/quickstart-login-001.md).
