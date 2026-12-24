# Walkthrough: a customer edit with one-click evidence

Twenty minutes, from a blank case to a saved case that edits a customer, checks the
result and captures evidence. Uses the Vite React practice app.

Start the two practice apps and the editor as in the
[LOGIN-001 quickstart](quickstart-login-001.md), and sign in with
`qa@example.test` / `practice-password`.

## 1. Create the case

**Library** → Case ID `CUST-001`, title `Edit a customer` → **Create case** →
**Open CUST-001**.

## 2. Set credentials and open the target

Enter the practice account under **Session credentials** and choose
**Use these credentials**. Put `http://127.0.0.1:5174/login` in **Target URL** and
choose **Open target**.

## 3. Record the sign-in

**Record** → **Find form fields** → tick Email and Password → **Fill selected fields**
→ click **Sign in** in the target window.

## 4. Reach the customer

In the target window: **Customers** → **View Ada Fairweather**.

## 5. Edit ordinary fields

In the editor, **Find form fields** again. The *Ordinary fields* table now lists the
customer form. Type a new value for **Full name**, pick a different **Plan**, then
choose **Save as test data**.

The edits apply to the live page, and one step is recorded for each. Nothing is applied
until you confirm — **Discard edits** throws them away instead.

If you type straight into the target rather than using this table, the value is saved
as test data with the step. The side panel shows it under the action, where you can
remove it. A typed password is never kept: Atomy offers to save it to your vault.

## 6. Check the result

**Add check** → *Target element* `Customer saved.` → *Property* `visibility` →
*Check* `visible`. Click **Save changes** in the target first, so the notice exists.

## 7. Capture evidence in one click

Scroll the target to the view you want, then choose **Screenshot** in the editor.

Atomy captures the masked viewport **without moving the page**, and records up to 20
landmarks from that frame. The password control and any visible echo of your account
are masked. The preview appears in the step's properties, with the detected landmarks
listed beneath it.

Mark anything that must appear as **Required**. Remove any suggestion you do not care
about. **Recapture** refreshes the image and keeps the same checkpoint, your required
and removed choices included.

## 8. Save and run

**Save**, then **Run**. At replay Atomy resolves the landmarks wherever they are now,
moves the nested panels and then the page by the measured difference, re-measures the
frame it actually got, and only then captures.

## 9. Make the framing degrade

Go to `/fixtures` on the practice app, set **Extra spacing above the heading** to 600
and run again. The evidence step still passes: Atomy re-framed the view.

Now mark a landmark **Required**, remove that control with **Remove the account menu**
on the fixtures page, and run once more. This time the step **fails** and names the
target it could not find — a required target is never a warning.

Between those two there is a middle reading. When fewer than half of the saved
landmarks survive, the result says **Framing changed**, names what is missing, and
still writes the image. Two of four is not a warning; one of four is.

## What you should have

- A saved case with recorded actions, confirmed test data, a behavioural check and an
  evidence checkpoint
- A run record naming the revision it ran, with `N of M in frame` against the checkpoint
- A second run after the layout moved, still passing
- A third run that fails for the right reason, with the missing target named
