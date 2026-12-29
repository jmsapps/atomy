import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { startEditor } from "../support/editor.js";
import {
  caseRow,
  expectOutcome,
  goBack,
  bundleFile,
  confirmImport,
  downloadRun,
  exportBundle,
  openBundle,
  reviewChanges,
  runCase,
} from "../support/manager.js";
import { SPEC_YAML, workbookBytes } from "../support/executable-workbook.js";
import { VITE_URL } from "../support/practice.js";

test("imports the specification's YAML-only row after review (XLSX-02, ST-17.3)", async ({ page }) => {
  const editor = await startEditor();
  try {
    await openBundle(page, editor, bundleFile(await workbookBytes([{ name: "Login", rows: [[SPEC_YAML]] }]), "cases.xlsx"));
    await expect(page.getByText("made by an earlier version of Atomy")).toBeVisible();
    expect(editor.store.listCases(editor.workspaceId)).toEqual([]);

    await reviewChanges(page);
    await confirmImport(page, "1 added.");
    expect(editor.store.listGroups(editor.workspaceId).map((group) => group.name)).toEqual(["Login"]);
    await goBack(page);
    await expect(caseRow(page, "0007")).toBeVisible();
  } finally {
    await editor.stop();
  }
});

test("reports every bad row and writes nothing (ST-17.3)", async ({ page }) => {
  const editor = await startEditor();
  try {
    await openBundle(page, editor, bundleFile(await workbookBytes([{
      name: "Login",
      headers: ["TCID", "Description", "YAML"],
      rows: [["0007", "", SPEC_YAML], ["0007", "", SPEC_YAML], ["0008", "", ""], ["0009", { formula: "1+1" }, SPEC_YAML],
        ["0010", "", "formatVersion: ["]],
    }]), "cases.xlsx"));
    const problems = page.getByRole("alert");
    await expect(problems).toContainText("0007 already appears on Login row 2");
    await expect(problems).toContainText("the YAML is missing");
    await expect(problems).toContainText("a formula is not allowed");
    await expect(problems).toContainText("Login, row 6");
    await expect(page.getByRole("button", { name: "Confirm import" })).toHaveCount(0);
    expect(editor.store.listCases(editor.workspaceId)).toEqual([]);
  } finally {
    await editor.stop();
  }
});

test("exchanges two groups between projects, runs, refuses the result file and refuses a rollback (ST-17.3, MVP-19)", async ({ page }) => {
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
            target: { role: "heading", name: "Sign in" }, screenshot: { area: "viewport", caption: "Sign-in page" } },
        ] }],
      });
      return uuid;
    };
    const login = create("LOGIN-001", "Login");
    create("CUST-001", "Customers");

    const original = bundleFile(readFileSync(await exportBundle(page, source)));

    await openBundle(page, target, original);
    await reviewChanges(page);
    await confirmImport(page, "2 added.");
    expect(target.store.listGroups(target.workspaceId).map((group) => group.name)).toEqual(["Login", "Customers"]);
    expect(target.store.readActive(login)).toEqual(source.store.readActive(login));

    await goBack(page);
    await runCase(page, "LOGIN-001");
    const approval = page.getByRole("dialog", { name: "Run imported case LOGIN-001?" });
    await expect(approval).toContainText(`It will run against ${VITE_URL}.`);
    await approval.getByRole("button", { name: "Approve and run" }).click();
    await expectOutcome(page, "Passed");

    const results = readFileSync((await downloadRun(page)).path);
    await openBundle(page, target, bundleFile(results, "LOGIN-001.xlsx"));
    await expect(page.getByRole("alert")).toContainText("Results downloaded from a run cannot be imported");
    await expect(page.getByRole("button", { name: "Review changes" })).toHaveCount(0);

    target.store.saveSnapshot(login, { ...target.store.readActive(login)!, name: "Newer here" });
    await openBundle(page, target, original);
    await expect(page.getByRole("region", { name: "Bundle summary" })).toContainText("Already newer here");
    await expect(page.getByRole("button", { name: "Review changes" })).toHaveCount(0);
    expect(target.store.readActive(login)!.name).toBe("Newer here");
  } finally {
    await Promise.all([source.stop(), target.stop()]);
  }
});
