# Walkthrough: a customer edit with a screenshot

Twenty minutes, from an empty project to a saved case that edits a customer, checks the
result and takes a screenshot. Uses the Vite React practice app.

Start the practice app and Atomy as in the [LOGIN-001 quickstart](quickstart-login-001.md)
and create a project with an environment at `http://127.0.0.1:5174`.

## 1. Record the sign-in

Click **Open browser**. On the strip in that browser, choose **Case** and **Record**.
Fill Email and Password with saved values, click **Sign in**, then **Save Step** and
confirm the wording.

## 2. Edit the customer

Open **Customers** and choose **View Ada Fairweather**. Type a new **Full name**, pick a
different **Plan** and click **Save changes**. Each action is recorded as you do it. The
values you type are kept as test data with the step.

A typed password is never kept that way. Atomy offers to save it to your vault instead.

## 3. Check the result and take a screenshot

Ctrl+click the `Customer saved.` notice. In the side panel, set **Property** to
**Visibility**, tick **Take a screenshot** and choose **Add check**. A small thumbnail
confirms it, with passwords and saved values masked.

Click **Save Step**, confirm, then **Stop**. Name the case `Edit a customer`, use the ID
`CUST-001` and save it.

## 4. Change the caption

In the Atomy window, open the details of `CUST-001` and choose **Edit**. Expand the second
step and select the check. Under **Take a screenshot** you can write a caption, or tick
**Full page** when what you are checking is taller than the screen. Choose **Save**.

## 5. Run it

Go back and click **Run** on the row. Atomy does the check, scrolls the notice into view
wherever it is now, then takes the picture. Each run keeps its own.

## 6. See it fail

Edit the case and change the check's **Element** to something the page does not have. Save
and run again. The step fails and Atomy still keeps a picture of the screen as it was.
