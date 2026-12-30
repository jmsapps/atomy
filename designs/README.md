# Atomy screen designs

Open [the screen index](index.html) locally in a browser. No server or network is needed. Use **Esc** to return to the index. Each screen has a stable fragment such as `#block`. For a quick look, open the rendered examples below.

| Project list | Expanded case | Selection |
|---|---|---|
| ![Projects](previews/projects.png) | ![Full last run inside the expanded case](previews/expanded.png) | ![Two cases checked across groups](previews/selected.png) |
| Save Step and stage Login | Stop and publish | Edit an existing case |
| ![Action instructions and block fields](previews/block.png) | ![Case details and two steps](previews/stop.png) | ![Steps and focused properties](previews/edit.png) |

## How to use these designs

Use the [Atomy logo](brand/atomy-logo.svg) at 32 px tall in the manager and 27 px tall in the recorder. For the symbol alone, use the [teal mark](brand/atomy-mark.svg) on light backgrounds or the [mint mark](brand/atomy-mark-dark.svg) on dark backgrounds. The [favicon](brand/favicon.svg) has wider gaps for small sizes and adapts to the browser theme. The app builds directly from these files.

Follow the hierarchy, grouping, labels for core actions and disclosures shown here with the [MVP specification](../specs/mvp/Atomy-MVP-Spec-v0.1.md) and [story](../specs/mvp/Atomy-MVP-User-Story.md). Preserve the distinction between the manager, trusted recorder and target. The white Customer Portal page with purple accents stands in for an arbitrary site. The real panel must be isolated from it.

**The screens define visual hierarchy and action placement.** Use the MVP for behavior, validation, security and keyboard interactions. The HTML is a collection of synthetic examples at 1280 × 720. Only links and selected controls demonstrate transitions. Hovering a static control shows “Layout example only”. Implement every specified action, including those shown as static. A missing prototype link never means a feature is disabled or optional.

The examples use fixed data. Form edits, credentials, navigation, captures and runs are simulated. Never enter real information. The mockup's hash routes, Escape shortcut, markup and placeholder thumbnails are for review only. Use real controls, accessible focus and clean target captures in the implementation. Keep the primary action reachable when content scrolls. Capture separate implementation evidence.

### Details that matter during implementation

- **Recording.** Open browser starts on the selected environment's base URL. [Idle](index.html#idle) shows the site after navigation. Record starts capture. Ctrl+click or keyboard picking offers relevant actions. Save and fill fills one field. The analyst submits the form. A screenshot is a tick box on a check. A check and a step boundary are independent actions. The illustrated five operations belong to one numbered step.
- **Environments.** Keep the Environment dropdown, the selected base URL and Open browser together at the top of the project. Manage environments is the last item in the dropdown. With none selected, ask for a choice where the base URL would be. Lock the dropdown while a recording is unfinished. Results, readiness and history follow the selection. Cases, blocks, suites and drafts do not. Removing an environment archives it unless Permanently delete is ticked.
- **Saving.** Save as Block starts unchecked on every case step. Each choice stages one linked occurrence. Confirming a continuous step resumes capture. A step finished from Stop returns to final review. Editor-initiated insertions and replacements use REC-04. The optional View in Cases link illustrates returning to the manager. The case is already saved and runnable.
- **Last run.** Expanding the case shows the full result below the existing management actions. Keep the existing Run history links and pill tooltip. Only a screenshot opens a modal. Ready means runnable. Failed refers to a previous run. A new approved case can run directly. Opening a failed check preserves the saved expectation. An unexpected Guest option is a failure, never an instruction to accept Guest. The wording warning illustrates a separate deliberate edit.
- **Collections.** Only checkboxes select cases. Review selection inspects members. Run selected applies RUN-01 to those members. Save as suite names and stores the selection. The first publication, populated library and later shared-block examples use different snapshots. Their counts are examples, never constants.
- **Shared edits.** The registration example shows a read-only child of Fill customer details. Editing shared content requires an explicit choice and a separate save. The impact example shows the later Login change in story §11. Detach affects one occurrence. See PROJ-05 for both paths.

## Walkthrough

| Story | Open these states | What should be obvious |
|---|---|---|
| §1 | [First launch](index.html#empty) · [Projects](index.html#projects) · [Create](index.html#new) · [Cases](index.html#start) · [Settings](index.html#settings) | One centered start action. Reopen by row. One activation opens the browser. The browser preference applies across projects. |
| §§1–3 | [Idle](index.html#idle) · [Recording](index.html#live) · [Timeline](index.html#timeline) · [Paused](index.html#paused) · [Visible suggestion](index.html#visible) · [Text equals](index.html#check) | Task buttons and a separated edge chevron. Picking shows choices in one side panel. A deliberate pause has Resume. A successful continuous Save Step returns to active capture. |
| §§2, 12 | [Save and fill](index.html#value) · [Saved values](index.html#vault) · [Locked](index.html#locked) | Show site, field and destination. Keep management project-scoped. Require authentication before reveal or edit. |
| §§3–4 | [Step](index.html#step) · [Optional block](index.html#block) · [Typed value](index.html#data) · [Resumed](index.html#next) · [Options](index.html#options) · [Second step](index.html#second) | Edit the action lines and numbered instruction together. Toggle Save as Block to see name and start. Keep one step, one reference and a single submission. |
| §§4–6 | [Unfinished](index.html#unfinished) · [Stop](index.html#stop) · [Duplicate ID](index.html#retry) · [Saved](index.html#saved) · [Run](index.html#ready) · [First result](index.html#passed) · [Insertion failure](index.html#failed) · [Standalone block](index.html#standalone) | No manager switch to publish. Show a remedy instead of Ready when blocked. A newly saved case has Run on its row. Failed insertion awaits deliberate Resume. |
| §§7–8, 11–12 | [Missing values](index.html#missing) · [Expanded details](index.html#missingExpanded) · [Editor notice](index.html#missingEditor) · [Repair in Atomy](index.html#repair) · [Browser setup](index.html#bind) | Two cases share Login. Open the count, then connect values here or in the editor. The browser example shows a separate Record before request with both values still missing. |
| §§7–9, 11 | [Cases](index.html#cases) · [Expand](index.html#expanded) · [Steps](index.html#edit) · [Saved check](index.html#inspect) · [Wording](index.html#wording) · [Blocks](index.html#blocks) · [Shared child](index.html#shared) · [Impact](index.html#impact) | Run stays visible. Expand for Edit and history. Only one selected item's properties are shown. Extraction lives in Step actions. Real conflicts have direct choices. |
| §§10–12 | [Selection](index.html#selected) · [Save as suite](index.html#suite) · [Suites](index.html#suites) · [Failure](index.html#result) · [Review changes](index.html#exchange) | Compare a failed step, run a selection and review only conflicting changes in a project bundle. |

## T-27 walkthrough

[Last run preview](previews/expanded.png) · [Conflict cards preview](previews/conflict.png)

- Open [the expanded case](index.html#expanded) and scroll through the inline table. Open a screenshot and press Escape to return to the same row. Compare a [pass](index.html#lastPassed), [earlier revision](index.html#lastStale), [unrun case](index.html#readyExpanded) and [missing values](index.html#missingExpanded). The existing [run detail](index.html#result) keeps Export this run. The mockup shows a failure excerpt. Preserve the full result in the app.
- In the [Project menu](index.html#menu), open [Export project bundle](index.html#bundle). The four-case export and the 500-follower import are separate examples. The latter starts after choosing a file.
- Open the [import preview](index.html#exchange), choose a [Login version](index.html#conflict) and then an [expectation](index.html#caseConflict). Check the [summary](index.html#confirmImport), go back and change a choice. Compare a [stale review](index.html#staleImport). Confirmation and downloads are illustrative. No project is changed.

## T-28 walkthrough

- Start with an [empty project](index.html#start) and open the browser. The [first environment](index.html#environmentFirst) needs a name and a base URL.
- [Switch environment](index.html#environmentMenu) from the project header. [Manage environments](index.html#environments) holds edit and [remove](index.html#environmentRemove). [Other sites](index.html#environmentSite) are listed below, each ticked for the environments that use it. Ticking Permanently delete changes the button to Delete permanently and explains the loss.
- The [export](index.html#bundle) lists active environments. The [import preview](index.html#exchange) says which are added and which stay as they are here.

## Try the two-step example

1. Open [Idle](index.html#idle) and click Record. On the [login page](index.html#recording), Ctrl+click Email or Password to preview creation of a saved value. The mock skips the choice between using and creating a value. Save and fill returns to the form without entering real data. Click Sign in yourself.
2. On the [dashboard](index.html#dashboard), Ctrl+click the heading. Change Visibility to Text, keep Take a screenshot ticked, then Add check. From [active capture](index.html#live), click Save Step. Tick Save as Block and confirm. Take Screenshot on the strip is the shortcut for a visible check with the box ticked.
3. Click Account settings. On the [settings page](index.html#account), Ctrl+click Account type, keep Take a screenshot ticked and choose Add check. [Review the result](index.html#captured), choose Save Step and confirm. Leave Save as Block unchecked.
4. Click Stop, review the two steps, then Save, View in Cases and Run. For the alternative unfinished-step paths, click Stop before saving Step 2.

If the platform reserves Ctrl+click, open the matching example directly from the index. The real recorder must also support a configurable modifier and keyboard picking.
