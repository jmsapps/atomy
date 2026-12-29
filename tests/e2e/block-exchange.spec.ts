import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { startEditor, type RunningEditor } from "../support/editor.js";
import {
  choice,
  confirmImport,
  editCase,
  expectOutcome,
  exportBundle,
  goBack,
  openBundle,
  openProject,
  openTool,
  reviewChanges,
  runCase,
  saveCase,
} from "../support/manager.js";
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
      await openBundle(page, target, await exportBundle(page, source));
      await expect(page.getByRole("region", { name: "Bundle summary" })).toContainText("1 block · 1 case");
      await reviewChanges(page);
      await confirmImport(page, "2 added.");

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
      target.recorder.setCredentials({ username: PRACTICE_ACCOUNT.email, password: PRACTICE_ACCOUNT.password });
      target.store.setWorkspaceStartUrl(target.workspaceId, `${targetUrl}/login`);
      await goBack(page);
      await runCase(page, "CUST-001");
      const approval = page.getByRole("dialog", { name: "Run imported case CUST-001?" });
      await expect(approval).toContainText(`It will run against ${targetUrl}`);
      await approval.getByRole("button", { name: "Approve and run" }).click();
      await expectOutcome(page, "Passed");

      await goBack(page);
      await editCase(page, "CUST-001");
      await page.getByRole("button", { name: "Case details" }).click();
      await page.getByLabel("Case title").fill("Customer search (reviewed)");
      await saveCase(page);
      await openBundle(page, source, await exportBundle(page, target));
      await reviewChanges(page);
      await confirmImport(page, "1 updated.");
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

    await openBundle(page, target, await exportBundle(page, source));
    await reviewChanges(page);
    await expect(choice(page, "Current")).toBeDisabled();
    await expect(choice(page, "Current")).toContainText("Customer search needs the incoming block");
    await choice(page, "Incoming").click();
    await confirmImport(page, "2 added.");

    // BLK-04: the recipient's own block is untouched, and nothing it owns moved.
    expect(target.store.readActiveBlock(mine)?.revisionId).toBe(mineRevision.revisionId);
    expect(target.store.readActiveBlock(mine)?.steps.at(-1)?.target?.name).toBe("Customers");

    // The incoming block arrived under its own identity, carrying its own revision.
    const blocks = target.store.listCases(target.workspaceId, { kind: "block" });
    expect(blocks).toHaveLength(2);
    expect(new Set(blocks.map((row) => row.tcid)).size).toBe(2);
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

    await openProject(page, editor);
    await openTool(page, "Export project bundle");
    await expect(page.getByRole("alert")).toContainText(/not available to export/);
    await expect(page.getByRole("button", { name: "Download bundle" })).toBeDisabled();
  } finally {
    await editor.stop();
  }
});
