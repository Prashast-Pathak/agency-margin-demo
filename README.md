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

The dashboard supports two explicit workspace modes:

- A fresh database is a **Live workspace**. It starts empty, shows `No data yet`, and does not calculate KPIs until approved data exists.
- `npm run seed` loads the synthetic demonstration dataset and marks the workspace as **Demo data**. This is the only mode allowed to show seeded numbers.

The first-run screen exposes an eight-step setup path. Progress is persisted in the workspace database and only inferred when there is authoritative evidence (for example, a committed import or configured rate). CSV intake now records encrypted raw evidence, creates staging rows and a grouped review item, and only links approved rows to canonical reporting; duplicate files are ignored and approved imports can be undone without deleting evidence. Local CSV inbox folders can be configured with `INBOX_DIRS`; the watcher uses filesystem events plus a periodic rescan, and durable intake jobs survive process restarts before entering the same review queue. Deliverables are modeled separately from clients, with scope, due dates, status, linked effort, and at-risk calculations. Production access now has local scrypt accounts, HttpOnly sessions, CSRF protection, role checks, loopback binding by default, and sealed SQLite/raw-store backups. Provider credentials and OS-keychain integration still need client-specific deployment work.
