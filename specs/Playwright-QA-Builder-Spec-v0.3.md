# Local-first Playwright test case builder MVP

**Product and technical specification · Draft 0.3 · 15 December 2026 · For Codex review**

## 1. Outcome and review scope

**Architecture.** The builder launches independently, serves its GUI on localhost and accepts a target URL. Playwright opens the application under test in a separate browser window. All authoring controls stay in the local GUI.

A QA analyst imports an existing XLSX case (LIB-02), records or assembles browser actions, defines expected behavior, specifies what must appear in evidence, and shares the case with a colleague. The colleague can inspect, edit, run and return the case without access to the author's computer or a shared database. The same saved revision produces manual instructions, automated checks and a report tied to the workbook ID.

**Required for acceptance.** The same standalone builder and framework-agnostic recording instrumentation must work on a test PYSX project and a test Vite React project. Each project requires passing test cases, hands-on user review and explicit user approval. Section 9 defines the evidence and decision for each project.

**Collaboration demonstration (milestone 4).** Alice imports LOGIN-001, records a login, clicks Screenshot once on the dashboard and exports one ZIP. Alice also runs the case and exports a results folder (REPORT-02). Bob imports the executable ZIP into an empty library, binds his own test account, runs it against a build with extra content above the dashboard, then returns an edited case. Alice can see exactly what changed before accepting it. If both edited the case, neither loses work.

**Review instructions for Codex.** Review before implementing. Inspect any available workbook sample, existing Playwright configuration, agent-generated tests, reporters and manual instruction exporter. Identify reusable code with paths, separate verified constraints from assumptions, and rank findings by impact. For each blocker provide the affected requirement, a failing scenario and the smallest correction. Return a proposed first vertical slice and tests. Do not assume a particular repository layout or workbook format.

### Scope and proposed defaults

- **Required** — UI authoring without code, existing IDs, editable sections, reusable blocks, recording, structured checks, intentional framing, manual instructions, local persistence and bidirectional package exchange.
- **Proposed defaults for review** — TypeScript backend with a WebSocket connection to the localhost GUI, Playwright Test, Chromium first, YAML exchange files validated with JSON Schema, SQLite as the local source of truth, ZIP for exchange. The application under test may still need a network connection. Authoring saved cases, reviewing and exchanging files must work offline after installation.
- **Outside the first release** — Central accounts, live coauthoring, automatic synchronization, automatic conflict merging, arbitrary user scripts, OCR-based verdicts and a general-purpose programming language. AI can supply definitions through the same validated format. No model is required to run tests or produce instructions.

## 2. System boundaries

```mermaid
flowchart TD
    W["QA workbook"] --> M["Template validation and preview"]
    M --> E["Localhost GUI"]
    E <-->|Commands and events| B["Local backend"]
    B <--> R["Playwright controller"]
    R <--> O["Separate target window"]
    B <--> L["Local versioned library"]
    Z["Portable ZIP"] <--> L
    A["Agent-authored definitions"] --> V["Validation and import review"]
    V --> L
    L --> P["Resolve pinned revisions into steps"]
    P --> T["Playwright Test"]
    P --> D["Manual instructions"]
    D --> H["Results workbook and evidence folder"]
    T --> H
```

All writes pass through one validation and revision service. The UI, recorder and agent import produce the same typed operations. One resolver supplies the runner and documentation renderer. Only the local Playwright controller and runner may apply session credentials to confirmed fields (FORM-03). The workbook supplies business identity and manual content. The local library owns executable definitions after import. Subsequent workbook imports are reviewed changes.

| Component | Responsibility and boundary |
|---|---|
| Library | Read immutable revisions, manage active selections, validate dependency graphs, index search and usage |
| Editor | Maintain recoverable drafts, stable step IDs, undo history, previews and commit requests |
| Localhost GUI | Own all authoring controls, live step previews, target configuration, library management and reporting |
| Playwright controller | Open the target URL, manage recording state across documents and relay sanitized actions and selections to the GUI |
| Package service | Compute dependencies, stage and verify ZIPs, show conflicts, commit or cancel atomically |
| Resolver | Expand references and parameters, preserve source paths, reject invalid plans before browser launch |
| Runner | Execute a frozen plan in an isolated browser context and emit structured step events |
| Renderers | Consume the same steps and run events for instructions, XLSX, Markdown and evidence reports |

### GUI — Standalone application and browser control

**GUI-01 · Independent launch.** Distribute the builder separately from the application under test. From any working directory, start the local service and open the GUI on an available loopback port. Display the actual GUI URL so QA can reopen it. Accept a target URL in the GUI or prefill it using the optional `--url` launch argument. No host repository, local checkout, package, plugin, browser extension, source edit or build change is required. The GUI may use any suitable frontend framework.

**GUI-02 · Target selection.** Accept absolute HTTP or HTTPS destinations, including local development servers and remote staging environments. Show the selected environment and destination before launch. Keep the start URL, base URL and approved origins in the local profile. Resolve relative case paths against that profile. Report malformed URLs, unreachable targets and launch failures in the GUI without losing the draft. Opening a destination does not start recording. Pause capture on navigation outside the approved origins and inform QA. Never record the editor itself.

**GUI-03 · Two windows.** Window 1 contains the library, case editor, recording controls, active URL, recording status, live step list, assertion and screenshot forms, package exchange and reports. Window 2 is a separate Playwright-controlled browser showing the target directly. Do not embed the target in an iframe or mount a toolbar, sidebar, editor or persistent QA panel in its document. Interactions in Window 1 must never become test steps.

**GUI-04 · Minimal instrumentation.** During authoring, Playwright may register lightweight vanilla JavaScript through `browserContext.addInitScript()` for interaction capture, DOM inspection and temporary highlighting only. Use standard DOM APIs and delegated listeners without framework dependencies, component internals, router hooks or target-specific code. Guard initialization by session, document, frame and allowed origin. Repeated initialization must never duplicate listeners. The instrumentation must leave normal layout, scrolling, focus and application events intact.

**GUI-05 · Picking and capture.** Activate Inspect, Assert or Custom framing in the GUI. Automatic screenshots follow SHOT-01 without entering pick mode. In the target, highlight the hovered element without intercepting hit testing. Consume the selection gesture so it cannot activate the underlying control. Return a proposed semantic locator and sanitized properties to the GUI for confirmation. Escape cancels selection. Allow repeated picking for screenshot composition. Clear highlights on cancel, completion, navigation or detachment. Before measuring or capturing a preview, suspend highlighting and wait for stable layout. Restore the prior inspection mode after success or failure. Preserve application-owned banners, dialogs and sticky elements. Use a fresh context without authoring instrumentation for all automated replay.

**GUI-06 · State and recovery.** Keep the draft, insertion point, mode and acknowledged event sequence in the local controller. Preserve the triggering action exactly once across SSR document loads. Reconnect each new document and resolve targets against the current DOM after client-side updates. On loss of the GUI connection, pause capture, clear highlights and retain acknowledged events. On reconnect, show the recovered draft, flag any gap and require explicit resume. If the target closes, stop recording and offer to relaunch from the GUI. On finish or cancellation detach observers and listeners, invalidate the session and prevent further capture.

**GUI-07 · Communication boundaries.** Use an authenticated loopback channel between GUI and backend for typed commands, acknowledgements and status events. WebSocket is the proposed transport. The target communicates through a narrow Playwright binding for recording and selection events only. Validate page, frame, origin, session, event type and payload. Deduplicate events on reconnect. Keep editor tokens, session credentials, filesystem operations and privileged commands out of the target bridge. Never accept arbitrary executable code from the target.

## 3. QA workflow and screens

**Authoring workspace.** Guide first launch from an empty workspace to a target URL and a blank case. Keep the case title, recording mode, target and primary actions visible while QA selects steps. Pair an ordered list with editable properties and switchable instruction and run-result views. Provide keyboard navigation, consistent focus and error states, draft recovery and a direct route from a failed result to the corresponding step. Keep Library, Blocks, Reports and Settings in the editor window.

### LIB — Library and workbook intake

1. **LIB-01** Create or open a local workspace. Show case ID, title, suite, tags, revision, automation readiness and last run with environment. Search and filter on these fields. Support multi-select, duplicate, archive, export and run. A result for an older revision is marked stale.
2. **LIB-02** Import one XLSX workbook through a preview. Use the following template based on a reported QA workflow. Require the exact eight headers in row 1 in this order, with one case per nonempty row. Process matching worksheets in tab order. Show excluded sheets and header errors before confirmation. Require at least one valid sheet.

| Header | Import and report meaning |
|---|---|
| TCID | Required. Preserve displayed spelling and leading zeros. Unique across the workspace, including across tabs. |
| Req ID | Required. Preserve the DRS reference as a single text value. |
| Test case name | Required. Maps to the case title. |
| Description | Optional human-authored context. |
| Pre-condition | Optional prerequisite text. |
| Test steps | Required. Preserve multiline instructions as one manual step. |
| Expected | Required. Preserve the authored expectation on that step. |
| Actual Result | Required column. May be blank on input. Ignore prior observations during import. Populate every report row from the selected run under REPORT-03. |

3. **LIB-03** Preview sheet names, row counts, new cases, unchanged cases and conflicts. Identify errors by sheet, row and column. Block duplicate TCIDs within the incoming workbook and missing required values before writing. Ignore empty rows. Never execute macros or formulas. Reject formulas in imported fields. Preserve line breaks and read identifiers as displayed text.
4. **LIB-04** Match existing cases by TCID. Compare the sheet name and first seven values with the last imported snapshot. Identical input creates no revision, even after local automation edits. Show changed or unmatched source metadata on existing IDs as conflicts and skip those rows, leaving local work intact. Commit confirmed new cases only. Keep the original instructions and expectation visible while QA replaces the manual step with recorded actions and confirmed assertions (EDIT-02). Prose alone cannot satisfy RUN-05.
5. **LIB-05** Generate one fresh `Test-Results.xlsx` inside the report folder. Include only selected cases, retaining worksheet names, tab order and source row order for a single workbook. For mixed sources, group by sheet name in first selection order. Use a single `Cases` tab for cases without a source sheet. Write one row per TCID using LIB-02. Use current case metadata, original imported Test steps and Expected, and REPORT-03 for Actual Result. For cases authored without a workbook use numbered multiline instructions and expectations from DOC-01. Validate required metadata before export. Write text as literal string cells, including identifiers and formula-like text. Leave the input file untouched.

The MVP uses one fixed template and one results folder. Defer configurable mapping, step-per-row layouts, workbook styling preservation, summary and traceability tabs, and separate workbook exports.

### EDIT — Case editor

Use a case header, ordered section list, step table, properties panel and live manual preview. The header includes Save, View history, Record, Run, Preview instructions and Export. Show unsaved changes and validation errors next to the affected field.

| Section | Kind | Instruction | Expected result | Evidence |
|---|---|---|---|---|
| Setup | Shared block | Open login and enter the selected account | | |
| Sign in | Click | Select Sign in | | |
| Verify | Assertion | Check the Dashboard heading | Heading is visible | |
| Verify | Screenshot | Capture the signed-in view | Heading and account menu fit together | dashboard |

- **EDIT-01** Add, rename, collapse, duplicate, reorder, disable and remove sections. Add, drag, move via keyboard, edit, replace, duplicate, disable or delete individual steps. Provide undo and redo. Retain identity on edits and moves. Duplicates receive new IDs. Preview broken links before deletions.
- **EDIT-02** Record into any insertion point or replace a selected range. Show old and proposed steps side by side. Cancel restores the original draft. Reconcile linked assertions, captions and evidence references explicitly when replacing targets.
- **EDIT-03** Each step has a generated instruction and optional editable override. Assertions have structured expectations and optional explanatory text. Regenerate defaults immediately when properties change. Flag stale overrides for review. Reset to generated wording in one click.
- **EDIT-04** Run a case, run through a selected step, or replay a section with its preceding setup. Show exactly which preceding actions will run and warn about repeated submissions. Start clean by default. Label partial runs as diagnostic. Stopping a run cannot undo application changes.
- **EDIT-05** Autosave drafts separately and offer recovery on restart. Save validates and publishes the draft. Autosave leaves the active revision unchanged. If the active revision changed since editing began, block the stale save and preserve the draft for review.
- **EDIT-06** Create a case under a unique TCID. The first Save creates active v1. Each subsequent explicit Save creates the next active snapshot. View history shows revision, date, optional note and active marker. Open any snapshot read-only. Restore copies its contents into a new active revision (restoring v2 after v4 creates v5). Duplicate any revision under a new TCID and case UUID starting at v1. Archive hides a case and reserves its TCID while preserving history and references. Unarchive returns it to the library.

### BLK — Block library

- **BLK-01** Turn selected steps into a named block. Define typed inputs, required flags, allowed values and non-sensitive defaults. Preview concrete instructions using bound inputs. Search by ID, name or tags and show all dependent cases.
- **BLK-02** Insert as a reference to an exact revision or as a detached copy. References expand read-only in the case. Edit inputs locally, open the source block, or detach to edit steps. A detached copy expands nested references into independent steps and preserves provenance.
- **BLK-03** Swap a block in place. Map compatible inputs, prompt for missing ones and preview changes to checks, screenshots and instructions. Reject cycles and unresolved bindings. Preserve a unique occurrence ID for each insertion.
- **BLK-04** Editing a shared block creates a new revision. Existing cases retain their pins. Offer a usage report and selective upgrade with a diff. Upgrades create new case revisions. Support nested blocks and named datasets. A dataset contains typed rows keyed by stable row ID. Bind a specific row or select rows for independent runs.

### FORM — Editing forms and signing in

**FORM-01 · Session credentials.** Beside Target URL in the localhost GUI, show **Username / Email**, a masked **Password** and **Clear credentials**. Explain that these sign in to the target application. The builder requires no user account. QA enters one pair per running builder session and can reuse it for repeated runs on the same origin. Leave both blank for cases that do not need them. Keep values in memory only. Disable browser form saving where supported. Clear the pair on explicit clear, workspace or target origin change, and builder shutdown. After restart or draft recovery, show empty fields. Multiple accounts, saved sessions, SSO and MFA automation are outside the MVP.

**FORM-02 · Discover fields.** While recording, focusing or picking a control opens a **Form fields** panel in the GUI. Group visible controls by their native form owner, including controls linked by the HTML `form` attribute. Show an ungrouped control individually when there is no form. Use accessible labels, native types and autocomplete hints. Refresh on relevant DOM changes and re-resolve before acting. Show only field metadata until QA interacts. Never scrape prefilled values or create steps for every field on discovery.

| Control | GUI behavior |
|---|---|
| Text, email, number or textarea | Edit a test value. Offer **Session username** for text and email. Suggest it for username hints or the sole email field in a login form. Require confirmation. |
| Password | Always use **Session password**. Show only whether it is set. Keep this classification if the application reveals the password. |
| Native select (single), checkbox or radio | Pick an option, set checked state or choose a radio button. Record the corresponding select, check or uncheck action. |
| Disabled or read-only control | Show its state and disable editing. |
| Hidden input, hidden form or concealed control | Ignore it entirely while hidden. Leave application-managed values such as tokens untouched. A revealed editable control becomes eligible when visible. |
| Unsupported controls such as file uploads or custom widgets | Flag an unsupported attempted edit as a manual gap. |

**FORM-03 · Record a login.** QA enters the session pair, opens the target, starts recording and picks Email. The panel proposes Email → Session username and Password → Session password. QA reviews the destination origin and field labels, then selects **Fill selected fields**. The controller applies only confirmed rows in displayed order through Playwright. Record each successful action once, suppressing duplicate recorder events. Stop if the origin changes or a locator becomes ambiguous, hidden, incompatible or noneditable. Never submit automatically. QA clicks Sign in in the target to record submission. Never send credential strings through the target recording binding.

**FORM-04 · Review and edit.** QA can also type directly in the target. For password and suspected login fields capture only the proposed source and locator. Direct typing never updates the session pair. For ordinary edits hold proposed values in memory until QA confirms **Save as test data**. Explain that saved values travel with the case. Allow QA to replace a suggestion, choose a session binding or discard the edit. Discard captured text immediately when switching to a binding. Autosave only unresolved markers for unconfirmed values and require review before Save or Run. Editing a recorded step changes the draft only. Applying it to the live page requires an explicit action.

**FORM-05 · Replay and sharing.** Use two fixed references, `qa.username` and `qa.password`. Before launch list required fields and prompt for missing values. For imported cases require confirmation of the destination and mapped fields before first use. Check the actual frame origin and control compatibility before each fill. Stop before filling on mismatch. The recipient supplies their own pair. The same saved case runs unchanged. Clear credentials cancels credential-dependent activity and closes the associated controlled contexts.

### REC — Recording and element selection

In the localhost GUI, choose a case and insertion point, enter the target URL or select a profile, then choose **Open target**. Once the separate browser is ready, select **Record** in the GUI. Keep the current mode, live steps and stop control visible in the GUI. Configure all selected elements there.

| Mode | Behavior |
|---|---|
| Record | Capture navigation, clicks, fills, selections, checkbox changes and explicit key presses |
| Inspect | Highlight and select a target without performing its application action |
| Assert | Pick an element or page, choose a property and operator, and confirm the proposed expected value |
| Screenshot | Capture the current viewport once and continue recording. Offer optional refinement in the step editor. |
| Pause | Interact without recording and mark the gap for replay review |
| Finish | Review, edit and insert the proposed steps or discard them |

- **REC-01** Coalesce typing into one fill per completed edit. Avoid duplicate clicks and resulting navigation steps. Record an explicit navigation for a deliberate URL entry. Scroll events can help the picker locate visible candidates. Persist layout intent at checkpoints. A deliberate scroll to load content is a distinct action with a target and stop condition.
- **REC-02** Prefer unique role and accessible name, label or approved test ID. Allow scoped text and explicit frame paths. Show match count and highlight the resolved element. Require a unique match for single-target steps. Allow zero or many where the assertion requires it. Flag fragile positional selectors. Never silently substitute a different target on replay.
- **REC-03** Apply FORM-02 through FORM-04 before persisting events. Suppress sensitive keystrokes, pasted text and values in recorder events, selectors, previews, history and logs. Review all recorded targets and values before saving. Unsupported gestures, popups or inaccessible frames create visible manual gaps with reasons.
- **REC-04** Validate a recording by replaying in a fresh context. Detect dependencies on paused interactions. The recorder proposes actions. QA confirms every expected result and visual baseline.

**REC-05 · Event ordering and start state.** Opening the target produces no recorded events. When QA begins a new recording into an empty case, propose one start navigation to the current safe, profile-relative path so replay works from a fresh context. Reuse an existing setup when inserting a range. Flag missing setup and sensitive or unportable destinations for review. Never persist credentials or session tokens in URLs.

Track session, page, frame, document and event sequence in the controller. Flush completed edits before submission. Reduce a checkbox click and its change event to one state action. Keep the initiating click or Enter press once across submission, redirect or route change. Keep deliberate later URL entries distinct. Reconcile acknowledgements across document replacement without relying on the old page remaining alive. Mark unresolved gaps for review.

**Recorder prototype.** Demonstrate GUI-01 through GUI-07 on both test projects with an in-memory login draft and a safe preview probe before adding persistence. Verify that navigation preserves the last action and sensitive values stay out of recorded events. Replay in a fresh context and check the dashboard independently. This diagnostic exercise cannot earn a full behavioral pass. Complete custom framing under SHOT in milestone 5. Playwright Codegen may inform the picker UX. Use public APIs and typed events for the implementation.

## 4. Behavior and evidence

### ASSERT — Expected behavior editor

**ASSERT-01** Show target, property, compatible operator, expected value or binding, timeout, description and optional evidence. Populate observed values as suggestions. Require explicit acceptance. Show the resulting human-readable check before saving.

| Property | Allowed checks | Evaluation |
|---|---|---|
| Visibility | Visible, hidden, attached, detached | Distinguish hidden from removed in the UI |
| Text | Equals, contains, matches | Show whitespace and case options, default normalized and case sensitive |
| Input value | Equals, empty, nonempty | For credential fields allow only empty or nonempty and report only that state. |
| Control state | Enabled, disabled, checked, unchecked | Validate target compatibility |
| Count | Equals, greater than, less than | Evaluate the full matching collection |
| Page URL | Equals, contains, matches | Resolve relative paths against the local profile |
| Geometry | In viewport, above, below | Require ratio or second target as appropriate |
| Appearance | Matches approved baseline | Use the visual checkpoint policy below |

**ASSERT-02** Retry checks until satisfied or timed out. Proposed default is 5 seconds per check. Use Playwright web-first assertions where applicable and bounded polling for compound predicates. Report expected, last observed, target, elapsed time and source step. A missing element can satisfy hidden or detached when explicitly selected. An invalid selector is always an error.

**ASSERT-03** Offer “Capture evidence here” on a check. Store a linked checkpoint after the check. On failure attempt safe diagnostic capture separately and preserve the original failure. A screenshot alone proves capture succeeded. A behavioral pass requires an enabled executable assertion or visual comparison.

### SHOT — Screenshot composition

**SHOT-01 · One-click capture.** During recording, QA scrolls to the desired view and clicks **Screenshot** beside Pause. Suspend highlights, wait for stability and capture the masked viewport without moving the page or nested panels. Insert one evidence checkpoint at the current position and resume the prior mode. Show a local thumbnail and optional **Edit framing** and **Recapture** actions. Recapture refreshes the same checkpoint and preserves its ID, required targets and masks. Keep the prior checkpoint intact if recapture fails. Recording previews stay local and never become approved baselines automatically.

**Automatic** is the default. From the same stable frame, collect up to 20 distinct, uniquely locatable visible landmarks. Prefer headings, dialogs, labels, table headers, buttons, links, named images and stable test IDs. Favor fully visible content and avoid redundant nested wrappers. Exclude hidden, masked and sensitive content, input values and volatile text. Keep fixed and sticky elements separate for obstruction checks. They cannot establish the scroll position. Show detected landmarks in the editor. QA can remove a suggestion or mark it required. Other suggestions remain optional.

**Custom** lets QA pick an anchor, required elements and alignment, preview the result and choose any scope below. The anchor must be included. Framing and purpose are independent. Either mode supports evidence or an explicitly configured visual comparison.

| Scope | Capture rule |
|---|---|
| Element | Capture the anchor's bounds. Required elements must fit inside the captured portion. |
| Region | Capture the union of required bounds and anchor with configured padding. |
| Viewport | Capture the configured viewport after placing the anchor and fitting the group. |
| Full page | Capture document content. Verify required elements are present in the output, including clipping inside nested scrollers. |

**SHOT-02 · Settings.** Save purpose, stable checkpoint ID, caption, framing mode, scope, viewport profile, required targets, masks, readiness checks, timeout and failure policy. Default to Automatic, viewport, evidence, no required targets and a 10-second budget. Automatic preserves recorded placement with no added padding. Custom defaults to centered alignment and 16 CSS px padding. Required targets must fit fully in both modes. “Must already be in frame” forbids scrolling at every level, including during measurement.

**SHOT-03** Implement the following bounded algorithm.

1. Apply GUI-05 for authoring previews and replay. Establish the saved viewport and scale before navigation. Wait for explicit readiness conditions, fonts and stable geometry. Resolve required targets, any custom anchor and masks. Reject missing or ambiguous required matches and unavailable mandatory masks. In Automatic resolve optional landmarks against the current DOM, including offscreen matches. Skip missing or ambiguous suggestions and record them in the result.
2. Measure bounding boxes in a common coordinate space including frame offsets. Identify clipping ancestors, scrollable panels and fixed or sticky obstructions. Determine the usable capture area for the selected scope.
3. For each scrollable ancestor, from inner to outer, calculate the offsets that can contain each required rectangle. In one dimension, a target spanning coordinates a through b in scroll content with usable viewport offsets L through R permits scroll positions from b − R through a − L. Intersect these intervals with the legal scroll range and choose the feasible position closest to the requested alignment. For Automatic, use the median change in matched landmark positions relative to each scroller as the desired scroll delta, clamped to the feasible range. Prefer fully visible recorded landmarks, using partial ones only as fallback. Recompute after each inner scroll. Use the viewport for the outermost comparison. Never replay a fixed scroll offset. Repeat on both axes. Apply padding once at the final capture boundary.
4. In Automatic verify that at least one matched scrolling landmark or required target is visible and unobstructed in the final frame. Re-measure after scrolling and layout changes. Bound retries by the checkpoint timeout. For full page, allow targets at different document heights. Do not assume a full-page capture expands independently scrolling panels.
5. Check every required target against the final crop and clipping ancestors. Check for overlays using hit testing at multiple interior points, allowing descendants. Verify viewport intersection where applicable. Intersection alone cannot establish lack of obstruction. Flag uncertain compositions for review. Sampling cannot guarantee every pixel is unobstructed.
6. Apply masks, capture, and verify geometry did not shift during capture. Retry unstable frames within the budget. Attach the final image and a record of target bounds, scope, applied masks and profile. Suppress unsafe diagnostics when masking fails.

**SHOT-04** Losing optional landmarks alone does not fail a checkpoint while usable matches remain. For Automatic framing, show how many saved scrolling landmarks are visible and unobstructed in the final frame. Exclude fixed, sticky and user-removed suggestions from the count. If fewer than half remain visible and the checkpoint otherwise succeeds, show **Framing changed** with the count and missing labels in the GUI and Results.md. For example, one of four warns and two of four does not. Skip the ratio when no scrolling landmarks were saved. Warnings never override required-target failures, masking rules or visual comparison results. If no usable landmarks or required targets exist during recording, offer Custom picking or recapture before saving. If replay cannot verify any such match, report **Framing unavailable** and fail the checkpoint. A safe diagnostic image may accompany the failure. Default failures also include a missing or ambiguous required target, group too large, clipped target, obstruction, unstable layout and unresolved mask. Report the affected targets, requested frame and measured bounds. QA may explicitly configure separate named captures for evidence. A split capture cannot satisfy a single-frame requirement or replace a visual comparison. Never silently zoom out, change viewport, hide application content or approve a new baseline.

**SHOT-05** Evidence mode attaches the image to the run. Visual mode compares against an approved PNG with the same case occurrence, checkpoint, dataset variant and rendering profile. Pin browser build, OS/rendering environment, fonts, viewport, scale, locale, time zone and colour scheme for visual runs. Record masks, animation policy and comparison thresholds. Default to zero differing pixels under the configured pixel comparison threshold. Expose both settings in the editor.

**SHOT-06** Missing or incompatible baselines produce “Needs review”. Show expected, actual and diff on mismatch. Approval is an explicit action recording reviewer label, timestamp, source run and image hash. It creates a new revision with the baseline binding. A failed run stays failed. Never update baselines automatically in CI. Require reapproval after changing target composition, masks or visual settings. Keep run evidence separate from approved assets.

## 5. Portable definition contract

**DATA-01** Store UTF-8 YAML using the JSON-compatible subset. Validate with versioned JSON Schema and semantic checks. Reject duplicate keys, custom tags, aliases, unknown operation kinds and unsupported schema versions. Use the same parsed object model for UI and agent input. Supply machine-readable validation errors with entity, step path, field and reason.

| Object | Required data and invariants |
|---|---|
| Revision envelope | schemaVersion, kind, uuid, id, name, revisionId. Each entity has a stable UUID and each saved snapshot has a unique revision UUID. |
| Case | Optional Req ID (required for workbook export), description and portable source snapshot (LIB-04) with tab and row positions, ordered sections, preconditions, optional suite/tags, dataset bindings and baseline map. Business ID unique among active cases in the workspace. |
| Section | Stable ID, name, ordered steps, optional enabled flag defaulting to true |
| Step | Stable ID within owning definition, kind, typed payload, optional enabled, description override and timeout |
| Block | Typed parameter declarations and ordered steps. Input types include string, number, boolean, enum and credential reference. |
| Reference | Entity UUID and exact revisionId. Optional display ID is informational. |
| Dataset | Typed columns with sensitivity flags and unique row keys. Credentials use aliases only. |
| Target | One selector strategy with required arguments, optional parent scope and ordered frame path |
| Automatic screenshot | Store viewport dimensions in CSS pixels and ordered landmarks with sanitized semantic locator, viewport-relative bounds, full or partial visibility, and ordered scroll-container locators with container-relative bounds. Save original scroll offsets for diagnostics only. Keep explicit requirements separate. Exclude raw DOM and preview images from definitions. |
| Baseline | Checkpoint occurrence key, rendering profile fingerprint, image hash, comparison policy and approval metadata |
| Suite | Ordered pinned case references with an ID, UUID and revision history |

**DATA-02** Local revision numbers increase per entity. Only the revision UUID identifies a snapshot across workspaces. Reuse an existing revision UUID only when the validated definition including entity identity matches exactly. Reject inconsistent reuse. Each newly saved edit, restore or copy creates a fresh revision UUID. Exchange requires no ancestry tracking.

**DATA-03** Step kinds are action, assert, screenshot, block and manual. Action names include goto, fill, click, select, check, uncheck, press and scrollUntil. Validate payloads per operation. Parameters bind through explicit objects such as `{param: username}`, `{credential: qa.password}` or `{dataset: customer.name}`. No evaluation of embedded code. After resolving parameters, allow only FORM-05 references on compatible fill actions. Reject literal passwords and unknown credential names. Resolve relative navigation through local profiles.

### Example standalone case

The following example works as a definition without a shared block. The test application must supply the named controls and the recipient must bind the two aliases.

```yaml
schemaVersion: 1
kind: case
uuid: 9a7b3c21-3a65-4e51-8c82-16307b60b721
id: LOGIN-001
name: Successful login
revisionId: b8605fad-e6f3-4f82-a379-03c3a0dc880d
preconditions:
  - An active test account is available.
sections:
  - id: credentials
    name: Enter credentials
    steps:
      - id: open
        kind: action
        action: goto
        path: /login
      - id: email
        kind: action
        action: fill
        target: {label: Email}
        value: {credential: qa.username}
        description: Enter the test account email.
      - id: password
        kind: action
        action: fill
        target: {label: Password}
        value: {credential: qa.password}
        description: Enter the test account password.
  - id: submit
    name: Sign in and verify
    steps:
      - id: sign-in
        kind: action
        action: click
        target: {role: button, name: Sign in}
      - id: heading
        kind: assert
        target: {role: heading, name: Dashboard}
        property: visibility
        operator: visible
        timeoutMs: 5000
      - id: dashboard
        kind: screenshot
        after: heading
        purpose: evidence
        scope: viewport
        framing: custom
        anchor: {role: heading, name: Dashboard}
        required:
          - {role: button, name: Account menu}
        alignment: center
        paddingPx: 16
        profile: desktop
        masks: []
        onFailure: fail
        description: Capture the Dashboard heading and account menu together.
```

### Example automatic viewport checkpoint

The camera button generates this alternative to the custom screenshot step above. The observed elements guide scrolling. QA can make either mandatory in the editor.

```yaml
id: dashboard
kind: screenshot
after: heading
purpose: evidence
framing: automatic
scope: viewport
profile: desktop
viewport: {width: 1280, height: 720}
landmarks:
  - target: {role: heading, name: Dashboard}
    bounds: {x: 48, y: 96, width: 200, height: 40}
    visibility: full
    containers: []
  - target: {role: button, name: Account menu}
    bounds: {x: 1040, y: 100, width: 160, height: 36}
    visibility: full
    containers: []
required: []
masks: []
onFailure: fail
```

### Example reusable block and insertion

```yaml
schemaVersion: 1
kind: block
uuid: 3583306e-bdab-4214-9cb0-3fc8b0858fb1
id: AUTH-001
name: Enter credentials
revisionId: e23066e3-e3c7-41e5-b815-8a3d8d3276ac
parameters:
  email: {type: credential, required: true}
  password: {type: credential, required: true}
steps:
  - id: email
    kind: action
    action: fill
    target: {label: Email}
    value: {param: email}
  - id: password
    kind: action
    action: fill
    target: {label: Password}
    value: {param: password}
```

Replace the two fill steps after open with this occurrence.

```yaml
id: enter-account
kind: block
ref:
  uuid: 3583306e-bdab-4214-9cb0-3fc8b0858fb1
  revisionId: e23066e3-e3c7-41e5-b815-8a3d8d3276ac
inputs:
  email: {credential: qa.username}
  password: {credential: qa.password}
```

**DATA-04** Resolve references recursively in declared order. Key each expanded step by case UUID, section ID, chain of occurrence IDs and leaf step ID. Add dataset row and profile for artifacts. Validate unique IDs, link order, types, disabled dependencies, cycles, maximum depth and expanded size. Proposed limits are 16 nested blocks and 10,000 expanded steps per case. Emit a readable dependency path on failure.

## 6. Local storage and exchange

### STORE — Workspace

- **STORE-01** SQLite owns cases, snapshots, drafts, dependencies and run records. Enforce one case per workspace TCID and exactly one active revision per saved case. Default runs, instruction previews and executable exports to that revision. Explicitly pinned references and historical reports keep their original snapshots.
- **STORE-02** Store approved images and run artifacts on disk using generated safe paths. Apply FORM-01 to both credential values. Exclude them from SQLite, browser storage used by the builder, profiles, drafts, run plans, workbooks, reports, logs and packages.
- **STORE-03** Stage and verify files before referencing them. In one SQLite transaction check the expected active revisions, insert snapshots and update active pointers. Roll back on conflict or interruption. Cleanup must preserve files referenced by retained snapshots and runs.

### PKG — Export

**PKG-01** Export a single case, selected cases, a suite, selected blocks or the whole committed library. Keep the REPORT-02 folder separate from executable ZIPs. Show the selected roots, dependencies, estimated size, included assets and unresolved requirements. Prompt to save or exclude drafts. Whole-library export selects active revisions of unarchived entities plus required dependencies. Explain that local settings and run history stay local.

**PKG-02** Walk all pinned references transitively, deduplicate definitions by revision UUID and include definitions, datasets, approved baselines, portable rendering settings and required alias names. Selected exports need only include the payloads required by the selected revisions. Block export for missing pinned dependencies. Mark manual-only cases and pending baseline approvals in the preview.

**PKG-03** Each ZIP contains manifest.json plus declared payloads. The manifest includes package format version, export UUID, UTC creation time, producer version, selected roots, requirements and a payload inventory. Each file entry includes relative path, byte count, media type and raw SHA-256. Definition entries also include kind, UUID, business ID and revision UUID. Require unique normalized paths and exactly one entry per payload. File checksums detect corruption. They do not authenticate the sender.

**PKG-04** Exclude credentials, session state, cookies, machine paths, local URLs, raw traces, run evidence and secrets from portable content. Inspect dataset values, free text and approved images before sharing. Show a review screen for potentially sensitive content and require replacement or exclusion of sensitive dependencies before export. An excluded required dependency prevents an executable export. Provide a separate explicit redacted report export for run evidence.

### IMP — Import and reconciliation

1. **IMP-01** Open locally in staging. Validate archive limits, paths, checksums, manifest, supported schemas, references and asset types before writing library content. Reject traversal, absolute paths, links, duplicate normalized names, undeclared files and executable payloads. Apply bounded decompression and image decoding. Proposed limits are 5,000 files, 500 MB expanded and 50 MB per file. Show which limit failed.
2. **IMP-02** Show a dry run with counts, per-item decisions, dependency tree and field-level differences. Show section moves separately from edits using stable IDs. Preview images side by side. Include changes to required aliases and URLs. Import never launches the application under test.
3. **IMP-03** Apply the choices below to executable ZIP imports. Workbook reimports follow LIB-04. Show local and incoming differences before any replacement. Incoming revision numbers never determine precedence.
4. **IMP-04** Recompute the final dependency graph after decisions. Display every affected case and unresolved binding. Prevent commit of broken references. A recipient may import an intact package before binding local credentials. Block execution until required bindings are satisfied.
5. **IMP-05** Apply approved changes under STORE-03. Recheck identities and active revisions against the preview. Cancellation or failure leaves the library unchanged. Return a receipt listing additions, replacements, skips and copies.

| Situation | Decision |
|---|---|
| New case with unused TCID and UUID | Add as local v1 on confirmation. |
| Already stored revision | Reuse without duplicating it or changing the active revision. |
| Same case UUID and TCID, unseen revision | Keep existing by default. Offer Replace or Import as copy. |
| Same TCID with different UUID or same UUID with different TCID | Keep existing or Import as copy under a new unique TCID. |
| Missing dependency or unsupported schema | Block import until resolved. |

**IMP-06** Keep existing leaves the local case untouched. Replace saves the incoming snapshot as the next active local revision, preserving previous snapshots. Import as copy follows EDIT-06. Update references in copied imported definitions with fresh revision UUIDs and preview the changes. Preserve exact dependency snapshots even when the recipient has a different active block. Never upgrade existing consumers implicitly. Block dependent imports if a decision leaves a required snapshot unavailable.

**Example.** Alice and Bob both edit LOGIN-001 v3. Alice compares Bob’s incoming changes with her v4. Replace makes Bob’s snapshot her v5. Restoring her v4 then creates v6. Runs against v4 and v5 still open their original definitions.

## 7. Execution, instructions and results

### RUN — Playwright adapter

- **RUN-01** Freeze the selected revisions, settings and dataset rows into a run plan. Validate supported capabilities, allowed destination origins, required aliases, profile availability and baseline compatibility. No downloaded scripts, arbitrary JavaScript or shell expressions in definitions. Apply FORM-05. Pass values to workers in memory only at execution.
- **RUN-02** Register one Playwright Test case per selected case and dataset row during discovery using a deterministic local snapshot. Use the same immutable snapshot across workers. Resolve each enabled step through an allowlisted handler inside test.step(). Group reports by section and block occurrence. A change to the editor cannot change an active run.
- **RUN-03** Use a fresh browser context for each case and row. Default to serial execution and no automatic retries of state-changing actions. Allow independent parallel cases only with isolated test data. Stop on first required failure. Mark downstream steps unexecuted. Cancellation closes the context and retains completed results.
- **RUN-04** Support headed execution from the editor and headless execution from a CLI using the same resolver. Proposed CLI verbs are validate, plan, run and render. Accept workspace, case or suite, profile and output directory. Return zero only for a complete pass, 1 for failed checks and 2 for blocked, incomplete, cancelled or infrastructure errors. Emit machine-readable JSON alongside a human report. For credential-dependent CLI runs prompt interactively with echo disabled. Without an interactive terminal return blocked (2). Never accept credentials as command-line arguments.
- **RUN-05** A full pass requires all required actions, checks and checkpoints to succeed, with at least one behavioral check. Manual gaps, disabled required checks, diagnostic ranges and evidence-only runs cannot earn a full pass. Show skipped steps with reasons. Distinguish application assertion failures from environment errors, capture failures and pending approvals.

### DOC — Manual output

**DOC-01** Flatten exactly the same revision and selected row as the runner. Preserve section headings, preconditions and block boundaries. Use deterministic templates with reviewed overrides. Show friendly aliases for secrets. Include manual steps, mark disabled steps in review mode and exclude them from executable instructions. Link checks and evidence by stable ID where explicitly associated. Otherwise give them their own numbered rows.

**DOC-02** Preview in the editor and write `Instructions.md` per case in REPORT-02. Include TCID, Req ID when available, title, description, revision, profile, dataset label, numbered instructions, expected results and named screenshot checkpoints. Describe framing requirements in natural language. Keep observed outcomes separate. For multiple rows use a labeled section per dataset row. LIB-05 preserves the original business wording alongside these current execution instructions.

#### Example manual output for LOGIN-001

Precondition — An active test account is available.

| # | Section | Instruction | Expected result | Evidence |
|---|---|---|---|---|
| 1 | Enter credentials | Open the login page at /login. | | |
| 2 | Enter credentials | Enter the test account email. | | |
| 3 | Enter credentials | Enter the test account password. | | |
| 4 | Sign in and verify | Click Sign in. | | |
| 5 | Sign in and verify | Check the Dashboard heading. | The heading is visible. | Capture the heading and Account menu button together in one viewport. |

### REPORT — Execution history

**REPORT-01** Record run ID, case ID and UUID, local revision number and revision UUID, block pins, profile fingerprint, environment label, row key, start time, duration and outcome. For each expanded step record occurrence path, instruction, expected and observed result, status, duration, error category and relative evidence links. Never overwrite another run's artifacts.

**REPORT-02** Provide local history filtered by case, revision, date and result. Show expected, actual and diff images together for visual failures. Export one reviewed, redacted folder per run with the LIB-05 workbook and one subfolder per selected case, including failed and unexecuted cases. Use safe, collision-free directory names derived from sheet and TCID. Show the relative case path in Actual Result. Keep all links relative so the folder works offline after moving it. Allow manual deletion and configurable retention of run artifacts. Protect baselines and case definitions from retention cleanup.

```text
QA-Report-<run-id>/
  Test-Results.xlsx
  Login/
    LOGIN-001/
      Instructions.md
      Results.md
      Screenshots/
        01-dashboard.png
```

**REPORT-03** Begin Actual Result with the RUN-05 outcome and a concise human-readable observation generated from sanitized run events. For example, “Failed — expected 3 items, observed 2.” For blocked, incomplete, cancelled or unexecuted cases give the reason. Never copy Expected as proof or infer success from a screenshot. For multiple dataset rows summarize counts by outcome and allow a pass only if every selected row passed. Put full REPORT-01 details, relative links to instructions and safe screenshots, and reasons for missing evidence in `Results.md`. Separate evidence by dataset row when applicable. Retain the original failure when capture is suppressed.

## 8. Operational constraints

- **OPS-01** Restrict the local service to loopback, validate request origin and require a per-session token. Separate the tested page from privileged editor APIs. Keep recording indicators visible in the localhost GUI. Disable traces and video for credential-dependent sessions. Redact both session values from observations and errors. Automatically mask credential controls in previews, evidence and diagnostics. Require masks for visible echoes such as an account email. Suppress capture if a required mask cannot be applied (SHOT-03).
- **OPS-02** Provide keyboard access for picking alternatives, editing, reordering and conflict resolution. Identify errors with text and focus the first invalid field. Make long imports, recordings and runs cancellable before commit.
- **OPS-03** Version schema, package format and application independently. Preserve original bytes before migration. Validate migrated objects, regenerate affected pins and present a migration summary before committing. Never silently discard unknown fields.
- **OPS-04** Validate incoming content identically regardless of whether a human, recorder or agent created it. Agent workflows may create drafts and propose revisions. Baseline approval and import conflict decisions remain explicit user actions.

## 9. Acceptance suite

### 9.1 Required test projects

Maintain two independently runnable test projects. Use the same small fictional customer administration workflow for both. Supply seeded customers, search, filters, pagination, details, editing and validation, save or cancel confirmation, conditional account settings and logout. Make it possible to vary delays, spacing, labels, missing controls and validation outcomes and reset all changes without Atomy. Keep the fixture data synthetic. Each must expose a login form, dashboard, account menu, delayed content, nested scrolling, fixed banners, duplicate labels and a configurable layout. Use equivalent accessible names and roles for the shared journey. Document setup, start, reset and test data for each. Both projects must run independently of the builder.

| Project | Required behavior | What the test must demonstrate |
|---|---|---|
| Test PYSX project | Render HTML on the server and submit the login form through a real full-document navigation. | The original document is replaced, recording continues and the next step targets the new document. |
| Test Vite React project | Render with React through Vite. Submit without replacing the document, change the client-side route and re-render a control. | The document survives, the control is replaced and the picker resolves its replacement without duplicate events. |

Include a hidden form revealed on demand, a hidden input, ordinary text, select, checkbox, radio, read-only and disabled fields on both projects.

Run the same standalone builder build and shared case definition against both base URLs. Allow local credentials and project-specific visual baselines. Do not fork the shared steps, inject framework-specific workarounds or add QA integration code to either target. Other frameworks, including Svelte, can be tested later. They cannot substitute for either required project.

### 9.2 Existing acceptance cases

Run browser-dependent AT cases on both projects. Run project-independent storage, schema and package checks once per candidate build and link those shared results from both project reports. Use two independent temporary workspaces and distinct credentials. Run exchange tests without a shared database or shared filesystem beyond the transferred ZIP.

| Test | Exercise | Required result |
|---|---|---|
| AT-01 | LIB · Import E2E and Login tabs with 0007, LOGIN-001, multiline steps and blank Actual Result. Repeat after recording and changing only Actual Result. | Both IDs, DRS references, source wording and tab order survive. Repeat creates zero revisions and preserves automation. Duplicate IDs across tabs and blank Expected identify offending cells. |
| AT-02 | EDIT · Replace a recorded section, undo, then recover a draft after closing | Unaffected step IDs and check links survive. Cancelling leaves the original intact. |
| AT-03 | REC · Record login, inspect a button, pause and resume | One fill per field, inspection causes no click, paused input is absent and replay exposes missing setup. |
| AT-04 | ASSERT · Delay a heading, then change its text | Delayed expected text passes within timeout. Wrong text fails with expected and observed values. |
| AT-05 | BLK · Reuse a block twice, detach one occurrence, publish an update | Independent occurrence paths, unchanged pins and detached copy. Only approved consumers upgrade. |
| AT-06 | DATA · Introduce a reference cycle, wrong parameter type and duplicate step ID | Each fails validation with the precise path before launching a browser. |
| AT-07 | SHOT · Click Screenshot once, then insert 600 px above the dashboard and move a nested panel | Recording leaves scroll positions intact. Replay scrolls both levels and restores the visible heading and control together without manual picks. |
| AT-08 | SHOT · In Custom require both targets. Cover the heading with a sticky banner and force targets farther apart than the viewport | Reframe if feasible. Otherwise report obstruction or impossible fit and never pass the single-frame checkpoint. |
| AT-09 | SHOT · Start without a baseline, approve, rerun and change one visible component | Needs review, then pass, then failure with diff. Approved image stays unchanged after failure. |
| AT-10 | SHOT · Require initial visibility of an offscreen control | Fail without moving the page. A separate evidence checkpoint may scroll. |
| AT-11 | PKG · Export one case with nested blocks, dataset and baseline into an empty library | All exact dependencies resolve after local binding. Reimport adds no duplicates. |
| AT-12 | IMP · Import Bob’s independently edited LOGIN-001 over Alice’s v4 | Keep preserves v4. Replace creates active v5 after review. Reimport creates no duplicate. |
| AT-13 | IMP · Import unrelated UUIDs sharing LOGIN-001 | Replace is unavailable. Import as copy creates a distinct UUID and unique TCID at v1. Original stays intact. |
| AT-14 | IMP · Tamper with an image, remove a block, cancel preview and interrupt a transaction | Rejected and cancelled imports leave the library unchanged. Restart shows either the entire transaction or none of it. |
| AT-15 | RUN · Run a section, a manual-only case and a complete case with two data rows | Diagnostic and manual runs cannot pass. Rows have isolated contexts and evidence paths. |
| AT-16 | DOC · Render an automated imported case with nested blocks and a custom description | UI, Markdown and run events agree on expanded order, checks and evidence. XLSX retains original steps and expectations in one row. No credential values appear. |
| AT-17 | STORE · Save through v4, run, restore v2, try a stale save, archive, reopen and unarchive | Only v5 is active and contains v2 content. Run, preview and export default to v5. The old report resolves v4. Stale draft and all snapshots survive. |
| AT-18 | OPS · Record and replay with unique dummy credentials, then remove a required mask | Neither value appears in persisted data, screenshots, logs or exports. Unsafe capture is suppressed. |
| AT-19 | REPORT · Export a two-tab run with a pass, failed count check and unexecuted case. Move the folder. | Eight headers, original tabs and one row per TCID survive. Actual Result gives observations or reasons and resolves to each case folder. Instructions, revision, failing occurrence and relative evidence links work offline. The source file is unchanged. |
| AT-20 | IMP · Import a package with a path escaping staging or an unsupported version | Reject before commit with an actionable diagnostic and no writes outside staging. |
| AT-21 | FORM · Pick Email, confirm both bindings, fill, submit and replay twice. Clear, restart and try a different origin. | One action per field and submission. Reuse works on the same origin. Missing values block before launch. No credentials reach another origin. |
| AT-22 | FORM · Reveal a form, edit ordinary controls, change a text proposal to Session username and recover a draft | Only confirmed test data persists. Replay uses edited values and bindings. Hidden inputs remain untouched. Disabled and read-only fields cannot be edited. |
| AT-23 | SHOT · Record four optional landmarks. Leave three, two, one and zero visible. Repeat with one missing landmark marked required. | Three or two succeed without a warning. One succeeds with Framing changed in the GUI and report. Zero reports Framing unavailable. Losing a required target fails even when other matches remain. |

### 9.3 Framework acceptance cases

Automate FW-01 through FW-09 on **each** project. Record the project, builder revision, instrumentation digest, fixture revision, browser profile, case ID, expected and actual outcomes and evidence links. A negative test passes only when it observes the specified failure.

| ID | Exercise | Required result |
|---|---|---|
| FW-01 | Launch the builder outside the target repository. Enter the URL, open the target and initialize recording twice. | Two separate windows open. The target has no QA controls or layout changes. A single action produces one event. |
| FW-02 | Open the login page before recording. Record LOGIN-001, submit and select the Dashboard heading after the transition. | Verify the document lifecycle in §9.1. The draft and recording mode survive. The start path, each field edit and submission appear once, in order. Fresh replay reaches the dashboard without a manual navigation. |
| FW-03 | Inspect the account button, cancel, then activate it normally. Edit the step in the localhost GUI. | Selection and editor clicks never trigger application actions or add steps. The normal click opens the menu once. |
| FW-04 | Pick a delayed control, replace its DOM node, then add a visibility check. Deliberately change the expected text and replay a text check. | The current control resolves. The valid check passes and the wrong expectation fails at the correct step. |
| FW-05 | Highlight the heading, capture automatically, refine in Custom, force a preview failure and replay in a fresh context. | Captures contain neither highlights nor editor UI. Inspection recovers after both previews. Replay has no recorder. Required targets appear together and application obstructions remain detectable. |
| FW-06 | Export the recorded case, import it into a clean workspace and replay on the other project. Repeat in reverse. | Both directions pass with unchanged shared steps. Instructions, assertions and evidence retain their IDs and meaning. |
| FW-07 | End recording, interact with the app, then start a second session and record one click. | No stale highlights or events after teardown. The new session receives exactly one click. |
| FW-08 | Try an invalid and an unreachable destination. Relaunch with a valid URL via the CLI argument. | Both failures are actionable in the GUI. The draft survives. The valid destination is prefilled and opens on request without automatically recording. |
| FW-09 | Disconnect the GUI during recording, reconnect, resume, then close the target. | Capture pauses, acknowledged steps survive once, gaps are flagged and closing the target stops recording. QA can relaunch from the GUI. |

### 9.4 User review and approval

After the required tests pass, supply both runnable projects, launch instructions, the reports and the candidate build to the user. On **each** project the user must personally review the workflow, record and edit a case, define an assertion, inspect screenshot framing and replay the saved case. Ask the user to confirm that the two-window workflow is usable, all authoring controls stay in the localhost GUI, the application behaves normally and the instructions and screenshots represent the intended behavior.

| Project | Candidate and report | Automated cases | User review | Explicit user decision | Reviewer, date and feedback |
|---|---|---|---|---|---|
| PYSX | Pending | Not run | Pending | Pending | — |
| Vite React | Pending | Not run | Pending | Pending | — |

Record the user's decision for each project as **Approved** or **Changes requested**. A single explicit approval naming both projects may cover both rows. Attach the review reference to the specific build. Test results, visual baseline approval, agent review and silence cannot grant user approval. If tests pass while a decision is missing, report **Awaiting user approval**. If changes are requested, track the feedback, retest affected workflows and obtain renewed approval for affected projects. Keep acceptance open while any required test is failed, skipped or blocked, or either approval is missing.

## 10. Delivery plan and review decisions

| Milestone | Scope | Exit demonstration |
|---|---|---|
| 1. Recorder prototype | Both mock applications, installable two-window shell, session bindings, event ordering, recovery and in-memory replay | Record and replay a login on each app from a fresh browser context before adding SQLite. |
| 2. Usable test builder | Local revisions and drafts, form editing, behavioral checks, early run history, manual preview and automatic screenshots with nested scrolling | Author a customer case, save, reopen, change the layout and replay with evidence. |
| 3. Complete QA workflow | Workbook intake, section editing, re-recording, instructions and reviewed report export | Import two tabs, automate a case and open the moved REPORT-02 folder offline. |
| 4. Collaboration | Single-case ZIP, reviewed return edits and shared blocks with exact pins | Complete the §1 exchange and selectively upgrade a reused login block. |
| 5. Advanced capabilities and release | Nested blocks, datasets, suites, full package exchange, custom framing, visual baselines, advanced reports, CLI, accessibility, migration and packaging | Install the practice kit, run §9 and attach passing reports and explicit user approval for both projects under §9.4. |

### Decisions for review

| Decision | Proposed starting point | Evidence needed |
|---|---|---|
| Workbook compatibility | LIB-02 fixed template and workspace-wide TCIDs | Verify header spelling, row layout and cross-tab uniqueness against a sanitized sample when available |
| Distribution | Standalone localhost GUI with proposed packaged runtime | QA operating systems, installation permissions and browser policy |
| Recorder implementation | Minimal vanilla JS instrumentation with controller-managed session state | Verify navigation, frames, authentication and redaction on both projects |
| Visual consistency across machines | Portable evidence everywhere, visual comparison only on compatible profiles | Supported environments and team baseline approval process |
| Shared data and session handling | One in-memory username/password pair (FORM-01) and isolated rows | Test account lifecycle, reset procedure and allowed origins |
| Existing automation | Preserve usable test.step reporting and introduce a shared resolver | Current repository conventions, test fixtures and report samples |

**Release criterion.** Both project rows in §9.4 must show passing required cases, completed user review and explicit user approval. A second analyst can import, inspect, edit, execute and return a case using the UI alone. The original author can review incoming differences, preserve local work and reproduce the accepted revision. No automatic pass is possible for an incomplete behavioral check or an invalid required screenshot.

## Reference material

- [Playwright initialization scripts](https://playwright.dev/docs/api/class-browsercontext#browser-context-add-init-script)
- [Playwright browser bindings](https://playwright.dev/docs/api/class-browsercontext#browser-context-expose-binding)
- [Playwright test generator and locator picker](https://playwright.dev/docs/codegen)
- [Playwright locator assertions and viewport intersection](https://playwright.dev/docs/api/class-locatorassertions)
- [Playwright locator screenshot behavior](https://playwright.dev/docs/api/class-locator#locator-screenshot)
- [Playwright visual comparisons](https://playwright.dev/docs/test-snapshots)
