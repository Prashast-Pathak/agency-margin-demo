# MarginBrief — Agency Delivery & Retainer Margin Intelligence

MarginBrief is a single-tenant agency command center for monitoring retainers, delivery cost, scope creep, team capacity, and month-close margin.

## Run locally

The backend serves the built dashboard and API on port `8787`:

```bash
cd backend
npm install
npm run seed   # optional demo data; explicitly marks the workspace as Demo
npm start
```

Open [http://localhost:8787/#overview](http://localhost:8787/#overview).

The frontend source lives in `frontend/` and builds the root dashboard page:

```bash
cd frontend
npm install
npm run build
```

## Project layout

- `frontend/` — React dashboard and workspace pages
- `backend/` — Node.js + SQLite API, sync engine, connectors, scheduler, and tests
- `index.html` — generated single-file dashboard served by the backend

See [`backend/README.md`](backend/README.md) for API routes, connector setup, schedules, and environment variables.

## Current status

New CSV evidence hashes and preview fingerprints cover the exact received UTF-8 text, including line endings. Formatting changes require a new preview. Existing evidence and historical fingerprints remain untouched; a historical CRLF file may therefore be recorded again under its exact-text hash after upgrading.

CSV imports preserve quoted multiline records, commas, and escaped quotes through staging and parsing. Watched-file row limits count logical records rather than lines inside a quoted field. Undo restores integer-cent time-entry costs and does not overwrite rows now owned by another import.

On the Deliverables page, open actions expose Owner and Due date fields. Save assignment persists both; clearing the date removes the deadline. Invalid calendar dates are rejected by the API.

Setup saves only changed fields. Save and exit waits for a successful save, and unrelated setup updates leave existing billing terms and loaded rates alone. Salary and cost inputs in onboarding are restricted to owner/finance; delivery leads and viewers receive no team cost inputs through that endpoint or onboarding change-log details.

In Review Inbox, **Reject file** closes a pending review and preserves the original evidence. Rejected rows cannot enter reporting; submit a corrected file for a new review. Approved imports must use Undo instead. Rejection records the signed-in reviewer in the audit trail.

The dashboard supports two explicit workspace modes:

- A fresh database is a **Live workspace**. It starts empty, shows `No data yet`, and does not calculate KPIs until approved data exists.
- `npm run seed` loads the synthetic demonstration dataset and marks the workspace as **Demo data**. This is the only mode allowed to show seeded numbers.

The first-run screen exposes an eight-step setup path. Progress is persisted in the workspace database and only inferred when there is authoritative evidence (for example, a committed import or configured rate). The wizard can capture explicit client billing terms, team cost inputs, current deliverables, source systems, export cadence, local-only preference, and the person who approves uncertain rows. Explicit setup records become usable workspace records, but they do not create time, revenue, or KPI evidence. CSV intake records encrypted raw evidence, creates staging rows and grouped review items, promotes only approved rows to canonical reporting, detects named-feed structural drift, and supports safe rollback. Local inbox folders use filesystem events plus a periodic rescan; durable jobs recover after restart and use bounded retry backoff. Deliverables are modeled separately from clients, with linked effort, at-risk calculations, an overview risk section, a dedicated review inbox, and auditable actions. Production access has local scrypt accounts, HttpOnly sessions, CSRF protection, role checks, loopback binding by default, sealed SQLite/raw-store backups, and a support-bundle export containing counts only.

Client workflow: install MarginBrief on the client computer, create the local owner account, complete setup, choose local inbox folders or optional provider adapters, preview the first time/revenue/task export, resolve grouped review items, and approve the exact file. Only approved canonical rows affect KPIs. The VPS can host documentation or a non-sensitive control plane; the database, sealed raw evidence, and credentials stay on the client machine.
