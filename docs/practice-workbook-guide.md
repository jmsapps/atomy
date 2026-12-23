# Practice guide: two tabs, one automated case, an offline folder

Thirty minutes. Import a two-tab workbook, automate one of its cases, run a mixed
selection, and open the exported folder with everything disconnected.

Start the practice apps and the editor as in the
[LOGIN-001 quickstart](quickstart-login-001.md).

## 1. Build a two-tab workbook

Any `.xlsx` with these **exact eight headers in row 1**, in this order:

```
TCID | Req ID | Test case name | Description | Pre-condition | Test steps | Expected | Actual Result
```

Make two tabs. An **E2E** tab with `0007` and `0008`, and a **Login** tab with
`LOGIN-001`. Leave *Actual Result* blank — anything already there is ignored on
import. Keep `0007` formatted as text so its leading zero survives.

Rules worth knowing before you start:

- A sheet whose headers do not match is **excluded**, and the editor names the column.
- A formula in any imported field is **rejected**, never evaluated.
- The same TCID on two tabs is **rejected**, naming both places.
- An empty row is ignored.

## 2. Import it

**Library** → **Import a workbook** → choose the file.

The preview shows each tab with its row count, every problem by sheet, row and
column, and what each row would do. Nothing is written yet. Choose
**Import the new cases**, or **Cancel** to walk away.

Each imported case arrives as one manual step holding the original prose and its
expectation.

## 3. Automate LOGIN-001

Open `LOGIN-001`. Set the session credentials, open the target, then select the
imported manual step and choose **Record over this step**.

Record the sign-in as usual. When you press **Finish**, the original prose appears
beside the proposed actions. **Accept the replacement** keeps the recording;
**Cancel** leaves the case exactly as it was.

Add a check — *Target element* `Dashboard`, *Property* `visibility` — and a
one-click **Screenshot**. Save.

## 4. Run a mixed selection

Run `LOGIN-001`. Leave `0007` and `0008` alone: they are still manual-only, and a
manual-only case cannot pass. That mix is the point — a real report contains cases
that passed, cases that did not, and cases nobody ran.

## 5. Export

**Reports** → tick all three cases → **Export the report folder**.

You get:

```
QA-Report-<run-id>/
  Test-Results.xlsx
  login/login-001/
    Instructions.md
    Results.md
    Screenshots/01-shot-1.png
  e2e/0007/
    Instructions.md
    Results.md
```

`Test-Results.xlsx` has one tab per group and nine columns: the eight above plus
`YAML`, the exact definition that ran. *Actual Result* begins with the outcome,
says what was observed and points at the case's folder. A blank *Req ID* stays
blank. Exporting again never overwrites an earlier folder.

To export a whole run, use **Export this batch** under **Library** → **Batches**.
It reports the cases as they ran, even if they have since moved or changed. To get
instructions for cases without running them, use **Reports** →
**Download Instructions.md**.

## 6. Take it offline

Move the whole folder somewhere else — another directory, a USB stick, a colleague's
machine. Then, with the practice apps **stopped** and the editor **closed**:

- open `Test-Results.xlsx` and check the nine headers and one row per TCID
- open `login/login-001/Results.md` and follow its screenshot link
- confirm `0007` still reads `0007`, not `7`

Everything resolves, because every link inside the folder is relative.

## 7. Check what is not there

Search the folder for your practice password and for the account email. Neither
should appear anywhere — not in the workbook, not in a Results.md, not in an image.
The export refuses to finish if it finds one.

## What you should have

- Two tabs imported, with their wording readable in each case
- One case automated over its imported prose, with the original revision still readable
- A report folder containing **every** selected case, including the ones that never ran
- A workbook that opens offline with its identifiers intact
