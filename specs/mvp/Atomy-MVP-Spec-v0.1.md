# Atomy — MVP product and technical specification

**Draft 0.1 · Revised 24 December 2026 · For product review**

## 1. Product outcome

The [MVP user story](Atomy-MVP-User-Story.md) describes the workflow this specification implements. A QA analyst can open a browser from an empty project, define test steps while recording, reuse part of the recording as a block, edit and run tests in the manager and exchange changes with a teammate. Atomy runs locally. No workbook, configured URL, saved credential or pre-existing case is required to begin.

### 1.1 Release priorities

| Where the analyst works | What they can do |
|---|---|
| Project manager | Edit cases and blocks, organize groups and suites, manage project saved values, reach application Settings, run tests, inspect history and exchange files. |
| Import review | See what changed, apply straightforward updates together and resolve independent edits in terms of steps, checks and test data. |
| Controlled browser | Explore, record, save steps, capture evidence and publish new recordings. Return to a prepared page for edits launched from the manager. |
| Offline documents | Read instructions and results, follow evidence links and transfer executable cases in a workbook or ZIP. |

The MVP revises the [POC specification](../poc/Playwright-QA-Builder-Spec-v0.3.md) based on hands-on feedback. This document governs MVP behavior where the two differ. In particular, it replaces the manager-only recording UI, session-only credentials, global target profile, prose workbook intake and separate screenshot steps with their framing (SHOT-01). Referenced POC contracts still apply for validation, revision integrity and reviewed exchange. §9 defines acceptance for the new build.

Follow the [screen designs](../../designs/README.md) for the surfaces shown. Their layout hierarchy, control grouping, disclosure, state transitions and recovery paths are required. Use this specification for behavior, safety, accessibility and states beyond the examples. The illustrated data and exact pixels are examples.

### 1.2 Acceptance journey

1. From **Projects**, Alice creates **Customer Portal**, clicks **Open browser** and navigates to the login page. She records a **Case**, creates and fills two saved values for Email and Password, clicks Sign in, checks that the heading equals Dashboard and ticks **Take a screenshot** on that check.
2. She clicks **Save Step**, edits a suggested action instruction, reviews the numbered instruction and checks **Save as Block** for *Login*. Recording resumes automatically. Still on the dashboard, she opens account settings, checks the exact set of account types with a screenshot and saves Step 2. She stops, reviews the two instructions, names the case *Check account types*, creates *Accounts* and saves the case and block together in the browser. She returns to Cases and clicks **Run** on the saved row without opening the editor or repeating any review. Replay uses a fresh context and leaves her signed-in recording page alone.
3. In a second recording, inserting *Login* fails because Alice is already signed in. She signs out while capture is paused, resumes, inserts the block successfully and finishes *View profile*. She also records a two-step *Fill customer details* block on an already-open form.
4. In **Cases**, Alice records a badge check before account settings, adds a link check entirely in the editor and moves it above the badge check. In a registration case she expands *Fill customer details* and detaches it to change one address.
5. After restarting, Alice runs one case, a group, all cases and a selection across groups. She saves the selection as *Release smoke tests*. When Sign in changes to Continue, she edits *Login* from a failure, reviews affected cases, publishes the fix and reruns the suite. A pinned case and the previous run retain the original behavior.
6. Alice exports *Accounts*. Bob imports the workbook, binds his own saved values at first run and adds a check to *Check account types*. Alice independently adds a check with a screenshot to the same case.
7. Alice reviews **Both edited**, keeps both additions, orders them and confirms the combined case. She replays it and returns it to Bob, who sees one update containing both changes. They can inspect the shared history and earlier results.

## 2. Project manager and domain model

### PROJ-01 · Startup and project lifecycle

Launch the standalone manager on loopback. Start at **Projects** unless the address names another page. With no projects, center **New project** horizontally and vertically in the available workspace. Otherwise show a compact list, one row per project with its name and an obvious open action. Keep recent projects easy to find and New project available. Do not expose service URLs, access tokens or diagnostics in the header. A project has a stable ID, name and optional description. Support rename, switch and reopen. Project management, offline definition review, history and file exchange work without a running target.

Scope cases, groups, blocks, datasets, suites, drafts, credential mappings, runs and artifacts to their owning project. During authoring, finish or cancel the recording and acknowledge draft storage before switching. If storage fails, keep the draft open. A running batch stays bound to its launch project and remains visible there on return. Clear the previous selection and reject late events from a different project or recording session.

### PROJ-02 · Project navigation

Open a project directly to **Cases** with **Back to projects** at top left, the project name and **Open browser** immediately available. Place three equal-width tabs in a single row inside the project, in order **Cases**, **Blocks**, **Suites**. Show only the active collection. Put project details (including the optional URL), saved values, datasets, history, import and export in the project menu. Keep application **Settings** separate (BROWSER-01).

```text
← Back to projects    Customer Portal       [Project ▾] [Open browser]
[Cases]  |  [Blocks]  |  [Suites]

[Search cases…        ]  [New group]  [Run all]
▾ Accounts · 2                                           [Run group]
  ☑  ACC-001  Check account types    Ready · v3   Failed  [Run]  [⌄]
  □  ACC-002  View profile           Ready · v1   Passed  [Run]  [⌄]
▾ Customers · 1                                          [Run group]
  ☑  CUS-001  Find a customer        Ready · v2   Passed  [Run]  [⌄]
2 selected             [Review selection] [Run selected] [Save as suite] [Clear]
```

- **Cases** lists case definitions by group, one compact row per case with checkbox, TCID, title, readiness, revision, last result, direct **Run** and a separate labelled disclosure. Expand in place for **Edit**, rename, move, archive, **Delete**, revision and run history. Neither expanding nor running changes the selection. Past runs are immutable results, never suite members. Only checkboxes add or remove individual cases. **Clear** removes the full selection. Show the selection bar only with checked cases, retaining hidden selections across filters. Show readiness problems with links to the affected field or step. Include the hidden count when a filter hides selected cases.
- Start a new recording with **Open browser**. Name, group and publish it in that browser. Remove the blank **New case** path and manager recording forms. Keep offline edits of existing cases and blocks, including manual steps, import, duplication, recovery and editor-initiated insertions and replacements. Preserve prior drafts. A recovered new recording returns to browser review.
- **Blocks** lists reusable definitions with usage across groups. Open the same step editor, inspect affected cases, or use Open browser to record a standalone block. **Suites** lists named selections with counts, **Edit** and **Run** (PROJ-06).
- Give every page its own address, such as `/<project>/cases/edit/<case>` or `/<project>/suites`. Reloading stays on the same page, and the browser’s Back and Forward move between pages. An address whose item is gone opens the project’s Cases and says so. The link Atomy prints at startup carries a session token. Exchange it for an HttpOnly, SameSite=Strict cookie and remove it from the address. Refuse requests that come from any other site or local port, even when the cookie is attached.
- Keep project and selection actions reachable while scrolling. At 1280 × 720, launch the browser or run the selected case without scrolling the manager page. Preserve filters, position and focus on return from editing. Support keyboard navigation and visible focus throughout, including import and cancellation.
- Open a batch in its results view with progress and **Cancel run** pinned. Show instruction, expected and observed values, evidence and **Edit failing step** together. Restore the selected historical run and row on return from editing.

#### Case and block editor

Show the step list beside **Properties**. Keep Save, Undo, Redo and the selected item's frequent actions reachable. Use one Insert menu and group secondary and destructive commands by scope. Show one set of properties at a time. Avoid duplicate summaries, internal IDs and clipped or stacked button labels. Expose extraction controls only after an explicit **Extract block** command. Selection, standalone steps and declining reuse are valid, neutral states. On small screens, return from properties to the same position. Allow renaming a case, moving it between groups and editing its details without launching the target.

```text
Register a customer · Customers                   [Undo] [Redo] [Save]
Steps                                     Properties
  1   Open customer registration          Enter billing address
▾ 2   Fill customer details [Block · 2 steps]
  │   2.1  Enter contact details          Part of Fill customer details
  └   2.2  Enter billing address          Used by 14 cases · Follow latest
  3   Submit registration                 [Edit shared block]
  4   Verify confirmation                 [Detach from block]

[Insert ▾] [Move up] [Move down] [Step actions ▾]
```

Select a numbered step to edit its instruction, expected result and screenshot captions. Expand it to edit the actual actions, checks, targets, values and whether each check takes a screenshot. Changing prose alone never changes execution. Use the same step model and validation in both editors (REC-03). Shared contents follow PROJ-05.

**Insert** offers **Record before** and **Record after** in the browser (REC-04), or **Add before** and **Add after** in the editor. The latter assemble one step with **Add action**, **Add check** or **Insert block**, then **Save Step** with the same optional **Save as Block** in a case. Every check offers **Take a screenshot** (SHOT-01). Editing works offline and never executes the case. **Move up**, **Move down** and Alt+↑/↓ move the complete step, renumber the list immediately and keep focus on the moved item.

### PROJ-03 · Groups

Each case belongs to one flat, ordered group with a stable ID and a project-unique name. **Ungrouped** is permanent. Allow creating, renaming and reordering other groups, reordering cases and moving them between groups. Moving a case can also create the group it moves to. Before removing a group, show how many cases will move and let the user choose a destination, defaulting to Ungrouped.

Membership determines browsing, run selection and worksheet placement. Moving cases or renaming groups preserves revisions, pins, readiness and history. Each case must establish its own setup. A **section** orders steps inside a case. A **suite** selects cases independently of group membership.

### PROJ-04 · Definitions and revisions

A case has a stable UUID, project-unique text TCID, title, optional Req ID, description and preconditions, and ordered sections. A **step** is one analyst-defined, numbered instruction with optional expected wording and an ordered list of **operations** such as actions, checks, manual gaps and block references. Give sections, steps and operations stable IDs independent of display order. A check belongs to its step unless explicitly saved as a separate step. A check can take one screenshot, stored with the check along with an optional caption. Keep the executable expectation and the human-readable expected result distinct. Flag stale wording after an edit. A block contains one or more steps. Trim outer whitespace from TCIDs, preserve spelling and leading zeroes, and compare the resulting strings exactly. Archived cases reserve their IDs. Separate projects can each own `0007`.

Save editor drafts separately from published definitions. For recordings, checkpoint only confirmed content under REC-05. The first Save publishes v1. Use the same atomic publication rules for editor changes and staged blocks as for browser recordings (REC-03). Support compare, restore, archive, unarchive and delete. **Delete** asks for confirmation, then permanently removes the case with its revisions, draft, run history and run screenshots, and takes it out of its suites. A suite left empty is deleted too. The confirmation names the affected suites. Deleting frees the ID and leaves shared blocks and exported reports alone. Refuse it during a run or recording. Save checks the draft's base revision atomically. If another edit or import won, preserve the draft and open a comparison with the current revision. Retrying an acknowledged save must produce only one revision.

#### Revision history across projects

Apply the same history model to cases, blocks and datasets. The entity UUID identifies the item across projects. The revision UUID identifies one immutable snapshot. Local version numbers label publications in one project. For example, Alice's v3 can be Bob's v1 with the same revision UUID. Determine which edits came later by following parent links. Dates, version numbers and matching TCIDs alone cannot establish that relationship.

| Operation | Revision and parents |
|---|---|
| Create or duplicate | Start a new entity at local v1 with a new revision UUID and no parents. A copy gets a new business ID. |
| Save changes, upgrade a pin or approve a baseline | Create a fresh revision with the active revision as its parent. |
| Restore an older version | Copy the chosen content into a new revision whose parent is the current active revision. Record which snapshot supplied the restored content. |
| Add or accept a direct update from another project | Preserve the incoming revision UUID and parent links. Assign local v1 for an addition or the next local number for an update. |
| Resolve independent edits with Combine or Use incoming | Publish one fresh revision with both the local and incoming revision UUIDs as parents. Preserve both source snapshots and their history. |

Show the local version, change summary and source in History. A combined revision lets the analyst inspect either parent and compare it with the result. Retaining incoming snapshots for comparison does not consume local publication numbers. Historical runs and existing pins continue to resolve their original revisions.

### PROJ-05 · Blocks and other reusable definitions

Create a standalone block, use **Save as Block** within a case step, or extract consecutive steps after previewing the affected links. Replace the selected content in the draft with one reference. Give each use a distinct occurrence ID and retain its input bindings. Lock the saved values a recorded or extracted step uses to the block by reference rather than turning them into inputs. Support typed inputs, navigation, checks and nested blocks. Resolve within the project and apply POC DATA-04 cycle, depth, size and binding checks.

Even when collapsed, show the block name, a Block label and the number of steps. Expand in place with indented numbers such as 2.1 and 2.2. A reference inside a larger step shows its boundary in operation order. Selecting a child shows read-only properties, the owning block, usage count and version policy. Move, duplicate or delete a whole occurrence as a unit in the case. A duplicate gets a fresh occurrence ID pointing to the same block. Deletion removes only that use.

**Edit shared block** changes the editor heading to **Editing shared block · Fill customer details** for this example. Require this explicit choice before changing shared internals from a case or failure. Keep the analyst in the editor and allow property edits or **Record over** in context. Save the block separately. Saving the case alone cannot publish shared edits. Before publication show how many cases will change and how many stay pinned. Offer **View affected cases**, **Cancel** and **Save**. Recheck the preview at commit. Cancel preserves the case draft and all published versions.

**Detach from block** replaces only that occurrence with independent editable steps copied from its resolved expansion. Preserve order, values, evidence and internal links with fresh IDs. Remap links or require review before saving. For a whole block row, replace its row with the copied steps and renumber subsequent steps. Preserve any surrounding operations when detaching within a step. Detached content receives no further block updates. Other occurrences, including in the same case, stay linked.

**Follow latest** is the default for new references. Resolve the project's active published block at preparation, run or definition export. After publication, all uses that follow the block across groups, including nested uses, resolve to the new revision. Mark affected cases for rerun without rewriting case history. Show incompatible inputs, broken links or missing approvals before use. Offer **Pin version** to select a specific revision or return to **Follow latest**. Changing the policy or pin is an edit to the owning definition. Pins retain the selected revision. Frozen runs retain their complete resolved graph. TEAM-04 governs incoming updates.

### PROJ-06 · Saved suites

From checked cases, **Save as suite** opens the selected members for review and naming. Save their identities and order, keeping the original groups and selection intact. Allow running the selection before saving it. In **Suites**, edit the name or membership and run again. New cases in a group never join a suite automatically. Each launch resolves current saved case versions and freezes the result under RUN-01. Preserve explicit legacy pins under §8.2.

## 3. Destination and browser settings

### NAV-01 · Case-owned navigation

**Open browser** uses the optional project URL or an Atomy start page with an address field. Allow exploration and navigation elsewhere before recording. Opening the browser, visiting pages and choosing a project URL create no steps. A project URL never overrides a saved test destination.

- Suggest the approved page where **Record** began, or the first deliberate navigation from the start page. Include exactly one initial navigation in a self-starting sequence. If the first operation inserts a self-starting block, let it supply the start. Treat the suggested opening URL as provisional until that choice is known. A failed insertion leaves no extra navigation behind in the draft. A block contains only the actions the user recorded, including any URL they entered deliberately. Never add an opening page to it and never ask where it starts. The opening URL stays with the case, outside the block. A block runs on whatever page is open where it is inserted. If it cannot, stop and name the missing element and page. A navigation inside an existing block is one of its steps.
- After resolving blocks and the selected dataset row, require the first enabled browser operation of a runnable case to open an absolute HTTP(S) URL. Keep cases without a usable start editable and documentable. Flag **Needs destination** before a browser run. Manual-only cases follow RUN-03.
- Later navigation can specify a new absolute destination or a root-relative path resolved against the current approved page origin. Keep a click or submission and its resulting redirects as one action. Record deliberate address-bar navigation separately. Ask for review if the cause is ambiguous.
- Show the resolved origins before first use and after a destination changes. Reject non-HTTP(S) destinations, embedded credentials and URLs carrying secrets. Keep origin approvals local to the project. Imported definitions require local review before first use, including credential fields and origins.
- On unexpected navigation outside approved origins, suspend capture and credential use immediately. Require a return to an approved page or explicit approval before resuming. During execution, stop the affected row as Blocked and identify the origin. A new execution attempt uses a fresh context. During authoring, follow REC-03 and REC-04.

### BROWSER-01 · Browser selection

Detect available supported browser installations and bundled binaries. **Settings → Browser** owns application-wide preferences across projects. Keep inventory and configuration forms off project and editor screens. Settings offers refresh, a supported default, browser/channel, viewport and headed/headless execution. Show recording and replay support separately. Verify at least one headed Chromium configuration for recording and both headed and headless replay. Offer installed Chrome and Edge channels for the modes verified on that platform.

Use the same configuration service for recording, setup replay and runs. Keep authoring visible. If the selected configuration is unavailable, show how to select or install a compatible browser. Require explicit selection before switching browsers. Record the actual browser build and rendering profile for every run and check visual compatibility before comparison.

## 4. In-browser authoring

### REC-01 · Recording workspace

**Open browser** is available immediately after project creation. Default the idle selector to **Case** on first use. Use the supported default browser unless the analyst chooses another. Opening an existing draft in the browser shows the selected position without executing anything. Only an explicit setup command starts replay.

#### Compact recorder

Use a compact strip and one collapsible Atomy side panel in the same browser window, outside the target document. The strip stays minimal. Separate the labelled expand/collapse chevron at its edge from task buttons. Avoid More, Less and Move buttons. The first line is idle and the second is recording.

```text
[Case ▾]   [Record]                                       │ [‹]
[Case]     [Stop]   [Take Screenshot]   [Save Step]       │ [‹]
```

- The selector offers **Case** and **Block**. Keep it visible and disabled from Record through save or discard. **Stop** replaces **Record**. Show **Take Screenshot** and **Save Step** only during active capture. Enable Save Step with content to include. Require an approved target for capture.
- Open the panel from the edge or by keyboard for the timeline, **Insert**, **Pause**, **Cancel recording** and **Pick element**. Keep counts and extra actions off the minimal strip. While paused, allow **Resume** or **Stop**. Ignore corrective page interactions. During setup show progress and **Cancel** with capture off.
- Dock the strip at the top by default. Allow dragging and keyboard docking to another edge without resizing the viewport. Keep controls reachable as the page or a nested panel scrolls. Show capture feedback and a thumbnail without stealing focus. Use a discoverable shortcut to focus the strip, Tab to reach each action and Escape to return to the application.
- Use the same panel for target choices, credential prompts, timeline, insertion, Save Step and Stop review. Collapse without losing work or silently resuming. Keep outstanding decisions apparent and errors open. After completing or cancelling a tool, return to its caller, retreating to the compact strip when no decisions remain. Preserve target dimensions and scroll. Make covered targets reachable by collapsing or docking.
- Exclude Atomy controls, layout and highlights from recorded operations, locators and images. Restore focus and scrolling after overlay interaction. Outside picking and recorder controls preserve normal application events. Keep new recordings in the browser through final save. Manager-initiated insertions and replacements return to the originating draft under REC-04.

### REC-02 · Normal interactions and element actions

Record clicks, fills, native selections, check/uncheck, explicit keys and navigation. Coalesce each completed edit into one fill. Flush pending edits before submission, check, navigation, Save Step or Stop. Reduce a checkbox click and its change event to one state action. Offer **Scroll until** with a target and stop condition for deliberate lazy loading. Ordinary scrolling is not recorded. Unsupported gestures, popups and inaccessible frames produce visible manual gaps.

**Ctrl+hover** outlines the candidate under the pointer and shows its type and accessible name. **Ctrl+click** opens the side panel for the target without activating it. Provide a configurable modifier and a keyboard **Pick element** action for platforms that reserve the gesture. Show the proposed locator, match count and a highlight. Prefer unique accessible role/name, label or approved test ID. Allow scope and frame selection. Re-resolve before acting. Require a unique match for single-element actions and allow collections for count or absence checks.

| Target | Available actions |
|---|---|
| Text, email, number or textarea | Enter test data, edit instructions, use or create a saved value, mark the field sensitive or check value/state. |
| Password or sensitive login field | Use or create a compatible saved value and confirm the fill. Offer empty/nonempty checks. Keep password classification when the page reveals the value. |
| Select, checkbox or radio | Select an option, set state or add a compatible check, including **Check available options** for dropdowns. |
| Button, link, heading or other visible element | Perform a compatible action, add a check such as Text equals, or edit the locator or instruction. |
| Page | Add a URL check. |

Exclude hidden fields and prefilled values from discovery. Allow applicable checks on disabled and read-only controls. Only offer edits to visible, enabled, editable controls. A confirmed overlay action produces one operation even if the application emits additional events. Filling never submits the form automatically.

Direct typing requires no menu. Settle values as the analyst goes, never with a separate question in **Save Step**. Show each typed value as **Test data** under its action, where it can be removed. Keep it in memory until the step is saved, when it becomes test data that travels with the case. For a typed credential, record only a binding proposal and immediately offer to save the sign-in to the vault. A dismissed offer stays available beside the action. Discard proposed text immediately on binding.

Let the analyst override generated instructions, for example `Enter {value} into the {field_name} field`. Expand only documented placeholders for approved values, field labels and bound parameters. Render credential references as safe field descriptions. Keep local names inside the owner's UI. When a relevant executable property really changes, compare any affected custom wording to the new suggestion. Offer **Keep wording**, edit then **Confirm wording**, or **Reset wording** beside it. Revalidate against the current operation or step, clear the resolved issue immediately and preserve the decision on reopen. A later relevant change reopens review. Selection, save, reload and prose-only changes cannot invalidate an unchanged check.

#### Element menu

Show the picked element and its compatible actions in the trusted side panel. Leave only the highlight and noninteractive identification on the page. Keep its confirmation action visible and preserve the page's scroll position. Show compatible choices immediately. For example, picking a heading opens the check editor with **Visible** suggested, while picking a password offers saved values.

```text
Heading · Dashboard       1 match      Password · Login form       1 match
[Check ▾]                              Site  https://portal.example.test
[Text ▾] [Equals ▾]                    [Use saved value]
[Dashboard                       ]     [Create saved value]
☐ Take a screenshot
› Instruction, locator and timeout
[Cancel]              [Add check]
```

These are alternative panels. Apply CRED-01 before a fill. For a unique heading the analyst can accept **Visible** with **Add check** immediately. For text checks, prefill the observed text and allow editing. Keep the proposed action disabled on an ambiguous target and expose **N matches · Refine target**. Reveal scope controls in place.

On confirmation, close the panel and resume the prior mode. Escape dismisses the innermost open control first. Return focus to the picked element if it still exists, otherwise to the recorder strip. While picking by keyboard, let the analyst move between eligible targets, open the menu with Enter and exit with Escape. Keep recorder shortcuts inactive while typing in application fields.

### REC-03 · Timeline and editing

#### Save Step

Collect operations since the last confirmed step in order. Flush and settle pending operations at each boundary or identify the unresolved item. No click, check, navigation or inserted block automatically ends a step.

**Save Step** temporarily suspends capture and opens a focused review in the browser panel. Prompt for the numbered instruction and show **Action instructions** with one prefilled editable line per recorded action in order, including navigation and fills. Accept suggestions together or change any before confirming. Do not interrupt each click or require a separate confirmation per action. Keep the primary action reachable with long lists. Show the current step's test data and vault values under their actions for reference, without asking about them (REC-02).

```text
Save Step 1
4 actions · 1 check · 1 screenshot
Action instructions
1 [Open the login page.                     ]
2 [Fill the Email field.                    ]
3 [Fill the Password field.                 ]
4 [Select Sign in.                          ]

Instruction       [Sign in with an administrator account.  ]
Expected result   [The heading reads “Dashboard”.          ]
Screenshot caption [Dashboard after sign-in                ]

☑ Save as Block
Block name        [Login                                   ]
Start             [Open the recorded login page ▾          ]

[Cancel]                                       [Save Step]
```

Retain readable wording by stable operation identity through review, editing, recovery and portable definitions. Preserve one numbered instruction per saved step in the workbook. Use safe descriptions for bound fields. Require a readable instruction. Offer expected wording, and a caption for each check that takes a screenshot. Keep executable checks separate from prose. **Cancel** retains all current operations for further recording. Confirming adds one numbered **Pending** step, checkpoints the draft and, during continuous recording, returns to the minimal recording strip on the same live page with capture active. No Resume, replay or window switch is required. At Stop or during a single insertion or replacement, finish that step without starting another. The next review contains only new operations.

- **Case** offers **Save as Block**, initially unchecked. When checked, reveal a project-unique block name and start options (NAV-01). Resolve name collisions in place. Stage the reusable definition and one linked step in its place. Replay runs the recorded sequence once.
- **Block** records one standalone definition with one or more explicitly saved steps. Omit the checkbox. Name the block and select its start at final review. Saving creates only the block.

Commit the actual confirmed target, property, operator and expectation with each check, including accepted defaults. Use the same values for display, validation, storage and replay. Resolve outstanding data, target or check decisions at their source before confirming the step. Show the affected operation, reason and a direct correction or discard action. Never ask again for an unchanged, confirmed value.

#### Insert during recording

From the side panel choose **Insert**, search blocks and press Enter. Resolve the chosen revision and run it once on the current page with capture suspended. The block's saved values are locked to it, so never ask which to use or show a reference ID. If one is missing from the vault on this computer, open the CRED-01 prompt for that field, save the new value under the same reference and continue the insertion. Every test using the block then works again. On success resume on the resulting page and append one reference to the current step. Suggest the block's wording when saving that step. Keep the executed operations out of the surrounding recording.

On failure, show the block, failing operation, reason and safe page location. Add nothing from the attempt, even if some actions already ran. Preserve prior steps, pending operations and the browser as left by the failure. Keep capture paused while the analyst fixes the page. **Resume** allows any next action, including a new insertion. Never reset the browser, retry automatically or record corrective clicks.

#### Stop, review and publication

If operations remain at **Stop**, offer **Save Step**, **Continue recording** or **Discard these operations**. The first opens the same dialog then proceeds to review. Discarding just those operations keeps earlier steps. Never silently create a final step. For a new empty recording allow continuing or discarding. **Cancel recording** in the timeline discards this recording and restores the original draft.

In the browser panel, show the workbook preview with step number, instruction, expected result and evidence. Allow expanding operations, editing pending steps, resuming, undoing or discarding. For a new case require a title, suggest an editable TCID and offer **Group → New group** or **Ungrouped**. Keep input intact on a duplicate name or ID. Resolve genuine blockers inline with a direct link to the affected step or field, its correction action and retry. Preserve other input. Only after validation succeeds show the publication count, for example **Ready to save 1 case and 1 new block**.

**Save** publishes the case, any new group, all staged blocks and references atomically once. For a standalone block publish its steps together. Disable repeated submissions while saving. On failure retain the draft for correction, retry or PROJ-04 comparison. On success show the saved revision, update Cases and Blocks and unlock the strip for the next recording on the current page. Reveal the saved case row on return, even if a prior filter would hide it. Provide a way to restore that filter without losing checked cases. A valid approved recording can **Run** directly from that row with no editor, second Save, new check choice or repeated review. Keep RUN-01 preflight for genuine changes, missing approvals and unavailable resources. Do not auto-run. Discard removes the recording and its staged blocks together. Explicit vault saves remain independent.

#### Timeline and editing

In the browser timeline and manager editor, show section names, numbered steps, nested block boundaries and ordered operations. Keep the selected item's controls reachable. Arrow keys move selection, Tab reaches actions and editing returns to the same position. Keep pending-step correction, insertion, undo and redo in context. Put full structural editing of saved content in the manager, including properties, duplication, move, enable/disable, removal, section editing and extraction. Edits and moves keep IDs. Duplicates receive fresh IDs. Block publication on pending values or ambiguous targets. Allow retaining a manual gap with an explicit reason. Focus the first problem and provide **Next issue**.

**Pause before** on an operation pauses interactive diagnostic replay for inspection. It never defines a step, adds workbook content or interrupts a normal case or suite run.

### REC-04 · Record over and insert at a specific state

The setup sequence (prefix) is the enabled work needed to reach the edit position in the reviewed draft, including unsaved edits. Use the complete occurrence path through nested blocks. Require a dataset row selection when more than one row could supply the setup values.

| Command | Last operation executed before handing control to the analyst |
|---|---|
| Record over an operation, step or contiguous range | The operation before the first selected item |
| Record before | The operation before the selection |
| Record after | The last operation in the selection, including the complete expansion of a block |
| Append to an existing case | The last enabled operation |

1. Freeze the draft, selection, resolved revisions, row, bindings, destinations and browser settings. Validate the boundary and setup independently of the broken item being replaced. A missing or ambiguous boundary executes nothing. Never fall back to the whole case.
2. Preview setup. Flag likely repeated submissions and obtain confirmation before replay. Show progress and **Cancel**. Run the prefix once in a visible authoring context with capture suspended. Honor waits, checks and scroll effects. An empty prefix allows choosing a start under NAV-01.
3. On success hand the same live page to the recorder at the indicated position. Keep setup events out of the recording and leave the following steps untouched. For **Record before** Step 2 after *Login*, run only *Login*. Capture starts on the dashboard before opening settings.
4. On setup failure show the exact issue, preserve the draft and pause. Allow manual page correction with capture off and explicit **Resume** at the intended position. Require valid boundaries, approved origins and required bindings before capture. A check in the setup runs as it would in a real run and scrolls its element into view, but saves no picture. Name the step that stopped and the problem in plain words, such as *Couldn’t find Email on /dashboard*. No automatic retry or browser reset. Setup never establishes a passing result, approves a baseline or reverses target side effects.
5. For **Record before/after**, **Save Step** defines one standalone insertion with optional **Save as Block**. Keep capture paused after confirmation until **Stop** returns to the editor with the pending insertion selected. For **Record over**, capture only the replacement. **Save Step** reviews the affected step in context, preserving untouched operations, checks and their screenshots. Highlight the change and original wording on return. A whole reference can be replaced locally. To record over, before or after a shared child require **Edit shared block** from a case and include preceding operations inside that occurrence in setup. When a recording command is unavailable, show why beside it.
6. Apply the result as one undoable draft edit. **Cancel**, an empty replacement or **Undo** restores the pre-edit draft, links and selection. Publish from the owning editor using REC-03 or the shared-block review in PROJ-05.

### REC-05 · Session reliability

The controller owns the session, draft, insertion point and acknowledged sequence. Deduplicate events across rerenders, document loads and reconnects. Attach one recorder per approved document. Stop or cancel removes capture listeners. On disconnect pause, clear highlights and require explicit resume. Ignore late events from discarded sessions.

After each confirmed **Save Step**, checkpoint a temporary local draft including confirmed test data, opaque credential references, pending block definitions, links and edit position. Preserve the pre-edit draft separately. Unconfirmed values stay out of storage. Report checkpoint failures and retain the live draft for retry. On restart offer **Recover draft** or **Discard**. Recover to review without executing anything. Operations since the last checkpoint may be lost. To resume after losing the browser, review and prepare the saved position under REC-04. Clear temporary state on successful publication or discard.

## 5. Credentials, checks and screenshots

### CRED-01 · Saved values in the recording flow

**Ctrl+click** a likely username or password field for **Use saved value** or **Create saved value**. Allow marking another field sensitive, such as a PIN. Save each value independently. Ordinary typing remains available for test data.

```text
Save a value in Customer Portal
Site          https://portal.example.test
Field         Email
Use as        [Username ▾]
Local name    [Admin email              ]
Value         [                         ]
[Cancel]                    [Save and fill]
```

- Open the protected Atomy prompt in the trusted browser panel outside the target document. Complete setup, confirmation and filling there without a manager visit. Show the full site origin, field, proposed role, editable local name and value. Mask passwords and sensitive values. Guide first-use secure storage setup here. If unavailable, explain how to restore access and keep the prompt uncommitted.
- **Save and fill** stores the value in the Atomy-managed local vault using platform protection and binds the confirmed field. **Use saved value** offers compatible local entries and destination confirmation. Validate live page and frame origins, locator uniqueness, control compatibility and approved binding immediately before each fill. Record one fill reference on success. Never auto-submit. Cancel creates no operation.
- In the project menu under **Saved values**, allow managing, renaming, revealing, updating and removing values. On macOS, authenticate separately before revealing or editing a stored secret. On Windows and Linux Atomy keeps the vault key in a file in the user's folder. A stored value can be replaced there but never revealed. Approved runs use available bindings across restarts without a master-password prompt per run. A rename preserves all mappings. Updates apply on the next run. Revocation stops dependent work, closes affected contexts and clears in-memory values.
- Show the owner a timeline description such as *Fill Email using Admin email*. Each portable reference has an opaque stable identity and safe role, site and field context. Project-local mappings connect it to a vault entry. Keep secret values, vault handles, private display names and approvals out of portable definitions. Resolve identity collisions internally without binding by name or conflating unrelated references.
- On first **Run**, use the protected panel for missing bindings. List all missing values together with site, field and places used. Deduplicate by reference and approved destination so ten uses of *Login* need one set of bindings. Offer existing or new values, confirm destinations and continue the requested run. The same requirements apply to setup replay. Allow import before binding. Missing or revoked bindings prevent dependent fills.

### CRED-02 · Protection boundaries

The target application receives values only through approved Playwright fills. Treat target scripts and DOM content as untrusted. Page events can propose interactions and selections. Only authenticated recorder controls can authorize a binding or publish an edit. Keep vault access, local service tokens, filesystem operations and privileged commands outside the target bridge. Validate the controller's actual session, page, frame and origin independently of supplied event fields.

Exclude credential values from recorder messages, selectors, instructions, observations, drafts, history, YAML, logs and exports. Mask controls and visible echoes of every bound value in previews, evidence and diagnostics. Suppress capture when masking cannot be verified. Preserve the original failure reason. Disable credential-bearing traces and video. Review portable content before sharing.

### CHECK-01 · Behavior checks

Offer compatible properties and operators from POC ASSERT-01, including visibility, attachment, text, value, state, count, URL and geometry. Show a readable expectation, locator, timeout and optional explanation. Observations are suggestions requiring confirmation. Use bounded retries, defaulting to five seconds. Record expected, last observed, elapsed time and failing occurrence. **Edit failing step** opens that occurrence in the case editor with the failing operation selected. If the revision has changed, show the historical step and require an explicit choice of current edit or restored copy.

**Check available options** lists the observed dropdown labels for confirmation. **Contains exactly** compares all selected expected labels and their counts with the available options. Ignore order unless **Require matching order** is checked. Report missing, unexpected or misordered labels. Leave the selected value unchanged.

### SHOT-01 · Screenshots on checks

A screenshot belongs to a check. Every check has one optional **Take a screenshot** tick box, unticked by default, in the recorder and in the editor. There is no separate screenshot step. The element the check tests is the element the picture must show, so there is nothing else to choose.

| When | What happens |
|---|---|
| A run reaches a ticked check | Do the check, scroll that exact element into view, wait for the layout to settle, then take one picture. If the element is already fully shown, leave the page where it is. Scroll every nested area it sits in. |
| The check fails | Report the failure and keep a picture of the screen as it is. |
| The check has nothing to show, such as a page URL, a count or a hidden element | Take the current screen without scrolling. |
| The element is taller than the screen | Offer **Full page** beside the tick box and tick it by default when recording. |
| The element is covered, cannot be scrolled into view or a saved value cannot be masked | Take no picture. Fail the step and say what was wrong, while keeping the check's own result. |
| Setup replays a ticked check (REC-04) or a block is inserted while recording | Do the same check and scroll, but save no picture. |

**Take Screenshot** on the strip is a shortcut. Click it, then click the element the picture must show. Atomy adds an *is visible* check on that element with the box ticked. Open the check form only when something needs a decision, such as several matching elements. Escape or **Cancel** leaves without adding anything.

After adding a ticked check, show a thumbnail of the current screen without moving the page. It is only a preview. A preview that fails keeps the check and says why. The box can be unticked at any time without removing the check. The caption defaults to the element's name and can be edited.

Hide all recorder UI and highlights during capture and apply masks (CRED-02). Each run keeps its own pictures, so a later run never replaces an earlier one's. A run's results show a thumbnail beside each check that took one. Clicking it opens the full picture with the instruction, expected and observed values, and moves between that run's pictures. A screenshot never earns a pass by itself.

These rules replace POC SHOT-01 through SHOT-04, including landmarks, custom framing, required targets, alignment and padding. POC SHOT-05 and SHOT-06 still govern visual comparison, with the check as the thing compared. Only explicit baseline approval creates a new binding. Past run results retain their original verdicts.

## 6. Execution and results

### RUN-01 · Run selection and preflight

Launch from **Cases** or **Suites** even when the recorder is closed. Use the same selection rules for definition exports.

| Action | Membership |
|---|---|
| Run beside a case | One chosen case |
| Run beside a suite | The saved selection in suite order under PROJ-06. Flag archived or missing members for review. |
| Run selected | Checked cases across groups, including cases hidden by the current filter. Show the total and hidden count and offer Clear selection. |
| Run group | All active cases in the chosen group, independent of filters |
| Run all | All active cases in the project, independent of filters |

Exclude archived cases and deduplicate by project and case UUID. Show counts of cases and dataset rows. List unpublished changes with **Save and run** or **Run saved revisions**. For draft-only cases, require Save or explicit exclusion before launch or export. Recalculate the selection and disable empty launches. Every member of a frozen batch must have a saved revision, including blocked cases.

Freeze the selection at launch in project group and case order or saved suite order. Include group labels, suite membership, case revisions, exact block revisions for every occurrence (including nested followers), dataset pins and rows, resolved destinations, credential references and browser settings. Recheck revisions against the preview before launch. Changes to group membership, definitions or settings during execution apply to future runs.

Collect missing bindings across the selection under CRED-01. Preflight each row independently before opening its context. Validate dependencies, navigation, origin approvals, credentials, capabilities and baseline compatibility. Display blockers together and allow runnable members to proceed. Preserve a result for every selection.

### RUN-02 · Execution lifecycle

Run serially by default. Keep explicitly independent suite execution under POC RUN-03. Each case and dataset row gets a fresh context without authoring UI or capture instrumentation. On the first required failure, stop that row, explain which later steps were skipped and continue with the next row or case. Never retry a state-changing operation automatically.

Show active case, row, step, elapsed time, completed/total cases and outcome counts. Cancel stops dispatch, closes active contexts and retains completed results. Mark interrupted rows Cancelled and queued rows Not executed with the cancellation reason. After an interrupted service restart, mark unfinished work with an interruption reason and require an explicit new run.

### RUN-03 · Verdicts and history

Apply the first matching outcome below to each row. Use the same result in the manager, CLI, workbook and Markdown. Classify a tool or environment error as Blocked. Reserve Failed for an observed failure of the required behavior or evidence.

| Outcome | Condition |
|---|---|
| Failed | A required action, assertion, visual comparison or a screenshot asked for by a check failed. Keep its failure category and any safe evidence. |
| Cancelled | The analyst stopped an active row before it finished. |
| Blocked | A missing prerequisite, disallowed destination, unavailable browser or infrastructure fault prevented execution or continuation. |
| Needs review | A required visual baseline is absent or incompatible. |
| Not executed | Work was never dispatched because the batch stopped, or the document has no selected run. |
| Incomplete | Diagnostic range, manual gap, disabled required check, missing execution of required work, or zero successful behavioral checks. Manual-only cases are Incomplete without browser launch. |
| Passed | All required work succeeded and at least one enabled behavioral assertion or approved visual comparison passed. |

In Cases and Run history, mark Failed and Incomplete results with an info icon. Hover, keyboard focus or click explains the cause in plain words, such as a case that ran every step but checks nothing.

Roll up rows to cases and cases to batches. Show counts for every outcome. For mixed results use the first present status in the table. Include Cancelled in the batch decision if cancellation prevented dispatch, even between cases. Only a nonempty selection with every member Passed can pass. For example, one Passed and one Blocked row yield a Blocked case. A screenshot alone cannot earn a pass.

Persist batch and row run IDs, frozen selection, actual rendering profile, timings, reasons and evidence paths. Identify each result by row, section, ordered block occurrence path, step ID and operation ID. Keep repeated uses of the same block distinct. Filter history by case, revision, date and result. Mark older revisions stale. Preserve historical definitions and approved baselines during artifact cleanup. Report expired evidence explicitly.

## 7. Workbook interchange, documents and sharing

### TEAM-01 · Classify incoming changes

Use the same comparison service for workbooks and executable ZIPs. Apply these rules to cases, blocks and datasets in the receiving project. Show the proposed changes before any write. The ancestry rules below supersede the POC's replacement rules for these items.

Validate identity first. Reject reused revision UUIDs with contradictory content, owners or known parents. A matching business ID with a different entity UUID, or the same UUID under a different business ID, requires identity review. Offer **Keep mine** or **Import as copy** under an unused ID. Show archived matches separately and offer to unarchive and preview again. Never infer shared history from names or attach an unrelated case to a local TCID automatically.

For each remaining item, trace both histories through all parents, including both sides of earlier combinations. Apply the first matching rule.

| What Atomy finds | Import summary | Proposed action |
|---|---|---|
| An unused business ID and entity UUID | New | Add on confirmation. |
| Incoming revision equals the active revision | Unchanged | Skip. |
| Incoming revision is an ancestor of the active revision | Older | Keep the active version. A deliberate rollback uses Restore in History. |
| Active revision is an ancestor of the incoming revision | Update available | Show changes since the local version. Include the update in the proposed batch. |
| Neither descends from the other and both have the same validated content | Unchanged | Skip publication. Retain the distinct identities for future comparisons. |
| Both changed since a shared revision | Both edited | Require a choice in TEAM-02, even when the changes affect different steps. |
| Available history cannot establish a relationship | History unavailable | Show the two versions side by side. Require explicit review and disable selective combination until a shared version is available. |

Compare content with revision metadata removed, preserving step boundaries, operation IDs, order, enabled state, portable bindings, follow policies and explicit dependency pins. A follower resolving to a newer block changes the dependency preview without changing the case's own revision. Check the relationship to the active version even if the incoming revision is already stored as a dependency. A stored revision can still contain edits the analyst has never accepted.

### TEAM-02 · Review conflicts in the manager

Group the import preview by decision. Count each selected item once, and list resolved dependencies separately so a shared login block used in ten cases appears once per required revision. **Review conflicts** opens the first unresolved item and advances through those decisions only. Include identity and unavailable-history issues in this queue. Let the analyst inspect any proposed update, deselect it or skip all unresolved items and import the independent selections.

```text
Import into Customer Portal                              59 cases
32 unchanged     8 new     12 updates     5 older     2 conflicts
[Review conflicts]   [Review selected changes]

LOGIN-001   Successful login                Both edited · 1 of 2
Shared version                    Your version        Incoming
Dashboard is visible              Same                Same
                                  Added Plan check    Added Account menu check

[Keep mine]  [Use incoming]  [Combine changes]  [Import as copy]
```

Default the comparison to changed items with enough surrounding steps to show placement. Offer the full definition on demand. Compare both versions against the latest shared revision by ancestry. If multiple shared revisions exist and none descends from all the others, disable Combine and explain why. If the shared snapshot is missing, identify it and allow the analyst to supply a prior workbook or ZIP containing it for comparison. Show which side changed each item only when the shared content is available.

| Choice | Effect at confirmation |
|---|---|
| Keep mine | Keep the active revision and draft. A skipped incoming edit can be reviewed again on a later import. |
| Use incoming | Preview exactly which local changes will disappear from the active definition. For independent edits of the same entity, publish the incoming content with both versions as parents. |
| Combine changes | Preview a single editable result under TEAM-03. Publish it only after the analyst confirms the result. |
| Import as copy | Choose an unused business ID. Create independent history and show any references that need remapping. |

For matching identities with unknown history, allow **Use incoming** only after reviewing the full differences. Preserve the previous local snapshot and incoming source, and record the explicit decision as a new two-parent revision. Identity collisions retain the more limited choices in TEAM-01.

### TEAM-03 · Combine selected edits

Match sections, steps and operations by stable ID within the owning definition, block insertions by occurrence ID and dataset rows by row ID. Show additions, removals, edits and moves separately. Describe changes in QA terms, including old and new expectations, action targets, instructions, screenshots, input bindings, detachments, follow policies and pinned versions. Describe credential fields by safe role and destination.

- Propose compatible edits from both sides with individual include/exclude controls. Show identical edits once. Preview final step order, instructions, linked checks and evidence as the analyst changes the selection.
- Require a decision for competing changes to the same field, deletion versus modification, incompatible moves and insertions at the same position. Let the analyst choose either value, edit a supported field or order the retained steps. Independently added steps with colliding IDs must be disambiguated and their links remapped before retaining both.
- For blocks, compare typed inputs and steps. For datasets, compare columns, row additions and deletions, and changed cells within a row. Review affected followers under PROJ-05 before activating a block. Keep explicit pins unchanged unless the analyst separately previews and accepts an upgrade.
- Validate the result against the same schema and rules as Save. Surface broken links, cycles, incompatible bindings, missing rows, changed destinations and baseline review requirements at the affected item. A changed visual composition requires renewed baseline approval. A combined revision has no run result until executed.

**Example.** Alice and Bob start from the same revision of `LOGIN-001`. Alice saves a check with a screenshot as local v4. Bob adds an assertion as his v2. Both additions follow the Dashboard check. Alice keeps both, places Bob's check first and confirms. Her v5 has both revisions as parents. Reimporting Bob's v2 now shows Older. Bob sees Alice's v5 as an update because it already contains his v2. If Bob edited again before receiving it, Atomy compares the new edits from their shared v2.

### TEAM-04 · Exchange history and commit decisions

Include a versioned `history` list in the workbook row envelope and ZIP manifest. For every exported case, block and dataset revision, include its `entityId` (portable UUID), `revisionId` and ordered `parentRevisionIds`, recursively through known ancestors. Use an empty list for a known first revision and `null` for unavailable legacy ancestry. Include only ancestry reachable from the exported snapshots. Deduplicate identical records. Reject cycles, self-links, cross-entity parents, contradictory records and undeclared parent references in the new formats.

Transfer parent links without automatically sharing the contents of every historic draft or revision. Preserve locally available snapshots and both definitions being resolved. For a comparison that needs an earlier snapshot, use the local library or a separately supplied, validated export. The current definitions and exact execution dependencies must always be present. History links alone cannot satisfy an execution pin.

Before commit, resolve all selected definitions, copies and dependency decisions together. Carry each reference's policy plus a separate record of the exact revisions resolved at export. Store required snapshots alongside existing versions. Missing exact dependencies block affected imports.

- In an empty project preview the initial active versions. In an existing project importing a dependency alone never switches an active version. Require a separate, explicit decision to activate an incoming shared block. Show affected followers and unaffected pins under PROJ-05, including uses outside the imported selection.
- If an incoming follower would run a different local revision, show both resolutions. Let the analyst explicitly accept the local version, review the incoming update or skip the affected item. Preserve the sender's snapshot for comparison. Never silently turn a follower into a pin or change an existing pin. Preserve dataset pins.
- Show the final selected count and decisions. **Confirm import** applies the reviewed batch once.

Recheck the project, active revisions, draft bases and group assignments against the preview. If stale, refresh the comparison and retain drafts. Commit snapshots, parent links, reference policies, resolved dependencies, active selections, group changes and the import receipt atomically. Record selected actions and resulting revisions. Cancel or failure leaves the project intact. Retrying the same accepted operation must create no duplicate revisions, copies or groups. Import never launches the target.

### XLSX-01 · Export without an input workbook

Export a project, group, selection or run. A definition export uses current saved revisions. A report uses the chosen run's frozen revisions, group labels and order, even after subsequent edits. Create one sheet per included group in project order and one row per case in case order. Generate legal, collision-free sheet names deterministically and retain original names in the YAML.

Write these exact headers in row 1 in order. Format cells as wrapped literal text, including leading zeroes and strings beginning with formula characters.

| Column | Contents |
|---|---|
| A · TCID | Project case ID |
| B · Req ID | Optional, blank when absent |
| C · Test case name | Title of the exported revision |
| D · Description | Optional business context |
| E · Pre-condition | Prerequisites on separate lines |
| F · Test steps | Numbered manual instructions, one per line |
| G · Expected | Numbered expectations using the corresponding instruction numbers |
| H · Actual Result | RUN-03 outcome and sanitized observation or reason. Use Not executed for a definition export. Include the relative results path in a report. |
| I · YAML | Versioned portable case, reference policies and exact resolved dependencies |

Use the reviewed step boundaries, wording, bindings and execution order from the same resolver for preview, workbook, Markdown and reports. Number each saved step once. Actions and checks within it share that number. Keep multiple expectations on separate lines with the same number. Resolve explicit links by stable ID within the occurrence. For a block saved as one case step, use the case instruction once. Show constituent instructions of multi-step blocks beneath the parent with the editor's nested numbers, such as 2.1 and 2.2. Never repeat an instruction for the reference and its single underlying step.

Preserve manual steps. Identify disabled steps in review and omit them from executable instructions. Use actual line feeds within cells. For multiple dataset rows, label each row's instructions and expectations with the same row key and summarize the outcomes in H. Keep evidence linked to its step and operation.

| Test steps | Expected |
|---|---|
| 1. Sign in with an administrator account.<br>2. Open account settings and check the available account types. | 1. The heading reads “Dashboard”.<br>2. The only options are Administrator and Standard user. |

### XLSX-02 · YAML cell contract

A row contains one YAML mapping. The following complete example checks the practice login page before sign-in. The workbook format and the enclosed definition have independent version numbers. Definition schema 2 groups ordered operations into numbered steps. Read schema 1 through §8.2.

```yaml
formatVersion: 2
group:
  name: Login
  order: 1
  sheet: Login
caseOrder: 1
case:
  schemaVersion: 2
  kind: case
  uuid: 9a7b3c21-3a65-4e51-8c82-16307b60b721
  id: "0007"
  name: Sign-in page is available
  revisionId: b8605fad-e6f3-4f82-a379-03c3a0dc880d
  sections:
    - id: login
      name: Login
      steps:
        - id: verify-login
          enabled: true
          instruction: Open the login page.
          expected: The Sign in heading is visible.
          operations:
            - id: open
              kind: action
              enabled: true
              action: goto
              value: "http://127.0.0.1:5174/login"
            - id: heading
              kind: assert
              enabled: true
              target: {role: heading, name: Sign in}
              property: visibility
              operator: visible
dependencies: []
resolutions: []
assets: []
history:
  - entityId: 9a7b3c21-3a65-4e51-8c82-16307b60b721
    revisionId: b8605fad-e6f3-4f82-a379-03c3a0dc880d
    parentRevisionIds: []
```

- `group.order` and `caseOrder` are one-based positions. `group.sheet` records the actual exported tab name.
- `history` follows TEAM-04 for the case and all included block and dataset revisions. A historical report carries ancestry only through the revision it reports.
- `dependencies` contains the complete transitive block and dataset snapshots. Block operations retain their occurrence ID, portable block ID, inputs and follow policy or explicit revision pin. `resolutions` maps each occurrence path to the exact exported revision. Validate agreement with pins, paths and snapshots. Validate each row independently, then deduplicate identical revisions across rows. The workbook alone must recreate an ordinary evidence case in an empty project.
- `assets` inventories required baseline PNGs by `assetId`, `sha256` and `mediaType`. Resolve against verified local assets. When missing, identify the affected cases and offer the full ZIP import containing those assets. Ordinary run images stay in reports.
- Review destinations and non-sensitive test data before sharing. Omit vault values, private local names, vault mappings, approvals of destinations, cookies, machine paths and traces. Preflight cell limits before writing. If a cell exceeds the supported size, name the sheet, case and column and offer ZIP plus standalone documents. Never truncate or publish a partial workbook.

### XLSX-03 · Import and update behavior

**Read and preview.** Require a `YAML` header and a valid envelope per nonempty case row. Other recognized columns may be omitted or blank. If supplied, TCID must match `case.id` exactly. YAML owns executable steps and business metadata. Flag differing display metadata, regenerate instructions on export and ignore incoming observations. Explain that legacy prose-only files require recording or authoring the case in Atomy first.

Validate all tabs before writing. Identify errors by sheet, row, column and definition path. Reject formulas, duplicate recognized headers, duplicate TCIDs anywhere in the file, malformed YAML, unsupported versions, unresolved dependencies, inconsistent occurrence paths and contradictory identities. Apply POC DATA-01 parsing restrictions and bounded archive handling. An invalid workbook blocks the transaction. An unbound credential reference or unapproved origin blocks use, while import can proceed.

**Assign groups.** When the tab matches `group.sheet`, use the original group name. Otherwise preview the renamed tab as the group. Reuse matching project groups. For an empty project, reproduce the exported order. In an existing project, append additions in workbook order and show moves of existing cases as separate, explicit choices. Organizational moves create no case revision.

**Review and commit.** Apply TEAM-01 through TEAM-04 across all sheets in one preview. Show sheet and row alongside each case. An existing TCID qualifies for a routine update only when the entity matches and the incoming revision descends from the active version. A separate organizational move never implies approval of a definition change.

### DOC-01 · Manual instructions and evidence output

Export `Instructions.md` independently for any saved selection, including cases with no Req ID, source workbook, run or saved value. Include title, TCID, revision, description, preconditions, section and block boundaries, row labels, expectations and which checks take a screenshot.

A reviewed report folder contains `Test-Results.xlsx` and collision-free group/case directories with `Instructions.md`, `Results.md` and safe screenshots. Include all selected cases, including failures and unexecuted cases. Link evidence by full occurrence and row. Retain reasons for missing images. Use relative paths that work after moving the folder offline. Preserve the source file. Show the folder’s path after an export with **Open folder** beside it.

### PKG-01 · Executable ZIP exchange

Retain POC PKG-01 through PKG-04 and IMP-01 through IMP-06 for package integrity, safe staging and reviewed exchange of cases, blocks, datasets, suites and whole projects. Include group metadata, exact dependencies, approved images and checksums. Use TEAM-01 through TEAM-04 for case, block and dataset decisions in both single-case and graph ZIPs. Retain the existing whole-revision review for suites.

ZIP format 3 carries the TEAM-04 history list, reviewed NAV-01 destinations, grouped operations, block policies and resolutions, suite membership and opaque credential references. Preserve CRED-01 privacy rules and review suite membership against the recipient's saved cases. Validate destination fields explicitly in both single-case and graph packages. Keep legacy relative navigation readable under §8.2. Approval and credential bindings are local to the recipient. The recipient can edit a destination in a new revision before use.

## 8. Technical foundation and compatibility

### 8.1 Architecture

Retain the TypeScript workspaces, React manager, local Node service, SQLite library and Playwright runner. Use authenticated loopback communication and framework-independent target instrumentation. The target needs no source integration.

```mermaid
flowchart TD
  M["Project manager"] <-->|"Authenticated commands and status"| B["Local backend"]
  O["Browser recorder controls"] <-->|"Authenticated authoring commands"| B
  T["Target document"] -->|"Interaction and selection proposals"| C["Playwright controller"]
  C <-->|"Validated events and commands"| B
  C -->|"Confirmed actions"| T
  B <--> L["Project library and assets"]
  B <--> V["Atomy local vault with platform protection"]
  B --> P["Resolve definitions and freeze plans"]
  P --> R["Isolated execution"]
  R --> H["Run history and evidence"]
  P --> D["Instruction renderer"]
  D --> E["Workbook and documents"]
  H --> E
  X["Workbook or ZIP import"] -->|"Validate and preview"| B
```

Prove the browser integration in the first delivery increment. Demonstrate authenticated recorder controls isolated from page scripts, continuity across navigation and clean evidence. Treat DOM styling isolation as presentation only. Verify the actual Playwright binding source at the controller. Use a single resolver for setup, execution and exported instructions. Keep secrets out of frozen plans and resolve them only for authorized fills and masking.

Use a common draft service for both editors. Retain the publication base and pending definitions with the draft. Commit revisions, links and new groups in a single transaction with an idempotent save identity. Track block usage by project, owner and occurrence. Keep immutable definition content separate from the resolved revision graph captured for each run or export.

### 8.2 Migration and data integrity

- Map each existing SQLite workspace to its own project, preserving definitions, immutable snapshots, source workbook data, drafts, asset references and run history. Group formerly imported cases by source worksheet where available. Place other cases in Ungrouped and retain existing case sections and suites.
- Preserve all existing POC block and suite pins. Apply the new follow defaults only to new references and saved selections. Read legacy flat steps in order, preserving IDs, linked expectations, evidence and instruction boundaries. Where no grouping exists, represent each legacy item as a step with one operation. Migrate on edit without rewriting original revisions or evidence.
- Read legacy workbook envelopes v1 and ZIP formats 1–2 through the migration path. Mark missing parent information as unknown for migrated snapshots and legacy imports. Preserve any already verified links. Never infer parentage from consecutive local numbers or dates. The first new edit records its actual base even if that base has unknown parents. An incoming update with a verified path to the local revision can still be recognized.
- Cases and reusable entities with a relative start path need a saved explicit destination to use the new run entry point. Preserve their original revisions and let the user supply or confirm the destination in the migrated draft. A verified legacy profile can supply the proposed origin. Show cases needing a destination in the project view. Require confirmation of the correct destination and retain historical execution data.
- Map legacy `qa.username` and `qa.password` references to independent portable references. Prompt for local bindings under CRED-01 on use. Never infer or persist the POC's session-only values.
- Scope every lookup and mutation, including dependencies, drafts, credential metadata, revision imports and runs, to its owning project. CLI commands must identify the project when a store contains several. Preserve the single-project default. Support portable definitions with the same original identity in independent projects using project-local storage identities or consistent reference remapping.
- Version changes to the store, definitions, workbook row envelope and package formats. Preserve original bytes before migration, validate the complete target graph and make migration and imports transactional. Unknown or invalid content must have an actionable diagnostic. Existing files that cannot be migrated remain recoverable.

### 8.3 Existing capabilities

The POC at `b558b47` provides the following starting point for the MVP.

| Capability | Existing foundation |
|---|---|
| Recording and replay | Implemented. Reuse event capture, ordering and clean replay with the new browser controls. |
| Assertions and screenshots | Implemented. Reuse structured checks, masking and visual comparisons. Replace separate screenshot steps and framing under SHOT-01. |
| Blocks and datasets | Implemented. Reuse pinned references, typed inputs, expansion and row selection. Add follow policies and impact review. |
| Versioning and persistence | SQLite storage, drafts, immutable revisions and local history exist. Add portable parent links and preserve both sides of a combination. |
| Team collaboration | New work builds on reviewed ZIP import. Add ancestry comparison, readable differences and selective combination across both formats. |
| Workbook import/export | Requires changes. The existing reader and writer support the eight-column POC template. The MVP adds YAML, group sheets and reviewed updates. |
| Batch execution | Existing suite planner and runner support multiple cases. Add named selections following current cases, progress, cancellation and aggregate results. |
| Project management | Requires expansion. Workspaces already scope case IDs. The MVP adds project switching, organizational groups and ownership checks. |
| Browser overlay | Substantial new work. The POC highlights elements in the browser and hosts authoring controls in the manager. |
| Secure credential persistence | New work. The POC keeps a single account in memory for the session. |
| Stateful re-recording | Substantial new work. Range replay and step replacement exist separately. The MVP must stop before the edit and hand the live page to the recorder. |

### 8.4 Implementation review

These historical findings describe the POC before MVP implementation. P0 covers recording and editing a case end to end. P1 completes collection runs and exchange. Both priorities are required for release.

| Priority | Observed gap and affected workflow | Smallest change to reuse the POC |
|---|---|---|
| P0 · PROJ | The [launcher](../../packages/backend/src/cli.ts) selects the first workspace. Two projects in one store cannot be chosen independently. | Use the [workspace store](../../packages/backend/src/workspace-store.ts) with explicit project selection, group membership and ownership checks on every lookup, including UUID access. |
| P0 · TEAM storage | The [revision tables](../../packages/backend/src/workspace-store.ts) record local numbers and imported IDs without parents. Two local histories cannot establish who edited which shared revision. | Persist parent links alongside immutable snapshots from the first MVP save. Separate local publication numbering from storage of incoming history. |
| P0 · REC-01–03 | [EditorApp](../../packages/gui/src/EditorApp.tsx) inserts screenshots directly but buffers recorded actions until Insert. A screenshot can precede its triggering action. | Route the [recorder session](../../packages/backend/src/recorder-session.ts), checks and captures into one sequenced [draft](../../packages/core/src/case-draft.ts). Adapt [field review](../../packages/gui/src/workspace/RecordingPanel.tsx) for Save Step and share [properties](../../packages/gui/src/workspace/PropertiesPanel.tsx) across editors. Retain [step controls](../../packages/gui/src/workspace/StepList.tsx) for grouped operations. |
| P0 · REC-04 | [Range planning](../../packages/core/src/run-plan.ts) includes the selected step and can fall back to the full case for a missing ID. [Run execution](../../packages/backend/src/runner.ts) closes the page. | Add an exclusive, occurrence-aware boundary and a live handoff for authoring. Cover missing boundaries and repeated blocks alongside [diagnostic ranges](../../tests/e2e/diagnostic-ranges.spec.ts). |
| P0 · CRED | The [target controller](../../packages/backend/src/target-controller.ts) ignores the binding source. [Definitions](../../packages/core/src/definition.ts) and [step execution](../../packages/backend/src/step-execution.ts) assume one credential pair. | Separate trusted commands from [capture events](../../packages/backend/src/instrumentation.ts). Resolve independent opaque references across validation, filling and [masking](../../packages/backend/src/capture.ts). Version the definition schema for new bindings. |
| P0 · NAV / BROWSER | The [editor server](../../packages/backend/src/editor-server.ts) requires an open controller profile. Both browser launch paths select Chromium with Chrome for headed use. | Resolve the start per expanded row. Use one browser configuration for setup, recording and replay. |
| P1 · RUN | [Suites](../../packages/core/src/suites.ts) already expand rows. The [report formatter](../../packages/backend/src/report-text.ts) labels every mixed non-passing set Failed. | Reuse suite planning for ad hoc selections. Store all planned members and share RUN-03 aggregation across runner, history and reports. |
| P1 · TEAM review | The current [package review](../../packages/gui/src/workspace/CasePackagePanel.tsx) compares two definitions. Independent edits require a shared starting point. | Extend the preview with shared-version comparisons, per-change choices and a validated combined result. Use [format version checks](../../packages/core/src/versioning.ts) for legacy exchange. |
| P1 · XLSX / DOC | The [reader](../../packages/backend/src/workbook.ts) requires the POC template. The former `workbook-import.ts` created manual prose steps (see the [current workbook reader](../../packages/backend/src/definition-workbook.ts)) and skips changed IDs. [Export](../../packages/backend/src/results-workbook.ts) requires Req ID and favors original wording. | Validate the envelope through [definition I/O](../../packages/backend/src/definition-io.ts), stage revisions together and render [documents](../../packages/backend/src/report-documents.ts) and [reports](../../packages/backend/src/report-export.ts) from the frozen selection. |
| P1 · PKG | [Single-case ZIP](../../packages/backend/src/case-package.ts) requires relative paths. [Graph ZIP](../../packages/backend/src/graph-package.ts) rejects absolute URLs. Both conflict with NAV-01. | Share reviewed URL and credential reference validation across workbook and ZIP import/export. Retain the legacy reader and [graph reconciliation](../../packages/backend/src/graph-import.ts). |

## 9. Acceptance criteria

Use the [Vite React practice app](../../fixtures/vite-react-app/README.md) on two origins, the [static harness](../../tests/e2e/harness.spec.ts) for full document navigation and synthetic accounts. Test two projects in one store for isolation and two independent stores for exchange. Verify negative scenarios by observing the specified failure and its effects. For story scenarios, provide resettable fixture states for an already-signed-in redirect, the administrator badge, account settings and its option variants, registration fields and the renamed sign-in control. Add any missing fixture states alongside the milestone that first exercises them.

| ID | Exercise | Required result |
|---|---|---|
| MVP-01 | Launch without a URL or workbook. Create the same TCID in two projects. Move a case and remove its group. Switch projects during authoring. | Start on Projects with centered New project. After creation verify Back to projects, list rows, reopen and the three project tabs. Drafts, blocks and run history stay with the owner. The move preserves revision and pins. |
| MVP-02 | At 1280 × 720, record *Check account types* per §1.2. Pick Sign in by Ctrl+click and keyboard, cancelling each before clicking normally. | Neither pick submits. Step 1 includes one navigation, two bound fills, one click and one check that takes a screenshot. Save Step stages *Login* without executing it again. Step 2 contains only the settings operations. Review shows two instructions. Save publishes one case and one block with one reference without leaving the browser. Confirm automatic capture after Step 1, preserved action wording and immediate Run from Cases without repairs. |
| MVP-03 | Add a check with a screenshot between actions, click **Take Screenshot** and pick an element while a panel is expanded, then force a failed preview. Navigate across SPA and document transitions. | Correct chronological order, clean images, stable scroll positions, the check kept with a stated reason after a failed preview and one event per subsequent action. |
| MVP-04 | Replace Open customer after login and search. Repeat with a failing prefix, invalid boundary and replacement of the first navigation. | Handoff shows matching results with zero customer opens. A failed prefix pauses for manual correction. An invalid boundary executes nothing. An empty prefix permits new navigation. Cancel or Undo restores the original steps and links. |
| MVP-05 | Create separate email, password and sensitive PIN values in the recorder. Rename, restart, use, reveal, edit and revoke. Attempt an unauthorized fill from a page event and a different frame origin. | Each approved fill records once without submission. Rename preserves mappings. Approved replay needs no per-run prompt. Reveal and edit require authentication. Revocation stops dependent work. The bridge exposes no vault operations. Synthetic secrets are absent from recorder traffic, project files, logs, images and exports. |
| MVP-06 | Run two destinations with the recorder closed. Start one via a block. Try a missing start and unexpected redirect. | Each valid case uses its own destination. The invalid cases report Blocked and perform no later fills. |
| MVP-07 | From application Settings configure a detected browser and viewport, switch projects, record, prepare a replacement and replay. Make the browser unavailable. | All paths use the configured profile. A missing browser produces a remedy and zero launches of a substitute. |
| MVP-08 | Group A contains a two-row case followed by a single-row case. Group B contains one case. Select the two-row case and B's case across a filter. Run B's case, the selection, group A and all. Force the first dataset row to fail. | The runs schedule 1, 3, 3 and 4 isolated row executions respectively. The second row and later cases still run. Moving a case between groups after launch leaves the active batch membership fixed. |
| MVP-09 | Export before and after a run with `0007`, blank Req ID and two linked expectations. Move the case after running and export the old run again. | Nine exact headers, literal ID, real line feeds and matching numbers. Old group and revision survive in the report. Relative evidence links work offline. |
| MVP-10 | Round-trip two groups sharing a pinned block. Import Bob's direct edit of Alice's v4 while Alice still has v4 active. Repeat after a local v6. Test duplicate rows, missing YAML, invalid pins and an interrupted commit. | The first update creates v5 once. Reimport keeps v6. Invalid files identify affected cells. The transaction publishes all accepted changes or none. |
| MVP-11 | Expand a two-step block used twice. Duplicate, move and delete a whole occurrence. Detach the second original and edit its address. Use Edit shared block on the first and record over a child. | Counts, nested numbering, usage, policy and read-only children are visible. Local edits affect only the chosen use. Detached steps have independent IDs and links. Setup targets the correct occurrence. Shared changes require separate impact review. Result links open the correct occurrence. |
| MVP-12 | Replay a check inside nested scrolling areas and after content shifts. Cover its element, make it taller than the screen, fail the check and change a visual profile. Show a saved value that cannot be masked. | The picture shows the exact element the check tested. A picture that cannot be taken fails the step with the reason, a failed check still keeps a picture, unsafe capture is suppressed and an incompatible visual comparison yields Needs review. |
| MVP-13 | Migrate a POC store with relative starts, drafts, imports, block references and prior reports. Interrupt migration and retry. | Earlier content remains recoverable. Destination and credential requirements are visible. Confirming them enables replay without rewriting historical reports. |
| MVP-14 | Disconnect during an unconfirmed edit. Crash after Save Step with a pending block, then repeat while replacing a step. Recover once, discard once and retry after a checkpoint failure. | Recovery opens review at the last confirmed step with no raw values, automatic replay or duplicates. Original content remains available. Late events are ignored. A failed checkpoint leaves a retryable draft. Publication or discard clears recovery data. |
| MVP-15 | Run manual-only, evidence-only, disabled-check and diagnostic cases. Mix a passing row with a blocked row. Cancel after a case completes with another active and one queued. | The first four are Incomplete. The mixed case is Blocked. Cancellation preserves the completed outcome, marks the active case Cancelled and the queued case Not executed. UI and reports agree. |
| MVP-16 | Import the YAML-only example, then a different-UUID match on its TCID. Change a local revision between preview and commit. Try reusing a revision UUID for altered content. | The example opens as `0007`. A different UUID sharing the TCID offers Keep mine or copy only. Stale preview and inconsistent revision identity produce zero writes. |
| MVP-17 | Exchange a case with credential references, absolute URL and visual baseline via ZIP. Try the workbook alone in a clean project and a case exceeding cell capacity. | ZIP restores exact pins and verified assets. The recipient confirms local bindings and destination. Missing assets and oversized cells identify the affected cases and provide a usable ZIP route. |
| MVP-18 | Save, edit, restore and duplicate a case. Repeat edits on a block and dataset. Restart after each publication. | New entities have no parents. Edit and restore point to the previously active revision. Duplicate starts independent history. A retried save produces one revision. |
| MVP-19 | Share Alice's v3 as Bob's v1. Let Bob save twice and return only his latest version. Try the identical file, a prior version and a historical report after a local edit. | The missing intermediate snapshot does not hide a direct update. The accepted revision retains its portable identity. Repeats and older files cause no rollback. Labels and timestamps never determine precedence. |
| MVP-20 | Perform §1.2 steps 6–7 with workbook outbound and ZIP return, then reverse formats. Have both analysts add a step at the same position. | Both edited is visible. The analyst chooses the order. The combined case replays both additions once, both parents open in History and Bob sees an update. Reimport of either parent creates no revision. |
| MVP-21 | Change the same expected value on both sides, move a step and change whether the same check takes a screenshot. Exercise Keep mine, Use incoming, copy and selective combination in separate projects. | Differences distinguish moves and edits. Unresolved choices block publication. Each decision produces only its previewed result. A stale preview or cancellation preserves drafts and both original histories. |
| MVP-22 | Independently edit a shared block input and the same dataset cell. Return the changes with cases using different pins. | Each conflict is reviewed once per revision. Incompatible bindings or missing rows identify affected cases. Old consumers keep exact pins until upgraded and replay their original data. |
| MVP-23 | Import a legacy file with unknown parents, a valid graph missing shared snapshot content, then files with cycles, contradictory parents or a cross-entity link. | Unknown history requires review. Supplying the shared snapshot enables comparison. Invalid graphs fail before any writes. A new edit based on a legacy snapshot retains a verifiable parent. |
| MVP-24 | Create a project and open the browser with and without a default URL. Explore before Record, pause, resume, stop and discard. Repeat in Block mode. | No setup form or recorded exploration. Exactly the REC-01 controls appear in each mode. The selector stays locked during recording and review. Screenshots and Save Step disappear while paused. The chosen starting page survives replay. |
| MVP-25 | Cancel the Save Step dialog, resolve a block-name collision, save a pending step and try all three unfinished-step choices at Stop. Force final save failure, retry and separately discard. | Correct pending data in place. A confirmed Visible or Text equals check survives reload with no further prompt. An actual wording conflict has working keep, edit/confirm and reset paths. Operations stay ordered. Only explicitly saved steps enter review. No partial case, group or block appears. Retry publishes once. Discard clears all staged content and preserves explicitly saved vault values. |
| MVP-26 | Insert *Login* while already signed in, so Email fails. Sign out manually, resume and reinsert. Also record and insert a two-step current-page block. | Error identifies the action and page. No reset, automatic retry, partial entry or corrective clicks. Successful insertion adds one reference and waits for Save Step. The case keeps its own opening page. Neither block navigates or reloads the page. |
| MVP-27 | Perform the §1.2 badge insertion in the browser and the link check insertion entirely in the editor. Reorder by pointer and keyboard. Repeat with Save as Block, cancel and undo. | Only Login runs for setup. One new pending step appears at the boundary. Editor-only work opens no target. Final order is Login, link, badge, settings. Checks and evidence move with their step. Only a confirmed final save publishes new blocks. |
| MVP-28 | Publish a shared edit with 34 following cases and three pinned cases. Cancel first. Repeat via incoming workbook and ZIP with nested users outside the selection. | Impact is visible before local or incoming activation. Cancel changes nothing. Only affected followers need a rerun. Pins, detached copies, in-flight runs and old reports retain their original content. |
| MVP-29 | Save a filtered selection across two groups as a suite. Add a case to one group, revise a member and launch the suite. Edit membership and revise a block mid-run. | The group includes the new case. The suite keeps its chosen identities, uses current saved versions at launch and freezes them. Subsequent changes apply to the next launch. Case groups stay intact. |
| MVP-30 | Import ten cases sharing Login into a project with unrelated same-name values. Run them, bind one existing and one new value and run again. | No private names or secrets travel. First run lists both requirements once with site, fields and uses. Matching names grant no access. Confirmed mappings persist and the second run reuses them. |
| MVP-31 | Check exact dropdown options against reordered, missing, extra and duplicated labels. Enable ordered comparison. Export the two-step case and import it again. | Unordered comparison accepts only the same labels and counts. Ordered mode detects a swap. Differences identify labels. Selection is unchanged. Preview, workbook, replay and report retain two numbered instructions and their linked expectations and evidence. |
| MVP-32 | Mark Pause before on an operation inside a step. Replay interactively, run a suite and export. | Only diagnostic replay pauses. The breakpoint adds no step, workbook text or suite interruption. |

#### Coverage of the [MVP user story](Atomy-MVP-User-Story.md)

| Story section | Primary requirements | Acceptance scenarios |
|---|---|---|
| 1 · Explore before recording | PROJ-01, NAV-01, REC-01 | MVP-01, MVP-24 |
| 2 · Save credentials in context | REC-02, CRED-01, CRED-02 | MVP-05, MVP-30 |
| 3–4 · Save Login and finish the case | REC-03, REC-05, CHECK-01, SHOT-01, XLSX-01 | MVP-02, MVP-03, MVP-14, MVP-25, MVP-31 |
| 5–6 · Insert or record a standalone block | PROJ-05, NAV-01, REC-03 | MVP-06, MVP-26 |
| 7–9 · Edit, insert, reorder and detach | PROJ-02, PROJ-04, PROJ-05, REC-04 | MVP-04, MVP-11, MVP-27 |
| 10 · Run selections and save suites | PROJ-03, PROJ-06, RUN-01–03 | MVP-08, MVP-15, MVP-29, MVP-32 |
| 11 · Publish a shared fix | PROJ-05, TEAM-04, RUN-03 | MVP-11, MVP-13, MVP-28 |
| 12 · Share and combine changes | CRED-01, TEAM-01–04, XLSX-01–03, PKG-01 | MVP-10, MVP-17, MVP-19 through MVP-23, MVP-30 |

#### Usability checks

Run these checks at 1280 × 720 and 100% zoom with the practice app. Repeat replacement and issue review near the end of a 50-step case. Repeat the manager checks with 100 cases in several groups. For isolated gesture counts use approved origins and preconfigured values. Test first-use setup separately in MVP-05 and MVP-30. Count each button, menu choice or keyboard activation once. Count a modified click as one gesture. Measure the listed click budgets on the pointer path and verify the same outcomes by keyboard. Record typing time separately.

| First milestone | Starting point and task | Proposed acceptance target |
|---|---|---|
| M1 | Recording, unique heading visible. Add a visibility check with a screenshot. | Three gestures (Ctrl+click, Take a screenshot and Add check), or two from the strip (Take Screenshot and a click on the element). No page movement, manager visit or extra confirmation. |
| M1 | Pick an element near a viewport edge and inspect the panel. Move the strip away from a covered control, then pick and cancel using the keyboard. | All choices and the confirmation control remain reachable. Focus returns predictably. Zero target activations or recorded steps from these gestures. |
| M2 | Open an empty project on Cases. Begin exploring with no URL or saved case. | One Open browser activation. Enter an address on the start page. Record is immediately reachable. No manager scrolling or setup wizard. |
| M3 | Finish recording the six operations in Step 1 of MVP-02. Save as Block and continue recording. | Save Step opens the dialog in one activation. Name and start appear on checking Save as Block. Confirmation returns to the compact active strip on the dashboard with zero Resume gestures. No manager visits through final Save. |
| M4 | With an operation selected in a valid single-row case, replace one click. | Record over prepares the live page. Save Step and Stop return to the changed step with Save and Undo reachable without scrolling. No setup clicks appear in the step. |
| M4 | Review pending typed values in Save Step and repair a broken link in the editor by keyboard. | Issues are reachable directly. Focus the first problem and use Next issue when several remain. Save becomes available in place. |
| M5 | Check cases across groups, hide one with a filter, run the selection and open a failure. | Selection and hidden counts stay visible. The failure shows expected, observed and Edit failing step together. One activation opens the matching current step. |
| M6 | Import the TEAM-02 sample and review both conflicts with the keyboard. | Review conflicts goes directly to the two decisions. The analyst can compare, order changes and confirm without reading YAML or opening the other 57 cases. |

Capture interaction counts, window switches and scroll positions during browser verification. Capture and visually inspect the implemented manager, strip, side panel, timeline, review and recovery states against the [designs](../../designs/README.md). Fix clutter, ambiguous next actions, clipping, obscured focus and unreachable remedies, then recapture and inspect the same states. Keep safe before/after images and findings separate from target evidence. Automated assertions alone cannot pass this review. During §9.2, time the first login recording and one replacement from the initial recorder action to saved acknowledgment. Report setup replay time separately and note any point where the analyst needed help. Use those observations to establish a timing baseline on the review machine.

### 9.1 Regression and release evidence

Retain the POC regression coverage for revisions, validation, assertions, screenshots, masking, blocks, exchange, reporting and recovery. Update scenarios whose UI or inputs changed under §1.1. Map each MVP ID to actual checks and artifacts. The [POC evidence collector](../../scripts/acceptance-evidence.mjs) currently counts AT/FW identifiers. Record MVP coverage explicitly for the new build.

Run `npm run typecheck`, `npm run test:unit`, `npm run test:e2e`, `npm run build:app`, `node scripts/check-portable-launch.mjs`, `node scripts/check-independent-start.mjs` and `npm run check:kit`. Exercise a clean install and migration. Record the candidate revision, fixture identity, browser profile, exact commands, results and evidence links. Failed, skipped, blocked or missing required checks keep acceptance open.

### 9.2 Hands-on review

Supply the candidate, practice app, instructions and report. The user personally performs §1.2, including recording, correcting a step, inspecting evidence, restarting with saved values, running a collection and resolving independent edits and verifying the returned combined case. Record **Approved** or **Changes requested** for that build with reviewer, date and feedback. After passing checks, a missing decision means **Awaiting user approval**. Retest changes and obtain renewed approval for the updated build. The [POC §9.4 decision](../poc/Playwright-QA-Builder-Spec-v0.3.md#94-user-review-and-approval) belongs to its original candidate.

## 10. Scope and delivery

### 10.1 Proposed milestones

Organize the MVP as one plan. Each milestone delivers a workflow an analyst can try, with a reproducible starting state and a failure case. The **Requires** column identifies the earlier capabilities needed. For example, collection runs and workbook exchange can be tested independently once saved cases and shared blocks are available.

| Milestone | Requires | Starting point and demonstration | Exit checks |
|---|---|---|---|
| M1 · Record a first check | POC | Use a temporary workspace with an empty case and the practice sign-in page. In the browser, record navigation, pick the heading, add a visibility check that takes a screenshot, use Save Step and publish one instruction. Replay it. Record parent links from the first save. | The clean replay passes. A wrong expectation fails. Verify one event per action, navigation recovery, clean images and rejection of privileged page requests. MVP-03 and the recorder boundary in MVP-05. |
| M2 · Manage projects and destinations | M1 | Begin with an empty store. Create a project, open a browser immediately, explore, create a second project, organize cases and configure the browser. Run saved cases on two origins with the recorder closed. | Reopen both projects with the same TCID. Verify isolation, correct starts, controls, movement between groups and revision ancestry. MVP-01, MVP-07, MVP-18 and MVP-24. |
| M3 · Record and reuse sign-in | M2 | Create saved values while recording. Save Login as a block within the two-step case. Reuse it after a failed insertion. Record a current-page block. | Verify atomic publication, discard, recovery, approved replay, masking, revocation and option comparisons. MVP-02, MVP-05, MVP-12, MVP-14, MVP-25, MVP-26 and the recording portion of MVP-31. |
| M4 · Edit a case in context | M3 | Load saved login, registration and customer search cases. Add and move steps in the editor and browser. Detach one use, edit another as shared and replace a click after setup. | Verify exact handoff, failed setup, repeated occurrences, pins, cancellation, recovery during replacement and diagnostic pause. MVP-04, MVP-06, MVP-11, MVP-27, replacement in MVP-14 and local portions of MVP-28 and MVP-32. |
| M5 · Run collections | M4 | Seed the groups in MVP-08. Run one case, a selection, a group and the project. Save a custom suite, revise a case and compare two suite runs. | Verify counts, frozen versions, row isolation, cancellation and mixed outcomes in history and the CLI. MVP-08, execution in MVP-15, MVP-29 and suite behavior in MVP-32. |
| M6 · Exchange and combine team edits | M4 | Use two clean projects. Export instructions and a workbook before any run. Bind missing values, return a direct update, then independently edit a case, shared block and dataset. Exchange a ZIP with a baseline. | Verify ancestry, impact review, selected changes, safe reimport and rejection of stale decisions or malformed files. MVP-10, MVP-16, MVP-17, MVP-19 through MVP-23, incoming updates in MVP-28, MVP-30 and export checks in MVP-31 and MVP-32. |
| M7 · Deliver reports and upgrade existing workspaces | M5, M6 | Use a copy of a POC store and a fresh installation of the packaged build. Migrate the copy, execute a mixed batch and open the moved report offline. | Compare historical revisions, pins, UI, workbook, Markdown and evidence. Interrupt migration and retry. Verify independent launch and the practice kit. MVP-09, MVP-13, report agreement in MVP-15 and MVP-31 and legacy migration in MVP-23. |

For each milestone, supply reset instructions and synthetic inputs so its demonstration can be repeated without replaying earlier demonstrations. Cover decisions such as revision matching and verdict aggregation with unit tests. Verify interactions in the browser and migration against disposable stores. Include the [usability checks](#usability-checks) starting at the indicated milestone. Keep the commands, source revision, outcomes and evidence with the relevant implementation tasks.

Within M6, verify the classification rules with saved histories first, then test the review UI, then exchange the results between independent stores. Each comparison must produce the same decisions through either file format.

After all milestones, run the complete §9 suite against one candidate and perform the §9.2 hands-on review. Earlier demonstrations supply feedback during development. The final candidate requires its own approval.

### 10.2 Scope decisions

**Review assumptions.** Use the [story's proposed defaults](Atomy-MVP-User-Story.md#decisions-to-review-before-updating-the-mvp-spec) for final save, crash recovery, diagnostic pauses, starting pages, vault access, suites and shared updates. The authentication prompt for revealing or editing saved values remains open. Verify platform support on the deployment machines and validate the worksheet layout with a representative team workbook.

Preserve datasets, legacy pinned suites, visual comparisons, CLI and ZIP exchange. Keep advanced configuration accessible on demand. Defer custom workbook mappings, step-per-row layouts, central accounts, live coauthoring, automatic synchronization, fully automatic merging, branch management, arbitrary scripts and additional recording engines. PYSX was removed in `4af4f6f` and stays outside MVP scope.
