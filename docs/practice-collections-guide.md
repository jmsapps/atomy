# Practise running a collection

## Start from a clean state

1. Run `npm run build:gui` and `npm run typecheck`.
2. Start the practice app with `npm run fixtures:vite`.
3. Start Atomy with a new, empty store: `npm start -- --workspace /tmp/atomy-m5.sqlite`.
4. In the practice app, open `/fixtures` and choose **Reset practice data**.

To reset again, stop Atomy, delete `/tmp/atomy-m5.sqlite` and repeat from step 3.

## Exercise

1. Add `LOCAL` at `http://127.0.0.1:5174` under **Environment ▸ Manage environments**.
   Create groups **A** and **B**. Save two cases in A and one in B, using synthetic data only.
2. Give one case a check that cannot succeed.
3. In **Cases**, select two cases and search for one of them. The bar still counts both
   and says one is hidden. Choose **Review selection**.
4. Run the selection. The results page shows the active case, row, step, elapsed time and
   counts.
5. Choose **Open** on the failed row and compare expected with observed.
6. Choose **Edit failing step**, then **Back to the result**.
7. Select all cases, choose **Run selected** and then **Cancel run** while one is running.
8. Select two cases again and choose **Save as suite**. Run it from **Suites**.
9. Open **Project ▸ Run history** in another project. Each project lists only its own runs,
   and each environment within it does too.

If Atomy stops while a batch is running, its unfinished rows are marked when it next
starts. Nothing is run again until you start a new run.
