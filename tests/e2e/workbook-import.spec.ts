import { defaultCheckpoint } from "@atomy/core";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEditor } from "../support/editor.js";
import { SPEC_YAML, workbookBytes } from "../support/executable-workbook.js";
import { VITE_URL } from "../support/practice.js";

let root: string;

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-workbook-e2e-"));
});

test.afterEach(() => rmSync(root, { recursive: true, force: true }));

async function upload(page: Page, bytes: Buffer): Promise<void> {
  const file = join(root, `${randomUUID()}.xlsx`);
  writeFileSync(file, bytes);
  await page.getByLabel("Workbook (.xlsx)").setInputFiles(file);
}

async function openLibrary(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.getByRole("button", { name: "Library", exact: true }).click();
}

async function download(page: Page): Promise<string> {
  const waiting = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export project workbook" }).click();
  return (await (await waiting).path())!;
}

test("imports the specification's YAML-only row after review (XLSX-02, ST-17.3)", async ({ page }) => {
  const editor = await startEditor();
  try {
    await openLibrary(page, editor.url);
    await upload(page, await workbookBytes([{ name: "Login", rows: [[SPEC_YAML]] }]));
    await expect(page.getByText("Sheet Login, row 2. Goes into Login.")).toBeVisible();
    expect(editor.store.listCases(editor.workspaceId)).toEqual([]);

    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect(page.getByText("Case package imported: 0007 added.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Open 0007" })).toBeVisible();
  } finally {
    await editor.stop();
  }
});

test("reports every bad row and writes nothing (ST-17.3)", async ({ page }) => {
  const editor = await startEditor();
  try {
    await openLibrary(page, editor.url);
    await upload(page, await workbookBytes([{
      name: "Login",
      headers: ["TCID", "Description", "YAML"],
      rows: [["0007", "", SPEC_YAML], ["0007", "", SPEC_YAML], ["0008", "", ""], ["0009", { formula: "1+1" }, SPEC_YAML],
        ["0010", "", "formatVersion: ["]],
    }]));
    const problems = page.getByRole("table", { name: "Workbook problems" });
    await expect(problems).toContainText("0007 already appears on Login row 2");
    await expect(problems).toContainText("the YAML is missing");
    await expect(problems).toContainText("a formula is not allowed");
    await expect(problems.getByRole("row", { name: /^Login 6 YAML/ }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Confirm import" })).toHaveCount(0);
    expect(editor.store.listCases(editor.workspaceId)).toEqual([]);
  } finally {
    await editor.stop();
  }
});

test("exchanges two groups between stores, reruns and refuses a rollback (ST-17.3, MVP-19)", async ({ page }) => {
  const source = await startEditor({ prefillUrl: `${VITE_URL}/login` });
  const target = await startEditor({ prefillUrl: `${VITE_URL}/login` });
  try {
    const create = (tcid: string, group: string) => {
      const uuid = source.store.createCase(source.workspaceId, tcid, tcid);
      source.store.moveCase(source.workspaceId, uuid, source.store.createGroup(source.workspaceId, group));
      source.store.saveSnapshot(uuid, {
        schemaVersion: 2, kind: "case", uuid, id: tcid, name: tcid, revisionId: randomUUID(),
        sections: [{ id: "main", name: "Main", steps: [
          { id: "open", kind: "action", action: "goto", enabled: true, value: `${VITE_URL}/login` },
          { id: "heading", kind: "assert", enabled: true, property: "visibility", operator: "visible",
            target: { role: "heading", name: "Sign in" } },
          { id: "shot", kind: "screenshot", enabled: true, caption: "Sign-in page", after: "heading",
            checkpoint: { ...defaultCheckpoint("shot", "Sign-in page"), viewport: { width: 1280, height: 720 },
              recordedScroll: { x: 0, y: 0 }, landmarks: [{ target: { role: "heading", name: "Sign in" },
                bounds: { x: 40, y: 220, width: 220, height: 40 }, visibility: "full" as const,
                containers: [], fixed: false, required: true, removed: false }] } },
        ] }],
      });
      return uuid;
    };
    const login = create("LOGIN-001", "Login");
    create("CUST-001", "Customers");

    await openLibrary(page, source.url);
    const original = await download(page);

    await openLibrary(page, target.url);
    await page.getByLabel("Workbook (.xlsx)").setInputFiles({
      name: "cases.xlsx", mimeType: "application/octet-stream", buffer: readFileSync(original),
    });
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect(page.getByText(/Case package imported:/)).toBeVisible();
    expect(target.store.listGroups(target.workspaceId).map((group) => group.name)).toEqual(["Login", "Customers"]);
    expect(target.store.readActive(login)).toEqual(source.store.readActive(login));

    await page.getByRole("button", { name: "Open LOGIN-001" }).click();
    await page.getByRole("button", { name: "Open browser" }).click();
    await expect(page.getByText("Target open", { exact: true })).toBeVisible();
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.locator("#run-outcome")).toContainText("Passed", { timeout: 45_000 });

    target.store.saveSnapshot(login, { ...target.store.readActive(login)!, name: "Newer here" });
    await openLibrary(page, target.url);
    await page.getByLabel("Workbook (.xlsx)").setInputFiles({
      name: "cases.xlsx", mimeType: "application/octet-stream", buffer: readFileSync(original),
    });
    await expect(page.getByText("Older than yours")).toBeVisible();
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect(page.getByText("Case package reviewed. Nothing changed.")).toBeVisible();
    expect(target.store.readActive(login)!.name).toBe("Newer here");
  } finally {
    await Promise.all([source.stop(), target.stop()]);
  }
});
