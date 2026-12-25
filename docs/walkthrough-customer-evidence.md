# Walkthrough: a customer edit with evidence

Twenty minutes, from an empty project to a saved case that edits a customer, checks the
result and captures evidence. Uses the Vite React practice app.

Start the practice app and Atomy as in the [LOGIN-001 quickstart](quickstart-login-001.md)
and create a project whose URL is `http://127.0.0.1:5174/login`.

## 1. Record the sign-in

Click **Open browser**. On the strip in that browser, choose **Case** and **Record**.
Fill Email and Password with saved values, click **Sign in**, then **Save Step** and
confirm the wording.

## 2. Edit the customer

Open **Customers** and choose **View Ada Fairweather**. Type a new **Full name**, pick a
different **Plan** and click **Save changes**. Each action is recorded as you do it. The
values you type are kept as test data with the step.

A typed password is never kept that way. Atomy offers to save it to your vault instead.

## 3. Check the result

Ctrl+click the `Customer saved.` notice. In the side panel, set **Property** to
**Visibility** and choose **Add check**.

## 4. Capture evidence

Scroll to the view you want and click **Take Screenshot**. Atomy captures the page without
moving it and masks passwords and saved values. It also remembers what was on screen, so
a replay can find the same view again.

Click **Save Step**, confirm, then **Stop**. Name the case `Edit a customer`, use the ID
`CUST-001` and save it.

## 5. Choose what the screenshot must show

In the Atomy window, open the details of `CUST-001` and choose **Edit**. Expand the second
step, select its screenshot and open **Framing**. Tick **Must show** for anything the image
has to contain and **Ignore** for anything that does not matter. Choose **Save**.

**Take it again** replaces the image from the open browser and keeps those choices.

## 6. Run it

Go back and click **Run** on the row. Atomy finds the remembered items wherever they are
now, scrolls to bring them into view and then captures.

## 7. Move the layout

Go to `/fixtures` on the practice app, set **Extra spacing above the heading** to 600 and
run again. The screenshot step still passes, because Atomy found the view again.

Now remove an item you marked **Must show**, for example with **Remove the account menu**
on the fixtures page, and run once more. The step fails and names what it could not find.

If fewer than half of the remembered items are left and none was marked **Must show**, the
result says **Framing changed**, names what is missing and still keeps the image.
