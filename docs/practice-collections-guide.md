# Practise running a collection

## Start from a clean state

1. Run `npm run build:gui` and `npm run typecheck`.
2. Start the practice app with `npm run fixtures:vite`.
3. Start Atomy with a new, empty store: `npm start -- --workspace /tmp/atomy-m5.sqlite`.
4. In the practice app, open `/fixtures` and choose **Reset practice data**.

To reset again, stop Atomy, delete `/tmp/atomy-m5.sqlite` and repeat from step 3.

## Exercise

1. Create groups **A** and **B**. Save two cases in A and one in B, using synthetic data only.
2. Give one case a check that cannot succeed.
3. In **Library**, check two cases, filter one out of view, and choose **Review selected**.
4. Run the selection. **Batches** shows the active case, row, step, elapsed time and counts.
5. Open the failed batch, choose **Open result** on the failed row, and compare expected
   with observed.
6. Choose **Edit failing step**, then **Back to the run result**.
7. Run all cases again and choose **Cancel batch** while one is running.
8. Switch projects. Each project lists only its own batches.

If Atomy stops while a batch is running, its unfinished rows are marked when it next
starts. Nothing is run again until you start a new run.
