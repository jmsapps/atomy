import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Route, Routes, useNavigate, useParams } from "react-router-dom";
import {
  ACCOUNT_EMAIL,
  ACCOUNT_PASSWORD,
  BILLING_CYCLES,
  PAGE_SIZE,
  PLANS,
  credentialsAccepted,
  filterCustomers,
  findCustomer,
  pageCount,
  registerCustomer,
  resetPractice,
  setSignedIn,
  setVariations,
  storeCustomer,
  type Customer,
  type Variations,
} from "./store.js";
import { useFixtureState } from "./useFixtureState.js";

const BASE_PLAN_OPTIONS = ["Starter", "Standard", "Premium"] as const;

/** CHECK-01 practice: the option states a check has to tell apart. */
function planOptionsFor(variation: Variations["planOptions"]): readonly string[] {
  switch (variation) {
    case "reordered":
      return ["Premium", "Starter", "Standard"];
    case "missing":
      return ["Starter", "Premium"];
    case "extra":
      return ["Starter", "Standard", "Premium", "Enterprise"];
    case "duplicate":
      return ["Starter", "Standard", "Standard", "Premium"];
    default:
      return BASE_PLAN_OPTIONS;
  }
}

const PARTNER_URL =
  (import.meta.env["VITE_PARTNER_URL"] as string | undefined) ?? "http://127.0.0.1:5175/login";

function Banner(): ReactNode {
  return (
    <div className="practice-banner" id="practice-banner">
      Practice environment <span className="muted">synthetic data only</span>
    </div>
  );
}

function Shell({ children }: { children: ReactNode }): ReactNode {
  const { variations } = useFixtureState();
  return (
    <>
      <Banner />
      <div
        className="practice-shell"
        style={{ ["--extra-spacing" as string]: `${variations.extraSpacingPx}px` }}
      >
        {children}
      </div>
    </>
  );
}

function Chrome({ title, children }: { title: string; children: ReactNode }): ReactNode {
  const { variations } = useFixtureState();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <Shell>
      <nav className="practice-nav" aria-label="Primary">
        <button id="nav-dashboard" type="button" className="link" onClick={() => navigate("/dashboard")}>
          Dashboard
        </button>
        <button id="nav-customers" type="button" className="link" onClick={() => navigate("/customers")}>
          Customers
        </button>
        {!variations.hideAccountMenu && (
          <div className="account-area">
            <button
              id="account-menu"
              type="button"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              Account menu
            </button>
            {menuOpen && (
              <div className="menu" role="menu">
                <button id="menu-settings" type="button" role="menuitem">
                  Settings
                </button>
                <button
                  id="menu-profile"
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    navigate("/profile");
                  }}
                >
                  Profile
                </button>
                <button
                  id="sign-out"
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    setSignedIn(false);
                    navigate("/login");
                  }}
                >
                  Sign out
                </button>
              </div>
            )}
          </div>
        )}
      </nav>
      <div className="spacer" />
      <div className="title-area">
        <h1 id="page-title">{title}</h1>
        {variations.coverHeading && (
          <div className="cover" id="heading-cover">
            Release notice
          </div>
        )}
      </div>
      {children}
    </Shell>
  );
}

function RequireSignIn(): ReactNode {
  const navigate = useNavigate();
  return (
    <Shell>
      <h1 id="page-title">Sign in required</h1>
      <button id="to-login" type="button" onClick={() => navigate("/login")}>
        Go to sign in
      </button>
    </Shell>
  );
}

function LoginPage(): ReactNode {
  const navigate = useNavigate();
  const { signedIn, variations } = useFixtureState();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [recoveryEmail, setRecoveryEmail] = useState("");
  const [recoveryPin, setRecoveryPin] = useState("");
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [error, setError] = useState("");

  // MVP-26 practice: a site that sends a signed-in visitor away from sign-in.
  const redirecting = signedIn && variations.redirectSignedIn;
  useEffect(() => {
    if (redirecting) navigate("/dashboard");
  }, [redirecting, navigate]);

  // The form never renders for a visitor who is being sent away, so nothing on
  // this page is fillable in the moment before the redirect lands.
  if (redirecting) {
    return (
      <Shell>
        <h1 id="page-title">Redirecting</h1>
        <p id="redirect-notice" className="muted">
          You are already signed in. Taking you to your dashboard.
        </p>
      </Shell>
    );
  }

  return (
    <Shell>
      <h1 id="page-title">Sign in</h1>
      <p className="muted">Use the documented practice account.</p>
      <div className="card">
        <form
          id="sign-in-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (email.trim() === "" || password === "") {
              setError("Email and password are required.");
              return;
            }
            if (!credentialsAccepted(email, password)) {
              setError("Those credentials were not accepted.");
              return;
            }
            setError("");
            setSignedIn(true);
            navigate("/dashboard");
          }}
        >
          <input type="hidden" name="form_token" id="form-token" value="practice-token" readOnly />
          <div className="field">
            <label htmlFor="email">Email</label>
            <input
              id="email"
              name="email"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>
          {error !== "" && (
            <p id="sign-in-error" className="error" role="alert">
              {error}
            </p>
          )}
          <button id="sign-in" type="submit">
            Sign in
          </button>
        </form>
        <a id="partner-portal" className="link" href={PARTNER_URL}>
          Continue to the partner portal
        </a>
        <button
          id="show-recovery"
          type="button"
          className="link"
          aria-expanded={recoveryOpen}
          onClick={() => setRecoveryOpen((open) => !open)}
        >
          Show recovery options
        </button>
        {/* Kept in the document and concealed, so a revealed control can be shown to
            become eligible only once it is visible (FORM-02). */}
        <fieldset id="recovery-fieldset" hidden={!recoveryOpen}>
          <legend>Account recovery</legend>
          <input
            type="hidden"
            name="recovery_token"
            id="recovery-token"
            value="practice-recovery-token"
            readOnly
          />
          <div className="field">
            <label htmlFor="recovery-email">Recovery email</label>
            <input
              id="recovery-email"
              name="recovery_email"
              type="email"
              value={recoveryEmail}
              onChange={(event) => setRecoveryEmail(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="recovery-reference">Recovery reference</label>
            <input id="recovery-reference" name="recovery_reference" type="text" readOnly value="REF-99041" />
          </div>
          <div className="field">
            <label htmlFor="recovery-pin">Recovery PIN</label>
            <input
              id="recovery-pin"
              name="recovery_pin"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={recoveryPin}
              onChange={(event) => setRecoveryPin(event.target.value)}
            />
          </div>
          <button id="send-recovery" type="button" className="secondary">
            Send recovery link
          </button>
        </fieldset>
      </div>
    </Shell>
  );
}

function DashboardPage(): ReactNode {
  const { signedIn, variations } = useFixtureState();
  const [activityReady, setActivityReady] = useState(false);

  useEffect(() => {
    setActivityReady(false);
    const timer = window.setTimeout(() => setActivityReady(true), Math.max(variations.delayMs, 0));
    return () => window.clearTimeout(timer);
  }, [variations.delayMs]);

  if (!signedIn) return <RequireSignIn />;

  return (
    <Chrome title="Dashboard">
      <p id="welcome">
        Signed in as <strong>{ACCOUNT_EMAIL}</strong>
      </p>
      <p>
        <span id="role-badge" className="badge">
          Administrator
        </span>
      </p>
      {variations.splitAccountEcho && (
        <p id="account-echo">
          The password for <strong>{ACCOUNT_EMAIL}</strong> is{" "}
          <span>{ACCOUNT_PASSWORD.slice(0, 4)}</span>
          {ACCOUNT_PASSWORD.slice(4)}
        </p>
      )}
      <div className="card">
        <h2>Overview</h2>
        <p>Open Customers to practise search, editing and assertions.</p>
      </div>
      {/* Keying by readiness remounts the control: the pre-load node is detached and
          an equivalent, usable node takes its place without replacing the document. */}
      <div className="card" key={activityReady ? "activity-loaded" : "activity-pending"}>
        <button id="refresh-activity" type="button" className="secondary">
          Refresh activity
        </button>
        {activityReady ? (
          <>
            <h2 id="recent-activity">Recent activity</h2>
            <section className="outer-scroll" aria-label="Activity feed">
              <p>Ada Fairweather upgraded to Premium.</p>
              <p>Bruno Castellan started a trial.</p>
              <p>Cleo Nakamura requested an invoice.</p>
              <p>Dmitri Vasquez was suspended.</p>
              <p>Esme Lindqvist renewed annually.</p>
              <p>Farrukh Oyelaran signed up.</p>
              <p>Greta Mbeki started an import.</p>
              <p>Hallvard Jessen added custom fields.</p>
              <div className="inner-scroll" aria-label="Feed details">
                {Array.from({ length: 8 }, (_, index) => (
                  <p key={index}>
                    <a href={`#detail-${index + 1}`}>{`Detail ${index + 1} of 8`}</a>
                  </p>
                ))}
              </div>
              <p>End of feed.</p>
            </section>
          </>
        ) : (
          <p id="activity-pending" className="muted">
            Loading recent activity
          </p>
        )}
      </div>
    </Chrome>
  );
}

function CustomersPage(): ReactNode {
  const { signedIn, customers } = useFixtureState();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("All statuses");
  const [page, setPage] = useState(1);

  const matches = useMemo(
    () => filterCustomers(customers, query, status),
    [customers, query, status],
  );
  const pages = pageCount(matches.length);
  const current = Math.min(Math.max(page, 1), pages);
  const visible = matches.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  if (!signedIn) return <RequireSignIn />;

  return (
    <Chrome title="Customers">
      <div className="card">
        <div className="field">
          <label htmlFor="customer-search">Search customers</label>
          <input
            id="customer-search"
            name="search"
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(1);
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="status-filter">Status filter</label>
          <select
            id="status-filter"
            name="status"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
              setPage(1);
            }}
          >
            <option value="All statuses">All statuses</option>
            <option value="Active">Active</option>
            <option value="Suspended">Suspended</option>
            <option value="Trial">Trial</option>
          </select>
        </div>
        <p id="result-count" className="muted">{`${matches.length} matching customers`}</p>
      </div>
      <div className="card">
        <table>
          <caption className="muted">Seeded practice customers</caption>
          <thead>
            <tr>
              <th scope="col">Customer ID</th>
              <th scope="col">Name</th>
              <th scope="col">Email</th>
              <th scope="col">Status</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((item) => (
              <tr key={item.id}>
                <td>{item.id}</td>
                <td>{item.name}</td>
                <td>{item.email}</td>
                <td>{item.status}</td>
                <td>
                  <button
                    type="button"
                    className="link"
                    onClick={() => navigate(`/customers/${item.id}`)}
                  >
                    {`View ${item.name}`}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {visible.length === 0 && <p id="no-results">No customers match this search.</p>}
        <div className="pagination">
          <button
            id="previous-page"
            type="button"
            className="secondary"
            disabled={current === 1}
            onClick={() => setPage(Math.max(current - 1, 1))}
          >
            Previous
          </button>
          <p id="page-indicator">{`Page ${current} of ${pages}`}</p>
          <button
            id="next-page"
            type="button"
            className="secondary"
            disabled={current === pages}
            onClick={() => setPage(Math.min(current + 1, pages))}
          >
            Next
          </button>
        </div>
      </div>
    </Chrome>
  );
}

function CustomerDetailPage(): ReactNode {
  const { signedIn, customers, variations } = useFixtureState();
  const navigate = useNavigate();
  const { id = "" } = useParams();
  const record = customers.find((item) => item.id === id);

  const [draft, setDraft] = useState<Customer | undefined>(record);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirming, setConfirming] = useState(false);
  const loadedId = useRef(record?.id);

  useEffect(() => {
    if (record !== undefined && loadedId.current !== record.id) {
      loadedId.current = record.id;
      setDraft(record);
      setError("");
      setNotice("");
    }
  }, [record]);

  if (!signedIn) return <RequireSignIn />;
  if (record === undefined || draft === undefined) {
    return (
      <Chrome title="Customer not found">
        <p id="missing-customer">No customer has that identifier.</p>
      </Chrome>
    );
  }

  const stored = findCustomer(record.id);
  const dirty = stored !== undefined && JSON.stringify(stored) !== JSON.stringify(draft);
  const saveLabel = variations.renameSaveButton ? "Save customer" : "Save changes";
  const update = (changes: Partial<Customer>): void => setDraft({ ...draft, ...changes });

  return (
    <Chrome title={record.name}>
      <div className="card">
        <form id="customer-form" onSubmit={(event) => event.preventDefault()}>
          <input type="hidden" name="record_token" id="record-token" value={record.id} readOnly />
          <div className="field">
            <label htmlFor="full-name">Full name</label>
            <input
              id="full-name"
              name="full_name"
              type="text"
              value={draft.name}
              onChange={(event) => update({ name: event.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="email-address">Email address</label>
            <input
              id="email-address"
              name="email_address"
              type="email"
              value={draft.email}
              onChange={(event) => update({ email: event.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="plan">Plan</label>
            <select
              id="plan"
              name="plan"
              value={draft.plan}
              onChange={(event) => update({ plan: event.target.value })}
            >
              {planOptionsFor(variations.planOptions).map((option, index) => (
                <option key={`${option}-${index}`} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </div>
          <fieldset>
            <legend>Billing cycle</legend>
            <label htmlFor="cycle-monthly">Monthly</label>
            <input
              id="cycle-monthly"
              type="radio"
              name="billing_cycle"
              value="Monthly"
              checked={draft.billingCycle === "Monthly"}
              onChange={() => update({ billingCycle: "Monthly" })}
            />
            <label htmlFor="cycle-annual">Annual</label>
            <input
              id="cycle-annual"
              type="radio"
              name="billing_cycle"
              value="Annual"
              checked={draft.billingCycle === "Annual"}
              onChange={() => update({ billingCycle: "Annual" })}
            />
          </fieldset>
          <div className="field">
            <label htmlFor="product-updates">Send product updates</label>
            <input
              id="product-updates"
              type="checkbox"
              name="product_updates"
              value="yes"
              checked={draft.productUpdates}
              onChange={(event) => update({ productUpdates: event.target.checked })}
            />
          </div>
          {draft.productUpdates && (
            <fieldset id="account-settings">
              <legend>Account settings</legend>
              <div className="field">
                <label htmlFor="notification-frequency">Notification frequency</label>
                <select
                  id="notification-frequency"
                  name="notification_frequency"
                  value={draft.notificationFrequency}
                  onChange={(event) => update({ notificationFrequency: event.target.value })}
                >
                  <option value="Daily">Daily</option>
                  <option value="Weekly">Weekly</option>
                  <option value="Monthly digest">Monthly digest</option>
                </select>
              </div>
            </fieldset>
          )}
          <fieldset id="billing-contact">
            <legend>Billing contact</legend>
            <div className="field">
              <label htmlFor="billing-notes">Notes</label>
              <textarea
                id="billing-notes"
                name="billing_notes"
                rows={3}
                value={draft.billingNotes}
                onChange={(event) => update({ billingNotes: event.target.value })}
              />
            </div>
          </fieldset>
          <fieldset id="technical-contact">
            <legend>Technical contact</legend>
            <div className="field">
              <label htmlFor="technical-notes">Notes</label>
              <textarea
                id="technical-notes"
                name="technical_notes"
                rows={3}
                value={draft.technicalNotes}
                onChange={(event) => update({ technicalNotes: event.target.value })}
              />
            </div>
          </fieldset>
          <div className="field">
            <label htmlFor="customer-id">Customer ID</label>
            <input id="customer-id" name="customer_id" type="text" readOnly value={record.id} />
          </div>
          <div className="field">
            <label htmlFor="created">Created</label>
            <input id="created" name="created" type="text" disabled value={record.created} />
          </div>
          {error !== "" && (
            <p id="form-error" className="error" role="alert">
              {error}
            </p>
          )}
          {notice !== "" && (
            <p id="form-notice" role="status">
              {notice}
            </p>
          )}
          <button
            id="save-customer"
            type="button"
            onClick={() => {
              if (draft.name.trim() === "") {
                setError("Full name is required.");
                setNotice("");
                return;
              }
              if (!draft.email.includes("@") || draft.email.trim().endsWith("@")) {
                setError("Enter a valid email address.");
                setNotice("");
                return;
              }
              if (variations.forceSaveFailure) {
                setError("Saving failed. Try again.");
                setNotice("");
                return;
              }
              storeCustomer({ ...draft, name: draft.name.trim(), email: draft.email.trim() });
              setError("");
              setNotice("Customer saved.");
            }}
          >
            {saveLabel}
          </button>
          <button
            id="cancel-edit"
            type="button"
            className="secondary"
            onClick={() => (dirty ? setConfirming(true) : navigate("/customers"))}
          >
            Cancel
          </button>
        </form>
      </div>
      {confirming && (
        <div className="dialog">
          <div className="dialog-panel" role="dialog" aria-modal="true" aria-label="Discard changes">
            <h2>Discard changes?</h2>
            <p>Your edits to this customer have not been saved.</p>
            <button
              id="discard-changes"
              type="button"
              onClick={() => {
                setConfirming(false);
                navigate("/customers");
              }}
            >
              Discard
            </button>
            <button
              id="keep-editing"
              type="button"
              className="secondary"
              onClick={() => setConfirming(false)}
            >
              Keep editing
            </button>
          </div>
        </div>
      )}
    </Chrome>
  );
}

function ProfilePage(): ReactNode {
  const { signedIn, variations } = useFixtureState();
  if (!signedIn) return <RequireSignIn />;

  return (
    <Chrome title="Profile">
      <div className="card">
        <h2>Account</h2>
        {variations.splitAccountEcho ? (
          <p id="profile-account">
            Signed in as <strong>{ACCOUNT_EMAIL}</strong>
          </p>
        ) : (
          <p id="profile-account">{`Signed in as ${ACCOUNT_EMAIL}`}</p>
        )}
        <p id="profile-role" className="muted">
          Administrator
        </p>
      </div>
    </Chrome>
  );
}

/**
 * Customer registration, in the two halves the story's reusable block fills:
 * contact details first, then the billing address.
 */
function RegisterPage(): ReactNode {
  const { signedIn } = useFixtureState();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [plan, setPlan] = useState<string>(PLANS[0]);
  const [billingCycle, setBillingCycle] = useState<string>(BILLING_CYCLES[0]);
  const [street, setStreet] = useState("");
  const [city, setCity] = useState("");
  const [error, setError] = useState("");
  const [registered, setRegistered] = useState<string | null>(null);

  if (!signedIn) return <RequireSignIn />;

  return (
    <Chrome title="Register a customer">
      <div className="card">
        <form id="registration-form" onSubmit={(event) => event.preventDefault()}>
          <fieldset id="contact-details">
            <legend>Contact details</legend>
            <div className="field">
              <label htmlFor="register-name">Customer name</label>
              <input
                id="register-name"
                name="register_name"
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="register-email">Contact email</label>
              <input
                id="register-email"
                name="register_email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="register-plan">Starting plan</label>
              <select
                id="register-plan"
                name="register_plan"
                value={plan}
                onChange={(event) => setPlan(event.target.value)}
              >
                {PLANS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
          </fieldset>
          <fieldset id="billing-address">
            <legend>Billing address</legend>
            <div className="field">
              <label htmlFor="register-street">Street</label>
              <input
                id="register-street"
                name="register_street"
                type="text"
                value={street}
                onChange={(event) => setStreet(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="register-city">City</label>
              <input
                id="register-city"
                name="register_city"
                type="text"
                value={city}
                onChange={(event) => setCity(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="register-cycle">Billing cycle</label>
              <select
                id="register-cycle"
                name="register_cycle"
                value={billingCycle}
                onChange={(event) => setBillingCycle(event.target.value)}
              >
                {BILLING_CYCLES.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
          </fieldset>
          {error !== "" && (
            <p id="registration-error" className="error" role="alert">
              {error}
            </p>
          )}
          {registered !== null && (
            <p id="registration-complete" role="status">
              {`Registered ${registered}.`}
            </p>
          )}
          <button
            id="submit-registration"
            type="button"
            onClick={() => {
              if (name.trim() === "" || !email.includes("@")) {
                setError("A customer name and a valid contact email are required.");
                setRegistered(null);
                return;
              }
              const created = registerCustomer({
                name: name.trim(),
                email: email.trim(),
                plan,
                billingCycle,
                billingNotes: [street.trim(), city.trim()].filter((part) => part !== "").join(", "),
              });
              setError("");
              setRegistered(created.id);
            }}
          >
            Submit registration
          </button>
        </form>
      </div>
    </Chrome>
  );
}

function FixturesPage(): ReactNode {
  const { variations, revision } = useFixtureState();
  return (
    <Shell>
      <h1 id="page-title">Practice fixtures</h1>
      <p className="muted">
        These controls belong to the practice application. Atomy is not required to change or reset
        them.
      </p>
      <p id="fixture-version" className="muted">{`Revision ${revision}`}</p>
      <div className="card">
        <div className="field">
          <label htmlFor="delay-ms">Delayed content (ms)</label>
          <input
            id="delay-ms"
            name="delay_ms"
            type="number"
            value={variations.delayMs}
            onChange={(event) => setVariations({ delayMs: Number(event.target.value) || 0 })}
          />
        </div>
        <div className="field">
          <label htmlFor="extra-spacing">Extra spacing above the heading (px)</label>
          <input
            id="extra-spacing"
            name="extra_spacing"
            type="number"
            value={variations.extraSpacingPx}
            onChange={(event) => setVariations({ extraSpacingPx: Number(event.target.value) || 0 })}
          />
        </div>
        <div className="field">
          <label htmlFor="rename-save">Rename the save button</label>
          <input
            id="rename-save"
            type="checkbox"
            checked={variations.renameSaveButton}
            onChange={(event) => setVariations({ renameSaveButton: event.target.checked })}
          />
        </div>
        <div className="field">
          <label htmlFor="hide-account-menu">Remove the account menu</label>
          <input
            id="hide-account-menu"
            type="checkbox"
            checked={variations.hideAccountMenu}
            onChange={(event) => setVariations({ hideAccountMenu: event.target.checked })}
          />
        </div>
        <div className="field">
          <label htmlFor="force-save-failure">Make saving fail</label>
          <input
            id="force-save-failure"
            type="checkbox"
            checked={variations.forceSaveFailure}
            onChange={(event) => setVariations({ forceSaveFailure: event.target.checked })}
          />
        </div>
        <div className="field">
          <label htmlFor="plan-options">Plan options</label>
          <select
            id="plan-options"
            value={variations.planOptions}
            onChange={(event) =>
              setVariations({ planOptions: event.target.value as Variations["planOptions"] })
            }
          >
            <option value="default">As recorded</option>
            <option value="reordered">Reordered</option>
            <option value="missing">One missing</option>
            <option value="extra">One extra</option>
            <option value="duplicate">One duplicated</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="split-account-echo">Echo the account across elements</label>
          <input
            id="split-account-echo"
            type="checkbox"
            checked={variations.splitAccountEcho}
            onChange={(event) => setVariations({ splitAccountEcho: event.target.checked })}
          />
        </div>
        <div className="field">
          <label htmlFor="redirect-signed-in">Send signed-in visitors off the sign-in page</label>
          <input
            id="redirect-signed-in"
            type="checkbox"
            checked={variations.redirectSignedIn}
            onChange={(event) => setVariations({ redirectSignedIn: event.target.checked })}
          />
        </div>
        <div className="field">
          <label htmlFor="cover-heading">Cover the dashboard heading</label>
          <input
            id="cover-heading"
            type="checkbox"
            checked={variations.coverHeading}
            onChange={(event) => setVariations({ coverHeading: event.target.checked })}
          />
        </div>
        <button id="reset-fixtures" type="button" onClick={() => resetPractice()}>
          Reset practice data
        </button>
      </div>
    </Shell>
  );
}

export function App(): ReactNode {
  return (
    <Routes>
      <Route path="/" element={<LoginPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/dashboard" element={<DashboardPage />} />
      <Route path="/customers" element={<CustomersPage />} />
      <Route path="/customers/:id" element={<CustomerDetailPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/profile" element={<ProfilePage />} />
      <Route path="/fixtures" element={<FixturesPage />} />
      <Route
        path="*"
        element={
          <Shell>
            <h1 id="page-title">Page not found</h1>
          </Shell>
        }
      />
    </Routes>
  );
}
