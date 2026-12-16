"""Pure matrices for the PYSX practice data, below the browser layer."""

import pytest

import fixture_state as fx


@pytest.fixture(autouse=True)
def restored() -> None:
    fx.reset()
    yield
    fx.reset()


def test_seed_is_restored_by_reset() -> None:
    fx.store(fx.with_changes(fx.SEED_CUSTOMERS[0], name="Changed"))
    fx.STATE.variations.delay_ms = 4000
    fx.STATE.signed_in = True

    fx.reset()

    assert fx.STATE.customers == list(fx.SEED_CUSTOMERS)
    assert fx.STATE.variations == fx.Variations()
    assert fx.STATE.signed_in is False


@pytest.mark.parametrize(
    ("email", "password", "accepted"),
    [
        (fx.ACCOUNT_EMAIL, fx.ACCOUNT_PASSWORD, True),
        (fx.ACCOUNT_EMAIL.upper(), fx.ACCOUNT_PASSWORD, True),
        (f"  {fx.ACCOUNT_EMAIL}  ", fx.ACCOUNT_PASSWORD, True),
        (fx.ACCOUNT_EMAIL, "wrong", False),
        ("someone@example.test", fx.ACCOUNT_PASSWORD, False),
        ("", "", False),
    ],
)
def test_credential_matrix(email: str, password: str, accepted: bool) -> None:
    assert fx.credentials_accepted(email, password) is accepted


@pytest.mark.parametrize(
    ("query", "status", "expected"),
    [
        ("", "All statuses", 14),
        ("", "Active", 8),
        ("", "Suspended", 3),
        ("", "Trial", 3),
        ("mbeki", "All statuses", 1),
        ("MBEKI", "All statuses", 1),
        ("example.test", "Trial", 3),
        ("no-such-customer", "All statuses", 0),
    ],
)
def test_filter_matrix(query: str, status: str, expected: int) -> None:
    assert len(fx.filtered(query, status)) == expected


@pytest.mark.parametrize(
    ("total", "pages"),
    [(0, 1), (1, 1), (5, 1), (6, 2), (10, 2), (11, 3), (14, 3)],
)
def test_page_count_matrix(total: int, pages: int) -> None:
    assert fx.page_count(total) == pages


def test_store_replaces_only_the_named_record() -> None:
    target = fx.SEED_CUSTOMERS[3]
    fx.store(fx.with_changes(target, name="Renamed", status="Active"))

    updated = fx.find(target.id)
    assert updated is not None
    assert updated.name == "Renamed"
    assert updated.status == "Active"
    assert updated.email == target.email
    assert len(fx.STATE.customers) == len(fx.SEED_CUSTOMERS)
    assert fx.find(fx.SEED_CUSTOMERS[4].id) == fx.SEED_CUSTOMERS[4]


def test_seed_covers_every_pagination_and_status_case() -> None:
    assert len(fx.SEED_CUSTOMERS) > 2 * fx.PAGE_SIZE
    assert {item.status for item in fx.SEED_CUSTOMERS} == {"Active", "Suspended", "Trial"}
    assert len({item.id for item in fx.SEED_CUSTOMERS}) == len(fx.SEED_CUSTOMERS)
