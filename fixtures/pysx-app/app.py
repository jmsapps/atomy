"""Atomy practice application: server-rendered customer administration on PYSX.

Sign-in performs a real full-document navigation (PYSX sends an `external`
navigation, and its client calls `location.assign`), so the original document is
replaced and the next recorded step targets a freshly rendered document.

Start it with:  uv run --project . pysx --app app:app --port 8751
"""

from pathlib import Path

from pysx import (
    Fragment,
    Route,
    Router,
    RouteState,
    current_request,
    derived,
    effect,
    global_style,
    on_cleanup,
    own_timer,
    pysx,
    signal,
)

import fixture_state as fx

STYLESHEET = (Path(__file__).resolve().parent.parent / "shared" / "practice.css").read_text()

# Document-level rules belong in global_style(); a text hole inside a <style> element
# is wrapped in a pysx-slot and the browser then discards the whole stylesheet.
global_style(STYLESHEET)

APP_LABEL = "Northwind Practice"


def origin() -> str:
    return f"http://{current_request().headers.get('host', '127.0.0.1:8751')}"


def shell_style() -> str:
    return f"--extra-spacing: {fx.STATE.variations.extra_spacing_px}px"


def app() -> Fragment:
    menu_open = signal(False)

    def go(path: str) -> None:
        router.navigate(path)

    def sign_out(_event: object) -> None:
        fx.STATE.signed_in = False
        menu_open.set(False)
        router.navigate(f"{origin()}/login")

    def toggle_menu(_event: object) -> None:
        menu_open.set(not menu_open())

    def chrome(title: str, body: Fragment) -> Fragment:
        """Fixed banner, sticky navigation and the account menu shared by signed-in pages."""
        hide_menu = fx.STATE.variations.hide_account_menu
        cover = fx.STATE.variations.cover_heading

        def open_customers(_event: object) -> None:
            go("/customers")

        def open_dashboard(_event: object) -> None:
            go("/dashboard")

        return pysx(t"""
            fragment:
              div(className="practice-banner", id="practice-banner"):
                "Practice environment "; span(className="muted"): "synthetic data only"
              div(className="practice-shell", style={shell_style()}):
                nav(className="practice-nav", aria-label="Primary"):
                  button(id="nav-dashboard", type="button", className="link", onClick={open_dashboard}): "Dashboard"
                  button(id="nav-customers", type="button", className="link", onClick={open_customers}): "Customers"
                  if {not hide_menu}:
                    div(className="account-area"):
                      button(id="account-menu", type="button", onClick={toggle_menu},
                          aria-haspopup="menu", aria-expanded={menu_open}): "Account menu"
                      if {menu_open}:
                        div(className="menu", role="menu"):
                          button(id="menu-settings", type="button", role="menuitem"): "Settings"
                          button(id="sign-out", type="button", role="menuitem", onClick={sign_out}): "Sign out"
                div(className="spacer")
                div(className="title-area"):
                  h1(id="page-title"): {title}
                  if {cover}:
                    div(className="cover", id="heading-cover"): "Release notice"
                {body}
        """)

    # ---------------------------------------------------------------- sign in

    def login(_state: RouteState) -> Fragment:
        email = signal("")
        password = signal("")
        recovery_email = signal("")
        recovery_open = signal(False)
        recovery_hidden = derived(lambda: not recovery_open())
        error = signal("")

        def toggle_recovery(_event: object) -> None:
            recovery_open.set(not recovery_open())

        def submit(_event: object) -> None:
            if email().strip() == "" or password() == "":
                error.set("Email and password are required.")
                return
            if not fx.credentials_accepted(email(), password()):
                error.set("Those credentials were not accepted.")
                return
            error.set("")
            fx.STATE.signed_in = True
            router.navigate(f"{origin()}/dashboard")

        return pysx(t"""
            fragment:
              div(className="practice-banner", id="practice-banner"):
                "Practice environment "; span(className="muted"): "synthetic data only"
              div(className="practice-shell", style={shell_style()}):
                h1(id="page-title"): "Sign in"
                p(className="muted"): "Use the documented practice account."
                div(className="card"):
                  form(id="sign-in-form", onSubmit={submit}):
                    input(type="hidden", name="form_token", id="form-token", value="practice-token")
                    div(className="field"):
                      label(htmlFor="email"): "Email"
                      input(id="email", name="email", type="email", autocomplete="username",
                          bindValue={email})
                    div(className="field"):
                      label(htmlFor="password"): "Password"
                      input(id="password", name="password", type="password",
                          autocomplete="current-password", bindValue={password})
                    if {error}:
                      p(id="sign-in-error", className="error", role="alert"): {error}
                    button(id="sign-in", type="submit"): "Sign in"
                  button(id="show-recovery", type="button", className="link",
                      onClick={toggle_recovery}, aria-expanded={recovery_open}):
                    "Show recovery options"
                  fieldset(id="recovery-fieldset", hidden={recovery_hidden}):
                    legend: "Account recovery"
                    input(type="hidden", name="recovery_token", id="recovery-token",
                        value="practice-recovery-token")
                    div(className="field"):
                      label(htmlFor="recovery-email"): "Recovery email"
                      input(id="recovery-email", name="recovery_email", type="email",
                          bindValue={recovery_email})
                    div(className="field"):
                      label(htmlFor="recovery-reference"): "Recovery reference"
                      input(id="recovery-reference", name="recovery_reference", type="text",
                          readonly={True}, value="REF-99041")
                    button(id="send-recovery", type="button", className="secondary"):
                      "Send recovery link"
        """)

    # -------------------------------------------------------------- dashboard

    def dashboard(_state: RouteState) -> Fragment:
        if not fx.STATE.signed_in:
            return require_sign_in()

        activity_ready = signal(False)
        delay_seconds = max(fx.STATE.variations.delay_ms, 0) / 1000

        def reveal() -> None:
            activity_ready.set(True)

        own_timer("reveal-activity", delay_seconds, reveal)

        body = pysx(t"""
            fragment:
              p(id="welcome"): "Signed in as " ; strong: {fx.ACCOUNT_EMAIL}
              div(className="card"):
                h2: "Overview"
                p: "Open Customers to practise search, editing and assertions."
              div(className="card"):
                if {activity_ready}:
                  button(id="refresh-activity", type="button", className="secondary"):
                    "Refresh activity"
                  h2(id="recent-activity"): "Recent activity"
                  section(className="outer-scroll", aria-label="Activity feed"):
                    p: "Ada Fairweather upgraded to Premium."
                    p: "Bruno Castellan started a trial."
                    p: "Cleo Nakamura requested an invoice."
                    p: "Dmitri Vasquez was suspended."
                    p: "Esme Lindqvist renewed annually."
                    p: "Farrukh Oyelaran signed up."
                    p: "Greta Mbeki started an import."
                    p: "Hallvard Jessen added custom fields."
                    div(className="inner-scroll", aria-label="Feed details"):
                      p:
                        a(href="#detail-1"): "Detail 1 of 8"
                      p:
                        a(href="#detail-2"): "Detail 2 of 8"
                      p:
                        a(href="#detail-3"): "Detail 3 of 8"
                      p:
                        a(href="#detail-4"): "Detail 4 of 8"
                      p:
                        a(href="#detail-5"): "Detail 5 of 8"
                      p:
                        a(href="#detail-6"): "Detail 6 of 8"
                      p:
                        a(href="#detail-7"): "Detail 7 of 8"
                      p:
                        a(href="#detail-8"): "Detail 8 of 8"
                    p: "End of feed."
                else:
                  button(id="refresh-activity", type="button", className="secondary"):
                    "Refresh activity"
                  p(id="activity-pending", className="muted"): "Loading recent activity"
        """)
        return chrome("Dashboard", body)

    # -------------------------------------------------------------- customers

    def require_sign_in() -> Fragment:
        def to_login(_event: object) -> None:
            go("/login")

        return pysx(t"""
            div(className="practice-shell"):
              h1(id="page-title"): "Sign in required"
              button(id="to-login", type="button", onClick={to_login}): "Go to sign in"
        """)

    query = signal("")
    status = signal("All statuses")
    page = signal(1)

    def customers(_state: RouteState) -> Fragment:
        if not fx.STATE.signed_in:
            return require_sign_in()

        matches = fx.filtered(query(), status())
        pages = fx.page_count(len(matches))
        current = min(max(page(), 1), pages)
        start = (current - 1) * fx.PAGE_SIZE
        visible = matches[start : start + fx.PAGE_SIZE]

        def on_query(value: object) -> None:
            query.set(str(value))
            page.set(1)

        def on_status(value: object) -> None:
            status.set(str(value))
            page.set(1)

        def previous(_event: object) -> None:
            page.set(max(current - 1, 1))

        def next_page(_event: object) -> None:
            page.set(min(current + 1, pages))

        def row(item: fx.Customer) -> Fragment:
            def open_item(_event: object) -> None:
                go(f"/customers/{item.id}")

            return pysx(t"""
                tr:
                  td: {item.id}
                  td: {item.name}
                  td: {item.email}
                  td: {item.status}
                  td:
                    button(type="button", className="link", onClick={open_item}):
                      "View " {item.name}
            """)

        rows = [row(item) for item in visible]
        summary = f"Page {current} of {pages}"
        found = f"{len(matches)} matching customers"

        body = pysx(t"""
            fragment:
              div(className="card"):
                div(className="field"):
                  label(htmlFor="customer-search"): "Search customers"
                  input(id="customer-search", name="search", type="search",
                      value={query}, onInput={on_query})
                div(className="field"):
                  label(htmlFor="status-filter"): "Status filter"
                  select(id="status-filter", name="status", value={status}, onChange={on_status}):
                    option(value="All statuses"): "All statuses"
                    option(value="Active"): "Active"
                    option(value="Suspended"): "Suspended"
                    option(value="Trial"): "Trial"
                p(id="result-count", className="muted"): {found}
              div(className="card"):
                table:
                  caption(className="muted"): "Seeded practice customers"
                  thead:
                    tr:
                      th(scope="col"): "Customer ID"
                      th(scope="col"): "Name"
                      th(scope="col"): "Email"
                      th(scope="col"): "Status"
                      th(scope="col"): "Actions"
                  tbody: {rows}
                if {len(visible) == 0}:
                  p(id="no-results"): "No customers match this search."
                div(className="pagination"):
                  button(id="previous-page", type="button", className="secondary",
                      onClick={previous}, disabled={current == 1}): "Previous"
                  p(id="page-indicator"): {summary}
                  button(id="next-page", type="button", className="secondary",
                      onClick={next_page}, disabled={current == pages}): "Next"
        """)
        return chrome("Customers", body)

    # ---------------------------------------------------------- customer edit

    def detail(state: RouteState) -> Fragment:
        if not fx.STATE.signed_in:
            return require_sign_in()

        name = signal("")
        email = signal("")
        plan = signal(fx.PLANS[0])
        cycle = signal(fx.BILLING_CYCLES[0])
        updates = signal(False)
        frequency = signal(fx.NOTIFICATION_FREQUENCIES[0])
        billing_notes = signal("")
        technical_notes = signal("")
        error = signal("")
        notice = signal("")
        confirming = signal(False)
        loaded = signal("")

        def load() -> None:
            record = fx.find(state.params().get("id", ""))
            if record is None:
                return
            if loaded() == record.id:
                return
            loaded.set(record.id)
            name.set(record.name)
            email.set(record.email)
            plan.set(record.plan)
            cycle.set(record.billing_cycle)
            updates.set(record.product_updates)
            frequency.set(record.notification_frequency)
            billing_notes.set(record.billing_notes)
            technical_notes.set(record.technical_notes)
            error.set("")
            notice.set("")

        on_cleanup(effect(load).dispose)

        record = fx.find(state.params().get("id", ""))
        if record is None:
            return chrome("Customer not found", pysx(t"""
                p(id="missing-customer"): "No customer has that identifier."
            """))

        def dirty() -> bool:
            current = fx.find(record.id)
            if current is None:
                return False
            return (
                name() != current.name
                or email() != current.email
                or plan() != current.plan
                or cycle() != current.billing_cycle
                or updates() != current.product_updates
                or frequency() != current.notification_frequency
                or billing_notes() != current.billing_notes
                or technical_notes() != current.technical_notes
            )

        def save(_event: object) -> None:
            if name().strip() == "":
                error.set("Full name is required.")
                notice.set("")
                return
            if "@" not in email() or email().strip().endswith("@"):
                error.set("Enter a valid email address.")
                notice.set("")
                return
            if fx.STATE.variations.force_save_failure:
                error.set("Saving failed. Try again.")
                notice.set("")
                return
            fx.store(
                fx.with_changes(
                    record,
                    name=name().strip(),
                    email=email().strip(),
                    plan=plan(),
                    billing_cycle=cycle(),
                    product_updates=updates(),
                    notification_frequency=frequency(),
                    billing_notes=billing_notes(),
                    technical_notes=technical_notes(),
                )
            )
            error.set("")
            notice.set("Customer saved.")

        def cancel(_event: object) -> None:
            if dirty():
                confirming.set(True)
                return
            go("/customers")

        def discard(_event: object) -> None:
            confirming.set(False)
            go("/customers")

        def keep_editing(_event: object) -> None:
            confirming.set(False)

        save_label = "Save customer" if fx.STATE.variations.rename_save_button else "Save changes"

        body = pysx(t"""
            fragment:
              div(className="card"):
                form(id="customer-form"):
                  input(type="hidden", name="record_token", id="record-token", value={record.id})
                  div(className="field"):
                    label(htmlFor="full-name"): "Full name"
                    input(id="full-name", name="full_name", type="text", bindValue={name})
                  div(className="field"):
                    label(htmlFor="email-address"): "Email address"
                    input(id="email-address", name="email_address", type="email", bindValue={email})
                  div(className="field"):
                    label(htmlFor="plan"): "Plan"
                    select(id="plan", name="plan", bindValue={plan}):
                      option(value="Starter"): "Starter"
                      option(value="Standard"): "Standard"
                      option(value="Premium"): "Premium"
                  fieldset:
                    legend: "Billing cycle"
                    label(htmlFor="cycle-monthly"): "Monthly"
                    input(id="cycle-monthly", type="radio", name="billing_cycle", value="Monthly",
                        bindValue={cycle})
                    label(htmlFor="cycle-annual"): "Annual"
                    input(id="cycle-annual", type="radio", name="billing_cycle", value="Annual",
                        bindValue={cycle})
                  div(className="field"):
                    label(htmlFor="product-updates"): "Send product updates"
                    input(id="product-updates", type="checkbox", name="product_updates",
                        value="yes", bindChecked={updates})
                  if {updates}:
                    fieldset(id="account-settings"):
                      legend: "Account settings"
                      div(className="field"):
                        label(htmlFor="notification-frequency"): "Notification frequency"
                        select(id="notification-frequency", name="notification_frequency",
                            bindValue={frequency}):
                          option(value="Daily"): "Daily"
                          option(value="Weekly"): "Weekly"
                          option(value="Monthly digest"): "Monthly digest"
                  fieldset(id="billing-contact"):
                    legend: "Billing contact"
                    div(className="field"):
                      label(htmlFor="billing-notes"): "Notes"
                      textarea(id="billing-notes", name="billing_notes", rows={3},
                          bindValue={billing_notes})
                  fieldset(id="technical-contact"):
                    legend: "Technical contact"
                    div(className="field"):
                      label(htmlFor="technical-notes"): "Notes"
                      textarea(id="technical-notes", name="technical_notes", rows={3},
                          bindValue={technical_notes})
                  div(className="field"):
                    label(htmlFor="customer-id"): "Customer ID"
                    input(id="customer-id", name="customer_id", type="text", readonly={True},
                        value={record.id})
                  div(className="field"):
                    label(htmlFor="created"): "Created"
                    input(id="created", name="created", type="text", disabled={True},
                        value={record.created})
                  if {error}:
                    p(id="form-error", className="error", role="alert"): {error}
                  if {notice}:
                    p(id="form-notice", role="status"): {notice}
                  button(id="save-customer", type="button", onClick={save}): {save_label}
                  button(id="cancel-edit", type="button", className="secondary", onClick={cancel}):
                    "Cancel"
              if {confirming}:
                div(className="dialog"):
                  div(className="dialog-panel", role="dialog", aria-modal="true",
                      aria-label="Discard changes"):
                    h2: "Discard changes?"
                    p: "Your edits to this customer have not been saved."
                    button(id="discard-changes", type="button", onClick={discard}): "Discard"
                    button(id="keep-editing", type="button", className="secondary",
                        onClick={keep_editing}): "Keep editing"
        """)
        return chrome(record.name, body)

    # --------------------------------------------------------------- fixtures

    def fixtures(_state: RouteState) -> Fragment:
        version = signal(0)

        def bump() -> None:
            version.update(lambda value: value + 1)

        def set_delay(value: object) -> None:
            text = str(value).strip()
            fx.STATE.variations.delay_ms = int(text) if text.isdigit() else 0
            bump()

        def set_spacing(value: object) -> None:
            text = str(value).strip()
            fx.STATE.variations.extra_spacing_px = int(text) if text.isdigit() else 0
            bump()

        def set_rename(value: object) -> None:
            fx.STATE.variations.rename_save_button = bool(value)
            bump()

        def set_hide_menu(value: object) -> None:
            fx.STATE.variations.hide_account_menu = bool(value)
            bump()

        def set_force_failure(value: object) -> None:
            fx.STATE.variations.force_save_failure = bool(value)
            bump()

        def set_cover(value: object) -> None:
            fx.STATE.variations.cover_heading = bool(value)
            bump()

        def reset_all(_event: object) -> None:
            fx.reset()
            bump()

        delay = str(fx.STATE.variations.delay_ms)
        spacing = str(fx.STATE.variations.extra_spacing_px)
        rename = fx.STATE.variations.rename_save_button
        hide_menu = fx.STATE.variations.hide_account_menu
        cover = fx.STATE.variations.cover_heading
        force_failure = fx.STATE.variations.force_save_failure
        cover = fx.STATE.variations.cover_heading

        return pysx(t"""
            div(className="practice-shell"):
              h1(id="page-title"): "Practice fixtures"
              p(className="muted"): "These controls belong to the practice application. "
                "Atomy is not required to change or reset them."
              p(id="fixture-version", className="muted"): "Revision " {version}
              div(className="card"):
                div(className="field"):
                  label(htmlFor="delay-ms"): "Delayed content (ms)"
                  input(id="delay-ms", name="delay_ms", type="number", value={delay},
                      onChange={set_delay})
                div(className="field"):
                  label(htmlFor="extra-spacing"): "Extra spacing above the heading (px)"
                  input(id="extra-spacing", name="extra_spacing", type="number", value={spacing},
                      onChange={set_spacing})
                div(className="field"):
                  label(htmlFor="rename-save"): "Rename the save button"
                  input(id="rename-save", type="checkbox", onChange={set_rename},
                      bindChecked={signal(rename)})
                div(className="field"):
                  label(htmlFor="hide-account-menu"): "Remove the account menu"
                  input(id="hide-account-menu", type="checkbox", onChange={set_hide_menu},
                      bindChecked={signal(hide_menu)})
                div(className="field"):
                  label(htmlFor="force-save-failure"): "Make saving fail"
                  input(id="force-save-failure", type="checkbox", onChange={set_force_failure},
                      bindChecked={signal(force_failure)})
                div(className="field"):
                  label(htmlFor="cover-heading"): "Cover the dashboard heading"
                  input(id="cover-heading", type="checkbox", onChange={set_cover},
                      bindChecked={signal(cover)})
                button(id="reset-fixtures", type="button", onClick={reset_all}):
                  "Reset practice data"
        """)

    def missing(_state: RouteState) -> Fragment:
        return pysx(t"""
            div(className="practice-shell"):
              h1(id="page-title"): "Page not found"
        """)

    router = Router(
        [
            Route("/", login),
            Route("/login", login),
            Route("/dashboard", dashboard),
            Route("/customers", customers),
            Route("/customers/:id", detail),
            Route("/fixtures", fixtures),
            Route("*", missing),
        ]
    )

    current_request().document.title = APP_LABEL

    return pysx(t"""
        fragment:
          {router.view()}
    """)
