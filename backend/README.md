# Agency Margin & Delivery Command Center — Backend

Zero-dependency Node.js (>= 23.6, uses native TypeScript + `node:sqlite`). Single-tenant v1 on SQLite (WAL).

```bash
cp .env.example .env      # set API_TOKEN, TOKEN_ENC_KEY, provider credentials
npm run seed              # optional: demo data matching index.html
npm start                 # http://localhost:8787  (serves ../index.html + /api)
npm test
```
Open `http://localhost:8787/?token=<API_TOKEN>` once; the page stores the token and hydrates from the API.

For a client installation, use the platform script in `scripts/` and open the local setup page. The first account is created with `POST /api/auth/setup`; subsequent browser access uses the local login form and a strict session cookie. API_TOKEN remains available for owner-level automation scripts. The service binds to `127.0.0.1` by default; set `BIND_HOST` only when LAN access is deliberately configured. macOS stores the generated secrets in Keychain; Linux uses a mode-700 environment file under the application directory; Windows uses the supplied service/startup-task installer and should be paired with the client’s standard Windows secret-management policy.

## Workspace truthfulness

Every database starts in `live` mode. A live workspace reports unavailable KPIs as unavailable until approved canonical data exists; it never substitutes zeroes or seeded demo values. `npm run seed` is intentionally explicit and switches the database to `demo` mode so the UI can label the numbers as demo data. The dashboard response includes `workspace_mode`, `has_approved_data`, `setup_progress`, and per-KPI `state`, `missing_sources`, and `last_trusted_at` fields. A KPI backed by incomplete approved rows is `provisional`; a KPI with no required source is `unavailable`; an older trusted result is `stale`.

## Production baseline

Set `NODE_ENV=production`, a 32+ character `API_TOKEN`, a 32+ character `TOKEN_ENC_KEY`, and an HTTPS `PUBLIC_BASE_URL`. Production startup refuses to run with invalid security configuration. `/api/health` is a liveness check; `/api/ready` verifies database readiness. Every response includes an `x-request-id` for support and incident tracing.

## Layout
| File | Role |
|---|---|
| `src/db.ts` | Schema: clients, time_entries, invoices_costs, tasks, sync_runs, oauth_tokens (+ mappings, metrics, briefs, email_log, alerts, locks) |
| `src/connectors/` | Harvest, Toggl (time) · ClickUp, Asana (scope) · QuickBooks, Xero (revenue/costs). Retry + backoff on 429/5xx |
| `src/ingest.ts` | Idempotent upserts on `UNIQUE(source_system, external_id)`; unmapped entries → `client_id NULL` = *Unattributed / Needs Tagging* |
| `src/oauth.ts` | OAuth begin/callback (single-use state), AES-GCM token storage, 45-min proactive refresh; revoked → `Disconnected` + alert |
| `src/sync.ts` | Incremental poll (`updated_since` = last success − 10 min), webhook nudges, nightly 35-day reconciliation |
| `src/engine.ts` | Deterministic margin engine (integer cents). No LLM |
| `src/brief.ts` | Bounded AI brief: aggregates-only JSON in, forced tool schema out, every number verified against input; else template |
| `src/jobs/` | In-process scheduler + `run.ts` CLI for system cron |

## Schedules (UTC, lock-guarded)
- every 15 min: incremental sync → aggregation
- every 45 min: OAuth token refresh
- 02:00 daily: `updated_since` reconciliation → aggregation
- Mon 07:05: weekly brief

To use system cron instead: `DISABLE_SCHEDULER=1` and call `node src/jobs/run.ts sync|reconcile|refresh|aggregate|brief`.

## Engine rules
- `hours_used` = tagged, non-deleted entries in period; `loaded_cost` = Σ hours × hourly_cost + contractor costs
- `unbilled_overage_usd` = max(0, hours_used − cap) × overage rate (client override or `DEFAULT_OVERAGE_RATE_USD`)
- `net_margin_pct` = (retainer − loaded_cost) / retainer
- `Over-Scope` if over cap; `Watch` if burn ≥ `WATCH_BURN_PCT` or margin < target − 10; else `Healthy`
- `data_completeness_pct` = tagged entries / all entries in period

## API (Bearer `API_TOKEN`)
| Method | Path | |
|---|---|---|
| GET | `/api/dashboard?period=YYYY-MM` | sync health, completeness, 4 KPIs, client table, latest brief |
| GET/POST | `/api/onboarding` | read or persist the eight-step workspace setup state |
| GET | `/api/data-quality?period=YYYY-MM` | counts of unattributed rows, missing cost rates, and source-level issues |
| GET | `/api/imports?limit=50` | import history and data-cleaning outcomes |
| GET | `/api/review-items` | grouped staging decisions waiting for approval |
| GET | `/api/intake-jobs` | durable folder-intake queue status |
| GET | `/api/actions` | open delivery actions, optionally filtered by status |
| POST/PATCH | `/api/actions[/id]` | create or resolve a delivery action; every transition is audited |
| GET/PATCH | `/api/data-sources[/id]` | named feed profiles, last received state, and expected cadence |
| GET | `/api/support-bundle` | diagnostic metadata/counts without business rows or secrets |
| GET | `/api/deliverables?client_id=...` | delivery commitments with hours-used and risk state |
| POST | `/api/deliverables` | create a delivery commitment |
| PATCH | `/api/deliverables/:id` | update status, scope, due date, or owner |
| POST | `/api/deliverables/:id/tasks` | link an approved task to a deliverable |
| POST | `/api/raw-files/:id/approve` | approve staged evidence for canonical reporting |
| POST | `/api/raw-files/:id/undo` | supersede canonical rows from an import and recompute safely |
| GET | `/api/integrations` | provider connection and latest sync health |
| GET | `/api/sync/runs?limit=50&provider=harvest` | recent sync attempts and errors |
| POST | `/api/integrations/:provider/reconnect` | returns `{authorize_url}` (Toggl: connects with API token) |
| GET | `/api/integrations/:provider/callback` | OAuth redirect target (no bearer; state-validated) |
| POST | `/api/brief/approve-email` | `{to, subject, body, approved_by, client_id?, brief_id?}` → sent via `EMAIL_WEBHOOK_URL` or logged; always audited |
| POST | `/api/sync` | "Sync Now" |
| POST | `/api/brief/generate` | regenerate brief |
| GET | `/api/unattributed` | Needs Tagging bucket |
| POST | `/api/mappings` | `{source_system, external_ref, client_id}` → re-attributes untagged rows |
| POST | `/api/auth/setup` | create the first owner account, once |
| GET | `/api/auth/status` | public first-run check for whether an owner account exists |
| POST | `/api/auth/login` | create an HttpOnly browser session and CSRF token |
| GET | `/api/auth/me` | current local user and role |
| POST | `/api/auth/logout` | revoke the current session |
| GET | `/api/backups` | list sealed local backups |
| POST | `/api/backups` | owner-only “Backup now” |
| POST | `/api/webhooks/:provider?secret=WEBHOOK_SECRET` | debounced nudge → idempotent incremental sync |

### How data gets loaded

1. A provider connector fetches records incrementally, with a small overlap so late edits are not missed, then writes one sealed raw payload into the local inbox/review pipeline.
2. Each payload is staged with provenance and a grouped review item. Invalid dates, IDs, numbers, and empty task names are counted during promotion rather than silently becoming KPI rows.
3. A human approval promotes the payload through idempotent `(source_system, external_id)` upserts; retries and repeated provider pulls do not duplicate data.
4. Client mappings attach source projects/customers to agency clients. Unmatched records remain visible as **Unattributed / Needs Tagging** after approval.
5. The deterministic engine aggregates only approved, non-deleted rows. `/api/data-quality` must be checked before treating a period as complete.

For CSV, call `POST /api/import/csv` with `{ "source_type": "time|revenue|tasks", "csv": "...", "preview": true }` first. The response returns an `import_id`, fingerprint, raw-file id, staging count, and review item. Review `error_rows` and `unmatched_clients`, then repeat with `preview: false` and that `import_id` to approve and commit the exact previewed file. If the file changes, the backend rejects the commit and requires a fresh preview. Named feeds create a source profile from the first header signature; later header changes are held as structural drift and do not alter live canonical data. Raw evidence is sealed at rest under `RAW_STORE_DIR`; metadata and every approval/undo decision are audited. Raw files are never emitted in logs.

Mapping refs: time entries match on project id, then `client:<id>`; ClickUp `list:/folder:/space:<id>`; Asana `project:<gid>`; QuickBooks `customer:<id>`; Xero `contact:<id>`.

### Local inbox watcher

Set `INBOX_DIRS=/path/to/client/inbox,/path/to/another/inbox` when MarginBrief runs on the client’s computer, or add an absolute folder from the Data Sources page (`POST /api/watch-folders`). Configured folders are persisted in SQLite and loaded again after restart. CSV/XLSX files are allow-listed, fingerprinted, and placed in the durable `intake_jobs` table. The watcher scans on filesystem events and every 60 seconds as a fallback, waits for the fingerprint to remain stable, recovers running jobs after restart, and retries failures with bounded exponential backoff. Jobs read the file, seal the raw evidence, create staging rows, and stop at the review inbox—folder intake never silently promotes data into KPIs.

Backups run daily at 03:10 UTC and can be created with `npm run backup` or the owner-only `POST /api/backups`. Restore is deliberately a separate, explicit operation: `npm run restore -- --backup <file.sqlite.sealed> --confirm` verifies SQLite integrity before replacing the database and restoring the sealed raw store. `/api/support-bundle` is safe to attach to support: it contains versions, configuration shape, schema version, counts, and error-code aggregates, never client names, amounts, raw rows, tokens, or secrets. Superseded invoice evidence remains retained but is excluded from reporting; rollback marks canonical rows superseded rather than zeroing or deleting the historical evidence.
