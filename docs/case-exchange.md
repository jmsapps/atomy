# Share a project with a teammate

Everything a teammate needs to run your tests travels in one `.atomy` file.

## Send it

1. Open the project and choose **Project ▸ Export project bundle**.
2. Check the names and counts. Open **Review sites and test data** and look for private text.
3. Choose **Download bundle** and send the file.

The bundle holds your saved cases and blocks, the exact block versions they use, their
tables, approved reference images, history and the names and addresses of your active
environments. Saved values, personal suites, settings, run
results and unfinished work stay with you. If a case has unsaved edits, the page says so and
the last saved version is included.

## Receive it

1. Open your project and choose **Project ▸ Import project bundle**. Choose the file.
2. Read the summary, then choose **Review changes**.
3. Answer each question by choosing the **Current** or **Incoming** card. You only see changes
   that clash with yours. Blocks come before the cases that use them. **← Back** changes an
   earlier answer.
4. Check the list and choose **Confirm import**. Nothing is written before that.

New cases start in the sender's groups. Cases you already have stay where you put them.
Cases, groups and suites that are not in the file are left alone.

Environments you don't have are added. One with a name you already use keeps your address, and
the review shows the difference. Your selected environment does not change. Atomy asks you to
check an added environment's addresses before its first use.

When you run an imported case, Atomy confirms the destination, then lists any missing values
with their site, field and the cases that use them. Each value is asked for once.

## Send it back

Edit and save, then export the project again. The first person sees only what changed.
When both of you edited a case, separate edits are combined and competing edits become
questions. Importing the same file twice changes nothing.

## Practise both sides

Use two libraries made from the same starting point.

```sh
node practice/m7/seed-practice-library.mjs ./alice.sqlite
node server/cli.js --workspace ./alice.sqlite
```

Export **Customer Portal**. Stop Atomy, start it with `--workspace ./bob.sqlite`, create a
project and import the file. Change something in each library and swap bundles again.

From a source checkout, use `fixtures/m7` instead of `practice/m7` and `npm start --`
instead of `node server/cli.js`.

To reset, stop Atomy and delete both libraries with their `.files` folders. Saved values stay
in the vault until you remove them in [Saved values](saved-values.md).

## When a file is refused

| What is wrong | What happens |
|---|---|
| The file is damaged, was altered or is missing something it needs | It is refused and nothing is written. |
| It is an Excel file downloaded from a run | It is refused. Results are for reading and cannot be imported. |
| It is not from Atomy | It is refused. |
| The project changed during the review | **Confirm import** stops. Choose **Refresh review**. |
| Approved screenshots are missing | The review asks for the bundle that has them. |

A bundle from an earlier version of Atomy cannot be opened. Ask for a new export.
