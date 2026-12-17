# Exchange a saved case

1. Open a saved standalone case. Go to **Library** and choose **Review case export** under **Case packages**.
2. Review the saved YAML for private text or values. Edit and save the case if anything needs removing. Choose **Download reviewed ZIP** when ready.
3. In the recipient's Atomy workspace, choose the ZIP under **Import case ZIP**. Review the incoming definition and choose **Add case**.
4. Open the imported case, enter the recipient's session credentials, and open the recipient's target. Click **Run** and confirm the target origin and credential mappings when prompted.
5. The recipient can edit, save and export the case again. Import the returned ZIP in the original workspace. Review **Changed fields** for the old and new values and **Section moves** for reordering. You can also inspect both full YAML definitions. Then choose **Keep existing**, **Replace active revision** or **Import as copy**. Replacing preserves the previous revision in history.

A package contains the saved definition and credential references. Run artifacts and preview images remain local. Reports has a separate results-folder export.

If an older case has an absolute address in its opening navigation, change the step value to a path such as `/login` and save a new revision before exporting. Use **Open target** to set the base URL at replay time.


For automated verification, use a fresh pair of fixture ports if your practice apps are already running:

```sh
npm run build:gui
ATOMY_TEST_PYSX_URL=http://127.0.0.1:18752 ATOMY_TEST_VITE_URL=http://127.0.0.1:15175 npm run test:e2e -- tests/e2e/case-package.spec.ts
```
