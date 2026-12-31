# Vite React practice app

Start the synthetic customer administration app with `npm run fixtures:vite` and open `http://127.0.0.1:5174/login`. Stop it with Ctrl+C. The app runs independently of Atomy. `node scripts/check-independent-start.mjs` verifies standalone startup.

To practise with two environments, start a second copy with `npm run fixtures:vite:sit`. Each address keeps its own data and variations.

## Starting account

| Field | Value |
|---|---|
| Email | `qa@example.test` |
| Password | `practice-password` |

A second synthetic account for sharing with a teammate is `reviewer@example.test` with password `reviewer-practice-password`. Other pairs are rejected: a blank field reports *Email and password are required.* and
a wrong password reports *Those credentials were not accepted.*

The app seeds fourteen invented customers, `CUS-0001` to `CUS-0014`,
across Active, Suspended and Trial, five to a page. None of the names, addresses or
notes belong to anyone.

## What is on each page

- **`/login`** — Email and password, a hidden `form_token`, and a concealed *Account
  recovery* fieldset that *Show recovery options* reveals. The fieldset holds a hidden
  token and a read-only reference, so a revealed control can be shown to become
  eligible only once it is visible.
- **`/dashboard`** — Fixed practice banner, sticky navigation, account menu, and an
  activity panel that arrives after a delay. The feed scrolls inside a panel that itself
  scrolls inside the page.
- **`/customers`** — Search, status filter, a table and pagination.
- **`/customers/:id`** — Text, email, select, radio, checkbox and two textareas that
  share the label *Notes* in different fieldsets. *Account settings* appear only while
  *Send product updates* is on. *Customer ID* is read-only and *Created* is disabled.
  *Cancel* with unsaved edits asks before discarding.
- **`/fixtures`** — The variations below, and **Reset practice data**.

## Variations

Open `/fixtures` on the application you are practising against and change what you need.
Use the practice app directly to set or clear its variations.

| Control | Effect | Practise |
|---|---|---|
| Delayed content (ms) | How long the activity panel takes to arrive. Default 600. | Waiting for content instead of racing it. |
| Extra spacing above the heading (px) | Pushes the page title down. | A screenshot that still finds its element after the layout moves. |
| Rename the save button | *Save changes* becomes *Save customer*. | A step that breaks when wording changes. |
| Remove the account menu | The account menu disappears. | A missing control, and the failure it produces. |
| Make saving fail | Saving reports *Saving failed. Try again.* and changes nothing. | Telling a real failure from a flaky one. |
| Cover the dashboard heading | A notice sits exactly on top of the page title. | A screenshot that fails because its element is covered. |

## Reset boundary

**Reset practice data** restores the seeded customers, signs you out and clears every
variation at once. It does not touch anything belonging to Atomy — no cases, revisions,
reports or baselines.

Use the reset button to clear the browser’s local practice data.

## A short exercise

Fifteen minutes, on one application.

1. Start the application and sign in with the practice account.
2. On the dashboard, wait for *Recent activity*, then scroll the feed and the panel
   inside it. Notice they move independently.
3. Open **Customers**. Press **Next** and find *Greta Mbeki* on page 2. Search for
   `Mbeki` and confirm one match.
4. Open the record. Clear *Full name* and save — it is rejected. Put the name back,
   type `greta.mbeki@` into the email and save — that is rejected too.
5. Change the email anyway, then press **Cancel**. Choose **Keep editing**, confirm your
   edit survived, then **Cancel** again and **Discard**. The list still shows the
   original address: nothing was saved.
6. Reopen the record. Change the plan, switch billing to *Annual*, turn
   *Send product updates* off and on, and watch *Account settings* disappear and return.
   Save, leave the record and reopen it: everything you changed is still there.
7. Go to `/fixtures`, set **Delayed content** to 3000 and turn on **Rename the save
   button**. Repeat steps 2 and 6 and notice what breaks.
8. Press **Reset practice data** and confirm you are signed out, the record is back to
   *Greta Mbeki*, and the save button is called *Save changes* again.

Steps 1–6 are the journey `tests/e2e/customer-journey.spec.ts` runs against the
Vite fixture, so if something behaves differently from this guide, that suite should be
failing.
