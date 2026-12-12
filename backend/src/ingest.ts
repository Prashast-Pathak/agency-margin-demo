import { db, tx } from "./db.ts";

export type TimeEntryIn = {
  source_system: string;
  external_id: string;
  external_client_ref?: string | null; // source's client ref (e.g. "client:123"), resolved via client_mappings
  project_id?: string | null;
  user_id?: string | null;
  hours: number;
  billable: boolean;
  hourly_cost_usd: number | null;      // null => fall back to user_cost_rates
  logged_at: string;                    // YYYY-MM-DD
  deleted?: boolean;
};

export type InvoiceCostIn = {
  source_system: string;
  external_id: string;
  external_client_ref?: string | null;
  revenue_usd: number;
  contractor_cost_usd: number;
  period_month: string;                 // YYYY-MM
};

export type TaskIn = {
  source_system: string;
  external_id: string;
  external_client_ref?: string | null;
  external_client_refs?: string[];      // extra refs tried after external_client_ref (e.g. list, folder, space)
  name: string;
  status?: string | null;
  in_scope: boolean;
};

/** Try each ref in order (e.g. project id, then "client:<id>"); first mapping wins. */
export function resolveClient(source: string, ...refs: (string | null | undefined)[]): string | null {
  const q = db().prepare("SELECT client_id FROM client_mappings WHERE source_system = ? AND external_ref = ?");
  for (const ref of refs) {
    if (!ref) continue;
    const row = q.get(source, String(ref)) as { client_id: string } | undefined;
    if (row) return row.client_id;
  }
  return null;
}

/**
 * Idempotent upsert keyed on (source_system, external_id). Re-delivered webhooks,
 * overlapping polls and nightly reconciliation all converge to the same row.
 * Untagged entries (no client mapping) land with client_id NULL = "Unattributed / Needs Tagging".
 */
export type UpsertResult = { accepted: number; skipped: number };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const okId = (v: unknown) => (typeof v === "string" || typeof v === "number") && String(v).length > 0 && String(v).length <= 200;
const okNum = (v: unknown, max = 1e9) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max;
const validDate = (v: unknown) => typeof v === "string" && DATE_RE.test(v) && (() => {
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
})();
const validSource = (v: unknown) => typeof v === "string" && /^[a-z0-9_-]{1,40}$/.test(v);

/** Row-level validation: a bad upstream record is skipped and counted, never allowed to block the batch. */
export function validTimeEntry(r: any): boolean {
  return !!r && validSource(r.source_system) && okId(r.external_id) && okNum(r.hours, 24 * 31) && validDate(typeof r.logged_at === "string" ? r.logged_at.slice(0, 10) : r.logged_at)
    && (r.hourly_cost_usd == null || okNum(r.hourly_cost_usd, 100_000));
}
export function validInvoice(r: any): boolean {
  return !!r && validSource(r.source_system) && okId(r.external_id) && typeof r.period_month === "string" && MONTH_RE.test(r.period_month)
    && Number.isFinite(r.revenue_usd) && Number.isFinite(r.contractor_cost_usd) && Math.abs(r.revenue_usd) < 1e9 && Math.abs(r.contractor_cost_usd) < 1e9;
}
export function validTask(r: any): boolean {
  return !!r && validSource(r.source_system) && okId(r.external_id) && typeof r.name === "string" && r.name.trim().length > 0;
}

export function upsertTimeEntries(rows: TimeEntryIn[]): UpsertResult {
  const d = db();
  const stmt = d.prepare(`
    INSERT INTO time_entries (client_id, project_id, user_id, hours, billable, hourly_cost_usd, hourly_cost_cents,
                              source_system, external_id, logged_at, is_tagged, deleted, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT (source_system, external_id) DO UPDATE SET
      client_id = excluded.client_id, project_id = excluded.project_id, user_id = excluded.user_id,
      hours = excluded.hours, billable = excluded.billable, hourly_cost_usd = excluded.hourly_cost_usd, hourly_cost_cents = excluded.hourly_cost_cents,
      logged_at = excluded.logged_at, is_tagged = excluded.is_tagged, deleted = excluded.deleted,
      missing_since = NULL, updated_at = datetime('now')`);
  const rate = d.prepare("SELECT hourly_cost_usd FROM user_cost_rates WHERE source_system = ? AND user_id = ?");
  return tx(d, () => {
    let accepted = 0, skipped = 0;
    for (const r of rows) {
      if (!validTimeEntry(r)) { skipped++; continue; }
      if (r.hourly_cost_usd == null) {
        const hit = r.user_id ? rate.get(r.source_system, r.user_id) as { hourly_cost_usd: number } | undefined : undefined;
        r.hourly_cost_usd = hit?.hourly_cost_usd ?? 0;
      }
      const clientId = resolveClient(r.source_system, r.project_id, r.external_client_ref);
      const hourlyCost = round2(r.hourly_cost_usd || 0);
      stmt.run(clientId, r.project_id ?? null, r.user_id ?? null, round2(r.hours), r.billable ? 1 : 0,
        hourlyCost, Math.round(hourlyCost * 100), r.source_system, String(r.external_id), r.logged_at.slice(0, 10),
        clientId ? 1 : 0, r.deleted ? 1 : 0);
      accepted++;
    }
    return { accepted, skipped };
  });
}

export function upsertInvoicesCosts(rows: InvoiceCostIn[]): UpsertResult {
  const d = db();
  const stmt = d.prepare(`
    INSERT INTO invoices_costs (client_id, revenue_usd, contractor_cost_usd, revenue_cents, contractor_cost_cents, period_month, source_system, external_id, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT (source_system, external_id) DO UPDATE SET
      client_id = excluded.client_id, revenue_usd = excluded.revenue_usd,
      contractor_cost_usd = excluded.contractor_cost_usd, revenue_cents = excluded.revenue_cents, contractor_cost_cents = excluded.contractor_cost_cents, period_month = excluded.period_month,
      updated_at = datetime('now')`);
  return tx(d, () => {
    let accepted = 0, skipped = 0;
    for (const r of rows) {
      if (!validInvoice(r)) { skipped++; continue; }
      const revenue = round2(r.revenue_usd || 0);
      const contractor = round2(r.contractor_cost_usd || 0);
      stmt.run(resolveClient(r.source_system, r.external_client_ref), revenue, contractor, Math.round(revenue * 100), Math.round(contractor * 100), r.period_month, r.source_system, String(r.external_id));
      accepted++;
    }
    return { accepted, skipped };
  });
}

export function upsertTasks(rows: TaskIn[]): UpsertResult {
  const d = db();
  const stmt = d.prepare(`
    INSERT INTO tasks (client_id, name, status, in_scope, source_system, external_id, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT (source_system, external_id) DO UPDATE SET
      client_id = excluded.client_id, name = excluded.name, status = excluded.status,
      in_scope = excluded.in_scope, updated_at = datetime('now')`);
  return tx(d, () => {
    let accepted = 0, skipped = 0;
    for (const r of rows) {
      if (!validTask(r)) { skipped++; continue; }
      stmt.run(resolveClient(r.source_system, r.external_client_ref, ...(r.external_client_refs ?? [])), r.name.slice(0, 500),
        r.status == null ? null : String(r.status).slice(0, 100), r.in_scope ? 1 : 0, r.source_system, String(r.external_id));
      accepted++;
    }
    return { accepted, skipped };
  });
}

/**
 * Two-phase deletion detection after a COMPLETE pull of entries logged on/after fromDate.
 * - The first day of the window is excluded (timezone edge: the source may cut the window in UTC).
 * - Missing rows are first only flagged (missing_since); they are tombstoned only if a later reconcile,
 *   at least 12h after, still doesn't see them. A row that reappears is un-flagged by the upsert.
 * - Refuses outright when the source returned nothing but we hold rows, or when > max(3, 20%) look missing:
 *   that pattern means a wrong account / scope downgrade / truncated response, not real deletions.
 */
export function tombstoneTimeWindow(source: string, fromDate: string, presentIds: string[]): { flagged: number; tombstoned: number } {
  const d = db();
  const from = new Date(new Date(fromDate + "T00:00:00Z").getTime() + 864e5).toISOString().slice(0, 10);
  return tx(d, () => {
    d.exec("CREATE TEMP TABLE IF NOT EXISTS _present (id TEXT PRIMARY KEY)");
    d.exec("DELETE FROM _present");
    const ins = d.prepare("INSERT OR IGNORE INTO _present (id) VALUES (?)");
    for (const id of presentIds) ins.run(id);
    const where = "source_system = ? AND logged_at >= ? AND deleted = 0";
    const live = Number((d.prepare(`SELECT COUNT(*) n FROM time_entries WHERE ${where}`).get(source, from) as any).n);
    const missing = Number((d.prepare(`SELECT COUNT(*) n FROM time_entries WHERE ${where} AND external_id NOT IN (SELECT id FROM _present)`).get(source, from) as any).n);
    if (missing === 0) return { flagged: 0, tombstoned: 0 };
    if (presentIds.length === 0 && live > 0) throw new Error(`refusing to tombstone: ${source} returned no entries but ${live} are stored`);
    if (missing > Math.max(3, live * 0.2)) throw new Error(`refusing to tombstone ${missing}/${live} ${source} entries; response looks truncated or scoped`);
    const tombstoned = Number(d.prepare(`UPDATE time_entries SET deleted = 1, updated_at = datetime('now')
      WHERE ${where} AND external_id NOT IN (SELECT id FROM _present) AND missing_since IS NOT NULL
        AND missing_since < datetime('now', '-12 hours')`).run(source, from).changes);
    const flagged = Number(d.prepare(`UPDATE time_entries SET missing_since = datetime('now')
      WHERE ${where} AND external_id NOT IN (SELECT id FROM _present) AND missing_since IS NULL`).run(source, from).changes);
    return { flagged, tombstoned };
  });
}

/** Zero out invoice/bill rows deleted upstream. A prefix matches the exact id or its line items ("bill:9" -> "bill:9:*"). */
export function tombstoneInvoices(source: string, prefixes: string[]): number {
  const d = db();
  const st = d.prepare(`UPDATE invoices_costs SET superseded = 1, updated_at = datetime('now')
    WHERE source_system = ? AND COALESCE(superseded, 0) = 0 AND (external_id = ? OR substr(external_id, 1, length(?) + 1) = ? || ':')`);
  return tx(d, () => prefixes.reduce((n, p) => n + Number(st.run(source, p, p, p).changes), 0));
}

/** Re-attribute previously untagged entries once a mapping is added. */
export function reattributeUntagged(): number {
  const r = db().prepare(`
    UPDATE time_entries SET
      client_id = (SELECT m.client_id FROM client_mappings m
                   WHERE m.source_system = time_entries.source_system AND m.external_ref = time_entries.project_id),
      is_tagged = 1, updated_at = datetime('now')
    WHERE client_id IS NULL AND project_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM client_mappings m WHERE m.source_system = time_entries.source_system AND m.external_ref = time_entries.project_id)
  `).run();
  return Number(r.changes);
}

const round2 = (n: number) => Math.round(n * 100) / 100;
