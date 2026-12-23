# Exchange a saved case

1. Open a saved case. Go to **Library** and choose **Review case export** under **Case packages**.
2. Review the saved YAML for private text or values. Choose **Download reviewed ZIP**.
3. In the recipient's Atomy, choose the ZIP under **Import case ZIP**. Make any decisions it asks for, then choose **Confirm import**. Nothing is written before that.
4. Open the imported case, open the recipient's browser and click **Run**. Confirm the destination when asked.
5. If values are missing, **Saved values this run needs** lists each one with its site, field and the cases using it. Pick an existing value or save a new one, then choose **Continue run**.
6. The recipient can edit and export the case again. Importing it back shows **Update**, or a conflict you can combine when both sides edited.

A package holds the case, the blocks and table it uses, approved baseline images, history and the group name. It holds references to saved values, never the values or their local names. Run results stay local; Reports has its own export.

**Export project workbook** carries the same definitions without images. If an import says baseline images are missing, supply the ZIP in that review.

A block that follows latest travels as the revision it resolved to. A pinned block travels as the pinned revision. If you already have the block, your active revision changes only when you choose **Use incoming** for it.

## Reset between M6 practice runs

1. Stop Atomy.
2. Delete the recipient's practice workspace file and its `.files` folder beside it.
3. Start Atomy again with the same `--workspace` path. It opens empty, with no bound values.

The values saved in the operating system's protected storage are not removed by this. Revoke them in Atomy before step 1 if the machine should forget them.

## Rejected imports

| What is wrong | What happens |
|---|---|
| A file was altered, or a dependency or approved image is missing | The ZIP is refused and nothing is written. |
| A page destination carries a user name or password, or is not a web address | The export or import is refused. |
| The library or a draft changed after the review | **Confirm import** is refused. Review again. |
| The review is cancelled | Nothing is written. |
| The same or an older revision returns | Nothing is published. |

For automated verification, use a fresh pair of fixture ports if your practice apps are already running:

```sh
npm run build:gui
ATOMY_TEST_ALT_VITE_URL=http://127.0.0.1:18752 ATOMY_TEST_VITE_URL=http://127.0.0.1:15175 npm run test:e2e -- tests/e2e/case-package.spec.ts tests/e2e/block-exchange.spec.ts
```
