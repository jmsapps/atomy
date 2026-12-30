import { newUuid, type CaseDefinition, type CredentialReference, type Step } from "@atomy/core";
import { expect, type Locator, type Page } from "@playwright/test";
import type { RunningEditor } from "./editor.js";
import { useEnvironment } from "./environments.js";

interface FilePayload {
  readonly name: string;
  readonly mimeType: string;
  readonly buffer: Buffer;
}

type SeedStep = Omit<Step, "enabled"> & { readonly enabled?: boolean };

export interface SeedCase {
  readonly tcid: string;
  readonly name: string;
  readonly steps?: readonly SeedStep[];
  readonly instructions?: readonly { readonly id: string; readonly text?: string; readonly expectedResult?: string; readonly operationIds: readonly string[] }[];
  readonly groupId?: string;
  readonly credentials?: readonly CredentialReference[];
}

export function clickStep(id: string, name: string): SeedStep {
  return { id, kind: "action", action: "click", target: { role: "button", name } };
}

export function visibleStep(id: string, name: string): SeedStep {
  return { id, kind: "assert", property: "visibility", operator: "visible", target: { role: "heading", name } };
}

export function seedCase(editor: RunningEditor, seed: SeedCase): string {
  const { store, workspaceId } = editor;
  const uuid = store.createCase(workspaceId, seed.tcid, seed.name);
  const definition: CaseDefinition = {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: seed.tcid,
    name: seed.name,
    revisionId: newUuid(),
    ...(seed.credentials === undefined ? {} : { credentials: seed.credentials }),
    sections: [
      {
        id: "steps",
        name: "Steps",
        steps: (seed.steps ?? []).map((step) => ({ enabled: true, ...step })),
        ...(seed.instructions === undefined ? {} : { instructions: seed.instructions }),
      },
    ],
  };
  store.saveSnapshot(uuid, definition, { expectedActiveRevisionId: null });
  if (seed.groupId !== undefined) store.moveCase(workspaceId, uuid, seed.groupId);
  return uuid;
}

export async function openProject(page: Page, editor: RunningEditor, name = "Practice"): Promise<void> {
  await page.goto(editor.url);
  await page.getByRole("button", { name: `Open ${name}`, exact: true }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
}

export async function showCollection(page: Page, name: "Cases" | "Blocks" | "Suites"): Promise<void> {
  await page.getByRole("tab", { name: new RegExp(`^${name}`) }).click();
}

export async function openTool(
  page: Page,
  name: "Project details" | "Saved values" | "Datasets" | "Run history" | "Import project bundle" | "Export project bundle",
): Promise<void> {
  await chooseFromMenu(page, "Project", name);
}

export async function openEnvironments(page: Page): Promise<void> {
  await page.getByRole("button", { name: /^Environment: / }).click();
  await page.getByRole("menuitem", { name: "Manage environments" }).click();
  await expect(page.getByRole("button", { name: "Add environment" })).toBeVisible();
}

export async function selectEnvironment(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name: /^Environment: / }).click();
  await page.getByRole("menuitem", { name: new RegExp(`^${name}\\b`) }).click();
  await expect(page.getByRole("button", { name: `Environment: ${name}`, exact: true })).toBeVisible();
}

export async function saveEnvironment(
  page: Page,
  { name, url }: { readonly name: string; readonly url: string },
  action: string,
): Promise<void> {
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByLabel("Base URL").fill(url);
  await dialog.getByRole("button", { name: action, exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

export async function chooseFromMenu(page: Page, menu: string, item: string): Promise<void> {
  await page.getByRole("button", { name: menu, exact: true }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

export async function goBack(page: Page): Promise<void> {
  await page.getByRole("button", { name: /^Back to/ }).click();
}

export async function openBrowserAt(page: Page, editor: RunningEditor, url: string): Promise<void> {
  const { controller, store, workspaceId } = editor;
  const site = new URL(url).origin;
  if (store.selectedEnvironment(workspaceId)?.baseUrl !== site) useEnvironment(store, workspaceId, url);
  await page.getByRole("button", { name: "Open browser", exact: true }).click();
  await expect.poll(() => controller.snapshot().state === "open" && controller.page !== null && new URL(controller.page.url()).origin, { timeout: 20_000 }).toBe(site);
  if (controller.page!.url() !== url) await controller.page!.goto(url);
}

export function caseRow(page: Page, tcid: string): Locator {
  return page.locator("[data-case]").filter({ has: page.getByText(tcid, { exact: true }) });
}

export async function expandCase(page: Page, tcid: string): Promise<Locator> {
  const toggle = page.getByRole("button", { name: `Details for ${tcid}`, exact: true });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  return caseRow(page, tcid);
}

export async function expandBlock(page: Page, name: string): Promise<Locator> {
  const toggle = page.getByRole("button", { name: `Details for ${name}`, exact: true });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  return page.locator("[data-block]").filter({ has: toggle });
}

export async function editCase(page: Page, tcid: string): Promise<void> {
  await expandCase(page, tcid);
  await page.getByRole("button", { name: `Edit ${tcid}`, exact: true }).click();
  await expect(page.locator("#case-editor")).toBeVisible();
}

export async function runCase(page: Page, tcid: string): Promise<void> {
  await page.getByRole("button", { name: `Run ${tcid}`, exact: true }).click();
}

export async function expectOutcome(page: Page, outcome: string): Promise<void> {
  await expect(page.locator("#run-outcome")).toHaveText(new RegExp(`^Outcome: ${outcome}$`, "i"), { timeout: 30_000 });
}

export function stepRows(page: Page): Locator {
  return page.getByRole("listbox", { name: "Steps" }).getByRole("option");
}

export async function insertStep(
  page: Page,
  item: "Add step at the end" | "Add before" | "Add after" | "Record before" | "Record after" | "Add step",
): Promise<void> {
  await chooseFromMenu(page, "Insert", item);
}

export async function stepAction(page: Page, item: string): Promise<void> {
  await chooseFromMenu(page, "Step actions", item);
}

export async function saveCase(page: Page): Promise<void> {
  await page.locator("#save-case").click();
  await expect(page.locator("#unsaved-state")).toHaveCount(0);
}

export async function startPreparedRecording(page: Page, editor: RunningEditor): Promise<void> {
  await page.locator("#start-prepared-recording").click();
  await expect
    .poll(() => editor.recorder.mode === "recording" && !editor.recorder.preparing, { timeout: 90_000 })
    .toBe(true);
}

export async function collapseStep(page: Page, number: number): Promise<void> {
  await page.getByRole("button", { name: `Collapse step ${number}`, exact: true }).click();
}

export async function expandStep(page: Page, number: number): Promise<void> {
  const toggle = page.getByRole("button", { name: new RegExp(`^(Expand|Collapse) step ${number}$`) });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
}

export async function editCaseDetails(page: Page, tcid: string): Promise<void> {
  await editCase(page, tcid);
  await page.getByRole("button", { name: "Case details", exact: true }).click();
  await expect(page.locator("#case-title")).toBeVisible();
}

export async function exportBundle(page: Page, editor: RunningEditor): Promise<string> {
  await openProject(page, editor);
  await openTool(page, "Export project bundle");
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download bundle" }).click();
  return (await downloading).path();
}

export async function openBundle(page: Page, editor: RunningEditor, file: string | FilePayload): Promise<void> {
  await openProject(page, editor);
  await openTool(page, "Import project bundle");
  await chooseBundle(page, file);
}

export async function chooseBundle(page: Page, file: string | FilePayload): Promise<void> {
  await page.getByLabel("Project bundle").setInputFiles(file);
}

export function bundleFile(buffer: Buffer, name = "Shared.atomy"): FilePayload {
  return { name, mimeType: "application/octet-stream", buffer };
}

export function choice(page: Page, side: "Current" | "Incoming"): Locator {
  return page.getByRole("button", { name: new RegExp(`^${side}`) });
}

export async function reviewChanges(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Review changes" }).click();
}

export async function confirmImport(page: Page, receipt: string): Promise<void> {
  await page.getByRole("button", { name: "Confirm import" }).click();
  await expect(page.locator("#import-receipt")).toHaveText(receipt);
}

export function neededValues(page: Page): Locator {
  return page.getByRole("region", { name: "Saved values this run needs" });
}

export async function saveNeededValue(page: Page, field: string, value: string, localName: string): Promise<void> {
  const group = neededValues(page).getByRole("group", { name: field, exact: true });
  const choice = group.getByLabel(`Saved value for ${field}`);
  if ((await choice.count()) > 0) await choice.selectOption({ label: "Create saved value" });
  await group.getByLabel("Local name").fill(localName);
  await group.getByLabel("New value").fill(value);
}

export async function downloadRun(page: Page): Promise<{ readonly path: string; readonly name: string }> {
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export this run" }).click();
  const download = await downloading;
  return { path: await download.path(), name: download.suggestedFilename() };
}

export async function downloadResults(page: Page): Promise<{ readonly path: string; readonly name: string }> {
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export results" }).click();
  const download = await downloading;
  return { path: await download.path(), name: download.suggestedFilename() };
}

export async function openNewestBatch(page: Page): Promise<void> {
  await openTool(page, "Run history");
  await page.getByRole("list", { name: "Saved batches" }).getByRole("button").first().click();
}
