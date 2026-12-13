import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.ts";
import { db, tx } from "./db.ts";
import { seal } from "./crypto.ts";

export type RawFileResult = { id: string; sha256: string; duplicate: boolean; status: string };

export function recordRawPayload(payload: unknown, feed: string, originalName: string, actor: string): RawFileResult {
  return recordRawCsv(JSON.stringify(payload), originalName, actor, feed);
}

export function recordRawCsv(csv: string, originalName: string | null, actor: string, feed = "csv"): RawFileResult {
  const d = db();
  const sha256 = createHash("sha256").update(csv.replace(/\r\n?/g, "\n"), "utf8").digest("hex");
  const existing = d.prepare("SELECT id, status FROM raw_files WHERE sha256 = ?").get(sha256) as { id: string; status: string } | undefined;
  if (existing) {
    d.prepare("INSERT INTO audit_log (entity_type, entity_id, action, actor, details_json) VALUES ('raw_file', ?, 'duplicate_ignored', ?, ?)")
      .run(existing.id, actor, JSON.stringify({ sha256 }));
    return { id: existing.id, sha256, duplicate: true, status: existing.status };
  }
  const id = randomUUID();
  mkdirSync(config.rawStoreDir, { recursive: true });
  const storedPath = join(config.rawStoreDir, `${id}.sealed`);
  writeFileSync(storedPath, seal(csv)!, { mode: 0o600, flag: "wx" });
  tx(d, () => {
    d.prepare(`INSERT INTO raw_files (id, sha256, feed, original_name, size, stored_path, status, actor)
      VALUES (?, ?, ?, ?, ?, ?, 'received', ?)`).run(id, sha256, feed, originalName, Buffer.byteLength(csv, "utf8"), storedPath, actor);
    d.prepare("INSERT INTO audit_log (entity_type, entity_id, action, actor, details_json) VALUES ('raw_file', ?, 'received', ?, ?)")
      .run(id, actor, JSON.stringify({ sha256, size: Buffer.byteLength(csv, "utf8"), feed }));
  });
  return { id, sha256, duplicate: false, status: "received" };
}

export function stageRawCsv(rawFileId: string, csv: string, reviewReason = "CSV import requires review before approval"): { rows: number; review_item_id: number } {
  const d = db();
  const lines = csv.replace(/\r\n?/g, "\n").split("\n").filter((line) => line.trim().length > 0);
  const rowIds: number[] = [];
  tx(d, () => {
    const insert = d.prepare(`INSERT OR IGNORE INTO staging_rows
      (raw_file_id, row_no, original_json, normalized_json, entity_key, confidence, status, issues_json)
      VALUES (?, ?, ?, ?, ?, ?, 'review', ?)`);
    for (let i = 1; i < lines.length; i++) {
      const rowNo = i + 1;
      const original = JSON.stringify({ csv_line: lines[i] });
      const normalized = JSON.stringify({ csv_line: lines[i].trim() });
      insert.run(rawFileId, rowNo, original, normalized, null, 0, JSON.stringify([reviewReason]));
      const row = d.prepare("SELECT id FROM staging_rows WHERE raw_file_id = ? AND row_no = ?").get(rawFileId, rowNo) as { id: number };
      rowIds.push(row.id);
      d.prepare("INSERT INTO transformations (staging_row_id, field, original, normalized, rule, confidence) VALUES (?, 'csv_line', ?, ?, 'trim', 1)")
        .run(row.id, lines[i], lines[i].trim());
    }
    const item = d.prepare(`INSERT INTO review_items (kind, staging_row_ids_json, question, options_json)
      VALUES ('csv_import', ?, ?, '[]')`).run(JSON.stringify(rowIds), `${reviewReason}. Review validation results and approve the exact file to promote it.`);
    d.prepare("UPDATE raw_files SET status = 'staged' WHERE id = ?").run(rawFileId);
    (stageRawCsv as any)._lastReviewId = Number(item.lastInsertRowid);
  });
  return { rows: rowIds.length, review_item_id: Number((stageRawCsv as any)._lastReviewId) };
}

export function stageRawPayload(rawFileId: string, records: unknown[], kind: string, reviewReason = "Provider records require review before approval") {
  const d = db(); const rowIds: number[] = [];
  tx(d, () => {
    const insert = d.prepare(`INSERT OR IGNORE INTO staging_rows
      (raw_file_id, row_no, original_json, normalized_json, entity_key, confidence, status, issues_json)
      VALUES (?, ?, ?, ?, ?, ?, 'review', ?)`);
    records.forEach((record, index) => {
      const original = JSON.stringify(record);
      insert.run(rawFileId, index + 1, original, JSON.stringify({}), null, 0, JSON.stringify([reviewReason]));
      const row = d.prepare("SELECT id FROM staging_rows WHERE raw_file_id = ? AND row_no = ?").get(rawFileId, index + 1) as { id: number };
      rowIds.push(row.id);
      d.prepare("INSERT INTO transformations (staging_row_id, field, original, normalized, rule, confidence) VALUES (?, '*', ?, '{}', 'provider_payload_staged', 1)").run(row.id, original);
    });
    const item = d.prepare(`INSERT INTO review_items (kind, staging_row_ids_json, question, options_json)
      VALUES (?, ?, ?, '[]')`).run(`${kind}_sync`, JSON.stringify(rowIds), `${reviewReason}. Review the grouped provider payload before it changes canonical reporting.`);
    d.prepare("UPDATE raw_files SET status = 'staged' WHERE id = ?").run(rawFileId);
    (stageRawPayload as any)._lastReviewId = Number(item.lastInsertRowid);
  });
  return { rows: rowIds.length, review_item_id: Number((stageRawPayload as any)._lastReviewId) };
}

export function approveRawFile(rawFileId: string, actor: string) {
  const d = db();
  tx(d, () => {
    d.prepare("UPDATE staging_rows SET status = 'approved' WHERE raw_file_id = ? AND status IN ('review','auto')").run(rawFileId);
    const pending = d.prepare("SELECT id, staging_row_ids_json FROM review_items WHERE decision IS NULL").all() as { id: number; staging_row_ids_json: string }[];
    const rawForRow = d.prepare("SELECT raw_file_id FROM staging_rows WHERE id = ?");
    const closeReview = d.prepare("UPDATE review_items SET decision = 'approved', decided_by = ?, decided_at = datetime('now') WHERE id = ?");
    for (const item of pending) {
      const ids = JSON.parse(item.staging_row_ids_json) as number[];
      const linked = ids.length > 0 && (rawForRow.get(ids[0]) as { raw_file_id: string } | undefined)?.raw_file_id === rawFileId;
      if (linked) closeReview.run(actor, item.id);
    }
    d.prepare("UPDATE raw_files SET status = 'approved' WHERE id = ?").run(rawFileId);
    d.prepare("INSERT INTO audit_log (entity_type, entity_id, action, actor, details_json) VALUES ('raw_file', ?, 'approved', ?, '{}')").run(rawFileId, actor);
  });
}

export function rejectRawFile(rawFileId: string, actor: string) {
  const d = db();
  tx(d, () => {
    const raw = d.prepare("SELECT status FROM raw_files WHERE id = ?").get(rawFileId) as { status: string } | undefined;
    if (!raw) throw new Error("Raw file not found");
    if (!["staged", "held"].includes(raw.status)) throw new Error("Only pending imports can be rejected");
    const pending = d.prepare("SELECT id, staging_row_ids_json FROM review_items WHERE decision IS NULL").all() as { id: number; staging_row_ids_json: string }[];
    const lookup = d.prepare("SELECT raw_file_id FROM staging_rows WHERE id = ?");
    let closed = 0;
    for (const item of pending) {
      const ids = JSON.parse(item.staging_row_ids_json) as number[];
      if (!ids.length || !ids.every((id) => (lookup.get(id) as any)?.raw_file_id === rawFileId)) continue;
      d.prepare("UPDATE review_items SET decision = 'rejected', decided_by = ?, decided_at = datetime('now') WHERE id = ?").run(actor, item.id);
      closed++;
    }
    if (!closed) throw new Error("No pending review for this file");
    d.prepare("UPDATE staging_rows SET status = 'rejected' WHERE raw_file_id = ? AND status IN ('review','auto')").run(rawFileId);
    d.prepare("UPDATE raw_files SET status = 'held' WHERE id = ?").run(rawFileId);
    d.prepare("INSERT INTO audit_log (entity_type, entity_id, action, actor, details_json) VALUES ('raw_file', ?, 'rejected', ?, '{}')").run(rawFileId, actor);
  });
}

export function listReviewItems(limit = 100) {
  const rawId = db().prepare("SELECT raw_file_id FROM staging_rows WHERE id = ?");
  return db().prepare(`SELECT id, kind, staging_row_ids_json, question, options_json, decided_by, decision, decided_at
    FROM review_items WHERE decision IS NULL ORDER BY id DESC LIMIT ?`).all(Math.max(1, Math.min(limit, 200))).map((row: any) => ({
      ...row, staging_row_ids: JSON.parse(row.staging_row_ids_json), options: JSON.parse(row.options_json), raw_file_id: (rawId.get(JSON.parse(row.staging_row_ids_json)[0]) as { raw_file_id: string } | undefined)?.raw_file_id ?? null, staging_row_ids_json: undefined, options_json: undefined,
    }));
}

export function undoRawFile(rawFileId: string, actor: string) {
  const d = db();
  tx(d, () => {
    d.prepare("UPDATE staging_rows SET status = 'superseded' WHERE raw_file_id = ? AND status != 'superseded'").run(rawFileId);
    d.prepare("UPDATE time_entries SET superseded = 1, deleted = 1, updated_at = datetime('now') WHERE raw_file_id = ? AND superseded = 0").run(rawFileId);
    const history = d.prepare("SELECT previous_json FROM canonical_history WHERE entity_type = 'time_entry' AND raw_file_id = ? ORDER BY id").all(rawFileId) as { previous_json: string }[];
    const restore = d.prepare(`UPDATE time_entries SET client_id = ?, project_id = ?, user_id = ?, task_id = ?, hours = ?, billable = ?,
      hourly_cost_usd = ?, source_system = ?, external_id = ?, logged_at = ?, is_tagged = ?, deleted = ?, missing_since = ?,
      updated_at = datetime('now'), raw_file_id = ?, staging_row_id = ?, superseded = ?, hourly_cost_cents = ? WHERE id = ? AND raw_file_id = ?`);
    for (const item of history) {
      const previous = JSON.parse(item.previous_json) as Record<string, unknown>;
      restore.run(previous.client_id ?? null, previous.project_id ?? null, previous.user_id ?? null, previous.task_id ?? null,
        previous.hours, previous.billable, previous.hourly_cost_usd, previous.source_system, previous.external_id, previous.logged_at,
        previous.is_tagged, previous.deleted, previous.missing_since ?? null, previous.raw_file_id ?? null, previous.staging_row_id ?? null,
        previous.superseded ?? 0, previous.hourly_cost_cents ?? Math.round(Number(previous.hourly_cost_usd) * 100), previous.id, rawFileId);
    }
    d.prepare("UPDATE invoices_costs SET superseded = 1, updated_at = datetime('now') WHERE raw_file_id = ? AND superseded = 0").run(rawFileId);
    d.prepare("UPDATE tasks SET superseded = 1, updated_at = datetime('now') WHERE raw_file_id = ? AND superseded = 0").run(rawFileId);
    d.prepare("UPDATE raw_files SET status = 'superseded' WHERE id = ?").run(rawFileId);
    d.prepare("INSERT INTO audit_log (entity_type, entity_id, action, actor, details_json) VALUES ('raw_file', ?, 'undo_import', ?, '{}')").run(rawFileId, actor);
  });
}
