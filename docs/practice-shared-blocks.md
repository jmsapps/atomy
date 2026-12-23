# Practice: change a shared block

This exercise covers a block used twice and a sign-in button that was renamed. It uses only the
synthetic practice account.

## Reset

1. Stop Atomy and the practice app.
2. Start the practice app with `npm run fixtures:vite`.
3. Run `npm run build:gui` and `npm run typecheck`, then start Atomy on an empty library:
   `npm start -- --workspace ./artifacts/shared-blocks-practice.sqlite`.
   Delete that file to reset.

## Set up repeated uses

1. Record the practice sign-in into a new case and save it as a block named **Login**.
2. In **Blocks**, open **Login** and choose **Insert this block** so the case uses it twice.
3. Create a second case that uses **Login**, then pin it: select the block, set **Block version**
   to **Pin version 1** and save.

## Fix the renamed sign-in

1. Open the first case, select the block and choose **Edit shared block**.
2. Select the click on **Sign in**. Change **Target element** to the new name, or choose
   **Record over this step** to click the renamed button on the prepared page.
3. Choose **Save block**. The impact lists the cases that follow the latest version and the
   pinned ones. **View affected cases** names them.
4. **Cancel** changes nothing. **Save** publishes the block. Saving a case never does.

## Check the result

- The following case shows its earlier result as stale in **Library**. The pinned case does not.
- An earlier result still lists the steps it ran.
- **Detach from block** on one use leaves independent steps that later block changes do not reach.
