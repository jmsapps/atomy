/**
 * Practice data and layout variations for the Vite React target.
 *
 * Nothing here depends on Atomy.
 */

export const ACCOUNT_EMAIL = "qa@example.test";
export const ACCOUNT_PASSWORD = "practice-password";

export const PLANS = ["Starter", "Standard", "Premium"] as const;
export const BILLING_CYCLES = ["Monthly", "Annual"] as const;
export const STATUS_FILTERS = ["All statuses", "Active", "Suspended", "Trial"] as const;
export const NOTIFICATION_FREQUENCIES = ["Daily", "Weekly", "Monthly digest"] as const;

export const PAGE_SIZE = 5;

export interface Customer {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly status: string;
  readonly plan: string;
  readonly billingCycle: string;
  readonly productUpdates: boolean;
  readonly notificationFrequency: string;
  readonly created: string;
  readonly billingNotes: string;
  readonly technicalNotes: string;
}

function seed(
  id: string,
  name: string,
  email: string,
  status: string,
  plan: string,
  billingCycle: string,
  productUpdates: boolean,
  notificationFrequency: string,
  created: string,
  billingNotes: string,
  technicalNotes: string,
): Customer {
  return {
    id,
    name,
    email,
    status,
    plan,
    billingCycle,
    productUpdates,
    notificationFrequency,
    created,
    billingNotes,
    technicalNotes,
  };
}

export const SEED_CUSTOMERS: readonly Customer[] = [
  seed("CUS-0001", "Ada Fairweather", "ada.fairweather@example.test", "Active", "Premium", "Annual", true, "Weekly", "2024-01-08", "Invoices to finance.", "Uses the reporting API."),
  seed("CUS-0002", "Bruno Castellan", "bruno.castellan@example.test", "Trial", "Starter", "Monthly", false, "Daily", "2024-02-19", "Trial extended once.", "Single workstation."),
  seed("CUS-0003", "Cleo Nakamura", "cleo.nakamura@example.test", "Active", "Standard", "Monthly", true, "Daily", "2024-03-02", "Purchase order required.", "SSO pending."),
  seed("CUS-0004", "Dmitri Vasquez", "dmitri.vasquez@example.test", "Suspended", "Standard", "Annual", false, "Monthly digest", "2024-03-27", "Payment failed twice.", "Awaiting contact."),
  seed("CUS-0005", "Esme Lindqvist", "esme.lindqvist@example.test", "Active", "Premium", "Annual", true, "Weekly", "2024-04-11", "Consolidated billing.", "Three regions."),
  seed("CUS-0006", "Farrukh Oyelaran", "farrukh.oyelaran@example.test", "Active", "Starter", "Monthly", false, "Daily", "2024-05-05", "Self-serve signup.", "No integrations."),
  seed("CUS-0007", "Greta Mbeki", "greta.mbeki@example.test", "Trial", "Standard", "Monthly", true, "Weekly", "2024-05-23", "Trial ends soon.", "Evaluating imports."),
  seed("CUS-0008", "Hallvard Jessen", "hallvard.jessen@example.test", "Active", "Standard", "Annual", false, "Monthly digest", "2024-06-14", "Annual renewal.", "Custom fields."),
  seed("CUS-0009", "Ingrid Solano", "ingrid.solano@example.test", "Suspended", "Starter", "Monthly", false, "Daily", "2024-07-01", "Account on hold.", "Export requested."),
  seed("CUS-0010", "Joaquin Pettersen", "joaquin.pettersen@example.test", "Active", "Premium", "Annual", true, "Weekly", "2024-07-30", "Multi-year contract.", "Dedicated environment."),
  seed("CUS-0011", "Kiri Abernathy", "kiri.abernathy@example.test", "Active", "Standard", "Monthly", true, "Daily", "2024-08-18", "Monthly invoice.", "Two admins."),
  seed("CUS-0012", "Lucien Mbatha", "lucien.mbatha@example.test", "Trial", "Starter", "Monthly", false, "Weekly", "2024-09-09", "Referred by partner.", "Trial sandbox."),
  seed("CUS-0013", "Marisol Ferreira", "marisol.ferreira@example.test", "Active", "Premium", "Annual", true, "Monthly digest", "2024-10-02", "Finance contact changed.", "Audit logging on."),
  seed("CUS-0014", "Nikolai Brandt", "nikolai.brandt@example.test", "Suspended", "Standard", "Annual", false, "Daily", "2024-11-21", "Disputed invoice.", "Integration disabled."),
];

export interface Variations {
  readonly delayMs: number;
  readonly renameSaveButton: boolean;
  readonly hideAccountMenu: boolean;
  readonly forceSaveFailure: boolean;
  readonly extraSpacingPx: number;
  readonly coverHeading: boolean;
  /** CHECK-01 practice: how the Plan dropdown's options differ from the baseline. */
  readonly planOptions: "default" | "reordered" | "missing" | "extra" | "duplicate";
  /** CRED-02 practice: show the signed-in account inside an element with children. */
  readonly splitAccountEcho: boolean;
  /** MVP-26 practice: send a signed-in visitor from the sign-in page to the dashboard. */
  readonly redirectSignedIn: boolean;
}

export const DEFAULT_VARIATIONS: Variations = {
  delayMs: 600,
  renameSaveButton: false,
  hideAccountMenu: false,
  forceSaveFailure: false,
  extraSpacingPx: 0,
  coverHeading: false,
  planOptions: "default",
  splitAccountEcho: false,
  redirectSignedIn: false,
};

/**
 * A variation a run can ask for in the address, so a case can reach a story
 * state without a browser context that already holds it.
 */
export function variationsFromSearch(search: string): Partial<Variations> {
  const params = new URLSearchParams(search);
  const planOptions = params.get("planOptions");
  const splitAccountEcho = params.get("splitAccountEcho");
  const redirectSignedIn = params.get("redirectSignedIn");
  const allowed = ["default", "reordered", "missing", "extra", "duplicate"];
  return {
    ...(planOptions !== null && allowed.includes(planOptions)
      ? { planOptions: planOptions as Variations["planOptions"] }
      : {}),
    ...(splitAccountEcho === null ? {} : { splitAccountEcho: splitAccountEcho === "yes" }),
    ...(redirectSignedIn === null ? {} : { redirectSignedIn: redirectSignedIn === "yes" }),
  };
}

export interface FixtureState {
  readonly signedIn: boolean;
  readonly customers: readonly Customer[];
  readonly variations: Variations;
  readonly revision: number;
}

const INITIAL: FixtureState = {
  signedIn: false,
  customers: SEED_CUSTOMERS,
  variations: DEFAULT_VARIATIONS,
  revision: 0,
};

const STORAGE_KEY = "atomy-practice-state";

/**
 * The fixture stores its state in localStorage so a variation set on the
 * fixtures page must still apply after navigating to the page it changes.
 */
function load(): FixtureState {
  if (typeof localStorage === "undefined") return INITIAL;
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw === null) return INITIAL;
  try {
    const parsed = JSON.parse(raw) as Partial<FixtureState>;
    return {
      signedIn: parsed.signedIn === true,
      customers: Array.isArray(parsed.customers) ? (parsed.customers as Customer[]) : SEED_CUSTOMERS,
      variations: { ...DEFAULT_VARIATIONS, ...(parsed.variations ?? {}) },
      revision: typeof parsed.revision === "number" ? parsed.revision : 0,
    };
  } catch {
    return INITIAL;
  }
}

let state: FixtureState = load();
const listeners = new Set<() => void>();

function persist(next: FixtureState): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
}

function publish(next: FixtureState): void {
  state = next;
  persist(next);
  for (const listener of listeners) listener();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getState(): FixtureState {
  return state;
}

export function resetPractice(): void {
  publish({ ...INITIAL, revision: 1 });
}

export function resetForTests(): void {
  state = INITIAL;
  if (typeof localStorage !== "undefined") localStorage.removeItem(STORAGE_KEY);
}

export function setSignedIn(signedIn: boolean): void {
  publish({ ...state, signedIn });
}

export function setVariations(changes: Partial<Variations>): void {
  publish({
    ...state,
    variations: { ...state.variations, ...changes },
    revision: state.revision + 1,
  });
}

/**
 * A customer created through the registration form. Practice data only: it lives
 * with the seeded records and goes away with Reset practice data.
 */
export function registerCustomer(details: {
  name: string;
  email: string;
  plan: string;
  billingCycle: string;
  billingNotes: string;
}): Customer {
  const next = state.customers.length + 1;
  const created: Customer = {
    id: `CUS-${String(next).padStart(4, "0")}`,
    name: details.name,
    email: details.email,
    status: "Trial",
    plan: details.plan,
    billingCycle: details.billingCycle,
    productUpdates: false,
    notificationFrequency: "Daily",
    created: "2024-12-01",
    billingNotes: details.billingNotes,
    technicalNotes: "",
  };
  publish({ ...state, customers: [...state.customers, created] });
  return created;
}

export function storeCustomer(updated: Customer): void {
  publish({
    ...state,
    customers: state.customers.map((item) => (item.id === updated.id ? updated : item)),
  });
}

export function findCustomer(id: string): Customer | undefined {
  return state.customers.find((item) => item.id === id);
}

export function credentialsAccepted(email: string, password: string): boolean {
  const username = email.trim().toLowerCase();
  return (username === ACCOUNT_EMAIL && password === ACCOUNT_PASSWORD) ||
    (username === "reviewer@example.test" && password === "reviewer-practice-password");
}

export function filterCustomers(
  customers: readonly Customer[],
  query: string,
  status: string,
): readonly Customer[] {
  const needle = query.trim().toLowerCase();
  return customers.filter(
    (item) =>
      (needle === "" ||
        item.name.toLowerCase().includes(needle) ||
        item.email.toLowerCase().includes(needle)) &&
      (status === "All statuses" || item.status === status),
  );
}

export function pageCount(total: number): number {
  return Math.max(1, Math.ceil(total / PAGE_SIZE));
}
