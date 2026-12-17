"""Server-owned practice data and layout variations for the PYSX practice app.

All data here is synthetic. Nothing in this module depends on Atomy: the variation
controls and the reset action are reachable from the application's own /fixtures
page, so a practice run can be reproduced and undone without the builder.
"""

from dataclasses import dataclass, field, replace

ACCOUNT_EMAIL = "qa@example.test"
ACCOUNT_PASSWORD = "practice-password"

PLANS = ("Starter", "Standard", "Premium")
BILLING_CYCLES = ("Monthly", "Annual")
STATUS_FILTERS = ("All statuses", "Active", "Suspended", "Trial")
NOTIFICATION_FREQUENCIES = ("Daily", "Weekly", "Monthly digest")

PAGE_SIZE = 5


@dataclass(frozen=True, slots=True)
class Customer:
    id: str
    name: str
    email: str
    status: str
    plan: str
    billing_cycle: str
    product_updates: bool
    notification_frequency: str
    created: str
    billing_notes: str
    technical_notes: str


SEED_CUSTOMERS: tuple[Customer, ...] = (
    Customer("CUS-0001", "Ada Fairweather", "ada.fairweather@example.test", "Active", "Premium", "Annual", True, "Weekly", "2024-01-08", "Invoices to finance.", "Uses the reporting API."),
    Customer("CUS-0002", "Bruno Castellan", "bruno.castellan@example.test", "Trial", "Starter", "Monthly", False, "Daily", "2024-02-19", "Trial extended once.", "Single workstation."),
    Customer("CUS-0003", "Cleo Nakamura", "cleo.nakamura@example.test", "Active", "Standard", "Monthly", True, "Daily", "2024-03-02", "Purchase order required.", "SSO pending."),
    Customer("CUS-0004", "Dmitri Vasquez", "dmitri.vasquez@example.test", "Suspended", "Standard", "Annual", False, "Monthly digest", "2024-03-27", "Payment failed twice.", "Awaiting contact."),
    Customer("CUS-0005", "Esme Lindqvist", "esme.lindqvist@example.test", "Active", "Premium", "Annual", True, "Weekly", "2024-04-11", "Consolidated billing.", "Three regions."),
    Customer("CUS-0006", "Farrukh Oyelaran", "farrukh.oyelaran@example.test", "Active", "Starter", "Monthly", False, "Daily", "2024-05-05", "Self-serve signup.", "No integrations."),
    Customer("CUS-0007", "Greta Mbeki", "greta.mbeki@example.test", "Trial", "Standard", "Monthly", True, "Weekly", "2024-05-23", "Trial ends soon.", "Evaluating imports."),
    Customer("CUS-0008", "Hallvard Jessen", "hallvard.jessen@example.test", "Active", "Standard", "Annual", False, "Monthly digest", "2024-06-14", "Annual renewal.", "Custom fields."),
    Customer("CUS-0009", "Ingrid Solano", "ingrid.solano@example.test", "Suspended", "Starter", "Monthly", False, "Daily", "2024-07-01", "Account on hold.", "Export requested."),
    Customer("CUS-0010", "Joaquin Pettersen", "joaquin.pettersen@example.test", "Active", "Premium", "Annual", True, "Weekly", "2024-07-30", "Multi-year contract.", "Dedicated environment."),
    Customer("CUS-0011", "Kiri Abernathy", "kiri.abernathy@example.test", "Active", "Standard", "Monthly", True, "Daily", "2024-08-18", "Monthly invoice.", "Two admins."),
    Customer("CUS-0012", "Lucien Mbatha", "lucien.mbatha@example.test", "Trial", "Starter", "Monthly", False, "Weekly", "2024-09-09", "Referred by partner.", "Trial sandbox."),
    Customer("CUS-0013", "Marisol Ferreira", "marisol.ferreira@example.test", "Active", "Premium", "Annual", True, "Monthly digest", "2024-10-02", "Finance contact changed.", "Audit logging on."),
    Customer("CUS-0014", "Nikolai Brandt", "nikolai.brandt@example.test", "Suspended", "Standard", "Annual", False, "Daily", "2024-11-21", "Disputed invoice.", "Integration disabled."),
)


@dataclass(slots=True)
class Variations:
    """Fixture-local practice variations. None of these touch recorder code."""

    delay_ms: int = 600
    rename_save_button: bool = False
    hide_account_menu: bool = False
    force_save_failure: bool = False
    extra_spacing_px: int = 0
    cover_heading: bool = False


@dataclass(slots=True)
class FixtureState:
    signed_in: bool = False
    customers: list[Customer] = field(default_factory=lambda: list(SEED_CUSTOMERS))
    variations: Variations = field(default_factory=Variations)


STATE = FixtureState()


def reset() -> None:
    """Restore seeded customers, sign out and clear every variation."""
    STATE.signed_in = False
    STATE.customers = list(SEED_CUSTOMERS)
    STATE.variations = Variations()


def find(customer_id: str) -> Customer | None:
    return next((item for item in STATE.customers if item.id == customer_id), None)


def store(updated: Customer) -> None:
    STATE.customers = [updated if item.id == updated.id else item for item in STATE.customers]


def with_changes(customer: Customer, **changes: object) -> Customer:
    return replace(customer, **changes)  # type: ignore[arg-type]


def credentials_accepted(email: str, password: str) -> bool:
    username = email.strip().lower()
    return (username, password) in (
        (ACCOUNT_EMAIL, ACCOUNT_PASSWORD),
        ("reviewer@example.test", "reviewer-practice-password"),
    )


def filtered(query: str, status: str) -> list[Customer]:
    needle = query.strip().lower()
    return [
        item
        for item in STATE.customers
        if (needle == "" or needle in item.name.lower() or needle in item.email.lower())
        and (status == "All statuses" or item.status == status)
    ]


def page_count(total: int) -> int:
    return max(1, -(-total // PAGE_SIZE))
