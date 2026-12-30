# Record and run LOGIN-001

Use the Vite React practice app to record a login, check the Dashboard heading,
save one numbered step and replay it. These instructions follow the current build.
Everything from Record to the final Save happens in the target browser. A small
strip stays on the page, and a side panel opens only when there is something to
decide. The one exception is typing a new saved value, which happens in the Atomy
window so that the secret never reaches the target browser's panel.

## Before you start

From the repository root, install dependencies if needed with `npm install`.
Use Node 22 or later. Build the current backend and GUI before launching.

```sh
npm run typecheck
npm run build:gui
```

Start the practice app in one terminal.

```sh
npm run fixtures:vite
```

Start Atomy in a second terminal. Your work is saved in `~/.atomy/workspace.sqlite`
and is there again after restarting.

```sh
npm start
```

Open the full link printed by Atomy. It signs this browser in until Atomy restarts. The practice
account is `qa@example.test` with password `practice-password`.

## 1. Open a project and the browser

Choose **New project**, enter `Login practice` and click **Create project**. Click
**Open browser**. Atomy asks where the project runs. Enter `LOCAL` as the name and
`http://127.0.0.1:5174` as the **Base URL**, then choose **Save and continue**.

A separate browser opens there and the practice app shows its login page. You can explore
before recording.
If already signed in, use **Account menu → Sign out** first. Leave case creation
until the final review.

## 2. Record and save the credentials

On the browser strip, choose **Case** and click **Record**.

```text
Case   [Stop]   [Take Screenshot]   [Save Step]   [‹]
```

The arrow opens the side panel, where you can see what has been recorded so far,
insert a block, pick an element by keyboard, pause or cancel.

1. Ctrl+click **Email** and choose **Create saved value** in the side panel.
2. Enter the value `qa@example.test`, name it `Practice email` and click
   **Save and fill**. The panel closes, the field is filled and a green message
   confirms that Email is in your vault.
3. Ctrl+click **Password** and choose **Create saved value**.
4. Enter `practice-password`, name it `Practice password` and click
   **Save and fill**.
5. Click **Sign in** yourself.

You can also type straight into the page. After you type a password, Atomy offers to
save it to your vault, along with the email typed beside it. Save Step doesn't ask
about values. It shows which ones are test data and which come from your vault.

Each saved value fills its field once. The login submission is a separate action.
If Atomy says your keychain is locked or can't be reached, follow its button first.
[Saved values](saved-values.md) explains where they are kept and how to manage them. On a repeat walkthrough, **Use saved value**
lets you select a compatible value already saved in this project.

## 3. Check the heading and take a screenshot

On the dashboard, hold Ctrl and hover over the **Dashboard** heading. Check that
Atomy identifies the heading, then Ctrl+click it. The side panel opens on
**Add a check**. Set **Property** to **Text**. The comparison **Equals** and the
text `Dashboard` are filled in for you. Tick **Take a screenshot**, click **Add check**
and the panel closes. A short confirmation shows the page without Atomy's controls or
highlighting. Every run does this check, scrolls the heading into view and takes its
own picture.

For keyboard picking, focus the element and press Alt+Shift+P. On macOS,
Ctrl+click is also handled through the modified context-menu gesture.

**Take Screenshot** on the strip is a shortcut for when you only want a picture. Click
it, then click what the picture must show. Atomy adds a check that it is visible, with
the box already ticked.

## 4. Save the step, then the case

Click **Save Step**. The side panel suggests wording for the step and for each
action. Keep it, or edit it to match.

| Field | Value |
|---|---|
| Instruction | Sign in with the practice account. |
| Expected result | The heading reads “Dashboard”. |
| Screenshot caption | Dashboard after sign-in |

Leave **Save as Block** unchecked for this walkthrough. Click **Save Step** to
confirm. The panel closes and recording carries on from the dashboard. There is
nothing to resume.

Click **Stop** without recording more actions.
If **Finish this step?** appears, inspect what remains. Use **Save Step** to
keep it, **Continue recording** to return, or **Discard these operations** to
remove just that unfinished part.

In **Review and save**, expect one instruction containing the opening navigation,
two credential fills, Sign in and the heading check with its screenshot. Enter case name
`Successful login`, case ID `LOGIN-001`, and optionally a new group `Login`. Click
**Save**. If that ID is taken, the panel says so and offers a free one.

Saving the step and publishing the case are separate actions. Review stays
available if publication fails. Credentials explicitly saved earlier stay in
Atomy's local vault independently of whether you save or discard the case.

## 5. Run the saved case

Choose **View in Cases** on the confirmation and switch to the Atomy window, where
the new case is highlighted. Click **Run** on its row. Atomy runs
its saved definition in a fresh browser context using the credential references.
Inspect the result and screenshot. The heading check should pass.

Every required action and check must succeed. At least one behavioral check or
approved visual comparison must pass for the case to pass. Actions
alone produce an incomplete result.

## 6. Make it fail, then fix it

Go back to **Cases**, open the row's details and choose **Edit**. Expand the saved
step and select the Dashboard check. In **Properties**, change **Expected value** to
`Dashboards` and choose **Save**. Go back and run it again.

The check should fail with expected `Dashboards` and observed `Dashboard`.
Atomy still keeps a picture of the screen as it was. Choose **Edit failing step** in the result
to go straight to the check. Change its expected value back to `Dashboard`, save, go
back to the result and choose **Run again**. It should pass.

Changing the instruction's human-readable expected result alone does not change
the executable check. Edit the check's **Expected value** for this exercise.

## 7. Inspect history and repeat

In **Cases**, open the row's details and choose **Run history**. Open the failed run
and the later passing run. Each retains the revision it actually executed. Earlier results remain
historical when you edit the case.

To repeat the recording, sign out in the target browser and start a new Case
recording. Reuse the saved values and choose an unused test case ID. To restart
Atomy, stop it with Ctrl+C, rerun the same start command and open the newly printed
editor URL. Reopen `Login practice` and the saved case to test persistence.

## 8. Run the same case somewhere else

Start a second copy of the practice app, which stands in for SIT.

```sh
npm run fixtures:vite:sit
```

Open the **Environment** list at the top of the project, choose **Manage environments** and add
`SIT` at `http://127.0.0.1:5175`. Go back and choose `SIT` in the list. `LOGIN-001` has no last
run there. Click **Run** and choose the two values you already saved. The same case runs on the
second address, because its steps say `/login` instead of a full address.

Switch back to `LOCAL` and its own last run and history return.
