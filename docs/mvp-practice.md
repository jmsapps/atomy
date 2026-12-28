# MVP practice and acceptance walkthrough

Everything here uses synthetic data. Run the commands from the kit folder after the
install steps in its `README.md`.

## Start

In one terminal, start the practice application on port 5174:

```sh
cd practice/vite-react-app
npm install
npm run dev -- --port 5174 --strictPort --host 127.0.0.1
```

In another, start Atomy with a library you can throw away:

```sh
node server/cli.js --workspace ./practice.sqlite --reports ./reports
```

The accounts are `qa@example.test` / `practice-password` and
`reviewer@example.test` / `reviewer-practice-password`.

## Reset

1. Stop Atomy with Ctrl+C.
2. Delete the libraries you made (`*.sqlite`, with their `-wal`, `-shm`, `.files`
   and `.before-upgrade` companions), and the `reports` and `artifacts` folders.
3. In the practice application, open `/fixtures` and press **Reset practice data**.

[Saved values](saved-values.md) stay in Atomy's vault on this machine until you remove
them.

## Starting states by milestone

Reset first, then create the state shown.

| Milestone | Command | Then |
| --- | --- | --- |
| M1 Record a first check | `node server/cli.js --workspace ./m1.sqlite` | Create a project and set its URL to `/login`. |
| M2 Projects and destinations | `node server/cli.js --workspace ./m2.sqlite` | Start with no projects. |
| M3 Record and reuse sign-in | `node server/cli.js --workspace ./m3.sqlite` | Follow steps 1–3 below. Tick **Send signed-in visitors off the sign-in page** on `/fixtures` for step 3. |
| M4 Edit a case in context | `node practice/m7/seed-practice-library.mjs ./m4.sqlite` | Open `ACC-001`, `ACC-002` and `CUS-001`. |
| M5 Run collections | `node practice/m7/seed-practice-library.mjs ./m5.sqlite` | Select all three cases and choose **Run selected**. The first row of `CUS-001` fails on purpose. |
| M6 Exchange team edits | `node practice/m7/seed-practice-library.mjs ./alice.sqlite` | Export from Alice, import into `--workspace ./bob.sqlite`. |
| M7 Reports and upgrade | `node practice/m7/make-poc-store.mjs ./poc-copy.sqlite` | Follow the M7 section below. |

Open a seeded library with `node server/cli.js --workspace ./m4.sqlite`.

## Acceptance journey

1. As Alice, create **Customer Portal**, press **Open browser** and go to the login
   page. Record a **Case**: create and fill saved values for Email and Password, press
   Sign in, check that the heading equals Dashboard with **Take a screenshot** ticked.
2. Press **Save Step**, review the wording and tick **Save as Block** named *Login*.
   Open account settings, check the exact set of account types with a screenshot and
   save step 2. Stop, review the two instructions, name the case *Check account types*,
   create the group *Accounts* and save.
3. Record *View profile*. Inserting *Login* fails while signed in. Pause, sign out,
   resume and insert it again. Record a two-step *Fill customer details* block on the
   registration form.
4. In **Cases**, record a badge check before account settings. Add a link check in the
   editor and move it above the badge check. In a registration case, expand *Fill
   customer details* and detach it to change one address.
5. Restart Atomy. Run one case, a group, all cases and a selection across groups. Save
   the selection as *Release smoke tests*. When Sign in changes to Continue, edit
   *Login* from a failure, review the affected cases, publish and rerun the suite. A
   pinned case and the earlier run keep the old behaviour.
6. Export *Accounts*. As Bob, import the workbook, bind your own saved values on the
   first run and add a check to *Check account types*. As Alice, add a check with a
   screenshot to the same case.
7. As Alice, review **Both edited**, keep both additions, order them and confirm.
   Replay it and return it to Bob, who sees one update and the shared history.

## M7: upgrade a POC store and read its report offline

1. `node practice/m7/make-poc-store.mjs ./poc-copy.sqlite http://127.0.0.1:5174`
   writes a store in the POC format with two projects.
2. `node server/cli.js --workspace ./poc-copy.sqlite --reports ./reports`. The original
   is kept as `poc-copy.sqlite.before-upgrade`.
3. Open the project. `LOGIN-001` and `0007` are marked **Needs destination**. Open each,
   set its first step to `http://127.0.0.1:5174/login` and save.
4. Select both cases, choose **Run selected** and save the value it asks for. The result is mixed:
   `LOGIN-001` passes and `0007`, which has no check, is Incomplete.
   Point at **Incomplete** to see why.
5. On the results page, choose **Export these results**, then **Open folder**.
6. Stop Atomy and the practice application, move the report folder, and open
   `Test-Results.xlsx` and each `Results.md`.

## Evidence index

From a source checkout, `node scripts/collect-mvp-evidence.mjs` runs the unit and
browser suites and writes `artifacts/mvp-evidence/mvp-evidence.md`. Usability
observations and your approval are yours to record; the collector never fills them in.
