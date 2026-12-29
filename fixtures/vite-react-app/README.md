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

Use `qa@example.test` / `practice-password` with the fourteen synthetic customer records. A second account, `reviewer@example.test` / `reviewer-practice-password`, is available for practising with a teammate's copy.

Both accounts are synthetic and local to this app. Nothing here authenticates against
anything real, and no password belongs to a person.

## M3 story states

The M3 scenarios need the app in a particular state before recording starts. Each one is
set on <http://127.0.0.1:5174/fixtures> and cleared by **Reset practice data**, which also
removes any customer created through registration.

| State | How to set it | What it gives M3 |
| --- | --- | --- |
| Already signed in, redirected | Tick **Send signed-in visitors off the sign-in page**, then sign in | `/login` sends a signed-in visitor to `/dashboard`, so inserting *Login* fails at **Fill Email** (MVP-26) |
| Profile | Account menu → **Profile** | The second step of the *View profile* case |
| Registration | Open `/register` | Contact details and billing address, in the two halves the reusable *Fill customer details* block fills |

The redirect can also be asked for in the address, so a replay reaches the state without a
browser context that already holds it: `/login?redirectSignedIn=yes`.

### The two-step case

*View profile* is recorded in one sitting: insert *Login* as the first step, then open the
profile as the second. Sign out before re-recording it — the redirect state is what makes
the first insertion fail, and a signed-out browser makes it succeed.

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
