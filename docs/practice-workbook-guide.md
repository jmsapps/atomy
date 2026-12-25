# Practice guide: a workbook and an offline report

Twenty minutes. Export a project as a workbook, edit it, import it into another library,
run a mixed selection and open the exported report with everything disconnected.

Start the practice app as in the [LOGIN-001 quickstart](quickstart-login-001.md) and create
the practice library:

```sh
node practice/m7/seed-practice-library.mjs ./workbook-practice.sqlite
node server/cli.js --workspace ./workbook-practice.sqlite --reports ./reports
```

From a source checkout, use `fixtures/m7` instead of `practice/m7` and `npm start --`
instead of `node server/cli.js`.

## 1. Export the workbook

Open **Customer Portal**, then **Project ▸ Import and export**, and choose
**Export project workbook**. Each group is a tab and each case is a row. Eight columns are
for reading. The ninth, **YAML**, is the definition Atomy runs.

## 2. Import it somewhere else

Start Atomy with a new library, create a project and open **Project ▸ Import and export**.
Choose the file under **Workbook (.xlsx)**.

The review shows what each case would do, and any problem by sheet, row and column. Nothing
is written until you choose **Confirm import**.

- Only the YAML column is imported. Editing the readable columns changes nothing.
- A sheet without a YAML column is refused, and Atomy names it.
- A formula in any of the nine columns is refused, never evaluated.

## 3. Run a mixed selection

In **Cases**, select all three cases and choose **Run selected**. Approve the destination and
save the two values it asks for, using `qa@example.test` and `practice-password`. The first
row of `CUS-001` fails on purpose.

## 4. Export the results

On the results page, choose **Export these results**. To report on cases without running
them, or to get only their instructions, use **Project ▸ Import and export ▸ Reports**.

`Test-Results.xlsx` has one tab per group. *Actual Result* begins with the outcome, says what
was observed and points at the case's folder. Exporting again never overwrites an earlier
folder.

## 5. Take it offline

Move the whole folder somewhere else. With the practice app stopped and Atomy closed:

- open `Test-Results.xlsx` and check there is one row per case
- open a case's `Results.md` and follow its links, which are all relative

Search the folder for the practice password and the account email. Neither should appear.
