# Vite React practice application

Client-rendered customer administration used as the §9.1 Vite React target. It runs on
its own and has no dependency on Atomy.

## Setup, start, stop and reset

```sh
npm install                                     # from the repository root
npm run dev --workspace @atomy/fixture-vite-react
```

- URL: <http://127.0.0.1:5174> (loopback only, `--strictPort`)
- Stop: Ctrl+C.
- Reset: open <http://127.0.0.1:5174/fixtures> and press **Reset practice data**. The app stores practice state in browser local storage.

## Test data

Use `qa@example.test` / `practice-password` with the fourteen synthetic customer records. A second account, `reviewer@example.test` / `reviewer-practice-password`, is available for case exchange.

## Document lifecycle

Sign-in, route changes and sign-out are client-side navigations: the document survives
and only the route and its DOM change. On the dashboard the activity card is keyed by
load state, so the **Refresh activity** control is genuinely replaced — the old node
detaches and an equivalent, usable node takes its place. That is what this target must
demonstrate for §9.1, and `tests/e2e/vite-practice.spec.ts` asserts both the surviving
document and the detached node.

## Tests

```sh
npx vitest run fixtures/vite-react-app          # pure data matrices
npx playwright test vite-practice                # browser journey
```
