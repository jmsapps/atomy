import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import ExcelJS from "exceljs";
import type { BlockDefinition, CaseDefinition, Step } from "@atomy/core";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, VITE_URL } from "../support/practice.js";

const TCIDS = Array.from({ length: 10 }, (_, index) => `LOGIN-${String(index + 1).padStart(3, "0")}`);

let editor: RunningEditor;
let root: string;

function loginBlock(uuid: string): Omit<BlockDefinition, "revisionId"> {
  return {
    schemaVersion: 1,
    kind: "block",
    uuid,
    id: "BLK-LOGIN",
    name: "Sign in",
    inputs: [
      { name: "username", type: "credential", required: true },
      { name: "password", type: "credential", required: true },
    ],
    steps: [
      { id: "user", kind: "action", enabled: true, action: "fill", target: { label: "Email" }, value: "{input: username}" },
      { id: "secret", kind: "action", enabled: true, action: "fill", target: { label: "Password" }, value: "{input: password}" },
      { id: "submit", kind: "action", enabled: true, action: "click", target: { role: "button", name: "Sign in" } },
    ],
  };
}

function seedImportedLogins(): { blockUuid: string; blockRevisionId: string } {
  const { store, workspaceId } = editor;
  const blockUuid = store.createBlock(workspaceId, "BLK-LOGIN", "Sign in");
  const block = store.saveBlock(blockUuid, { ...loginBlock(blockUuid), revisionId: randomUUID() });
  const group = store.createGroup(workspaceId, "Login");
  for (const tcid of TCIDS) {
    const uuid = randomUUID();
    const definition: CaseDefinition = {
      schemaVersion: 1,
      kind: "case",
      uuid,
      id: tcid,
      name: `Sign in ${tcid}`,
      revisionId: randomUUID(),
      credentials: [
        { id: "cred_aaaa0000aaaa0000aaaa0000aaaa0000", role: "username", site: VITE_URL, field: "Email" },
        { id: "cred_bbbb0000bbbb0000bbbb0000bbbb0000", role: "password", site: VITE_URL, field: "Password" },
      ],
      sections: [{ id: "main", name: "Main", steps: [
        { id: "open", kind: "action", enabled: true, action: "goto", value: `${VITE_URL}/login` },
        {
          id: "login", kind: "block", enabled: true, occurrenceId: "login",
          blockRef: { uuid: blockUuid, revisionId: block.revisionId, id: "BLK-LOGIN", name: "Sign in", follow: "latest" },
          bindings: { username: "{credential: cred_aaaa0000aaaa0000aaaa0000aaaa0000}", password: "{credential: cred_bbbb0000bbbb0000bbbb0000bbbb0000}" },
        },
        { id: "landed", kind: "assert", enabled: true, property: "visibility", operator: "visible", target: { role: "heading", name: "Dashboard" } },
      ] }],
    };
    store.importRevision(workspaceId, definition, { parents: null, activate: true });
    store.moveCase(workspaceId, uuid, group);
  }
  return { blockUuid, blockRevisionId: block.revisionId };
}

function filesUnder(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

async function runReviewedSuite(page: Page, count: number): Promise<void> {
  await page.getByRole("button", { name: "Run reviewed selection" }).click();
  await expect(page.getByText(`${count} of ${count} rows recorded`)).toBeVisible({ timeout: 120_000 });
}

async function exportNewestBatch(page: Page, position: "first" | "last"): Promise<string> {
  const batches = page.getByRole("list", { name: "Saved batches" }).getByRole("button");
  const chosen = position === "first" ? batches.first() : batches.last();
  if (await chosen.getAttribute("aria-expanded") !== "true") await chosen.click();
  const status = page.getByRole("status").filter({ hasText: "Report folder:" }).locator("code");
  const previous = await status.count() === 0 ? "" : await status.textContent();
  await page.getByRole("button", { name: "Export this batch" }).click();
  await expect(status).not.toHaveText(previous ?? "", { timeout: 60_000 });
  return (await status.textContent())!.trim();
}

async function resultRows(folder: string): Promise<{ tcid: string; yaml: string; actual: string }[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(join(folder, "Test-Results.xlsx"));
  return workbook.worksheets.flatMap((sheet) =>
    Array.from({ length: sheet.rowCount - 1 }, (_, index) => {
      const row = sheet.getRow(index + 2);
      return { tcid: row.getCell(1).text, actual: row.getCell(8).text, yaml: row.getCell(9).text };
    }));
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "atomy-batch-report-"));
  editor = await startEditor({ prefillUrl: `${VITE_URL}/login` });
});

test.afterEach(async () => {
  await editor.stop();
  rmSync(root, { recursive: true, force: true });
});

test("ten imported logins share two values, and the old batch re-exports as it ran (ST-19.2, ST-19.3)", async ({ page }) => {
  test.setTimeout(300_000);
  const { blockUuid } = seedImportedLogins();

  await page.goto(editor.url);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  for (const tcid of TCIDS) await page.getByRole("checkbox", { name: `Select ${tcid}` }).check();
  await page.getByLabel("Suite name").fill("Logins");
  await page.getByRole("button", { name: "Save as suite" }).click();
  await page.getByRole("button", { name: "Review suite Logins" }).click();

  const needed = page.getByRole("region", { name: "Saved values this run needs" });
  await expect(needed.getByRole("group")).toHaveCount(2);
  for (const [field, value] of [["Email", PRACTICE_ACCOUNT.email], ["Password", PRACTICE_ACCOUNT.password]] as const) {
    const fieldset = needed.getByRole("group", { name: field });
    await expect(fieldset).toContainText(TCIDS.join(", "));
    await fieldset.getByLabel("New local name").fill(`practice ${field}`);
    await fieldset.getByLabel("New value").fill(value);
    await fieldset.getByRole("button", { name: `Save for ${field}` }).click();
    await expect(fieldset).toContainText("Confirmed.");
  }
  await page.getByRole("button", { name: "Approve these destinations" }).click();
  await expect(page.getByRole("button", { name: "Approve these destinations" })).toHaveCount(0);
  await expect(needed).toHaveCount(0);
  await runReviewedSuite(page, 10);

  await page.getByRole("button", { name: "Edit suite Logins" }).click();
  await page.getByRole("checkbox", { name: "Select LOGIN-010" }).uncheck();
  await page.getByRole("button", { name: "Save suite changes" }).click();
  await expect(page.getByText("Logins · 9 cases")).toBeVisible();
  const current = editor.store.readActiveBlock(blockUuid)!;
  editor.store.saveBlock(blockUuid, {
    ...current,
    revisionId: randomUUID(),
    steps: [...current.steps, { id: "later-check", kind: "assert", enabled: true, property: "visibility", operator: "visible", target: { role: "button", name: "Customers" } }],
  }, { expectedActiveRevisionId: current.revisionId });

  const old = await exportNewestBatch(page, "first");
  const oldRows = await resultRows(old);
  expect(oldRows.map((row) => row.tcid)).toEqual(TCIDS);
  for (const row of oldRows) {
    expect(row.actual).toContain("Passed");
    expect(row.yaml).not.toContain("later-check");
  }

  await page.getByRole("button", { name: "Review suite Logins" }).click();
  await runReviewedSuite(page, 9);
  await expect(page.getByRole("list", { name: "Saved batches" }).getByRole("button")).toHaveCount(2);
  const later = await exportNewestBatch(page, "first");
  const laterRows = await resultRows(later);
  expect(laterRows.map((row) => row.tcid)).toEqual(TCIDS.slice(0, 9));
  for (const row of laterRows) expect(row.yaml).toContain("later-check");

  await editor.stop();
  const moved = join(root, "moved");
  cpSync(old, moved, { recursive: true });
  rmSync(old, { recursive: true, force: true });
  expect((await resultRows(moved)).map((row) => row.tcid)).toEqual(TCIDS);
  for (const path of filesUnder(moved)) {
    const bytes = readFileSync(path);
    for (const secret of [PRACTICE_ACCOUNT.email, PRACTICE_ACCOUNT.password, root, process.cwd()]) {
      expect(bytes.includes(Buffer.from(secret)), path).toBe(false);
    }
    if (!path.endsWith(".md")) continue;
    for (const [, link] of bytes.toString("utf8").matchAll(/\]\(([^)]+)\)/g)) {
      expect(link!.startsWith("/")).toBe(false);
      expect(existsSync(join(dirname(path), link!))).toBe(true);
    }
  }
});

test("Instructions.md downloads for a case that has never run (DOC-01, ST-19.3)", async ({ page }) => {
  seedImportedLogins();
  await page.goto(editor.url);
  await page.getByRole("button", { name: "Reports", exact: true }).click();
  await page.getByRole("checkbox", { name: "Include LOGIN-001" }).check();
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download Instructions.md" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("Instructions.md");
  const text = readFileSync(await download.path(), "utf8");
  expect(text).toContain("LOGIN-001");
  expect(editor.store.listBatches(editor.workspaceId, 5)).toEqual([]);
});

function visible(id: string, target: Step["target"]): Step {
  return { id, kind: "assert", enabled: true, property: "visibility", operator: "visible", ...(target === undefined ? {} : { target }) };
}

function saveCase(id: string, uuid: string, steps: readonly Step[]): CaseDefinition {
  const { store } = editor;
  store.saveSnapshot(
    uuid,
    { schemaVersion: 1, kind: "case", uuid, id, name: id, revisionId: randomUUID(), sections: [{ id: "main", name: "Main", steps: [{ id: "open", kind: "action", enabled: true, action: "goto", value: `${VITE_URL}/login` }, ...steps] }] },
    { expectedActiveRevisionId: store.readActive(uuid)?.revisionId ?? null },
  );
  return store.readActive(uuid)!;
}

function tableColumn(document: string, heading: string, column: number): string[] {
  const section = document.slice(document.indexOf(heading));
  return section
    .split("\n")
    .filter((line) => line.startsWith("| ") && !line.startsWith("| # ") && !line.startsWith("| Block "))
    .map((line) => line.split(" | ")[column]!);
}

test("a moved report keeps pinned, following and legacy suite revisions as they ran (ST-22.4)", async ({ page }) => {
  test.setTimeout(120_000);
  const { store, workspaceId } = editor;
  const blockUuid = store.createBlock(workspaceId, "BLK-SHOWN", "Something is shown");
  const saveBlock = (step: Step) => {
    const previous = store.readActiveBlock(blockUuid)?.revisionId ?? null;
    store.saveBlock(blockUuid, { schemaVersion: 1, kind: "block", uuid: blockUuid, id: "BLK-SHOWN", name: "Something is shown", revisionId: randomUUID(), inputs: [], steps: [step] }, { expectedActiveRevisionId: previous });
    return store.readActiveBlock(blockUuid)!.revisionId;
  };
  const pinned = saveBlock(visible("shown", { role: "button", name: "Sign in" }));
  const use = (id: string, follow: "latest" | "pinned"): Step => ({
    id, kind: "block", enabled: true, occurrenceId: id,
    blockRef: { uuid: blockUuid, revisionId: pinned, id: "BLK-SHOWN", name: "Something is shown", follow },
  });
  const mixed = saveCase("MIXED-001", store.createCase(workspaceId, "MIXED-001", "MIXED-001"), [use("pin", "pinned"), use("follow", "latest")]);
  const twice = store.createCase(workspaceId, "TWICE-001", "TWICE-001");
  const older = saveCase("TWICE-001", twice, [visible("old", { role: "button", name: "Sign in" })]);
  const newer = saveCase("TWICE-001", twice, [visible("new", { label: "Password" })]);
  saveBlock(visible("shown", { label: "Email" }));

  const suiteUuid = store.createSuite(workspaceId, "LEGACY", "Legacy");
  store.saveSuite(suiteUuid, {
    schemaVersion: 1, kind: "suite", uuid: suiteUuid, id: "LEGACY", name: "Legacy", revisionId: randomUUID(),
    entries: [mixed, older, newer].map(({ uuid, revisionId }) => ({ caseUuid: uuid, revisionId })),
  });

  await page.goto(editor.url);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: "Review suite Legacy" }).click();
  await runReviewedSuite(page, 3);
  const frozen = store.listBatches(workspaceId)[0]!.rows.map((row) => row.run!.steps.map((step) => step.instruction));
  expect(frozen.map((steps) => steps.length)).toEqual([3, 2, 2]);
  expect(new Set(frozen[0]).size).toBe(3);
  saveBlock(visible("shown", { role: "heading", name: "Changed later" }));

  const exported = await exportNewestBatch(page, "first");
  await editor.stop();
  const moved = join(root, "moved");
  cpSync(exported, moved, { recursive: true });
  rmSync(exported, { recursive: true, force: true });

  for (const [index, folder] of ["mixed-001", "twice-001", "twice-001-2"].entries()) {
    const read = (name: string) => readFileSync(filesUnder(moved).find((path) => path.endsWith(join(folder, name)))!, "utf8");
    expect(tableColumn(read("Instructions.md"), "## Instructions", 2)).toEqual(frozen[index]);
    expect(tableColumn(read("Results.md"), "## Steps", 2)).toEqual(frozen[index]);
    expect(read("Results.md")).toContain("Outcome: Passed");
  }
  const rows = await resultRows(moved);
  expect(rows.map((row) => row.tcid)).toEqual(["MIXED-001", "TWICE-001", "TWICE-001"]);
  expect(rows[1]!.yaml).toContain(older.revisionId);
  expect(rows[2]!.yaml).toContain(newer.revisionId);
  for (const row of rows) {
    expect(row.actual).toContain("Passed");
    expect(row.yaml).not.toContain("Changed later");
  }
});
