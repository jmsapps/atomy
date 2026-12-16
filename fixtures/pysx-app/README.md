# PYSX practice application

Server-rendered customer administration used as the §9.1 PYSX target. It runs on its
own and has no dependency on Atomy.

## Setup

Requires Python 3.14 or newer (PYSX templates use PEP 750 t-strings) and `uv`.

```sh
cd fixtures/pysx-app
uv sync --group dev
```

`uv` provisions the pinned interpreter listed in `.python-version` (CPython 3.14.10 on
this host) and installs `pysx-framework==0.7.3`.

## Start, stop and reset

```sh
uv run --project . pysx --app app:app --port 8751
```

- URL: <http://127.0.0.1:8751> (loopback only)
- Stop: Ctrl+C — the host owns no other process.
- Reset: open <http://127.0.0.1:8751/fixtures> and press **Reset practice data**. This
  restores the seeded customers, signs out and clears every variation. No builder and no
  command line are involved.

Practice data lives in server memory, so restarting the process also resets it.

## Test data

| Field | Value |
|---|---|
| Email | `qa@example.test` |
| Password | `practice-password` |

Fourteen synthetic customers (`CUS-0001` … `CUS-0014`) across Active, Suspended and
Trial statuses, five per page. All names, addresses and notes are invented.

## Routes

| Path | Contents |
|---|---|
| `/login` | Sign-in form, hidden `form_token` input, revealable recovery fieldset |
| `/dashboard` | Account menu, delayed activity panel, nested scrolling, fixed banner |
| `/customers` | Search, status filter, table, pagination |
| `/customers/:id` | Edit form, validation, conditional settings, cancel confirmation |
| `/fixtures` | Practice variations and reset |

## Document lifecycle

Sign-in and sign-out navigate to an absolute HTTP destination. PYSX treats that as an
`external` navigation and its browser client calls `location.assign`, so the original
document is **replaced** and the next page is rendered fresh on the server. That is the
behaviour §9.1 requires of this target, and `tests/e2e/pysx-practice.spec.ts` proves it
by showing a marker written on the login document is absent afterwards.

Ordinary in-page interaction (search, filtering, editing) runs over PYSX's live channel
and does not replace the document.

## Tests

```sh
uv run --project . python -m pytest -q          # pure data matrices
npx playwright test pysx-practice                # browser journey (from the repo root)
```
