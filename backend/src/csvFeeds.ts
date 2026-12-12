import { db, tx } from "./db.ts";

type Feed = "revenue" | "tasks";
type Options = { preview?: boolean; raw_file_id?: string; client_map?: Record<string, string> };
type Result = { imported: number; skipped: number; new_count: number; already_imported: number; error_rows: { row: number; reason: string }[]; unmatched_clients: string[]; headers: string[] };

function line(text: string): string[] | null {
  const out: string[] = []; let field = ""; let quoted = false;
  for (let i = 0; i < text.length; i++) { const c = text[i]; if (c === '"') { if (quoted && text[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted; } else if (c === "," && !quoted) { out.push(field); field = ""; } else field += c; }
  if (quoted) return null; out.push(field); return out;
}

export function importCsvFeed(csv: string, feed: Feed, opts: Options = {}): Result {
  const lines = csv.replace(/\r\n?/g, "\n").split("\n").filter((v) => v.trim());
  if (!lines.length) throw new Error("csv is empty");
  const headers = line(lines[0]); if (!headers) throw new Error("Invalid CSV header");
  const idx = new Map(headers.map((h, i) => [h.trim().toLowerCase(), i]));
  const required = feed === "revenue" ? ["external_id", "client_id", "revenue_usd", "period_month"] : ["external_id", "client_id", "name", "status", "in_scope"];
  const missing = required.filter((h) => !idx.has(h)); if (missing.length) throw new Error(`Missing required ${feed} CSV columns: ${missing.join(", ")}`);
  const get = (cells: string[], key: string) => cells[idx.get(key)!]?.trim() ?? "";
  const d = db(); const client = d.prepare("SELECT id FROM clients WHERE id = ? OR LOWER(name) = LOWER(?)");
  const existing = d.prepare(`SELECT 1 FROM ${feed === "revenue" ? "invoices_costs" : "tasks"} WHERE source_system = 'csv' AND external_id = ? AND COALESCE(superseded, 0) = 0`);
  const rows: { row: number; values: Record<string, unknown>; externalId: string }[] = [];
  const errors: { row: number; reason: string }[] = []; const unmatched = new Set<string>(); let skipped = 0;
  for (let i = 1; i < lines.length; i++) {
    const cells = line(lines[i]); const rowNo = i + 1;
    if (!cells) { skipped++; errors.push({ row: rowNo, reason: "Malformed CSV row" }); continue; }
    const externalId = get(cells, "external_id"); const clientRaw = get(cells, "client_id"); const resolved = opts.client_map?.[clientRaw] ?? (client.get(clientRaw, clientRaw) as { id: string } | undefined)?.id ?? null;
    if (!externalId || !clientRaw || !resolved) { skipped++; if (!resolved && clientRaw) unmatched.add(clientRaw); errors.push({ row: rowNo, reason: !resolved ? `Unknown client: ${clientRaw}` : "Missing external_id or client_id" }); continue; }
    if (feed === "revenue") {
      const revenue = Number(get(cells, "revenue_usd")); const month = get(cells, "period_month"); const contractor = idx.has("contractor_cost_usd") ? Number(get(cells, "contractor_cost_usd")) : 0;
      if (!Number.isFinite(revenue) || revenue < 0 || !/^\d{4}-\d{2}$/.test(month) || !Number.isFinite(contractor) || contractor < 0) { skipped++; errors.push({ row: rowNo, reason: "Invalid revenue, contractor cost, or period_month" }); continue; }
      rows.push({ row: rowNo, externalId, values: { client_id: resolved, revenue_usd: Math.round(revenue * 100) / 100, contractor_cost_usd: Math.round(contractor * 100) / 100, period_month: month } });
    } else {
      const scope = /^(1|true|yes|y)$/i.test(get(cells, "in_scope")) ? 1 : /^(0|false|no|n)$/i.test(get(cells, "in_scope")) ? 0 : -1;
      if (!get(cells, "name") || scope < 0) { skipped++; errors.push({ row: rowNo, reason: "Invalid task name or in_scope" }); continue; }
      const deliverableId = idx.has("deliverable_id") ? get(cells, "deliverable_id") || null : null;
      if (deliverableId && !d.prepare("SELECT 1 FROM deliverables WHERE id = ? AND client_id = ?").get(deliverableId, resolved)) { skipped++; errors.push({ row: rowNo, reason: `Unknown deliverable: ${deliverableId}` }); continue; }
      rows.push({ row: rowNo, externalId, values: { client_id: resolved, name: get(cells, "name").slice(0, 500), status: get(cells, "status").slice(0, 100), in_scope: scope, deliverable_id: deliverableId } });
    }
  }
  const already = rows.filter((r) => existing.get(r.externalId)).length;
  if (!opts.preview) tx(d, () => {
    const stmt = feed === "revenue"
      ? d.prepare(`INSERT INTO invoices_costs (client_id, revenue_usd, contractor_cost_usd, revenue_cents, contractor_cost_cents, period_month, source_system, external_id, raw_file_id, superseded)
          VALUES (?, ?, ?, ?, ?, ?, 'csv', ?, ?, 0) ON CONFLICT(source_system, external_id) DO UPDATE SET client_id=excluded.client_id, revenue_usd=excluded.revenue_usd, contractor_cost_usd=excluded.contractor_cost_usd, revenue_cents=excluded.revenue_cents, contractor_cost_cents=excluded.contractor_cost_cents, period_month=excluded.period_month, raw_file_id=excluded.raw_file_id, superseded=0, updated_at=datetime('now')`)
      : d.prepare(`INSERT INTO tasks (client_id, name, status, in_scope, source_system, external_id, raw_file_id, superseded, deliverable_id)
          VALUES (?, ?, ?, ?, 'csv', ?, ?, 0, ?) ON CONFLICT(source_system, external_id) DO UPDATE SET client_id=excluded.client_id, name=excluded.name, status=excluded.status, in_scope=excluded.in_scope, raw_file_id=excluded.raw_file_id, superseded=0, deliverable_id=excluded.deliverable_id, updated_at=datetime('now')`);
    for (const row of rows) feed === "revenue"
      ? stmt.run(row.values.client_id, row.values.revenue_usd, row.values.contractor_cost_usd, Math.round(Number(row.values.revenue_usd) * 100), Math.round(Number(row.values.contractor_cost_usd) * 100), row.values.period_month, row.externalId, opts.raw_file_id ?? null)
      : stmt.run(row.values.client_id, row.values.name, row.values.status, row.values.in_scope, row.externalId, opts.raw_file_id ?? null, row.values.deliverable_id ?? null);
  });
  return { imported: opts.preview ? 0 : rows.length, skipped, new_count: rows.length - already, already_imported: already, error_rows: errors, unmatched_clients: [...unmatched], headers };
}
