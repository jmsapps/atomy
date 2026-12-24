import { expect, test, type Page } from "@playwright/test";
import type { FieldCandidate } from "@atomy/backend";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { VITE_URL, resetPractice, signIn } from "../support/practice.js";

const TARGETS = [
  { name: "Vite React", url: VITE_URL },
] as const;

let editor: RunningEditor;
let targetPage: Page;

async function field(label: string): Promise<FieldCandidate> {
  const found = (await editor.recorder.discoverFields(targetPage)).find((candidate) => candidate.label === label);
  if (found === undefined) throw new Error(`No control labelled ${label} was found.`);
  return found;
}

async function edit(label: string, change: { value?: string; checked?: boolean }): Promise<void> {
  const { selector, kind } = await field(label);
  await editor.recorder.applyFieldEdits(targetPage, [{ selector, kind, ...change }]);
}

test.afterEach(async () => {
  await editor?.stop();
});

for (const target of TARGETS) {
  test.describe(`${target.name} ordinary field editing (ST-8.1)`, () => {
    test.beforeEach(async ({ page }) => {
      editor = await startEditor();
      await resetPractice(page, target.url);
      await editor.controller.openTarget(`${target.url}/login`);
      targetPage = editor.controller.page!;
      await signIn(targetPage, target.url);
      await targetPage.getByRole("button", { name: "Customers", exact: true }).click();
      await targetPage.getByRole("button", { name: "View Ada Fairweather" }).click();
      await targetPage.getByRole("heading", { name: "Ada Fairweather" }).waitFor();
      await editor.panel.press("Record");
    });

    test("groups controls by their form owner and marks what cannot be edited", async () => {
      const candidates = await editor.recorder.discoverFields(targetPage);
      const editable = candidates.filter((candidate) => candidate.editable);
      const labels = editable.map((candidate) => candidate.label);

      expect(labels).toEqual(expect.arrayContaining(["Full name", "Plan", "Send product updates"]));
      expect(labels).not.toContain("Customer ID");
      expect(labels).not.toContain("Created");
      expect(editable.map((candidate) => candidate.selector)).not.toContain("#record-token");
      expect(await field("Customer ID")).toMatchObject({ readOnly: true, editable: false });
      expect(await field("Created")).toMatchObject({ disabled: true, editable: false });
      expect(candidates.find((candidate) => candidate.selector === "#record-token")).toMatchObject({
        hidden: true,
        editable: false,
      });
      expect(editable.every((candidate) => candidate.formName !== "")).toBe(true);
    });

    test("applies each confirmed edit once and leaves hidden tokens untouched", async () => {
      const token = targetPage.locator("#record-token");
      const tokenBefore = await token.inputValue();

      await edit("Full name", { value: "Ada Edited" });
      await edit("Email address", { value: "ada.edited@example.test" });
      await edit("Plan", { value: "Starter" });

      await expect(targetPage.getByLabel("Full name")).toHaveValue("Ada Edited");
      await expect(targetPage.getByLabel("Email address")).toHaveValue("ada.edited@example.test");
      await expect(targetPage.getByLabel("Plan")).toHaveValue("Starter");

      const recorded = editor.recorder.steps().map((entry) => entry.step.value);
      for (const value of ["Ada Edited", "ada.edited@example.test", "Starter"]) {
        expect(recorded.filter((entry) => entry === value)).toHaveLength(1);
      }
      expect(await token.inputValue()).toBe(tokenBefore);
    });

    test("radio exclusion holds when one option is chosen", async () => {
      await expect(targetPage.getByLabel("Annual")).toBeChecked();
      await edit("Monthly", { checked: true });

      await expect(targetPage.getByLabel("Monthly", { exact: true })).toBeChecked();
      await expect(targetPage.getByLabel("Annual")).not.toBeChecked();
    });

    test("a checkbox edit reveals its conditional section", async () => {
      const settings = targetPage.getByRole("group", { name: "Account settings" });
      await edit("Send product updates", { checked: false });
      await expect(settings).toHaveCount(0);

      await edit("Send product updates", { checked: true });
      await expect(settings).toBeVisible();
    });

    test("refuses an edit the page no longer allows", async () => {
      const { selector, kind } = await field("Notification frequency");

      await targetPage.getByLabel("Send product updates").uncheck();
      await expect(targetPage.getByRole("group", { name: "Account settings" })).toHaveCount(0);

      await expect(
        editor.recorder.applyFieldEdits(targetPage, [{ selector, kind, value: "Weekly" }]),
      ).rejects.toThrow(/hidden|matched 0/);
      expect(JSON.stringify(editor.recorder.steps())).not.toContain("Weekly");
    });
  });
}
