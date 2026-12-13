import { randomUUID } from "node:crypto";
import { db } from "./db.ts";

export type ActionKind = "change_order" | "email" | "reassign" | "reduce_scope" | "absorb" | "snooze" | "resolve";
const kinds = new Set<ActionKind>(["change_order", "email", "reassign", "reduce_scope", "absorb", "snooze", "resolve"]);

function actionDate(value: unknown): string | null {
  if (value == null || value === '') return null;
  const date = String(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) throw new Error('Invalid due_date');
  return date;
}

export function listActions(status?: string) {
  const rows = status && ["open", "in_progress", "done", "snoozed"].includes(status)
    ? db().prepare("SELECT * FROM actions WHERE status = ? ORDER BY due_date IS NULL, due_date, created_at DESC").all(status)
    : db().prepare("SELECT * FROM actions ORDER BY status = 'done', due_date IS NULL, due_date, created_at DESC").all();
  return rows;
}

export function createAction(input: Record<string, unknown>, actor = "Founder") {
  const kind = String(input.kind ?? "");
  if (!kinds.has(kind as ActionKind)) throw new Error("Invalid action kind");
  const subjectType = String(input.subject_type ?? "").trim().slice(0, 40);
  const subjectId = String(input.subject_id ?? "").trim().slice(0, 160);
  if (!subjectType || !subjectId) throw new Error("subject_type and subject_id are required");
  const id = randomUUID();
  const owner = input.owner == null ? null : String(input.owner).trim().slice(0, 120) || null;
  const dueDate = actionDate(input.due_date);
  const note = input.note == null ? null : String(input.note).trim().slice(0, 1000) || null;
  const include = input.include_in_close === true ? 1 : 0;
  const recovered = input.recovered_cents == null ? 0 : Number(input.recovered_cents);
  if (!Number.isInteger(recovered) || recovered < 0) throw new Error("recovered_cents must be a non-negative integer");
  db().prepare(`INSERT INTO actions (id, subject_type, subject_id, kind, owner, due_date, status, created_from_rule, note, include_in_close, recovered_cents)
    VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`).run(id, subjectType, subjectId, kind, owner, dueDate, String(input.created_from_rule ?? "manual").slice(0, 200), note, include, recovered);
  db().prepare("INSERT INTO audit_log (entity_type, entity_id, action, actor, details_json) VALUES ('action', ?, 'create', ?, ?)")
    .run(id, actor, JSON.stringify({ subject_type: subjectType, subject_id: subjectId, kind }));
  return db().prepare("SELECT * FROM actions WHERE id = ?").get(id);
}

export function updateAction(id: string, input: Record<string, unknown>, actor = "Founder") {
  const current = db().prepare("SELECT * FROM actions WHERE id = ?").get(id) as any;
  if (!current) throw new Error("Action not found");
  const status = input.status === undefined ? current.status : String(input.status);
  if (!["open", "in_progress", "done", "snoozed"].includes(status)) throw new Error("Invalid action status");
  const owner = input.owner === undefined ? current.owner : (String(input.owner).trim().slice(0, 120) || null);
  const note = input.note === undefined ? current.note : (String(input.note).trim().slice(0, 1000) || null);
  const dueDate = input.due_date === undefined ? current.due_date : actionDate(input.due_date);
  const include = input.include_in_close === undefined ? current.include_in_close : (input.include_in_close === true ? 1 : 0);
  const recovered = input.recovered_cents === undefined ? current.recovered_cents : Number(input.recovered_cents);
  if (!Number.isInteger(recovered) || recovered < 0) throw new Error("recovered_cents must be a non-negative integer");
  db().prepare("UPDATE actions SET status = ?, owner = ?, note = ?, include_in_close = ?, recovered_cents = ?, due_date = ?, updated_at = datetime('now') WHERE id = ?")
    .run(status, owner, note, include, recovered, dueDate, id);
  db().prepare("INSERT INTO audit_log (entity_type, entity_id, action, actor, details_json) VALUES ('action', ?, 'update', ?, ?)")
    .run(id, actor, JSON.stringify({ status }));
  return db().prepare("SELECT * FROM actions WHERE id = ?").get(id);
}
