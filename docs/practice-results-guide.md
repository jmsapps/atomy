# Practice guide: read a result and take it offline

Ten minutes. Run a mixed selection, find out why a case failed and open the downloaded result
with everything disconnected.

Start the practice app as in the [LOGIN-001 quickstart](quickstart-login-001.md) and create
the practice library:

```sh
node practice/m7/seed-practice-library.mjs ./results-practice.sqlite
node server/cli.js --workspace ./results-practice.sqlite
```

From a source checkout, use `fixtures/m7` instead of `practice/m7` and `npm start --`
instead of `node server/cli.js`.

## 1. Run a mixed selection

Open **Customer Portal**, which starts in `LOCAL`. In **Cases**, select all three cases and choose **Run selected**.
Save the two values it asks for, using `qa@example.test` and `practice-password`. The first
row of `CUS-001` fails on purpose.

## 2. Read the result in place

Go back to **Cases** and expand `CUS-001`. **Last run** lists every step with what was expected
and what happened. The reason for the failure sits beside the step that failed. Choosing a
screenshot opens it larger, and closing it returns you to the same row.

## 3. Download it

Open the run from **Run history** and choose **Export this run**. Your browser downloads one
Excel file with the steps, results and screenshots.

To take the whole selection at once, open the run of three cases from **Run history** and choose
**Export results**. That file has a tab for each group with one line per case, and a **Run details**
tab at the end. Only failed steps show their screenshots in it.

## 4. Take it offline

Stop the practice app and Atomy, move the files somewhere else and open them. The screenshots are
inside, and the details name the environment and site. Search for the practice password and the account email. Neither appears.

These files are for reading. To share the tests themselves, send a
[project bundle](case-exchange.md).
