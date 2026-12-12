import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { config } from "./config.ts";

export type DB = DatabaseSync;

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS clients (
  id                    TEXT PRIMARY KEY,
  name                  TEXT NOT NULL,
  monthly_retainer_usd  REAL NOT NULL DEFAULT 0,
  retainer_hours_cap    REAL NOT NULL DEFAULT 0,
  status                TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','churned')),
  pod                   TEXT,
  contact_email         TEXT,
  overage_rate_usd      REAL,
  created_at            TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Maps a source system's project/customer id to our client (e.g. Harvest client 123 -> 'apex').
CREATE TABLE IF NOT EXISTS client_mappings (
  source_system  TEXT NOT NULL,
  external_ref   TEXT NOT NULL,
  client_id      TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  PRIMARY KEY (source_system, external_ref)
);

CREATE TABLE IF NOT EXISTS time_entries (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id        TEXT REFERENCES clients(id),          -- NULL => Unattributed / Needs Tagging
  project_id       TEXT,
  user_id          TEXT,
  hours            REAL NOT NULL CHECK (hours >= 0),
  billable         INTEGER NOT NULL DEFAULT 1,
  hourly_cost_usd  REAL NOT NULL DEFAULT 0,
  source_system    TEXT NOT NULL,
  external_id      TEXT NOT NULL,
  logged_at        TEXT NOT NULL,                        -- ISO date
  is_tagged        INTEGER NOT NULL DEFAULT 0,
  deleted          INTEGER NOT NULL DEFAULT 0,
  updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (source_system, external_id)
);
CREATE INDEX IF NOT EXISTS ix_te_client_date ON time_entries(client_id, logged_at);

-- Fallback loaded cost per person when the source has no cost rate (e.g. Toggl).
CREATE TABLE IF NOT EXISTS user_cost_rates (
  source_system    TEXT NOT NULL,
  user_id          TEXT NOT NULL,
  hourly_cost_usd  REAL NOT NULL,
  PRIMARY KEY (source_system, user_id)
);

CREATE TABLE IF NOT EXISTS invoices_costs (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id            TEXT REFERENCES clients(id),
  revenue_usd          REAL NOT NULL DEFAULT 0,
  contractor_cost_usd  REAL NOT NULL DEFAULT 0,
  period_month         TEXT NOT NULL,                    -- YYYY-MM
  source_system        TEXT NOT NULL,
  external_id          TEXT NOT NULL,
  updated_at           TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (source_system, external_id)
);
CREATE INDEX IF NOT EXISTS ix_ic_client_month ON invoices_costs(client_id, period_month);

CREATE TABLE IF NOT EXISTS tasks (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id      TEXT REFERENCES clients(id),
  name           TEXT NOT NULL,
  status         TEXT,
  in_scope       INTEGER NOT NULL DEFAULT 1,
  source_system  TEXT NOT NULL,
  external_id    TEXT NOT NULL,
  updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (source_system, external_id)
);

CREATE TABLE IF NOT EXISTS sync_runs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  source_system   TEXT NOT NULL,
  kind            TEXT NOT NULL DEFAULT 'poll',          -- poll | webhook | reconcile
  status          TEXT NOT NULL,                         -- running | success | error
  records         INTEGER NOT NULL DEFAULT 0,
  started_at      TEXT NOT NULL DEFAULT (datetime('now')),
  last_synced_at  TEXT,
  error_message   TEXT
);
CREATE INDEX IF NOT EXISTS ix_sync_source ON sync_runs(source_system, id DESC);

-- Metadata for the provider-agnostic upload/preview/commit workflow. Raw files are not retained.
CREATE TABLE IF NOT EXISTS import_batches (
  id             TEXT PRIMARY KEY,
  source_type    TEXT NOT NULL DEFAULT 'csv',
  source_name    TEXT,
  fingerprint    TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('previewed','committed','rejected')),
  imported       INTEGER NOT NULL DEFAULT 0,
  skipped        INTEGER NOT NULL DEFAULT 0,
  new_count      INTEGER NOT NULL DEFAULT 0,
  already_imported INTEGER NOT NULL DEFAULT 0,
  error_rows_json TEXT NOT NULL DEFAULT '[]',
  unmatched_json  TEXT NOT NULL DEFAULT '[]',
  actor          TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  committed_at   TEXT
);
CREATE INDEX IF NOT EXISTS ix_import_batches_created ON import_batches(created_at DESC);

CREATE TABLE IF NOT EXISTS oauth_tokens (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  provider       TEXT NOT NULL UNIQUE,
  access_token   TEXT,
  refresh_token  TEXT,
  expires_at     TEXT,
  status         TEXT NOT NULL DEFAULT 'Disconnected' CHECK (status IN ('Connected','Disconnected','Error')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state       TEXT PRIMARY KEY,
  provider    TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Output of the deterministic engine, one row per client per period.
CREATE TABLE IF NOT EXISTS client_metrics (
  client_id             TEXT NOT NULL REFERENCES clients(id),
  period_month          TEXT NOT NULL,
  revenue_usd           REAL NOT NULL,
  hours_used            REAL NOT NULL,
  hours_cap             REAL NOT NULL,
  burn_pct              REAL NOT NULL,
  loaded_cost           REAL NOT NULL,
  overage_hours         REAL NOT NULL,
  unbilled_overage_usd  REAL NOT NULL,
  net_margin_pct        REAL NOT NULL,
  status                TEXT NOT NULL CHECK (status IN ('Healthy','Watch','Over-Scope')),
  computed_at           TEXT NOT NULL,
  PRIMARY KEY (client_id, period_month)
);

CREATE TABLE IF NOT EXISTS portfolio_metrics (
  period_month           TEXT PRIMARY KEY,
  payload_json           TEXT NOT NULL,
  computed_at            TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS briefs (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  period_month     TEXT NOT NULL,
  input_json       TEXT NOT NULL,      -- exactly what the LLM saw (audit)
  bullets_json     TEXT NOT NULL,
  email_json       TEXT NOT NULL,
  generator        TEXT NOT NULL,      -- llm:<model> | template
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS email_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  brief_id      INTEGER REFERENCES briefs(id),
  client_id     TEXT REFERENCES clients(id),
  recipient     TEXT NOT NULL,
  subject       TEXT NOT NULL,
  body          TEXT NOT NULL,
  approved_by   TEXT NOT NULL,
  status        TEXT NOT NULL,        -- sent | logged | failed
  error_message TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS alerts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT NOT NULL,
  message     TEXT NOT NULL,
  delivered   INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS job_locks (
  name        TEXT PRIMARY KEY,
  locked_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version     INTEGER PRIMARY KEY,
  applied_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

// Forward-only, numbered migrations; each runs once inside a transaction.
// (SQLite cannot drop columns cheaply; rollback = restore the pre-migration backup taken by `npm run backup`.)
const MIGRATIONS: [number, string][] = [
  [1, `ALTER TABLE email_log ADD COLUMN idempotency_key TEXT;
       CREATE UNIQUE INDEX IF NOT EXISTS ux_email_idem ON email_log(idempotency_key) WHERE idempotency_key IS NOT NULL;`],
  [2, `ALTER TABLE job_locks ADD COLUMN owner TEXT;`],
  [3, `ALTER TABLE time_entries ADD COLUMN missing_since TEXT;`],
  [4, `ALTER TABLE email_log ADD COLUMN payload_hash TEXT;`],
  [5, `ALTER TABLE clients ADD COLUMN billing_model TEXT NOT NULL DEFAULT 'retainer' CHECK (billing_model IN ('retainer','fixed_fee','tm'));
       ALTER TABLE clients ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';
       ALTER TABLE clients ADD COLUMN start_date TEXT;
       ALTER TABLE clients ADD COLUMN end_date TEXT;`],
  [6, `ALTER TABLE client_metrics ADD COLUMN projected_burn_pct REAL NOT NULL DEFAULT 0;
       ALTER TABLE client_metrics ADD COLUMN run_out_date TEXT;
       ALTER TABLE client_metrics ADD COLUMN projected_unbilled_usd REAL NOT NULL DEFAULT 0;
       ALTER TABLE client_metrics ADD COLUMN timeline_pct REAL;
       ALTER TABLE client_metrics ADD COLUMN budget_pct REAL;
       ALTER TABLE client_metrics ADD COLUMN realization_pct REAL;
       ALTER TABLE client_metrics ADD COLUMN calc_breakdown_json TEXT;`],
  [7, `CREATE TABLE IF NOT EXISTS handled_state (
         client_id     TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
         period_month  TEXT NOT NULL,
         action        TEXT NOT NULL CHECK (action IN ('email_sent','change_order','absorbed','snoozed')),
         reason        TEXT,
         actor         TEXT NOT NULL,
         created_at    TEXT NOT NULL DEFAULT (datetime('now')),
         PRIMARY KEY (client_id, period_month)
       );
       CREATE TABLE IF NOT EXISTS audit_log (
         id            INTEGER PRIMARY KEY AUTOINCREMENT,
         entity_type   TEXT NOT NULL,
         entity_id     TEXT NOT NULL,
         action        TEXT NOT NULL,
         actor         TEXT NOT NULL,
         reason        TEXT,
         details_json  TEXT,
         created_at    TEXT NOT NULL DEFAULT (datetime('now'))
       );
       CREATE INDEX IF NOT EXISTS ix_audit_created ON audit_log(id DESC);
       CREATE TABLE IF NOT EXISTS settings (
         key           TEXT PRIMARY KEY,
         value_json    TEXT NOT NULL,
         updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
       );`],
  [8, `CREATE TABLE client_metrics_new (
         client_id              TEXT NOT NULL REFERENCES clients(id),
         period_month           TEXT NOT NULL,
         revenue_usd            REAL NOT NULL,
         hours_used             REAL NOT NULL,
         hours_cap              REAL NOT NULL,
         burn_pct               REAL NOT NULL,
         loaded_cost            REAL NOT NULL,
         overage_hours          REAL NOT NULL,
         unbilled_overage_usd   REAL NOT NULL,
         net_margin_pct         REAL NOT NULL,
         status                 TEXT NOT NULL CHECK (status IN ('Healthy','Watch','Over-Scope')),
         projected_burn_pct     REAL,
         run_out_date           TEXT,
         projected_unbilled_usd REAL NOT NULL DEFAULT 0,
         timeline_pct           REAL,
         budget_pct             REAL,
         realization_pct        REAL,
         calc_breakdown_json    TEXT,
         computed_at            TEXT NOT NULL,
         PRIMARY KEY (client_id, period_month)
       );
       INSERT INTO client_metrics_new SELECT
         client_id, period_month, revenue_usd, hours_used, hours_cap, burn_pct, loaded_cost,
         overage_hours, unbilled_overage_usd, net_margin_pct, status, projected_burn_pct,
         run_out_date, projected_unbilled_usd, timeline_pct, budget_pct, realization_pct,
         calc_breakdown_json, computed_at
       FROM client_metrics;
       DROP TABLE client_metrics;
       ALTER TABLE client_metrics_new RENAME TO client_metrics;`],
  [9, `CREATE TABLE IF NOT EXISTS raw_files (
         id TEXT PRIMARY KEY,
         sha256 TEXT NOT NULL UNIQUE,
         source_profile_id TEXT,
         feed TEXT NOT NULL,
         original_name TEXT,
         received_at TEXT NOT NULL DEFAULT (datetime('now')),
         size INTEGER NOT NULL,
         stored_path TEXT NOT NULL,
         status TEXT NOT NULL CHECK (status IN ('received','staged','approved','held','superseded','duplicate')),
         retention_until TEXT,
         actor TEXT NOT NULL
       );
       CREATE TABLE IF NOT EXISTS staging_rows (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         raw_file_id TEXT NOT NULL REFERENCES raw_files(id),
         row_no INTEGER NOT NULL,
         original_json TEXT NOT NULL,
         normalized_json TEXT NOT NULL,
         entity_key TEXT,
         confidence REAL NOT NULL DEFAULT 0,
         status TEXT NOT NULL CHECK (status IN ('auto','review','approved','rejected','superseded')),
         issues_json TEXT NOT NULL DEFAULT '[]',
         UNIQUE(raw_file_id, row_no)
       );
       CREATE INDEX IF NOT EXISTS ix_staging_status ON staging_rows(status, raw_file_id);
       CREATE TABLE IF NOT EXISTS transformations (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         staging_row_id INTEGER NOT NULL REFERENCES staging_rows(id),
         field TEXT NOT NULL,
         original TEXT,
         normalized TEXT,
         rule TEXT NOT NULL,
         confidence REAL NOT NULL DEFAULT 1
       );
       CREATE TABLE IF NOT EXISTS review_items (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         kind TEXT NOT NULL,
         staging_row_ids_json TEXT NOT NULL,
         question TEXT NOT NULL,
         options_json TEXT NOT NULL DEFAULT '[]',
         decided_by TEXT,
         decision TEXT,
         decided_at TEXT
       );
       CREATE TABLE IF NOT EXISTS aliases (
         kind TEXT NOT NULL CHECK (kind IN ('client','staff','project')),
         raw_value TEXT NOT NULL,
         canonical_id TEXT NOT NULL,
         created_by TEXT NOT NULL,
         created_at TEXT NOT NULL DEFAULT (datetime('now')),
         PRIMARY KEY(kind, raw_value)
       );
       ALTER TABLE time_entries ADD COLUMN staging_row_id INTEGER REFERENCES staging_rows(id);
       ALTER TABLE time_entries ADD COLUMN raw_file_id TEXT REFERENCES raw_files(id);
       ALTER TABLE time_entries ADD COLUMN superseded INTEGER NOT NULL DEFAULT 0;
       ALTER TABLE invoices_costs ADD COLUMN staging_row_id INTEGER REFERENCES staging_rows(id);
       ALTER TABLE invoices_costs ADD COLUMN raw_file_id TEXT REFERENCES raw_files(id);
       ALTER TABLE invoices_costs ADD COLUMN superseded INTEGER NOT NULL DEFAULT 0;
       ALTER TABLE tasks ADD COLUMN staging_row_id INTEGER REFERENCES staging_rows(id);
       ALTER TABLE tasks ADD COLUMN raw_file_id TEXT REFERENCES raw_files(id);
       ALTER TABLE tasks ADD COLUMN superseded INTEGER NOT NULL DEFAULT 0;
       ALTER TABLE import_batches ADD COLUMN raw_file_id TEXT REFERENCES raw_files(id);`],
  [10, `CREATE TABLE IF NOT EXISTS intake_jobs (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         kind TEXT NOT NULL DEFAULT 'file',
         path TEXT NOT NULL,
         fingerprint TEXT,
         status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed')),
         attempts INTEGER NOT NULL DEFAULT 0,
         raw_file_id TEXT REFERENCES raw_files(id),
         error_message TEXT,
         created_at TEXT NOT NULL DEFAULT (datetime('now')),
         started_at TEXT,
         finished_at TEXT,
         UNIQUE(path, fingerprint)
       );
       CREATE INDEX IF NOT EXISTS ix_intake_jobs_due ON intake_jobs(status, id);
       CREATE TABLE IF NOT EXISTS watch_folders (
         path TEXT PRIMARY KEY,
         enabled INTEGER NOT NULL DEFAULT 1,
         last_scan_at TEXT,
         created_at TEXT NOT NULL DEFAULT (datetime('now'))
       );`],
  [11, `CREATE TABLE IF NOT EXISTS deliverables (
         id TEXT PRIMARY KEY,
         client_id TEXT NOT NULL REFERENCES clients(id),
         name TEXT NOT NULL,
         scope_hours REAL,
         budget_cents INTEGER,
         due_date TEXT,
         owner_staff_id TEXT,
         status TEXT NOT NULL CHECK (status IN ('planned','in_progress','at_risk','blocked','done','cancelled')) DEFAULT 'planned',
         source TEXT NOT NULL DEFAULT 'manual',
         created_at TEXT NOT NULL DEFAULT (datetime('now')),
         updated_at TEXT NOT NULL DEFAULT (datetime('now'))
       );
       CREATE INDEX IF NOT EXISTS ix_deliverables_client ON deliverables(client_id, due_date);
       ALTER TABLE tasks ADD COLUMN deliverable_id TEXT REFERENCES deliverables(id);`],
  [12, `CREATE TABLE IF NOT EXISTS users (
         id TEXT PRIMARY KEY,
         username TEXT NOT NULL UNIQUE,
         password_hash TEXT NOT NULL,
         role TEXT NOT NULL CHECK (role IN ('owner','finance','delivery_lead','viewer')),
         active INTEGER NOT NULL DEFAULT 1,
         created_at TEXT NOT NULL DEFAULT (datetime('now'))
       );
       CREATE TABLE IF NOT EXISTS sessions (
         token_hash TEXT PRIMARY KEY,
         user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         csrf_token TEXT NOT NULL,
         created_at TEXT NOT NULL DEFAULT (datetime('now')),
         expires_at TEXT NOT NULL,
         last_seen_at TEXT NOT NULL DEFAULT (datetime('now'))
       );
       CREATE INDEX IF NOT EXISTS ix_sessions_expiry ON sessions(expires_at);`],
  [13, `ALTER TABLE time_entries ADD COLUMN task_id INTEGER REFERENCES tasks(id);`],
  [14, `CREATE TABLE IF NOT EXISTS canonical_history (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         entity_type TEXT NOT NULL,
         entity_id TEXT NOT NULL,
         raw_file_id TEXT NOT NULL REFERENCES raw_files(id),
         previous_json TEXT NOT NULL,
         created_at TEXT NOT NULL DEFAULT (datetime('now')),
         UNIQUE(entity_type, entity_id, raw_file_id)
       );
       CREATE INDEX IF NOT EXISTS ix_canonical_history_raw ON canonical_history(raw_file_id);`],
  [15, `CREATE TABLE IF NOT EXISTS source_profiles (
         id TEXT PRIMARY KEY,
         name TEXT NOT NULL,
         kind TEXT NOT NULL CHECK (kind IN ('time','revenue','tasks','deliverables')),
         header_signature TEXT NOT NULL,
         column_map_json TEXT NOT NULL DEFAULT '{}',
         value_rules_json TEXT NOT NULL DEFAULT '{}',
         version INTEGER NOT NULL DEFAULT 1,
         cadence_weekday INTEGER,
         cadence_label TEXT,
         last_received_at TEXT,
         created_at TEXT NOT NULL DEFAULT (datetime('now')),
         UNIQUE(name, kind, header_signature)
       );
       CREATE TABLE IF NOT EXISTS actions (
         id TEXT PRIMARY KEY,
         subject_type TEXT NOT NULL,
         subject_id TEXT NOT NULL,
         kind TEXT NOT NULL CHECK (kind IN ('change_order','email','reassign','reduce_scope','absorb','snooze','resolve')),
         owner TEXT,
         due_date TEXT,
         status TEXT NOT NULL CHECK (status IN ('open','in_progress','done','snoozed')) DEFAULT 'open',
         created_from_rule TEXT,
         note TEXT,
         include_in_close INTEGER NOT NULL DEFAULT 0,
         created_at TEXT NOT NULL DEFAULT (datetime('now')),
         updated_at TEXT NOT NULL DEFAULT (datetime('now'))
       );
       CREATE INDEX IF NOT EXISTS ix_actions_status ON actions(status, due_date);`],
  [16, `ALTER TABLE intake_jobs ADD COLUMN payload_json TEXT NOT NULL DEFAULT '{}';
       ALTER TABLE intake_jobs ADD COLUMN next_run_at TEXT;
       ALTER TABLE intake_jobs ADD COLUMN locked_by TEXT;
       ALTER TABLE intake_jobs ADD COLUMN locked_until TEXT;`],
  [17, `ALTER TABLE actions ADD COLUMN recovered_cents INTEGER NOT NULL DEFAULT 0;`],
  [18, `ALTER TABLE clients ADD COLUMN monthly_retainer_cents INTEGER;
       ALTER TABLE clients ADD COLUMN overage_rate_cents INTEGER;
       ALTER TABLE time_entries ADD COLUMN hourly_cost_cents INTEGER;
       ALTER TABLE invoices_costs ADD COLUMN revenue_cents INTEGER;
       ALTER TABLE invoices_costs ADD COLUMN contractor_cost_cents INTEGER;
       UPDATE clients SET monthly_retainer_cents = CAST(ROUND(monthly_retainer_usd * 100) AS INTEGER) WHERE monthly_retainer_cents IS NULL;
       UPDATE clients SET overage_rate_cents = CAST(ROUND(overage_rate_usd * 100) AS INTEGER) WHERE overage_rate_usd IS NOT NULL AND overage_rate_cents IS NULL;
       UPDATE time_entries SET hourly_cost_cents = CAST(ROUND(hourly_cost_usd * 100) AS INTEGER) WHERE hourly_cost_cents IS NULL;
       UPDATE invoices_costs SET revenue_cents = CAST(ROUND(revenue_usd * 100) AS INTEGER), contractor_cost_cents = CAST(ROUND(contractor_cost_usd * 100) AS INTEGER) WHERE revenue_cents IS NULL OR contractor_cost_cents IS NULL;`],
  [19, `ALTER TABLE user_cost_rates ADD COLUMN hourly_cost_cents INTEGER;
       UPDATE user_cost_rates SET hourly_cost_cents = CAST(ROUND(hourly_cost_usd * 100) AS INTEGER) WHERE hourly_cost_cents IS NULL;`],
];

function migrate(d: DatabaseSync) {
  const done = new Set((d.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map((r) => r.version));
  for (const [v, sql] of MIGRATIONS) {
    if (done.has(v)) continue;
    d.exec("BEGIN IMMEDIATE");
    try { d.exec(sql); d.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(v); d.exec("COMMIT"); }
    catch (e) { d.exec("ROLLBACK"); throw e; }
  }
}

let _db: DB | null = null;

export function openDb(path = config.dbPath): DB {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

export function db(): DB {
  if (!_db) _db = openDb();
  return _db;
}

export function setDb(d: DB) { _db = d; }

export function tx<T>(d: DB, fn: () => T): T {
  d.exec("BEGIN IMMEDIATE");
  try { const r = fn(); d.exec("COMMIT"); return r; }
  catch (e) { d.exec("ROLLBACK"); throw e; }
}

export const nowIso = () => new Date().toISOString();
/** Calendar date (YYYY-MM-DD) of an instant in the agency's timezone (AGENCY_TZ, default UTC). */
export function localDate(d: Date | string = new Date()): string {
  const dt = typeof d === "string" ? new Date(d) : d;
  if (Number.isNaN(dt.getTime())) throw new Error(`invalid date: ${d}`);
  return new Intl.DateTimeFormat("en-CA", { timeZone: config.agencyTz, year: "numeric", month: "2-digit", day: "2-digit" }).format(dt);
}
export const currentPeriod = (d = new Date()) => localDate(d).slice(0, 7);
