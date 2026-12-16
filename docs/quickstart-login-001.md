# Quickstart: record and run LOGIN-001

Fifteen minutes, from a blank case to a passing run with a saved result. Works the
same against either practice application.

## Before you start

Three terminals:

```bash
npm run fixtures:pysx    # http://127.0.0.1:8751   (server-rendered)
npm run fixtures:vite    # http://127.0.0.1:5174   (client-rendered)
npm start                # prints the editor URL, including this session's token
```

Open the editor URL it prints. The practice account is `qa@example.test` /
`practice-password`.

## 1. Create the case

**Library** → **New case**. Case ID `LOGIN-001`, title `Successful login` →
**Create case** → **Open LOGIN-001**.

## 2. Set the session credentials

In **Session credentials**, enter the practice account and choose
**Use these credentials**. They stay in memory for this builder session: they are
never written to the library, a run record or a report.

## 3. Open the target

Put `http://127.0.0.1:8751/login` in **Target URL** and choose **Open target**. A
separate browser window opens. Opening it does not start recording.

## 4. Record the login

1. **Record**.
2. **Find form fields**. Atomy proposes *Email → qa.username* and
   *Password → qa.password*.
3. Tick both and choose **Fill selected fields**. The fields fill. Nothing is
   submitted — that is deliberate.
4. Click **Sign in** *in the target window*. That records the submission.
5. **Finish**, then **Insert recorded steps**.

The case now holds the start navigation, two fills bound to aliases, and the click.

## 5. Add a check

A run of actions alone cannot pass — it needs a behavioural check.

**Add check** → *Target element* `Dashboard` → *Check* `is visible`.

## 6. Preview

Open the **Instructions** tab. The fills read *Enter the session username in
“Email”.* — a friendly alias, never the value.

## 7. Save and run

**Save**, then **Run**. The run opens its own fresh browser window with no recorder
in it, executes the frozen revision step by step, and reports the outcome.

A pass needs every step to succeed **and** at least one check to pass. If you skip
step 5, the run reads *Incomplete — no behavioural check was executed*.

## 8. Make it fail, then fix it

Change the check to *equals* with expected value `Dashboards` and save. Run again:

- the run stops at that step — later steps are left unexecuted
- the result shows `expected Dashboards, observed Dashboard`
- **Go to failing step** selects the step and focuses the field that is wrong

Fix the expectation back to `Dashboard`, save, and run again.

## 9. Look at the history

**Library** → **Run history**. Both runs are listed, newest first, each against the
revision it actually ran. Open the older one: it still reports its own failure,
marked **stale** because the case has moved on since.

## Run it against the other application

Change **Target URL** to `http://127.0.0.1:5174/login` and run the same saved case.
The steps are unchanged — one target replaces the whole document on sign-in and the
other keeps it, and the case does not care.
