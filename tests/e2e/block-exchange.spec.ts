import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { startEditor, type RunningEditor } from "../support/editor.js";
import { PRACTICE_ACCOUNT, ALT_VITE_URL, VITE_URL } from "../support/practice.js";
import type { BlockDefinition, CaseDefinition } from "@atomy/core";

function loginBlock(uuid: string, landing: string): Omit<BlockDefinition, "revisionId"> {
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
      { id: "open", kind: "action", enabled: true, action: "goto", value: "/login" },
      {
        id: "user",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Email" },
        value: "{input: username}",
      },
      {
        id: "password",
        kind: "action",
        enabled: true,
        action: "fill",
        target: { label: "Password" },
        value: "{input: password}",
      },
      { id: "submit", kind: "action", enabled: true, action: "click", target: { role: "button", name: "Sign in" } },
      {
        id: "landed",
        kind: "assert",
        enabled: true,
        property: "visibility",
        operator: "visible",
        target: { role: "heading", name: landing },
      },
    ],
  };
}

function customerCase(uuid: string, pin: { uuid: string; revisionId: string }): CaseDefinition {
  return {
    schemaVersion: 1,
    kind: "case",
    uuid,
    id: "CUST-001",
    name: "Customer search",
    revisionId: randomUUID(),
    sections: [
      {
        id: "main",
        name: "Main",
        steps: [
          {
            id: "login-1",
            kind: "block",
            enabled: true,
            occurrenceId: "login-1",
            blockRef: { uuid: pin.uuid, revisionId: pin.revisionId, id: "BLK-LOGIN", name: "Sign in" },
            bindings: {
              username: "{credential: qa.username}",
              password: "{credential: qa.password}",
            },
          },
          {
            id: "customers",
            kind: "action",
            enabled: true,
            action: "click",
            target: { role: "button", name: "Customers" },
          },
          {
            id: "listed",
            kind: "assert",
            enabled: true,
            property: "visibility",
            operator: "visible",
            target: { role: "button", name: "View Ada Fairweather" },
          },
        ],
      },
    ],
  };
}

/** Builds a workspace holding one login block and one case that pins it. */
function seed(editor: RunningEditor, landing: string): { blockUuid: string; caseUuid: string; revisionId: string } {
  const blockUuid = editor.store.createBlock(editor.workspaceId, "BLK-LOGIN", "Sign in");
  const saved = editor.store.saveBlock(blockUuid, {
    ...loginBlock(blockUuid, landing),
    revisionId: randomUUID(),
  });
  const caseUuid = editor.store.createCase(editor.workspaceId, "CUST-001", "Customer search");
  editor.store.saveSnapshot(caseUuid, customerCase(caseUuid, { uuid: blockUuid, revisionId: saved.revisionId }));
  return { blockUuid, caseUuid, revisionId: saved.revisionId };
}

for (const [sourceUrl, targetUrl] of [
  [VITE_URL, ALT_VITE_URL],
] as const) {
  test(`exchanges a case with its login block from ${sourceUrl} (ST-13.3, PKG-02)`, async ({
    page,
  }) => {
    const source = await startEditor({ prefillUrl: `${sourceUrl}/login` });
    const target = await startEditor({ prefillUrl: `${targetUrl}/login` });

    try {
      const seeded = seed(source, "Dashboard");
      source.recorder.setCredentials({
        username: PRACTICE_ACCOUNT.email,
        password: PRACTICE_ACCOUNT.password,
      });

      // --- export the case; the pin travels with it --------------------------
      await page.goto(source.url);
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await page.getByRole("button", { name: "Open CUST-001" }).click();
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await page.getByRole("button", { name: "Review case export" }).click();
      const downloading = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download reviewed ZIP" }).click();
      const zip = await (await downloading).path();

      // --- an empty workspace takes the case and the block it needs ----------
      await page.goto(target.url);
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await page.getByLabel("Import case ZIP").setInputFiles(zip);
      await expect(page.locator("#package-blocks")).toContainText("BLK-LOGIN");
      await expect(page.locator("#package-blocks")).toContainText(
        "will be added without changing any case already here",
      );
      await page.getByRole("button", { name: "Confirm import" }).click();
      await expect(page.getByText(/Case package imported: .*CUST-001 added/)).toBeVisible();

      // The pinned revision is here, and the case still points at it.
      expect(target.store.readBlockRevision(seeded.revisionId)).not.toBeNull();
      expect(target.store.listCases(target.workspaceId, { kind: "block" })).toHaveLength(1);
      const landedCase = target.store.readActive(seeded.caseUuid)!;
      expect(landedCase.sections[0]!.steps[0]!.blockRef).toEqual({
        uuid: seeded.blockUuid,
        revisionId: seeded.revisionId,
        id: "BLK-LOGIN",
        name: "Sign in",
      });

      // --- replay it against the recipient's own application -----------------
      await page.getByRole("button", { name: "Open CUST-001" }).click();
      await page.getByLabel("Username / Email").fill(PRACTICE_ACCOUNT.email);
      await page.getByLabel("Password", { exact: true }).fill(PRACTICE_ACCOUNT.password);
      await page.getByRole("button", { name: "Use these credentials" }).click();
      await page.getByRole("button", { name: "Open browser" }).click();
      await expect(page.getByText("Target open", { exact: true })).toBeVisible();
      page.once("dialog", (dialog) => void dialog.accept());
      await page.getByRole("button", { name: "Run", exact: true }).click();
      await expect(page.locator("#run-outcome")).toContainText("Passed", { timeout: 90_000 });

      // --- return an edit ----------------------------------------------------
      await page.getByLabel("Case title").fill("Customer search (reviewed)");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Unsaved changes")).toHaveCount(0);
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await page.getByRole("button", { name: "Review case export" }).click();
      const returning = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download reviewed ZIP" }).click();
      const returned = await (await returning).path();

      await page.goto(source.url);
      await page.getByRole("button", { name: "Library", exact: true }).click();
      await page.getByLabel("Import case ZIP").setInputFiles(returned);
      await expect(page.locator("#package-blocks")).toContainText("the version already here stays active");
      await page.getByRole("button", { name: "Confirm import" }).click();
      await expect(page.getByText("Case package imported: CUST-001 replaced.")).toBeVisible();
      expect(source.store.readActive(seeded.caseUuid)?.name).toBe("Customer search (reviewed)");
      // The round trip added no block revision and moved no pin.
      expect(source.store.history(seeded.blockUuid)).toHaveLength(1);
      expect(source.store.readActiveBlock(seeded.blockUuid)?.revisionId).toBe(seeded.revisionId);
    } finally {
      await Promise.all([source.stop(), target.stop()]);
    }
  });
}

test("a recipient with its own active login block keeps it (ST-13.3, BLK-04)", async ({ page }) => {
  const source = await startEditor({ prefillUrl: `${VITE_URL}/login` });
  const target = await startEditor({ prefillUrl: `${VITE_URL}/login` });

  try {
    const seeded = seed(source, "Dashboard");

    // The recipient already has this block identity, on a different active revision.
    const mine = target.store.createBlock(target.workspaceId, "BLK-LOGIN", "Sign in");
    const mineRevision = target.store.saveBlock(mine, {
      ...loginBlock(mine, "Customers"),
      revisionId: randomUUID(),
    });

    await page.goto(source.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("button", { name: "Open CUST-001" }).click();
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("button", { name: "Review case export" }).click();
    const downloading = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download reviewed ZIP" }).click();
    const zip = await (await downloading).path();

    await page.goto(target.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByLabel("Import case ZIP").setInputFiles(zip);
    await expect(page.getByRole("button", { name: "Confirm import" })).toBeDisabled();
    const clash = page.getByRole("article", { name: "block BLK-LOGIN" });
    await clash.getByRole("radio", { name: "Import as copy" }).check();
    await clash.getByLabel("Copy ID for BLK-LOGIN").fill("BLK-LOGIN-2");
    await clash.getByLabel("Copy ID for BLK-LOGIN").blur();
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect(page.getByText(/Case package imported: BLK-LOGIN-2 copied, CUST-001 added/)).toBeVisible();

    // BLK-04: the recipient's own block is untouched, and nothing it owns moved.
    expect(target.store.readActiveBlock(mine)?.revisionId).toBe(mineRevision.revisionId);
    expect(target.store.readActiveBlock(mine)?.steps.at(-1)?.target?.name).toBe("Customers");

    // The incoming block arrived under its own identity, carrying its own revision.
    const blocks = target.store.listCases(target.workspaceId, { kind: "block" });
    expect(blocks.map((row) => row.tcid).sort()).toEqual(["BLK-LOGIN", "BLK-LOGIN-2"]);
    // The imported case runs the steps it travelled with, not the recipient's.
    const landed = target.store.readActive(seeded.caseUuid)!;
    const pinned = target.store.blockResolver()(landed.sections[0]!.steps[0]!.blockRef!)!;
    expect(pinned.steps.at(-1)?.target?.name).toBe("Dashboard");
  } finally {
    await Promise.all([source.stop(), target.stop()]);
  }
});

test("refuses to export a case whose pinned block is gone (PKG-02)", async ({ page }) => {
  const editor = await startEditor({ prefillUrl: `${VITE_URL}/login` });
  try {
    const caseUuid = editor.store.createCase(editor.workspaceId, "CUST-002", "Orphaned");
    editor.store.saveSnapshot(
      caseUuid,
      customerCase(caseUuid, { uuid: randomUUID(), revisionId: randomUUID() }),
    );

    await page.goto(editor.url);
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("button", { name: "Open CUST-002" }).click();
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("button", { name: "Review case export" }).click();
    await page.getByRole("button", { name: "Download reviewed ZIP" }).click();

    await expect(page.getByText(/not available to export/)).toBeVisible();
  } finally {
    await editor.stop();
  }
});
