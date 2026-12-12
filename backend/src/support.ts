import { db } from "./db.ts";
import { config } from "./config.ts";

export function supportBundle() {
  const d = db();
  const count = (sql: string) => Number((d.prepare(sql).get() as { n: number }).n ?? 0);
  return {
    product: "MarginBrief",
    format_version: 1,
    generated_at: new Date().toISOString(),
    runtime: { node: process.version, platform: process.platform, arch: process.arch, node_env: config.nodeEnv },
    config: { bind_host: config.bindHost, port: config.port, agency_timezone: config.agencyTz, max_body_bytes: config.maxBodyBytes, inbox_configured: Boolean(process.env.INBOX_DIRS) },
    schema: { latest_migration: Number((d.prepare("SELECT MAX(version) AS n FROM schema_migrations").get() as { n: number }).n ?? 0) },
    counts: {
      clients: count("SELECT COUNT(*) n FROM clients"),
      time_entries: count("SELECT COUNT(*) n FROM time_entries"),
      invoices: count("SELECT COUNT(*) n FROM invoices_costs"),
      tasks: count("SELECT COUNT(*) n FROM tasks"),
      raw_files: count("SELECT COUNT(*) n FROM raw_files"),
      review_items_open: count("SELECT COUNT(*) n FROM review_items WHERE decision IS NULL"),
      intake_jobs: count("SELECT COUNT(*) n FROM intake_jobs"),
      actions_open: count("SELECT COUNT(*) n FROM actions WHERE status != 'done'"),
    },
    errors: d.prepare("SELECT action, COUNT(*) AS count FROM audit_log WHERE action LIKE '%error%' OR action LIKE '%failed%' GROUP BY action ORDER BY count DESC LIMIT 20").all(),
  };
}
