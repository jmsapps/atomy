# Exchange a saved case

1. Open a saved standalone case. Go to **Library** and choose **Review case export** under **Case packages**.
2. Review the saved YAML for private text or values. Edit and save the case if anything needs removing. Choose **Download reviewed ZIP** when ready.
3. In the recipient's Atomy workspace, choose the ZIP under **Import case ZIP**. Review the incoming definition and choose **Add case**.
4. Open the imported case, enter the recipient's session credentials, and open the recipient's target. Click **Run** and confirm the target origin and credential mappings when prompted.
5. The recipient can edit, save and export the case again. Import the returned ZIP in the original workspace. Review **Changed fields** for the old and new values and **Section moves** for reordering. You can also inspect both full YAML definitions. Then choose **Keep existing**, **Replace active revision** or **Import as copy**. Replacing preserves the previous revision in history.

A package contains the saved definition, credential references and every shared block the case pins. Run artifacts and preview images remain local. Reports has a separate results-folder export.

## Cases that use a shared block

A case that references a block carries that block's **exact pinned revision** inside the ZIP, so the recipient runs the steps the case travelled with. The import review lists them under **Blocks this case pins**.

- If the recipient has never seen the block, it is added and becomes that block's active revision.
- If the recipient already has the block, the pinned revision is added to its history and the recipient's **active revision does not change**. No case already in that workspace is upgraded by an import.
- If the recipient already uses that revision identifier for something else, the incoming block is taken as a copy under a free block ID, and the imported case's references are pointed at the copy.

Export is refused if the case pins a block revision that is no longer in the workspace: fix the reference, or detach that occurrence, and save a new revision first.

To move a block onto a newer revision, use **Blocks → Cases behind this revision** and choose the cases to publish to. Each chosen case gets a new revision; the rest keep the revision they pinned.

If an older case has an absolute address in its opening navigation, change the step value to a path such as `/login` and save a new revision before exporting. Use **Open target** to set the base URL at replay time.


For automated verification, use a fresh pair of fixture ports if your practice apps are already running:

```sh
npm run build:gui
ATOMY_TEST_ALT_VITE_URL=http://127.0.0.1:18752 ATOMY_TEST_VITE_URL=http://127.0.0.1:15175 npm run test:e2e -- tests/e2e/case-package.spec.ts tests/e2e/block-exchange.spec.ts
```
