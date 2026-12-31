import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { WorkspaceStore } from "@atomy/backend";
import { startEditor } from "../support/editor.js";
import { caseRow, expectOutcome, openEnvironments, openProject, runCase, saveEnvironment, seedCase, visibleStep } from "../support/manager.js";
import { writePocStore } from "../support/poc-store.js";
import { ALT_VITE_URL, VITE_URL } from "../support/practice.js";

const CLI = resolve("packages/backend/dist/cli.js");
const SIGN_IN = [{ id: "open", kind: "action" as const, action: "goto" as const, value: "/login" }, visibleStep("heading", "Sign in")];

let root: string;
let file: string;

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "atomy-clean-start-"));
  file = join(root, "workspace.sqlite");
});

test.afterEach(() => rmSync(root, { recursive: true, force: true }));

test("an earlier workspace is refused, unchanged, with a way to start empty (ST-28.2)", () => {
  writePocStore(file, VITE_URL);
  const digest = () => createHash("sha256").update(readFileSync(file)).digest("hex");
  const before = digest();

  const opened = spawnSync(process.execPath, [CLI, "--workspace", file, "--no-open"], { encoding: "utf8", timeout: 20_000 });

  expect(opened.status).not.toBe(0);
  expect(`${opened.stdout}${opened.stderr}`).toContain("made by an earlier Atomy");
  expect(`${opened.stdout}${opened.stderr}`).toContain("Leave out --workspace to open your usual library, or name a new file to start empty");
  expect(digest()).toBe(before);
  expect(existsSync(`${file}.before-upgrade`)).toBe(false);
});

test("a clean workspace keeps its environments, selection and results through two restarts (ST-28.2)", async ({ page }) => {
  let store = new WorkspaceStore(file);
  let editor = await startEditor({ store, noEnvironment: true });
  const uuid = seedCase(editor, { tcid: "LOGIN-001", name: "Sign in page", steps: SIGN_IN });
  const { revisionId } = store.readActive(uuid)!;
  try {
    await openProject(page, editor);
    await expect(page.getByRole("button", { name: "Environment: none selected" })).toBeVisible();
    await openEnvironments(page);
    await page.getByRole("button", { name: "Add environment" }).click();
    await saveEnvironment(page, { name: "LOCAL", url: VITE_URL }, "Add environment");
    await page.getByRole("button", { name: "Add environment" }).click();
    await saveEnvironment(page, { name: "SIT", url: ALT_VITE_URL }, "Add environment");
    await page.getByRole("button", { name: "Back to cases" }).click();
    await runCase(page, "LOGIN-001");
    await expectOutcome(page, "Passed");
    const { environmentId } = editor;

    for (let restart = 0; restart < 2; restart += 1) {
      await editor.stop();
      store.close();
      store = new WorkspaceStore(file);
      editor = await startEditor({ store, noEnvironment: true });
      await openProject(page, editor);
      await expect(page.getByRole("button", { name: "Environment: LOCAL" })).toBeVisible();
      await expect(page.locator("#environment-url")).toHaveText(VITE_URL);
      await expect(caseRow(page, "LOGIN-001")).toContainText("Passed");
      expect(editor.environmentId).toBe(environmentId);
      expect(store.listEnvironments(editor.workspaceId).map(({ name }) => name)).toEqual(["LOCAL", "SIT"]);
      expect(store.readActive(uuid)!.revisionId).toBe(revisionId);
    }
  } finally {
    await editor.stop();
    store.close();
  }
});
