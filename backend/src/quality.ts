import { db } from "./db.ts";

/** A small, explainable data-quality snapshot used before trusting dashboard numbers. */
export function getDataQuality(period: string) {
  const d = db();
  const start = `${period}-01`;
  const [year, month] = period.split("-").map(Number);
  const end = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  const count = (sql: string, ...args: unknown[]) => Number((d.prepare(sql).get(...args) as { n: number }).n);
  const time = {
    total: count("SELECT COUNT(*) n FROM time_entries WHERE deleted = 0 AND logged_at >= ? AND logged_at < ?", start, end),
    unattributed: count("SELECT COUNT(*) n FROM time_entries WHERE deleted = 0 AND client_id IS NULL AND logged_at >= ? AND logged_at < ?", start, end),
    missing_cost: count("SELECT COUNT(*) n FROM time_entries WHERE deleted = 0 AND hours > 0 AND hourly_cost_usd <= 0 AND logged_at >= ? AND logged_at < ?", start, end),
  };
  const invoices = {
    total: count("SELECT COUNT(*) n FROM invoices_costs WHERE period_month = ?", period),
    unattributed: count("SELECT COUNT(*) n FROM invoices_costs WHERE period_month = ? AND client_id IS NULL", period),
  };
  const tasks = {
    total: count("SELECT COUNT(*) n FROM tasks"),
    unattributed: count("SELECT COUNT(*) n FROM tasks WHERE client_id IS NULL"),
  };
  const sources = d.prepare(`SELECT source_system, COUNT(*) AS records,
      SUM(CASE WHEN client_id IS NULL THEN 1 ELSE 0 END) AS unattributed
    FROM time_entries WHERE deleted = 0 AND logged_at >= ? AND logged_at < ?
    GROUP BY source_system ORDER BY source_system`).all(start, end);
  const issues = time.unattributed + time.missing_cost + invoices.unattributed + tasks.unattributed;
  return { period, status: issues === 0 ? "ready" : "needs_review", issues, time, invoices, tasks, sources };
}
