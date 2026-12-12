# MarginBrief — Agency Delivery & Retainer Margin Intelligence

MarginBrief is a single-tenant agency command center for monitoring retainers, delivery cost, scope creep, team capacity, and month-close margin.

## Run locally

The backend serves the built dashboard and API on port `8787`:

```bash
cd backend
npm install
npm run seed   # optional demo data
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

The demo dashboard is functional with seeded data. Provider credentials, production authentication, encrypted token storage, and deployment configuration still need to be supplied before production use.
