# Atomy — MVP product and technical specification

**Draft 0.1 · Revised 18 December 2026 · For product review**

## 1. Product outcome

A QA analyst can start with an empty project, record a test in the application under test, correct any step in context, run a group of tests and share the results. Atomy runs locally. The analyst needs neither a workbook nor a target URL to open the project manager. A colleague can import saved tests, bind local accounts and return edits.

### 1.1 Release priorities

| Where the analyst works | What they can do |
|---|---|
| Project manager | Organize cases and shared blocks, manage credentials and browsers, run selections, inspect history and exchange files. |
| Import review | See what changed, apply straightforward updates together and resolve independent edits in terms of steps, checks and test data. |
| Controlled browser | Record, pick elements, add checks, capture evidence, edit steps, replay setup and save. Stay in this window from Record through Save. |
| Offline documents | Read instructions and results, follow evidence links and transfer executable cases in a workbook or ZIP. |

The MVP revises the [POC specification](Playwright-QA-Builder-Spec-v0.3.md) based on hands-on feedback. This document governs MVP behavior where the two differ. In particular, it replaces the manager-only recording UI, session-only credentials, global target profile and prose workbook intake. Referenced POC contracts still apply for validation, framing, revision integrity and reviewed exchange. §9 defines acceptance for the new build.

### 1.2 Acceptance journey

1. Alice creates **Customer Portal**, adds **Login** and **Customers** groups, saves a test account and selects a browser.
2. In Login she chooses **New case**, names `LOGIN-001` and opens the practice login page. In the browser she starts recording, fills Email and Password from her account, clicks Sign in, checks that Dashboard is visible and takes a screenshot. **Stop → Save** publishes the case.
3. Alice extracts navigation through sign-in into a project block. In Customers she inserts that block in a new case and chooses **Record after**. Atomy runs the block and hands her the signed-in page. She records a search, opens a customer and checks the details.
4. To change which customer she opens, Alice chooses **Record over** on the open action. The browser reaches the populated search results and waits for her new choice. She records the replacement, reviews the following check, saves and runs the case.
5. After restarting Atomy she runs Customers, then the whole project. She exports the run as a report with Login and Customers sheets, instructions and evidence.
6. Bob imports the workbook into his project, confirms the destination, binds his own account and runs the tests. He adds an Account menu check to `LOGIN-001`. Meanwhile Alice adds another screenshot to her copy. Bob saves and returns the workbook.
7. Alice opens **Review conflicts**, sees both additions against their last shared version, places the check before the new screenshot and confirms the combined case. She replays it and sends it back. Bob sees one update with both changes. Their earlier runs still open the original definitions.

## 2. Project manager and domain model

### PROJ-01 · Startup and project lifecycle

Launch the standalone manager on loopback. Show **New project**, **Open project** and recent projects. A project has a stable ID, name and optional description. Support rename, switch and reopen. Project management, offline definition review, history and file exchange work without a running target.

Scope cases, groups, blocks, datasets, suites, drafts, credential mappings, runs and artifacts to their owning project. During authoring, finish or cancel the recording and acknowledge draft storage before switching. If storage fails, keep the draft open. A running batch stays bound to its launch project and remains visible there on return. Clear the previous selection and reject late events from a different project or recording session.

### PROJ-02 · Project navigation

Open a project directly to **Tests**. Keep **New case**, **New group**, selection count, run actions, import and export available as the collection scrolls. A new case opens in the selected group or Ungrouped at the root. Offer a generated, editable test case ID (TCID) and require a title before publishing.

| Area | Primary actions |
|---|---|
| Tests | Search and filter cases, select across groups, edit metadata, inspect steps and revisions, open the recorder, run or export. |
| Blocks | Create or open a project block in the recorder, inspect use across groups and review upgrades. |
| Runs | Follow or cancel a batch, open historical results, inspect evidence and export reports. |
| Settings | Select browser options and manage saved accounts. |

Show TCID, title, readiness, revision and last result in case rows. Show why a case needs attention and link to the affected field or step. Keep the case list and details independently scrollable. At 1280 × 720, creating a case and launching the selected case must be possible without scrolling the manager page. Support keyboard navigation and visible focus throughout, including import decisions and cancellation.

#### Tests view

The wireframes in §§2 and 4 specify control placement, hierarchy and behavior. Spacing and styling can adapt to the available width.

```text
Customer Portal ▾     Tests   Blocks   Runs   Settings             Import   Export
──────────────────────────────────────────────────────────────────────────────────
Groups      [+ New group]   [Search cases…      ]  [Run all]          [+ New case]
                            Customers · 2 cases    [Run group]
All cases       3           □  Case       Title            Readiness   Last run
Login           1           □  CUST-001   Open customer    Ready · v3  Failed
› Customers     2           □  CUST-002   Edit customer    Draft       —
Ungrouped       0           ──────────────────────────────────────────────────────
                            CUST-001   Open customer   [Open recorder] [Run case]
                            Steps   Details   History
                            1  Sign in · block v2
                            2  Open Customers
```

- Keep the project switcher and navigation at the top, groups on the left and cases in the remaining space. Selecting a row opens its details below the list. Keep the selected case header and actions pinned while its steps scroll. On a smaller window, details can occupy the list area with **Back to cases** restoring filters, scroll position and focus.
- **New case** opens an inline form with focus in Title, a suggested TCID and the current group. **Open recorder** creates the draft and opens the browser in one action. **Save draft** keeps the analyst in Tests. Put optional metadata in Details. A duplicate TCID keeps the form open with the title intact and offers another ID.
- Clicking a row inspects it. Only checkboxes change the batch selection. With checked cases, show a pinned selection bar such as **3 selected · 1 hidden** with **Review selection**, **Run selected** and **Clear**. Keep group and project scope explicit on their respective buttons. Show the resolved scope and counts before dispatch under RUN-01.
- Starting a batch opens Runs on that batch. Pin progress and **Cancel run** above the results. Selecting a failure shows the instruction, expected and observed values, evidence and **Edit failing step** together. Returning from the recorder restores that run and row. Keep the original result visible until the analyst chooses a newer run.

### PROJ-03 · Groups

Each case belongs to one flat, ordered group with a stable ID and a project-unique name. **Ungrouped** is permanent. Allow creating, renaming and reordering other groups, reordering cases and moving them between groups. Before removing a group, show how many cases will move and let the user choose a destination, defaulting to Ungrouped.

Membership determines browsing, run selection and worksheet placement. Moving cases or renaming groups preserves revisions, pins, readiness and history. Each case must establish its own setup. Use **section** for an ordered set of steps within a case and **suite** for an explicitly pinned sequence of case revisions.

### PROJ-04 · Definitions and revisions

A case has a stable UUID, project-unique text TCID, title, optional Req ID, description and preconditions, and ordered sections with stable step IDs. Trim outer whitespace from TCIDs, preserve spelling and leading zeroes, and compare the resulting strings exactly. Archived cases reserve their IDs. Separate projects can each own `0007`.

Autosave drafts separately from published definitions. The first Save publishes v1. Support compare, restore, archive and unarchive. Save checks the draft's base revision atomically. If another edit or import won, preserve the draft and open a comparison with the current revision. Retrying an acknowledged save must produce only one revision.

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

Create a block in the browser or extract consecutive steps. Preview which steps and links will move. On confirmation, replace the selection in the draft with one pinned reference. Allow typed inputs, navigation, actions, checks, screenshots and nested blocks. Every insertion gets its own occurrence ID. Show expanded steps read-only and offer **Edit source** or **Detach**. Detaching copies the expanded steps with independent IDs and local links.

All groups share the project's blocks. Publishing a block revision leaves consumers pinned until an analyst previews the differences and selects cases to upgrade. Each upgrade creates a new case revision. Apply the POC DATA-04 cycle, depth, size and binding checks. Resolve all references within the project, even when two projects have imported the same portable IDs.

## 3. Destination and browser settings

### NAV-01 · Case-owned navigation

After expanding pinned blocks and applying the selected dataset row, require the first enabled browser step to open an absolute HTTP(S) URL. A reusable block may rely on its caller's page. A saved case without a usable start can still be edited and documented. Show **Needs destination** before a browser run. Manual-only cases follow RUN-03.

- Open an approved URL in the authoring browser before Record, or start on Atomy's blank authoring page and navigate. For a new recording, capture exactly one initial navigation. Use the approved entry URL when redirects occur. Opening a page alone creates no steps.
- Later navigation can specify a new absolute destination or a root-relative path resolved against the current approved page origin. Keep a click or submission and its resulting redirects as one action. Record deliberate address-bar navigation separately. Ask for review if the cause is ambiguous.
- Show the resolved origins before first use and after a destination changes. Reject non-HTTP(S) destinations, embedded credentials and URLs carrying secrets. Keep origin approvals local to the project. Imported definitions require local review before first use, including credential fields and origins.
- On unexpected navigation outside approved origins, suspend capture and credential use immediately. Require a return to an approved page or explicit approval before resuming. During execution, stop the affected row as Blocked and identify the origin. A retry starts clean.

### BROWSER-01 · Browser selection

Detect available supported browser installations and bundled binaries. Settings offers refresh, a supported default, browser/channel, viewport and headed/headless execution. Show recording and replay support separately. Verify at least one headed Chromium configuration for recording and both headed and headless replay. Offer installed Chrome and Edge channels for the modes verified on that platform.

Use the same configuration service for recording, setup replay and runs. Keep authoring visible. If the selected configuration is unavailable, show how to select or install a compatible browser. Require explicit selection before switching browsers. Record the actual browser build and rendering profile for every run and check visual compatibility before comparison.

## 4. In-browser authoring

### REC-01 · Recording workspace

**Open recorder** opens the selected case or block in a controlled browser. For an empty case, offer a destination field and **Insert block** on the blank authoring page. For an existing case, show its timeline at the selected step. Opening the recorder alone never executes saved steps.

#### Compact recorder

Each line shows the same strip at a different point in a login recording. Only the current state appears.

```text
LOGIN-001   Ready        [Record] [Take screenshot]             [Steps 0] [⋯]
LOGIN-001   Recording    [Stop]   [Take screenshot]  [Pause]    [Steps 4] [⋯]
LOGIN-001   Paused       [Stop]   [Resume]           [Cancel]   [Steps 4] [⋯]
LOGIN-001   Review       [Save]   [Undo]                        [Steps 6] [⋯]
LOGIN-001   Saved v1     [Done]                                 [Steps 6] [⋯]
```

Dock the strip at the top edge by default. Keep **Record → Stop → Save** in the same position. Allow dragging by a handle and keyboard docking to another edge without resizing the target viewport. **Steps** toggles the timeline. **More** (⋯) contains Pick element, Move controls and Cancel recording when available. Show the full case name on focus if shortened. Use text plus an indicator for the current mode. On an existing sequence, label the default recording action **Append** and prepare its state under REC-04. Enable Take screenshot when recording on an approved target or editing an explicit checkpoint.

Keep the timeline collapsed during ordinary capture. Show the latest acknowledged instruction briefly beside the strip without stealing focus. A screenshot updates the count and shows a thumbnail that opens framing options. When a dialog or target is covered, let the analyst move the strip without leaving the mode or generating a step. Keep the strip and its primary action reachable as the page or a nested panel scrolls. Provide a discoverable keyboard shortcut to move focus between the application and the strip. Inside the strip, Tab reaches each action and Escape returns focus to the application.

| Mode | Controls and behavior |
|---|---|
| Ready | Record a new sequence or select a position in the timeline. Editing properties changes the draft. Only an explicit action applies an edit to the live page. |
| Preparing | Show setup progress and Cancel. Start capture only after REC-04 succeeds. |
| Recording | Show Stop, Pause, Take screenshot and the latest acknowledged step. Capture normal interactions and explicit overlay actions in order. |
| Picking | Highlight a candidate. Consume the selection gesture. Escape restores the previous mode and focus. |
| Paused | Show Resume, Stop and Cancel. Flag any intervening target activity as a gap. |
| Review | Show the changed steps, outstanding issues, Undo and Save in the browser. |

Atomy controls, layout and highlights must be absent from target locators, recorded actions, landmark discovery and images. Restore application focus and scrolling after overlay interaction. Keep ordinary application events intact outside picking and recorder controls.

**Save** shows Saving until acknowledged, then the saved revision. **Done** returns to the selected case in Tests. On failure, keep the draft, show the reason beside Save and offer Retry or the version comparison from PROJ-04. Prevent repeated submissions while a save is pending.

### REC-02 · Normal interactions and element actions

Record clicks, fills, native selections, check/uncheck, explicit keys and navigation. Coalesce each completed edit into one fill. Flush pending edits before submission, screenshot, check, navigation or Stop. Reduce a checkbox click and its change event to one state action. Offer **Scroll until** with a target and stop condition for deliberate lazy loading. Ordinary scrolling informs screenshot composition. Unsupported gestures, popups and inaccessible frames produce visible manual gaps.

**Ctrl+click** opens an action menu for the target without activating it. Provide a configurable modifier and a keyboard **Pick element** action for platforms that reserve the gesture. Show the proposed locator, match count and a highlight. Prefer unique accessible role/name, label or approved test ID. Allow scope and frame selection. Re-resolve before acting. Require a unique match for single-element actions and allow collections for count or absence checks.

| Target | Available actions |
|---|---|
| Text, email, number or textarea | Enter test data, edit instructions, choose a compatible username binding or check value/state. |
| Password or sensitive login field | Choose a compatible account field and confirm the fill. Offer empty/nonempty checks. Keep password classification when the page reveals the value. |
| Select, checkbox or radio | Select an option, set state or add a compatible check. |
| Button, link, heading or other visible element | Perform a compatible action, add a check such as Text equals, edit the locator or instruction, or select a framing target. |
| Page | Add a URL check or screenshot. |

Exclude hidden fields and prefilled values from discovery. Allow applicable checks on disabled and read-only controls. Only offer edits to visible, enabled, editable controls. A confirmed overlay action produces one step even if the application emits additional events. Filling never submits the form automatically.

Direct typing requires no menu. Keep ordinary proposed values in memory until the analyst confirms **Save as test data**, binds a credential or discards the edit. Review multiple proposals together at Stop. Explain that confirmed test data travels with the case. Persist only unresolved markers for pending values. Discard proposed text immediately on binding. For a suspected credential, record only a binding proposal.

Let the analyst override generated instructions, for example `Enter {value} into the {field_name} field`. Expand only documented placeholders for approved values, field labels and bound parameters. Render credential references as friendly aliases. Flag outdated wording after property changes and offer **Reset wording**.

#### Element menu

Open one compact panel beside the picked element, flipping sides when close to an edge. Keep its confirmation action visible and preserve the page's scroll position. Show compatible choices immediately. For example, picking a heading opens the check editor with **Visible** suggested, while picking a password opens account selection.

```text
Heading · Dashboard       1 match      Password · Login form       1 match
[Check ▾]                              Destination  http://127.0.0.1:5174
[Text ▾] [Equals ▾]                    Account      [Reviewer ▾]
[Dashboard                       ]     Field        Password
› Instruction, locator and timeout     › Instruction and locator
[Cancel]              [Add check]      [Cancel]          [Fill password]
```

The examples show two alternative panels. Show the full origin, including scheme, when confirming a credential. Offer a compatible binding only after checking CRED-01. For a unique heading the analyst can accept **Visible** with **Add check** immediately. For text checks, prefill the observed text and allow editing. Keep the proposed action disabled on an ambiguous target and expose **N matches · Refine target**. Reveal scope controls in place.

On confirmation, close the panel and resume the prior mode. Escape dismisses the innermost open control first. Return focus to the picked element if it still exists, otherwise to the recorder strip. While picking by keyboard, let the analyst move between eligible targets, open the menu with Enter and exit with Escape. Keep recorder shortcuts inactive while typing in application fields.

### REC-03 · Timeline and editing

Use one ordered timeline for actions, checks, screenshots, manual gaps and block references. Reserve the position of a capture when requested so slower image processing cannot move it past a later action. Before Stop completes, settle outstanding actions or show the exact unresolved step.

Allow insertion, property edits, duplication, move, enable/disable, removal, section editing, block insertion, undo and redo. Edits and moves keep IDs. Duplicates receive new IDs. Preview broken links before deletion or replacement. Require explicit relinking or unlinking before Save.

**Stop** applies the whole sequence to the draft as one undoable edit and opens inline review. A valid sequence goes straight to **Save** with no separate insert or accept step. **Cancel** while recording or **Undo** after Stop restores the earlier draft and selection. Empty replacements leave the original intact. Block publication on pending values, ambiguous single targets or broken links. An analyst can retain a gap explicitly as a manual step with a reason.

#### Timeline and replacement

Open the timeline as an edge panel over the application. Keep section names and readable instructions in the list. Show editing controls only for the selected step. A collapsed block occupies one row and expands on demand.

```text
CUST-001   Open customer                         [Close]
  1  Sign in                                    block v2
  2  Open Customers
  3  Search customers for “a”
  4  Check matching customer count
› 5  View Ada Fairweather
  6  Check customer details
────────────────────────────────────────────────────────
Step 5   [Record over]   [Edit]   [Insert ▾]   [More ▾]
```

Keep the selected step's actions pinned even for long cases. Arrow keys move the selection and scroll the selected row into view. Tab moves from the selected row to its actions. **Insert** offers Record before, Record after and Insert block. **More** includes duplicate, move, enable/disable, extract block and delete. **Edit** opens properties in the same panel and returns to the same list position. Keep only one detailed panel open at a time.

For **Record over**, preview the setup and flag repeated submissions under REC-04. During setup show **Preparing step 5 · 3 of 4 complete** and **Cancel**. On success collapse the panel, show **Replacing step 5** on the strip and leave the customer results available. After Stop, highlight the replacement in context with the original wording available for comparison. Keep Save and Undo on the strip. If review is needed, show the issue count, focus the first affected row and offer **Next issue**. Resolving the last issue enables Save without another confirmation screen.

### REC-04 · Record over and insert at a specific state

The **prefix** is the ordered set of enabled steps needed to reach the edit position. Resolve it from the reviewed draft, including unsaved edits. Use the complete occurrence path through nested blocks. Require a dataset row selection when more than one row could supply the setup values.

| Command | Last step executed before handing control to the analyst |
|---|---|
| Record over a step or contiguous range | The step before the first selected step |
| Record before | The step before the selection |
| Record after | The last selected step, including the complete expansion of a block |
| Append to an existing case | The last enabled step |

1. Freeze the draft, selection, pins, row, bindings, destinations and browser settings. Validate the boundary and prefix independently of the broken step being replaced. A missing or ambiguous boundary blocks preparation. Never fall back to executing the whole case.
2. Show the setup steps. Flag likely repeated submissions and state changes and obtain confirmation before replaying them. A fresh browser isolates browser state. The target's stored data may already reflect an earlier submission.
3. Execute the prefix once in a fresh, visible context with capture suspended. Honor waits, checks and scroll effects. An empty prefix opens the blank authoring page. A failed prerequisite, manual gap, missing binding or cancelled setup stops preparation and preserves the draft. Identify the blocking occurrence and offer edit or retry.
4. Hand the **same live page and context** to the recorder immediately after setup. Show the edit position and start capture there. Suppress setup events. Seed initial navigation only for an empty prefix as specified in NAV-01. Preserve the existing suffix. On Stop apply REC-03.
5. For a block, offer replacement of the whole reference or explicit source editing. Source editing replays the consuming case prefix plus the steps inside that occurrence before the selected leaf. Save a separate block revision. A self-starting block can also be edited independently.

For example, replacing **Open customer** after **Sign in → Search → Check result count** must leave the results visible with the check satisfied and zero customer opens. Prefix replay is diagnostic. It cannot publish a passing result, approve a baseline or undo changes made to the target.

### REC-05 · Session reliability

The controller owns the recording session, draft, insertion point and acknowledged sequence. Deduplicate events across rerenders, document loads and reconnects. Attach one recorder per approved document. Stop or cancel ends capture and removes capture listeners. Review remains available after Stop.

On disconnect, pause capture and clear highlights. On reconnection, show the recovered sequence and require explicit resume. If the context was lost, reconstruct the reviewed prefix through the last acknowledged step under REC-04 before resuming. Require resolution of missing values or gaps first. Preserve the original draft and pending replacement separately across restart so the analyst can still cancel. Reject late events from discarded sessions.

## 5. Credentials, checks and screenshots

### CRED-01 · Persistent local accounts

In Settings, create, update and remove named accounts per project. Store username/email and masked password in platform-protected secret storage across restarts. Store only opaque references, non-sensitive aliases and permitted origins in the project database. If the store is locked or unavailable, explain how to restore access and offer an explicitly temporary in-memory account.

Cases and blocks refer to a logical account and field, for example `{credential: reviewer.username}` and `{credential: reviewer.password}`. Support multiple accounts within a case. Bind each alias locally. Renaming a local entry preserves the mapping. Imports list required aliases and allow binding later. Matching names alone cannot authorize an imported fill.

Show alias, destination origin and field label before the analyst confirms a binding in the recorder. Immediately before each fill, verify the live page, frame origin, approved mapping, unique locator and control compatibility. Reject missing or revoked mappings. Updating a secret takes effect on the next run. Removing or revoking one stops dependent activity, closes affected contexts and clears in-memory values.

### CRED-02 · Protection boundaries

The target application receives values only through approved Playwright fills. Treat target scripts and DOM content as untrusted. Page events can propose interactions and selections. Only authenticated recorder controls can authorize a binding or publish an edit. Keep vault access, local service tokens, filesystem operations and privileged commands outside the target bridge. Validate the controller's actual session, page, frame and origin independently of supplied event fields.

Exclude credential values from recorder messages, selectors, instructions, observations, drafts, history, YAML, logs and exports. Mask controls and visible echoes of every bound account in previews, evidence and diagnostics. Suppress capture when masking cannot be verified. Preserve the original failure reason. Disable credential-bearing traces and video. Review portable content before sharing.

### CHECK-01 · Behavior checks

Offer compatible properties and operators from POC ASSERT-01, including visibility, attachment, text, value, state, count, URL and geometry. Show a readable expectation, locator, timeout and optional explanation. Observations are suggestions requiring confirmation. Use bounded retries, defaulting to five seconds. Record expected, last observed, elapsed time and failing occurrence. **Edit failing step** opens that occurrence in the recorder. If the revision has changed, show the historical step and require an explicit choice of current edit or restored copy.

### SHOT-01 · One-click evidence and composition

**Take screenshot** hides all recorder UI and highlights, waits for stable layout, applies masks and captures the viewport without moving the page or nested panels. Restore the prior mode after success or failure. Add one named checkpoint with a local preview on success. A failed capture offers retry or discard. Failed recapture preserves the prior checkpoint, image, ID, requirements and masks.

Apply POC SHOT-01 through SHOT-06 to automatic landmarks, custom framing, required targets, alignment, scope, readiness, masks and visual comparison. Expose refinements in the browser. Require all mandatory targets in the requested frame. Report degraded framing separately from obstruction or unavailable evidence. Only explicit baseline approval creates a new binding. Past run results retain their original verdicts.

## 6. Execution and results

### RUN-01 · Run selection and preflight

Launch from Tests even when the recorder is closed. Use the same selection rules for definition exports.

| Action | Membership |
|---|---|
| Run case | One chosen case |
| Run selected | Checked cases across groups, including cases hidden by the current filter. Show the total and hidden count and offer Clear selection. |
| Run group | All active cases in the chosen group, independent of filters |
| Run all | All active cases in the project, independent of filters |

Exclude archived cases and deduplicate by project and case UUID. Show counts of cases and dataset rows. List unpublished changes with **Save and run** or **Run saved revisions**. For draft-only cases, require Save or explicit exclusion before launch or export. Recalculate the selection and disable empty launches. Every member of a frozen batch must have a saved revision, including blocked cases.

Freeze the selection at launch in project group and case order, including group labels, case and block revision IDs, dataset pins and rows, resolved destinations, credential references and browser settings. Recheck revisions against the preview before launch. Changes to group membership, definitions or settings during execution apply to future runs.

Preflight each row independently before opening its context. Validate dependencies, navigation, origin approvals, credentials, capabilities and baseline compatibility. Display blockers together and allow runnable members to proceed. Preserve a result for every selection.

### RUN-02 · Execution lifecycle

Run serially by default. Keep explicitly independent suite execution under POC RUN-03. Each case and dataset row gets a fresh context without authoring UI or capture instrumentation. On the first required failure, stop that row, explain which later steps were skipped and continue with the next row or case. Never retry a state-changing operation automatically.

Show active case, row, step, elapsed time, completed/total cases and outcome counts. Cancel stops dispatch, closes active contexts and retains completed results. Mark interrupted rows Cancelled and queued rows Not executed with the cancellation reason. After an interrupted service restart, mark unfinished work with an interruption reason and require an explicit new run.

### RUN-03 · Verdicts and history

Apply the first matching outcome below to each row. Use the same result in the manager, CLI, workbook and Markdown. Classify a tool or environment error as Blocked. Reserve Failed for an observed failure of the required behavior or evidence.

| Outcome | Condition |
|---|---|
| Failed | A required action, assertion, visual comparison or mandatory checkpoint failed. Keep its failure category and any safe evidence. |
| Cancelled | The analyst stopped an active row before it finished. |
| Blocked | A missing prerequisite, disallowed destination, unavailable browser or infrastructure fault prevented execution or continuation. |
| Needs review | A required visual baseline is absent or incompatible. |
| Not executed | Work was never dispatched because the batch stopped, or the document has no selected run. |
| Incomplete | Diagnostic range, manual gap, disabled required check, missing execution of required work, or zero successful behavioral checks. Manual-only cases are Incomplete without browser launch. |
| Passed | All required work succeeded and at least one enabled behavioral assertion or approved visual comparison passed. |

Roll up rows to cases and cases to batches. Show counts for every outcome. For mixed results use the first present status in the table. Include Cancelled in the batch decision if cancellation prevented dispatch, even between cases. Only a nonempty selection with every member Passed can pass. For example, one Passed and one Blocked row yield a Blocked case. A screenshot alone cannot earn a pass.

Persist batch and row run IDs, frozen selection, actual rendering profile, timings, reasons and evidence paths. Identify each result by row, section, ordered block occurrence path and leaf step ID. Keep repeated uses of the same block distinct. Filter history by case, revision, date and result. Mark older revisions stale. Preserve historical definitions and approved baselines during artifact cleanup. Report expired evidence explicitly.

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

Compare content with revision metadata removed, preserving step IDs, order, enabled state, bindings and exact dependency pins. Check the relationship to the active version even if the incoming revision is already stored as a dependency. A stored revision can still contain edits the analyst has never accepted.

### TEAM-02 · Review conflicts in the manager

Group the import preview by decision. Count each selected item once, and list pinned dependencies separately so a shared login block used in ten cases appears once per required revision. **Review conflicts** opens the first unresolved item and advances through those decisions only. Include identity and unavailable-history issues in this queue. Let the analyst inspect any proposed update, deselect it or skip all unresolved items and import the independent selections.

```text
Import into Customer Portal                              59 cases
32 unchanged     8 new     12 updates     5 older     2 conflicts
[Review conflicts]   [Review selected changes]

LOGIN-001   Successful login                Both edited · 1 of 2
Shared version                    Your version        Incoming
Dashboard is visible              Same                Same
                                  Added screenshot    Added Account menu check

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

Match sections and steps by stable ID within the owning definition, block insertions by occurrence ID and dataset rows by row ID. Show additions, removals, edits and moves separately. Describe changes in QA terms, including old and new expectations, action targets, instructions, screenshot framing, input bindings and pinned versions. Show account aliases only.

- Propose compatible edits from both sides with individual include/exclude controls. Show identical edits once. Preview final step order, instructions, linked checks and evidence as the analyst changes the selection.
- Require a decision for competing changes to the same field, deletion versus modification, incompatible moves and insertions at the same position. Let the analyst choose either value, edit a supported field or order the retained steps. Independently added steps with colliding IDs must be disambiguated and their links remapped before retaining both.
- For blocks, compare typed inputs and steps. For datasets, compare columns, row additions and deletions, and changed cells within a row. Show affected consumers. Publishing a new block or dataset never silently upgrades pinned cases. Offer upgrades separately with a preview.
- Validate the result against the same schema and rules as Save. Surface broken links, cycles, incompatible bindings, missing rows, changed destinations and baseline review requirements at the affected item. A changed visual composition requires renewed baseline approval. A combined revision has no run result until executed.

**Example.** Alice and Bob start from the same revision of `LOGIN-001`. Alice saves a screenshot as local v4. Bob adds an assertion as his v2. Both additions follow the Dashboard check. Alice keeps both, places the assertion first and confirms. Her v5 has both revisions as parents. Reimporting Bob's v2 now shows Older. Bob sees Alice's v5 as an update because it already contains his v2. If Bob edited again before receiving it, Atomy compares the new edits from their shared v2.

### TEAM-04 · Exchange history and commit decisions

Include a versioned `history` list in the workbook row envelope and ZIP manifest. For every exported case, block and dataset revision, include its `entityId` (portable UUID), `revisionId` and ordered `parentRevisionIds`, recursively through known ancestors. Use an empty list for a known first revision and `null` for unavailable legacy ancestry. Include only ancestry reachable from the exported snapshots. Deduplicate identical records. Reject cycles, self-links, cross-entity parents, contradictory records and undeclared parent references in the new formats.

Transfer parent links without automatically sharing the contents of every historic draft or revision. Preserve locally available snapshots and both definitions being resolved. For a comparison that needs an earlier snapshot, use the local library or a separately supplied, validated export. The current definitions and exact execution dependencies must always be present. History links alone cannot satisfy an execution pin.

Before commit, resolve all selected definitions, copies and dependency decisions together. Store required incoming pins alongside existing versions. For an existing block or dataset, importing a dependency alone never changes its active revision. Offer a separate action to compare and publish that dependency under TEAM-01. If a dependency is excluded and its exact snapshot is unavailable, identify every affected selection and block those imports. Show the final selected count and decisions. **Confirm import** applies the reviewed batch once.

Recheck the project, active revisions, draft bases and group assignments against the preview. If stale, refresh the comparison and retain drafts. Commit snapshots, parent links, pins, active selections, group changes and the import receipt atomically. Record selected actions and resulting revisions. Cancel or failure leaves the project intact. Retrying the same accepted operation must create no duplicate revisions, copies or groups. Import never launches the target.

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
| I · YAML | Versioned portable case and pinned dependencies |

Use the same expanded steps, bindings, reviewed wording and order as the instruction preview and execution. Preserve manual steps. Exclude disabled steps from executable instructions and identify them in review. Use actual line feeds within cells. Give an independent check its own number. For an explicitly linked check, use its parent instruction number. Keep multiple expectations for one instruction on separate lines with the same number in execution order. Resolve links by stable ID within the occurrence before numbering. For multiple dataset rows, label each row's instructions and expectations with the same row key and summarize the outcomes in H.

| Test steps | Expected |
|---|---|
| 1. Open the login page.<br>2. Enter the test account email.<br>3. Enter the test account password.<br>4. Click Sign in.<br>5. Capture the dashboard. | 4. The Dashboard heading is visible.<br>4. The Account menu is enabled.<br>5. Both appear together in one frame. |

### XLSX-02 · YAML cell contract

A row contains one YAML mapping. The following complete example checks the practice login page before sign-in. The workbook format and the enclosed definition have independent version numbers.

```yaml
formatVersion: 2
group:
  name: Login
  order: 1
  sheet: Login
caseOrder: 1
case:
  schemaVersion: 1
  kind: case
  uuid: 9a7b3c21-3a65-4e51-8c82-16307b60b721
  id: "0007"
  name: Sign-in page is available
  revisionId: b8605fad-e6f3-4f82-a379-03c3a0dc880d
  sections:
    - id: login
      name: Login
      steps:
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
assets: []
history:
  - entityId: 9a7b3c21-3a65-4e51-8c82-16307b60b721
    revisionId: b8605fad-e6f3-4f82-a379-03c3a0dc880d
    parentRevisionIds: []
```

- `group.order` and `caseOrder` are one-based positions. `group.sheet` records the actual exported tab name.
- `history` follows TEAM-04 for the case and all included block and dataset revisions. A historical report carries ancestry only through the revision it reports.
- `dependencies` contains complete, transitively pinned block and dataset definitions. Validate each row independently, then deduplicate identical revisions across rows. The workbook alone must recreate an ordinary evidence case in an empty project.
- `assets` inventories required baseline PNGs by `assetId`, `sha256` and `mediaType`. Resolve against verified local assets. When missing, identify the affected cases and offer the full ZIP import containing those assets. Ordinary run images stay in reports.
- Review destinations and non-sensitive test data before sharing. Omit vault values, local account mappings, approvals of destinations, cookies, machine paths and traces. Preflight cell limits before writing. If a cell exceeds the supported size, name the sheet, case and column and offer ZIP plus standalone documents. Never truncate or publish a partial workbook.

### XLSX-03 · Import and update behavior

**Read and preview.** Require a `YAML` header and a valid envelope per nonempty case row. Other recognized columns may be omitted or blank. If supplied, TCID must match `case.id` exactly. YAML owns executable steps and business metadata. Flag differing display metadata, regenerate instructions on export and ignore incoming observations. Explain that legacy prose-only files require recording or authoring the case in Atomy first.

Validate all tabs before writing. Identify errors by sheet, row, column and definition path. Reject formulas, duplicate recognized headers, duplicate TCIDs anywhere in the file, malformed YAML, unsupported versions, unresolved pins and inconsistent identities. Apply POC DATA-01 parsing restrictions and bounded archive handling. An invalid workbook blocks the transaction. An unbound account or unapproved origin blocks use, while import can proceed.

**Assign groups.** When the tab matches `group.sheet`, use the original group name. Otherwise preview the renamed tab as the group. Reuse matching project groups. For an empty project, reproduce the exported order. In an existing project, append additions in workbook order and show moves of existing cases as separate, explicit choices. Organizational moves create no case revision.

**Review and commit.** Apply TEAM-01 through TEAM-04 across all sheets in one preview. Show sheet and row alongside each case. An existing TCID qualifies for a routine update only when the entity matches and the incoming revision descends from the active version. A separate organizational move never implies approval of a definition change.

### DOC-01 · Manual instructions and evidence output

Export `Instructions.md` independently for any saved selection, including cases with no Req ID, source workbook, run or local account. Include title, TCID, revision, description, preconditions, section and block boundaries, row labels, expectations and named framing requirements.

A reviewed report folder contains `Test-Results.xlsx` and collision-free group/case directories with `Instructions.md`, `Results.md` and safe screenshots. Include all selected cases, including failures and unexecuted cases. Link evidence by full occurrence and row. Retain reasons for missing images. Use relative paths that work after moving the folder offline. Preserve the source file.

### PKG-01 · Executable ZIP exchange

Retain POC PKG-01 through PKG-04 and IMP-01 through IMP-06 for package integrity, safe staging and reviewed exchange of cases, blocks, datasets, suites and whole projects. Include group metadata, exact dependencies, approved images and checksums. Use TEAM-01 through TEAM-04 for case, block and dataset decisions in both single-case and graph ZIPs. Retain the existing whole-revision review for suites.

ZIP format 3 carries the TEAM-04 history list, reviewed NAV-01 destinations and named account references. Validate destination fields explicitly in both single-case and graph packages. Keep legacy relative navigation readable under §8.2. Approval and credential bindings are local to the recipient. The recipient can edit a destination in a new revision before use.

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
  B <--> V["Platform credential store"]
  B --> P["Resolve definitions and freeze plans"]
  P --> R["Isolated execution"]
  R --> H["Run history and evidence"]
  P --> D["Instruction renderer"]
  D --> E["Workbook and documents"]
  H --> E
  X["Workbook or ZIP import"] -->|"Validate and preview"| B
```

Prove the browser integration in the first delivery increment. Demonstrate authenticated recorder controls isolated from page scripts, continuity across navigation and clean evidence. Treat DOM styling isolation as presentation only. Verify the actual Playwright binding source at the controller. Use a single resolver for setup, execution and exported instructions. Keep secrets out of frozen plans and resolve them only for authorized fills and masking.

### 8.2 Migration and data integrity

- Map each existing SQLite workspace to its own project, preserving definitions, immutable snapshots, source workbook data, drafts, asset references and run history. Group formerly imported cases by source worksheet where available. Place other cases in Ungrouped and retain existing case sections and suites.
- Read legacy workbook envelopes v1 and ZIP formats 1–2 through the migration path. Mark missing parent information as unknown for migrated snapshots and legacy imports. Preserve any already verified links. Never infer parentage from consecutive local numbers or dates. The first new edit records its actual base even if that base has unknown parents. An incoming update with a verified path to the local revision can still be recognized.
- Cases and reusable entities with a relative start path need a saved explicit destination to use the new run entry point. Preserve their original revisions and let the user supply or confirm the destination in the migrated draft. A verified legacy profile can supply the proposed origin. Show cases needing a destination in the project view. Require confirmation of the correct destination and retain historical execution data.
- Map legacy `qa.username` and `qa.password` references to a named account chosen by the user. The POC stores its session pair only in memory, so the migration requires account setup or binding for credential-dependent cases.
- Scope every lookup and mutation, including dependencies, drafts, credential metadata, revision imports and runs, to its owning project. CLI commands must identify the project when a store contains several. Preserve the single-project default. Support portable definitions with the same original identity in independent projects using project-local storage identities or consistent reference remapping.
- Version changes to the store, definitions, workbook row envelope and package formats. Preserve original bytes before migration, validate the complete target graph and make migration and imports transactional. Unknown or invalid content must have an actionable diagnostic. Existing files that cannot be migrated remain recoverable.

### 8.3 Existing capabilities

The POC at `b558b47` provides the following starting point for the MVP.

| Capability | Existing foundation |
|---|---|
| Recording and replay | Implemented. Reuse event capture, ordering and clean replay with the new browser controls. |
| Assertions and screenshots | Implemented. Reuse structured checks, masking, framing and visual comparisons. |
| Blocks and datasets | Implemented. Reuse pinned references, typed inputs, expansion and row selection. |
| Versioning and persistence | SQLite storage, drafts, immutable revisions and local history exist. Add portable parent links and preserve both sides of a combination. |
| Team collaboration | New work builds on reviewed ZIP import. Add ancestry comparison, readable differences and selective combination across both formats. |
| Workbook import/export | Requires changes. The existing reader and writer support the eight-column POC template. The MVP adds YAML, group sheets and reviewed updates. |
| Batch execution | Existing suite planner and runner support multiple cases. The manager needs selection, progress, cancellation and aggregate results. |
| Project management | Requires expansion. Workspaces already scope case IDs. The MVP adds project switching, organizational groups and ownership checks. |
| Browser overlay | Substantial new work. The POC highlights elements in the browser and hosts authoring controls in the manager. |
| Secure credential persistence | New work. The POC keeps a single account in memory for the session. |
| Stateful re-recording | Substantial new work. Range replay and step replacement exist separately. The MVP must stop before the edit and hand the live page to the recorder. |

### 8.4 Implementation review

The findings below come from code inspection. P0 covers recording and editing a case end to end. P1 completes collection runs and exchange. Both priorities are required for release.

| Priority | Observed gap and affected workflow | Smallest change to reuse the POC |
|---|---|---|
| P0 · PROJ | The [launcher](../packages/backend/src/cli.ts) selects the first workspace. Two projects in one store cannot be chosen independently. | Use the [workspace store](../packages/backend/src/workspace-store.ts) with explicit project selection, group membership and ownership checks on every lookup, including UUID access. |
| P0 · TEAM storage | The [revision tables](../packages/backend/src/workspace-store.ts) record local numbers and imported IDs without parents. Two local histories cannot establish who edited which shared revision. | Persist parent links alongside immutable snapshots from the first MVP save. Separate local publication numbering from storage of incoming history. |
| P0 · REC-01–03 | [EditorApp](../packages/gui/src/EditorApp.tsx) inserts screenshots directly but buffers recorded actions until Insert. A screenshot can precede its triggering action. | Route the [recorder session](../packages/backend/src/recorder-session.ts), checks and captures into one sequenced [draft](../packages/core/src/case-draft.ts). Move [field review](../packages/gui/src/workspace/RecordingPanel.tsx) and [properties](../packages/gui/src/workspace/PropertiesPanel.tsx) into the browser. |
| P0 · REC-04 | [Range planning](../packages/core/src/run-plan.ts) includes the selected step and can fall back to the full case for a missing ID. [Run execution](../packages/backend/src/runner.ts) closes the page. | Add an exclusive, occurrence-aware boundary and a live handoff for authoring. Cover missing boundaries and repeated blocks alongside [diagnostic ranges](../tests/e2e/diagnostic-ranges.spec.ts). |
| P0 · CRED | The [target controller](../packages/backend/src/target-controller.ts) ignores the binding source. [Definitions](../packages/core/src/definition.ts) and [step execution](../packages/backend/src/step-execution.ts) assume one credential pair. | Separate trusted commands from [capture events](../packages/backend/src/instrumentation.ts). Resolve named references across validation, filling and [masking](../packages/backend/src/capture.ts). Version the definition schema for new bindings. |
| P0 · NAV / BROWSER | The [editor server](../packages/backend/src/editor-server.ts) requires an open controller profile. Both browser launch paths select Chromium with Chrome for headed use. | Resolve the start per expanded row. Use one browser configuration for setup, recording and replay. |
| P1 · RUN | [Suites](../packages/core/src/suites.ts) already expand rows. The [report formatter](../packages/backend/src/report-text.ts) labels every mixed non-passing set Failed. | Reuse suite planning for ad hoc selections. Store all planned members and share RUN-03 aggregation across runner, history and reports. |
| P1 · TEAM review | The current [package review](../packages/gui/src/workspace/CasePackagePanel.tsx) compares two definitions. Independent edits require a shared starting point. | Extend the preview with shared-version comparisons, per-change choices and a validated combined result. Use [format version checks](../packages/core/src/versioning.ts) for legacy exchange. |
| P1 · XLSX / DOC | The [reader](../packages/backend/src/workbook.ts) requires the POC template. [Import](../packages/backend/src/workbook-import.ts) creates manual prose steps and skips changed IDs. [Export](../packages/backend/src/results-workbook.ts) requires Req ID and favors original wording. | Validate the envelope through [definition I/O](../packages/backend/src/definition-io.ts), stage revisions together and render [documents](../packages/backend/src/report-documents.ts) and [reports](../packages/backend/src/report-export.ts) from the frozen selection. |
| P1 · PKG | [Single-case ZIP](../packages/backend/src/case-package.ts) requires relative paths. [Graph ZIP](../packages/backend/src/graph-package.ts) rejects absolute URLs. Both conflict with NAV-01. | Share reviewed URL and alias validation across workbook and ZIP import/export. Retain the legacy reader and [graph reconciliation](../packages/backend/src/graph-import.ts). |

## 9. Acceptance criteria

Use the [Vite React practice app](../fixtures/vite-react-app/README.md) on two origins, the [static harness](../tests/e2e/harness.spec.ts) for full document navigation and synthetic accounts. Test two projects in one store for isolation and two independent stores for exchange. Verify negative scenarios by observing the specified failure and its effects.

| ID | Exercise | Required result |
|---|---|---|
| MVP-01 | Launch without a URL or workbook. Create the same TCID in two projects. Move a case and remove its group. Switch projects during authoring. | Direct creation works. Drafts, blocks and run history stay with the owner. The move preserves revision and pins. |
| MVP-02 | At 1280 × 720, record the §1.2 login entirely in the browser. Pick Sign in once with Ctrl+click and once by keyboard, cancelling each. Then click normally. | Both picks cause zero submissions. The saved timeline contains exactly navigation, two bound fills, one click, one check and one screenshot. Stop → Save requires no manager interaction or page scrolling. |
| MVP-03 | Take a screenshot between actions, capture again while a panel is expanded, then force a failed recapture. Navigate across SPA and document transitions. | Correct chronological order, clean images, stable scroll positions, original checkpoint intact after failure and one event per subsequent action. |
| MVP-04 | Replace Open customer after a login block and search. Repeat with a failing prefix, an invalid boundary and a replacement of the first navigation. | Handoff shows matching results with zero customer opens. Failures prevent capture. An invalid boundary executes zero actions. An empty prefix permits new navigation. Cancel or Undo restores the original steps and links. |
| MVP-05 | Save two accounts, restart, use both and revoke one. Attempt an unauthorized fill from a page event and a different frame origin. | Only confirmed fields receive values. The page bridge exposes no vault data or privileged operations. Revocation stops dependent work. Synthetic secrets are absent from recorder traffic, local project files, logs, images and exports. |
| MVP-06 | Run two destinations with the recorder closed. Start one via a block. Try a missing start and unexpected redirect. | Each valid case uses its own destination. The invalid cases report Blocked and perform no later fills. |
| MVP-07 | Configure a detected browser and viewport, record, prepare a replacement and replay. Make the browser unavailable. | All paths use the configured profile. A missing browser produces a remedy and zero launches of a substitute. |
| MVP-08 | Group A contains a two-row case followed by a single-row case. Group B contains one case. Select the two-row case and B's case across a filter. Run B's case, the selection, group A and all. Force the first dataset row to fail. | The runs schedule 1, 3, 3 and 4 isolated row executions respectively. The second row and later cases still run. Moving a case between groups after launch leaves the active batch membership fixed. |
| MVP-09 | Export before and after a run with `0007`, blank Req ID and two linked expectations. Move the case after running and export the old run again. | Nine exact headers, literal ID, real line feeds and matching numbers. Old group and revision survive in the report. Relative evidence links work offline. |
| MVP-10 | Round-trip two groups sharing a pinned block. Import Bob's direct edit of Alice's v4 while Alice still has v4 active. Repeat after a local v6. Test duplicate rows, missing YAML, invalid pins and an interrupted commit. | The first update creates v5 once. Reimport keeps v6. Invalid files identify affected cells. The transaction publishes all accepted changes or none. |
| MVP-11 | Use one block twice, edit the second occurrence, detach one and selectively upgrade a consumer in another group. | Correct occurrence and setup are selected. Pins and detached copies remain independent. Result links open the correct occurrence. |
| MVP-12 | Replay nested scrolling and shifted content, obstruct a required target, remove a mask and change a visual profile. | POC SHOT framing rules hold. Unsafe capture is suppressed, a required failure prevents pass and incompatible visual comparison yields Needs review. |
| MVP-13 | Migrate a POC store with relative starts, drafts, imports, block references and prior reports. Interrupt migration and retry. | Earlier content remains recoverable. Destination and credential requirements are visible. Confirming them enables replay without rewriting historical reports. |
| MVP-14 | Disconnect during an unconfirmed edit. Close the browser while replacing a step. Reopen, cancel once and then resume a recovered recording. | Markers survive without raw values. The original remains recoverable. Setup reaches the correct position, acknowledged steps occur once and late events are ignored. |
| MVP-15 | Run manual-only, evidence-only, disabled-check and diagnostic cases. Mix a passing row with a blocked row. Cancel after a case completes with another active and one queued. | The first four are Incomplete. The mixed case is Blocked. Cancellation preserves the completed outcome, marks the active case Cancelled and the queued case Not executed. UI and reports agree. |
| MVP-16 | Import the YAML-only example, then a different-UUID match on its TCID. Change a local revision between preview and commit. Try reusing a revision UUID for altered content. | The example opens as `0007`. A different UUID sharing the TCID offers Keep mine or copy only. Stale preview and inconsistent revision identity produce zero writes. |
| MVP-17 | Exchange a case with a named account, absolute URL and visual baseline via ZIP. Try the workbook alone in a clean project and a case exceeding cell capacity. | ZIP restores exact pins and verified assets. The recipient confirms local bindings and destination. Missing assets and oversized cells identify the affected cases and provide a usable ZIP route. |
| MVP-18 | Save, edit, restore and duplicate a case. Repeat edits on a block and dataset. Restart after each publication. | New entities have no parents. Edit and restore point to the previously active revision. Duplicate starts independent history. A retried save produces one revision. |
| MVP-19 | Share Alice's v3 as Bob's v1. Let Bob save twice and return only his latest version. Try the identical file, a prior version and a historical report after a local edit. | The missing intermediate snapshot does not hide a direct update. The accepted revision retains its portable identity. Repeats and older files cause no rollback. Labels and timestamps never determine precedence. |
| MVP-20 | Perform §1.2 steps 6–7 with workbook outbound and ZIP return, then reverse formats. Have both analysts add a step at the same position. | Both edited is visible. The analyst chooses the order. The combined case replays both additions once, both parents open in History and Bob sees an update. Reimport of either parent creates no revision. |
| MVP-21 | Change the same expected value on both sides, move a step and delete a step linked to an edited screenshot. Exercise Keep mine, Use incoming, copy and selective combination in separate projects. | Differences distinguish moves and edits. Unresolved choices and broken links block publication. Each decision produces only its previewed result. A stale preview or cancellation preserves drafts and both original histories. |
| MVP-22 | Independently edit a shared block input and the same dataset cell. Return the changes with cases using different pins. | Each conflict is reviewed once per revision. Incompatible bindings or missing rows identify affected cases. Old consumers keep exact pins until upgraded and replay their original data. |
| MVP-23 | Import a legacy file with unknown parents, a valid graph missing shared snapshot content, then files with cycles, contradictory parents or a cross-entity link. | Unknown history requires review. Supplying the shared snapshot enables comparison. Invalid graphs fail before any writes. A new edit based on a legacy snapshot retains a verifiable parent. |

#### Usability checks

Run these checks at 1280 × 720 and 100% zoom with the practice app. Repeat replacement and issue review near the end of a 50-step case. Repeat the manager checks with 100 cases in several groups. Use preconfigured accounts and approved origins so measurements cover the interaction being tested. Count each button, menu choice or keyboard activation once. Count a modified click as one gesture. Measure the listed click budgets on the pointer path and verify the same outcomes by keyboard. Record typing time separately.

| First milestone | Starting point and task | Proposed acceptance target |
|---|---|---|
| M1 | Recording, unique heading visible. Add a visibility check, then capture evidence. | Two gestures for the check (Ctrl+click and Add check), one for the screenshot. No page movement, manager visit or extra confirmation. |
| M1 | Open the element menu near a viewport edge. Move the strip away from a covered control, then pick and cancel using the keyboard. | All choices and the confirmation control remain reachable. Focus returns predictably. Zero target activations or recorded steps from these gestures. |
| M2 | Tests open at a chosen group. Create a case using the suggested TCID and launch authoring. | Two activations plus title entry (New case, Open recorder). No manager page scroll or intermediate library screen. |
| M3 | Complete the six-step login in MVP-02. Stop with a valid sequence and save. | Zero switches back to the manager from Record through Save. Stop and Save take two activations total. No scroll to reach either action. |
| M4 | With a step selected, replace one click in a valid single-row case with no broken links. | Record over, Stop and Save take three recorder activations. Allow one additional confirmation for flagged setup. The replacement click happens in the prepared page. Zero manager visits and zero scrolling to reach recorder controls. |
| M4 | Stop with a pending typed value and a broken link. Fix both with the keyboard. | Both issues are reachable directly. The first is focused, Next issue reveals the second and Save becomes available in place. |
| M5 | Check cases across groups, hide one with a filter, run the selection and open a failure. | Selection and hidden counts stay visible. The failure shows expected, observed and Edit failing step together. One activation opens the matching current step. |
| M6 | Import the TEAM-02 sample and review both conflicts with the keyboard. | Review conflicts goes directly to the two decisions. The analyst can compare, order changes and confirm without reading YAML or opening the other 57 cases. |

Capture interaction counts, window switches and scroll positions during browser verification. Include screenshots of the manager, strip, element menu and timeline in the usability review, separate from target evidence. During §9.2, time the first login recording and one replacement from the initial recorder action to saved acknowledgment. Report setup replay time separately and note any point where the analyst needed help. Use those observations to establish a timing baseline on the review machine.

### 9.1 Regression and release evidence

Retain the POC regression coverage for revisions, validation, assertions, framing, masking, blocks, exchange, reporting and recovery. Update scenarios whose UI or inputs changed under §1.1. Map each MVP ID to actual checks and artifacts. The [POC evidence collector](../scripts/acceptance-evidence.mjs) currently counts AT/FW identifiers. Record MVP coverage explicitly for the new build.

Run `npm run typecheck`, `npm run test:unit`, `npm run test:e2e`, `npm run build:app`, `node scripts/check-portable-launch.mjs`, `node scripts/check-independent-start.mjs` and `npm run check:kit`. Exercise a clean install and migration. Record the candidate revision, fixture identity, browser profile, exact commands, results and evidence links. Failed, skipped, blocked or missing required checks keep acceptance open.

### 9.2 Hands-on review

Supply the candidate, practice app, instructions and report. The user personally performs §1.2, including recording, correcting a step, inspecting evidence, restarting with a saved account, running a collection and resolving independent edits and verifying the returned combined case. Record **Approved** or **Changes requested** for that build with reviewer, date and feedback. After passing checks, a missing decision means **Awaiting user approval**. Retest changes and obtain renewed approval for the updated build. The [POC §9.4 decision](Playwright-QA-Builder-Spec-v0.3.md#94-user-review-and-approval) belongs to its original candidate.

## 10. Scope and delivery

### 10.1 Proposed milestones

Organize the MVP as one plan. Each milestone delivers a workflow an analyst can try, with a reproducible starting state and a failure case. The **Requires** column identifies the earlier capabilities needed. For example, collection runs and workbook exchange can be tested independently once saved cases and shared blocks are available.

| Milestone | Requires | Starting point and demonstration | Exit checks |
|---|---|---|---|
| M1 · Record a first check | POC | Use a temporary workspace with an empty case and the practice sign-in page. In the browser, record navigation, pick the heading, add a visibility check, take a screenshot, save and replay. Record parent links from the first save. | The clean replay passes. A wrong expectation fails. Verify one event per action, navigation recovery, clean images and rejection of privileged page requests. MVP-03 and the recorder boundary in MVP-05. |
| M2 · Manage projects and destinations | M1 | Begin with an empty store. Create two projects, organize cases, configure the browser and run saved cases against two origins with the recorder closed. | Reopen both projects with the same TCID. Verify isolation, movement between groups and actionable missing-browser and destination errors. Verify revision ancestry across restarts. MVP-01, MVP-07 and MVP-18. |
| M3 · Record and reuse sign-in | M2 | Start with a synthetic account. Record and save the complete login in the overlay. Restart, replay with the saved account and inspect the evidence. | Verify the six-step timeline, origin and revocation checks, redaction, custom framing and visual review. Force a missing mask and a recorder disconnect. MVP-02, MVP-05 and MVP-12. |
| M4 · Edit a case in context | M3 | Load a saved login and customer search. Extract a shared login block, insert it in another group and replace the customer selection after replaying setup. | Verify exact handoff, first-step replacement, repeated occurrences, cancel, undo and restart recovery. A broken setup stops before recording. MVP-04, MVP-06, MVP-11 and MVP-14. |
| M5 · Run collections | M4 | Seed the two groups in MVP-08. Run one case, a selection, a group and the project. Inspect progress and reopen the batch after moving a case. | Verify counts, row isolation, cancellation and mixed outcomes in history and the CLI. MVP-08 and the execution outcomes of MVP-15. |
| M6 · Exchange and combine team edits | M4 | Use two clean projects. Export instructions and a workbook before any run. Return a direct update, then independently edit a case, shared block and dataset. Exchange a ZIP with a baseline. | Verify ancestry classification, readable conflict review, selected changes, safe reimport and rejection of stale decisions or malformed files. MVP-10, MVP-16, MVP-17, MVP-19, MVP-20, MVP-21, MVP-22 and MVP-23. |
| M7 · Deliver reports and upgrade existing workspaces | M5, M6 | Use a copy of a POC store and a fresh installation of the packaged build. Migrate the copy, execute a mixed batch and open the moved report offline. | Compare historical revisions, UI, workbook, Markdown and evidence. Interrupt migration and retry. Verify independent launch and the practice kit. MVP-09, MVP-13, report agreement for MVP-15 and legacy migration in MVP-23. |

For each milestone, supply reset instructions and synthetic inputs so its demonstration can be repeated without replaying earlier demonstrations. Cover decisions such as revision matching and verdict aggregation with unit tests. Verify interactions in the browser and migration against disposable stores. Include the [usability checks](#usability-checks) starting at the indicated milestone. Keep the commands, source revision, outcomes and evidence with the relevant implementation tasks.

Within M6, verify the classification rules with saved histories first, then test the review UI, then exchange the results between independent stores. Each comparison must produce the same decisions through either file format.

After all milestones, run the complete §9 suite against one candidate and perform the §9.2 hands-on review. Earlier demonstrations supply feedback during development. The final candidate requires its own approval.

### 10.2 Scope decisions

**Proposed defaults for review.** One group per case, one worksheet per group, one case per row, linked expectations with matching numbers and optional Req ID throughout. Validate those choices with a representative team workbook. Verify supported operating systems, secure storage and browser channels on the deployment machines.

Preserve datasets, pinned suites, custom framing, visual comparisons, CLI and ZIP exchange. Keep advanced configuration accessible on demand. Defer custom workbook mappings, step-per-row layouts, central accounts, live coauthoring, automatic synchronization, fully automatic merging, branch management, arbitrary scripts and additional recording engines. PYSX was removed in `4af4f6f` and stays outside MVP scope.
