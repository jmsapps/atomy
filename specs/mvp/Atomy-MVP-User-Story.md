# Atomy user story — From a new project to a shared test

**Review draft · 29 December 2026** · [Current MVP spec](Atomy-MVP-Spec-v0.1.md) · Original story in local notes at `notes/feedback/user-story.md`

As a QA analyst, I want to record reusable tests in the browser, edit them and run them in each of my environments from my project, and share them with teammates who use their own accounts.

## 1. I open a browser and explore

Atomy opens on **Projects**. On my first visit **New project** is centered in the empty workspace. Later I see one row per project and can open one by name. I can change the browser, viewport and replay mode for all my projects in **Settings → Browser**.

I click **New project**, type *Customer Portal* and press Enter. The project opens on **Cases**. **Back to projects** is at the top left. I click **Open browser** straight away.

My project has no environment yet, so Atomy asks for a name and a base URL. I type *LOCAL* and the address of my local build, and the browser opens there. Next time it opens straight away. I can still go to another page on that site before recording. Some tests start at login, some start on a public page, and some blocks start halfway through a workflow.

I can edit cases without an environment. I only need one to open the browser or run a test. The name and base URL sit at the top of the project beside **Open browser**.

```text
Customer Portal                                         [Project ▾]
Environment [LOCAL ▾]  http://127.0.0.1:5174        [Open browser]
```

I browse to the login page. My first case will check which account types a user can choose. I can start recording straight away.

```text
[Case ▾]   [Record]
```

I choose **Case** and click **Record**. The selector stays visible but is disabled until I save or discard the recording. I can't switch environment until then either. **Record** becomes **Stop**, and two more controls appear.

```text
[Case]   [Stop]   [Take Screenshot]   [Save Step]
```

Atomy captures actions and checks in order. A check can take a screenshot. I decide which ones belong together as a numbered test step. **Save Step** becomes available once I have something to include.

I use the separate chevron at the edge of the strip or the keyboard to open one Atomy side panel to see the timeline, **Insert**, **Pause** and **Cancel recording**. I can collapse the panel without losing my place. After a successful action it gets out of my way. While paused, **Take Screenshot** and **Save Step** disappear and I can resume or stop.

## 2. I save credentials as I encounter them

I Ctrl+click **Email**. Atomy recognizes a likely username field and offers **Use saved value** or **Create saved value**. This is my first time here, so I choose Create.

```text
Save a value in Customer Portal

Site          https://portal.example.test
Field         Email
Use as        [Username ▾]
Local name    [Admin email              ]
Value         [                         ]

[Cancel]                    [Save and fill]
```

I enter my test account email in Atomy’s protected side panel without leaving the browser. If secure storage needs setup, Atomy walks me through it here. I confirm the site and field and click **Save and fill**. The email appears on the page. If I expand the timeline, I see one entry for the fill, *Fill Email using Admin email*.

I repeat this for **Password**, name it *Admin password* and enter the masked value. Atomy fills it. I click **Sign in** myself.

I can save each value independently. I can also mark another field as sensitive, such as a customer PIN. For ordinary test data, I type into the application as usual. It becomes test data, shown under its action, and I can remove it there. If I type a password into the page, Atomy offers to save my sign-in to the vault right away. **Save Step** asks me nothing about values. I see which data travels with the test and which comes from my vault.

When I run the test tomorrow, Atomy uses the values I connected for this environment without asking for a master password on every run. When I want to reveal or edit a stored value, Atomy asks me to authenticate. I can rename *Admin email* locally and every step that uses it still works.

## 3. I save the first step and make it a reusable block

I hold Ctrl and move the pointer over **Dashboard**. Atomy outlines the element under the pointer and shows its type and name. I can tell when I've reached the heading instead of the surrounding panel.

I Ctrl+click the heading. I choose **Text → Equals**, review the suggested text *Dashboard*, tick **Take a screenshot** and click **Add check**. The thumbnail shows the dashboard with Atomy's controls and highlight hidden. Every run will do this check, scroll the heading into view and take its own picture.

If I only want a picture, I click **Take Screenshot** on the strip and click what the picture must show. Atomy adds a check that it is visible, with the box already ticked.

I click **Save Step**. Capture pauses while I review this step in the browser panel. I see suggested instructions for each action and for the step as a whole. I can accept them together or change any line here. I change “Select Sign in” to “Sign in to the portal”. I can inspect the check and screenshot without switching windows.

```text
Save Step 1
4 actions · 1 check · 1 screenshot
Action instructions
1 [Open the login page.                     ]
2 [Fill the Email field.                    ]
3 [Fill the Password field.                 ]
4 [Sign in to the portal.                   ]

Instruction       [Sign in with an administrator account.  ]
Expected result   [The heading reads “Dashboard”.          ]
Screenshot caption [Dashboard after sign-in                ]

☑ Save as Block
Block name        [Login                                   ]

[Cancel]                                       [Save Step]
```

Atomy suggests wording I can edit for the person who will read the test. The executable check still compares the heading text with *Dashboard*. If I want to change what Atomy tests, I edit the check itself.

I check **Save as Block** because I'll reuse this step. That reveals the block name. I enter *Login* and click **Save Step**. The block holds only what I did, and my case keeps the page it opens first. Atomy saves that page as a path such as */login*, so the same case opens on whichever environment I select. If the name is taken, I can fix it here. If I cancel the dialog, all five operations stay in the current step and I can keep recording.

The dialog closes and I'm still signed in on the dashboard. The minimal strip returns. I can click Account settings immediately without pressing Resume. The timeline shows **Step 1 · Sign in with an administrator account · Pending**, linked to the pending *Login* block. Saving the step never runs the login again.

## 4. I finish the case in the same recording

I open the account settings page and Ctrl+hover over **Account type** until Atomy identifies the dropdown. I Ctrl+click it and choose **Check available options**.

```text
Account type · Dropdown

Comparison    [Contains exactly ▾]
              ☑ Administrator
              ☑ Standard user
              ☐ Require matching order
              ☑ Take a screenshot

[Cancel]                    [Add check]
```

I want exactly those two labels, in either order. If a third option appears or one goes missing, I want the result to tell me which label changed. Checking the options leaves the current selection alone.

I tick **Take a screenshot**, click **Add check** and then **Save Step**. This time the dialog contains only what I recorded since Step 1. I enter *Open account settings and check the available account types*. I leave **Save as Block** unchecked and save the step.

I click **Stop**. Still in the browser, the panel asks for the case details before anything is published. The review shows how the steps will read in the workbook.

| Step | Instruction | Expected result | Evidence |
|---|---|---|---|
| 1 | Sign in with an administrator account. | The heading reads “Dashboard”. | Dashboard after sign-in |
| 2 | Open account settings and check the available account types. | The only options are Administrator and Standard user. | Account type options |

I can expand either step to inspect its actions and checks. If the login check fails later, Atomy can show me the exact failed check within Step 1.

I name the case *Check account types*. Atomy suggests a case ID I can edit. In **Group**, I choose **New group** and type *Accounts*. I can also leave it in *Ungrouped*.

If anything needs a decision, the panel takes me to that field and offers a fix before it says Ready. The review says **Ready to save 1 case and 1 new block**. Until I confirm, I can edit the pending steps, resume recording or discard the whole draft. I click **Save** once. The case appears in Cases and *Login* appears in Blocks, ready to reuse across the project. Step 1 references Login, so replay executes the sequence once. If saving fails, I can correct the problem and retry with the draft intact.

Back in **Cases**, I see my saved row and click **Run** immediately. There is no second save, credentials review or check setup. The replay has its own browser session. My recording page is still signed in.

## 5. I reuse Login in a second case and recover when it fails

Back in the recording browser, I keep **Case** selected, click **Record**, open the panel and choose **Insert**. I search for *Login* in the side panel and press Enter. Atomy runs the block and adds it to my recording only if it succeeds.

I'm already signed in. This site redirects signed-in users from the login page to the dashboard, so Atomy can't find Email. The recorder pauses and shows me what happened.

```text
Login stopped at action 2 · Fill Email
Couldn’t find Email. The browser is on /dashboard.
```

My recording is unchanged. Even the actions that ran before the block failed stay out of the timeline. The browser stays on the dashboard. While capture is paused, I can fix the page myself without recording those clicks.

I sign out, then click **Resume** when I'm ready. I can continue recording any actions I want. In this case, I choose **Insert** and select *Login* again.

This time Login succeeds. I'm back on the dashboard and the timeline contains one reference to *Login*. I click **Save Step** to use it as the first step of my second case. The dialog offers the wording I saved with the block. I accept it and continue.

I check that I can open my profile, save that step and stop recording. I save the case as *View profile* in *Accounts*.

## 6. I record a standalone block

My next few cases all need the same complicated form filled in. This time I only want to build a reusable block. I get to the form, choose **Block** on the idle strip and click **Record**. I use **Save Step** after entering the contact details and again after entering the billing details. In Block mode the dialog asks for the step wording only. Both pending steps belong to the block I'm recording.

I click **Stop**, name the block *Fill customer details* and save. Atomy creates one block containing two steps.

When I insert this block, it fills the form my case has already opened. I can reuse it for different customers without sending everyone to the customer I happened to have open during recording. Each case decides how to reach that form and what to do after it's filled.

## 7. I find and edit a saved case in the project manager

Back in Atomy, I open **Cases**. By now I've also recorded a customer search test. I can see my cases by category, which Atomy calls a **Group**.

```text
← Back to projects
Customer Portal                                 [Project ▾]
Environment [LOCAL ▾]  http://127.0.0.1:5174 [Open browser]
[Cases]  |  [Blocks]  |  [Suites]

[Search cases…        ]   [New group] [Run all]

▾ Accounts · 2                                [Run group]
  ☐ Check account types                       [Run] [⌄]
  ☐ View profile                              [Run] [⌄]
▾ Customers · 1                               [Run group]
  ☐ Find a customer                           [Run] [⌄]
```

If *Login* needs my email and password in this environment, the row says **Needs 2 values**. I can still see the last run’s result. I click the count or expand the row to see which fields are missing, the site and where they’re used. I can choose a compatible saved value or create one here, or do the same in the editor without losing my place. Once I confirm the site, every case using those values there updates immediately. Nothing runs just because I fixed a value. If my vault is locked, Atomy offers to unlock it.

I can run a case right from its row. I expand the row to edit, rename, move or inspect its revisions or run history. The same accordion shows **Last run** below those controls. I see every step, its result, what I expected, what happened and any screenshots. If a step failed, the explanation sits beside that step. I can still hover over the result pill for a quick explanation. Only opening a screenshot brings up a modal. Closing it leaves me in the expanded row.

If I edit a case after running it, I can see that the case is now v4 and the last result belongs to v3. Only the checkbox adds it to my selection. I use **Open browser** for new recordings. The manager lets me edit saved cases offline. In **Blocks**, I can open *Login* in the same step editor and see which cases use it. **Suites** holds the custom sets of cases I want to run together.

I click **Edit** in the expanded row for *Check account types*. I see the steps on the left and **Properties** for the selected item on the right.

```text
Check account types · Accounts                  [Undo] [Redo] [Save]

Steps                                      Properties
▸ 1  Login  [Block · 1 step]               Instruction
▾ 2  Check account types                   [Open account settings and…]
     Click Account settings                Expected result
     Check available options               [The only options are…     ]
                                           Screenshot caption
                                           [Account type options      ]

[Insert ▾] [Move up] [Move down] [Step actions ▾]
```

I can tell at a glance that Step 1 uses the shared *Login* block. I expand it to read *Sign in with an administrator account* and inspect the actions and the check. I can collapse it again to see the rest of the case.

Step 2 belongs to this case. I select it and clarify the instruction. I select **Check available options** inside the step to inspect the dropdown and the two labels Atomy actually checks. I can change either the wording or the check here and save without opening the test site. If changing a check makes my custom instruction stale, I see the new suggestion beside it. I can keep mine, edit and confirm it or reset to the suggestion. The warning clears immediately and stays cleared when I reopen the case.

I decide whether to reuse anything. Selecting a step opens its properties. I only see block extraction choices when I ask to **Extract block**. A standalone step needs no explanation or warning.

## 8. I insert a step by recording in the browser

I want to verify the administrator badge on the dashboard before opening account settings. I select Step 2 and open **Insert**.

```text
Insert                Before Step 2      After Step 2
In browser            [Record before]    [Record after]
In editor             [Add before]       [Add after]
```

I choose **Record before**. I could reach the same spot by selecting Step 1 and choosing **Record after**.

Atomy shows me the preceding steps and asks me to confirm any submissions I would repeat. It opens the browser with capture off. If *Login* needs values, the side panel asks for them together before replay starts. I can unlock my vault, choose existing values or save new ones and confirm the site here. I don’t have to supply values for Step 2 to get to the dashboard. If another value becomes unavailable during replay, I can resolve it at that point without repeating earlier actions. If I cancel setup, recording stays off. My draft, selection and any values I explicitly saved are still there.

Here, only Step 1 runs. Once *Login* succeeds, recording starts on the dashboard, right before the click that opens account settings.

I Ctrl+click the badge, check that its text equals *Administrator* and tick **Take a screenshot**. I click **Save Step**, enter *Verify the administrator badge* and leave **Save as Block** unchecked. If I check it, I can name a reusable block here just as I did for *Login*.

I click **Stop** and return to the editor. Atomy selects one new, standalone step containing the badge check with its screenshot. *Login* still appears once and the original settings step is now Step 3. The insertion stays pending until I click **Save**. If I chose to create a block, that same save publishes it and links the new step to it.

The replay does each check but saves no pictures. If setup fails, Atomy names the step that stopped and what went wrong and leaves my draft intact. I can correct the page myself with capture paused and resume when ready. If I cancel the insertion, I return to my draft without adding a step or block.

## 9. I insert and reorder steps entirely in the editor

I also want to check that the *Account settings* link is visible on the dashboard. I select Step 3, open **Insert** and choose **Add before** in the editor.

I choose **Add check**, set the target role to *Link*, the name to *Account settings* and the check to *Visible*. I can also use **Add action** or **Insert block**, and any check can take a screenshot, to build a step here. I enter the instruction and expected result, then click **Save Step**. The same **Save as Block** option is available. Nothing runs while I edit.

I want to check the link before the badge, so I select the new step and click **Move up** once. I can also use **Move down** or Alt+↑ and Alt+↓. Each move carries the whole step, including its checks and any block reference. Atomy renumbers the list immediately.

| Step | What will run |
|---|---|
| 1 | Sign in using *Login*. |
| 2 | Check that the Account settings link is visible. |
| 3 | Verify the administrator badge, with a screenshot. |
| 4 | Open account settings, check the available account types, with a screenshot. |

If I move a step too far, I can **Undo** or **Redo** the change. I click **Save**, then **Run** beside the case to check the new order.

### I edit a block from inside a case

Later, I open *Register a customer* and expand *Fill customer details*, the two-step block I recorded earlier.

```text
  1   Open customer registration
▾ 2   Fill customer details    [Block · 2 steps]
  │   2.1  Enter contact details
  └   2.2  Enter billing address
  3   Submit registration
  4   Verify confirmation
```

I can move, duplicate or delete the entire block by selecting its heading. These actions change only this case. A duplicate stays linked to the same block. Deleting the row leaves the block available in **Blocks**.

I select **2.2 Enter billing address**. I can inspect its properties, but before I change anything inside the block I need to choose who the edit is for.

```text
Enter billing address

Part of Fill customer details · Used by 14 cases
This case follows the latest version

[Edit shared block]    [Detach from block]
```

If the billing form changes for everyone, I choose **Edit shared block**. I stay in the case editor, where the heading now reads **Editing shared block · Fill customer details**. I can edit the billing step or record over it. Before I save the block, Atomy shows which cases will receive the update and which are pinned to an earlier version. Saving the case alone never publishes a shared edit.

This time I want to use a different billing address for just this registration. I choose **Detach from block**. Atomy replaces this use of *Fill customer details* with two independent steps in my draft. I now see **2 Enter contact details**, **3 Enter billing address** and **4 Submit registration**. I change the address in Step 3 and save the case.

Both detached steps now belong to this case and receive no future block updates. The shared block and every other use of it stay unchanged, even if I use the same block again later in this case.

## 10. I run cases and save a custom suite

In **Cases**, I click **Run group** beside *Accounts* to run both account tests. For a full project run, I click **Run all**. Atomy shows me the scope and case count before the run starts.

For a quick release check I tick *Check account types* and *Find a customer*. I can search across groups without losing my selection.

```text
2 selected   [Review selection]   [Run selected]   [Save as suite]   [Clear]
```

I click **Run selected**. Only those two cases run. I can open either result to see which step failed and inspect its screenshots. I can find the run again in the project's run history. On the run detail page, **Export this run** downloads one Excel file with the steps, results and screenshots. On the results page for both cases, **Export results** puts them in one Excel file with a tab for each group. I can open either file offline. I can see the same information in Atomy without downloading anything.

With the same two cases checked, I click **Save as suite**, name it *Release smoke tests*, review the members and click **Save**. Both cases stay in their original groups. Next time I open **Suites**.

```text
[Cases]  |  [Blocks]  |  [Suites]

Release smoke tests · 2 cases                 [Edit] [Run]
```

I can run the suite again or edit its membership. If I add another case to *Accounts*, **Run group** includes it automatically. *Release smoke tests* still runs just the two cases I picked.

### I run the same tests in another environment

The build is now on SIT. I open the **Environment** dropdown, choose **Manage environments** and add *SIT* with its base URL. I select it. My cases, blocks, suites and unsaved edits are all still there. Every case says **Never run**, because nothing has run on SIT yet.

I click **Run** on *Release smoke tests*. Atomy shows that it will run on SIT and lists the two *Login* values it needs. I use the same saved email and choose a different password. LOCAL keeps the values it had. The suite runs unchanged.

While it runs I switch back to LOCAL. The run still says SIT and stays there. LOCAL shows its own last results and history. If I open or download the SIT run later, it still names SIT and the address it used.

When *QA* becomes *APIC* with a new address, I change both in one save. The values I connected and the past results stay with it, and Atomy asks nothing else.

When I remove an environment, Atomy archives it. I can still read its history or restore it. If I tick **Permanently delete**, Atomy tells me I'll lose that environment's history, screenshots and connected values. My cases, saved values and other environments stay. If I removed the one I had selected, I pick the next one myself.

One case opens a partner site that is the same everywhere. I keep its full address. Atomy reminds me that it won't change with the environment and asks me to list that site before it runs.

## 11. I fix a shared block once

By the time the site changes **Sign in** to **Continue**, dozens of cases use *Login*. Several fail at the same step. I open the failed step in the case editor, choose **Edit shared block** and select **Record over** on the click. Atomy replays the preceding actions and hands me the login page with both fields filled. I click **Continue**, then **Save Step** to review the updated step in place. I keep its check and screenshot and click **Stop**.

Before I save, Atomy shows the impact.

```text
Save changes to Login?

34 cases follow the latest version and will use this change.
 3 cases are pinned to an earlier version.

[View affected cases]   [Cancel]   [Save]
```

**Follow latest** is the default. I save once and the 34 affected cases are marked for another run. I can deliberately pin a case to an earlier version when I need to. When I open yesterday's failed run, I can still see the exact Login steps it ran.

## 12. I share my tests and receive a teammate's changes

I choose **Export project bundle** in the Project menu and send *Customer Portal.atomy* to a teammate. It contains the saved cases, blocks, the data and reference images they need, and the names and addresses of my active environments. My personal suites, settings, runs, screenshots from those runs, unfinished work and saved values stay on my machine.

My teammate chooses **Import project bundle**. New cases start in the groups I used. If my teammate has already moved or reordered a case, it stays where they put it. We never have to agree on workspace settings. Email and Password travel as references. Our actual values and personal names stay private. New environments are added, and my teammate checks each address once before using it. If they already have a *SIT* with a different address, theirs stays and Atomy points out the difference. Their selected environment doesn't change.

If my teammate hasn’t already connected the values in Cases or the editor, clicking **Run** lists the missing values together, with the site, field labels and where they're used. My teammate can pick existing local values or create their own, confirm the destination and continue the run. A shared Login block used by ten cases needs only one set of bindings in each environment. Two values with the same display name never get linked by name alone.

We both change the sign-in button in *Login* and the same expectation in *Check account types*. I also add an unrelated check. When I import the returned bundle, Atomy keeps my independent addition and shows me the two decisions that remain.

I see *Login* first. **Current** is on the left and **Incoming** is on the right. The changed action is highlighted, and I can see how many cases follow the block. I pick the card with the right button. Even if 500 cases use *Login*, I make that choice once. Atomy checks what’s left and takes me straight to the competing expectation. I can go back and change my mind.

I review the summary and click **Confirm import**. Until then I can cancel without changing anything. When we exchange the same changes again, Atomy remembers our decisions.

## Decisions to review before updating the MVP spec

These are proposed defaults for details the walkthrough depends on.

| Decision | Proposed behavior |
|---|---|
| Unfinished step at Stop | If operations are still waiting for a step, offer **Save Step**, **Continue recording** or **Discard these operations**. Saving opens the same dialog and then returns to final review. Discarding just those operations keeps earlier pending steps. |
| Final save and discard | Publish the recording and any new blocks together in one operation. Discard removes the pending steps and pending blocks together. Values explicitly saved to the credential vault are managed separately. |
| Recovery after a crash | After each **Save Step**, keep a temporary draft on local disk with confirmed test data, credential references and pending block definitions. On restart offer **Recover draft** or **Discard**. Recovery returns to review. Operations since the last saved step may be lost. Clear the temporary draft after successful publication or discard. |
| Replay breakpoints | If I want execution to pause for inspection, I can mark **Pause before** on a recorded action in the panel timeline. This applies only to my interactive diagnostic replay. It adds no instruction to the workbook and never interrupts a suite run. |
| Environments | A project owns named environments. The selected one decides where the browser opens and where tests run. Each keeps its own results and connected values. Everything else is shared. |
| Starting page | Open browser starts on the selected environment's base URL. A new recording suggests the page where I pressed Record and saves it as a path. A block holds only the actions I recorded and runs on whatever page is open where I insert it. If I entered a URL during the step, that navigation is one of its actions. |
| Vault access | Use platform-protected storage for approved runs. Require separate authentication to reveal or edit a value. The exact prompt, such as an operating-system prompt or an Atomy master password, is still open. |
| Saved suites | A named selection follows the current saved versions of its cases. Each run freezes the exact case and block versions it uses. |
| Shared block updates | New references follow the latest published block by default. Show the impact before activating an incoming block update in another project. |

### Where this affects the current spec

| Story | MVP sections to revisit |
|---|---|
| 1–3 · Record a case and save Login as a block within it | §1.2 acceptance journey, §2 project navigation, §3 environments and destinations, §4 recorder and §5 credentials |
| 4–6 · Finish the case, reuse Login and record a standalone block | §4 step boundaries and recovery, §5 assertions, §7 workbook numbering, §8 persistence and §9 usability checks |
| 7–9 · Edit cases, insert and reorder steps, and edit or detach shared blocks | §2 project navigation and block references, §4 setup replay and step boundaries, §7 workbook numbering |
| 10–11 · Run cases, groups and custom suites and update shared blocks | §2 groups, suites and block references, §3 environments, §6 frozen runs, results by environment |
| 12 · Exchange files and bind local values | §3 environments, §5 credential references, §7 import review and portable definitions |

Follow the [screen designs](../../designs/README.md) alongside this walkthrough. Use the full walkthrough to review the acceptance scenarios in §9 and milestone demonstrations in §10.
