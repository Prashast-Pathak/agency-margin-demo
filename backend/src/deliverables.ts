import { randomUUID } from "node:crypto";
import { db, tx } from "./db.ts";
import { config } from "./config.ts";

const isoDate = (value: unknown): string | null => {
  if (value == null || value === "") return null;
  const s = String(value).slice(0, 10);
  const d = new Date(`${s}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
};

function decorate(row: any) {
  const used = Number((db().prepare(`SELECT COALESCE(SUM(te.hours), 0) AS hours FROM time_entries te
    JOIN tasks t ON t.id = te.task_id AND t.deliverable_id = ?
    WHERE te.client_id = ? AND te.deleted = 0 AND te.superseded = 0`).get(row.id, row.client_id) as any).hours || 0);
  const scope = row.scope_hours == null ? null : Number(row.scope_hours);
  const remaining = scope == null ? null : Math.round((scope - used) * 100) / 100;
  const overdue = Boolean(row.due_date && row.status !== "done" && row.status !== "cancelled" && row.due_date < new Date().toISOString().slice(0, 10));
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const trailingStart = new Date(today.getTime() - 14 * 864e5).toISOString().slice(0, 10);
  const trailing = Number((db().prepare(`SELECT COALESCE(SUM(te.hours), 0) AS hours FROM time_entries te
    JOIN tasks t ON t.id = te.task_id AND t.deliverable_id = ?
    WHERE te.client_id = ? AND te.deleted = 0 AND te.superseded = 0 AND te.logged_at >= ? AND te.logged_at <= ?`).get(row.id, row.client_id, trailingStart, today.toISOString().slice(0, 10)) as any).hours || 0);
  const due = row.due_date ? new Date(`${row.due_date}T00:00:00Z`) : null;
  const daysRemaining = due ? Math.max(0, Math.ceil((due.getTime() - today.getTime()) / 864e5)) : null;
  const pace = trailing / 14;
  const projected = scope == null || daysRemaining == null ? null : Math.round((used + pace * daysRemaining) * 100) / 100;
  const marginImpact = projected == null || scope == null ? 0 : Math.round(Math.max(0, projected - scope) * config.defaultOverageRateUsd * 100) / 100;
  const risk = row.status === "blocked" || overdue || (projected != null && projected > scope) || (remaining != null && remaining < 0) ? "at_risk" : row.status;
  const riskLevel = risk === "at_risk" ? "high" : projected != null && scope != null && projected >= scope * 0.9 ? "medium" : "low";
  const riskReason = row.status === "blocked" ? "Deliverable is blocked." : overdue ? "Due date has passed before completion." : projected != null && scope != null && projected > scope ? `At the trailing pace, this deliverable is projected ${Math.round(projected - scope)} hours over scope.` : null;
  return { ...row, hours_used: Math.round(used * 100) / 100, hours_remaining: remaining, trailing_14d_hours: Math.round(trailing * 100) / 100, projected_hours: projected, margin_impact_usd: marginImpact, risk_level: riskLevel, risk_reason: riskReason, overdue, risk };
}

export function listDeliverables(clientId?: string) {
  const rows = clientId
    ? db().prepare("SELECT * FROM deliverables WHERE client_id = ? ORDER BY due_date IS NULL, due_date, name").all(clientId)
    : db().prepare("SELECT * FROM deliverables ORDER BY due_date IS NULL, due_date, name").all();
  return (rows as any[]).map(decorate);
}

export function createDeliverable(input: any, actor = "Founder") {
  const name = typeof input?.name === "string" ? input.name.trim().slice(0, 240) : "";
  const clientId = typeof input?.client_id === "string" ? input.client_id.trim() : "";
  if (!name || !clientId) throw new Error("name and client_id are required");
  if (!db().prepare("SELECT 1 FROM clients WHERE id = ? AND status != 'churned'").get(clientId)) throw new Error("Unknown client_id");
  const scope = input.scope_hours == null || input.scope_hours === "" ? null : Number(input.scope_hours);
  const budget = input.budget_cents == null || input.budget_cents === "" ? null : Number(input.budget_cents);
  if (scope != null && (!Number.isFinite(scope) || scope < 0)) throw new Error("Invalid scope_hours");
  if (budget != null && (!Number.isInteger(budget) || budget < 0)) throw new Error("Invalid budget_cents");
  const due = isoDate(input.due_date);
  if (input.due_date && !due) throw new Error("Invalid due_date");
  const id = randomUUID();
  const d = db();
  tx(d, () => {
    d.prepare(`INSERT INTO deliverables (id, client_id, name, scope_hours, budget_cents, due_date, owner_staff_id, status, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, clientId, name, scope, budget, due, input.owner_staff_id ? String(input.owner_staff_id).slice(0, 200) : null, ["planned", "in_progress", "at_risk", "blocked", "done", "cancelled"].includes(input.status) ? input.status : "planned", input.source ? String(input.source).slice(0, 80) : "manual");
    d.prepare("INSERT INTO audit_log (entity_type, entity_id, action, actor, details_json) VALUES ('deliverable', ?, 'create', ?, ?)").run(id, actor, JSON.stringify({ client_id: clientId, name }));
  });
  return decorate(d.prepare("SELECT * FROM deliverables WHERE id = ?").get(id));
}

export function updateDeliverable(id: string, input: any, actor = "Founder") {
  const d = db();
  const current = d.prepare("SELECT * FROM deliverables WHERE id = ?").get(id) as any;
  if (!current) throw new Error("Deliverable not found");
  const status = input.status === undefined ? current.status : String(input.status);
  if (!["planned", "in_progress", "at_risk", "blocked", "done", "cancelled"].includes(status)) throw new Error("Invalid status");
  const due = input.due_date === undefined ? current.due_date : isoDate(input.due_date);
  if (input.due_date && !due) throw new Error("Invalid due_date");
  d.prepare(`UPDATE deliverables SET name = ?, scope_hours = ?, budget_cents = ?, due_date = ?, owner_staff_id = ?, status = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(input.name === undefined ? current.name : String(input.name).trim().slice(0, 240), input.scope_hours === undefined ? current.scope_hours : (input.scope_hours == null ? null : Number(input.scope_hours)), input.budget_cents === undefined ? current.budget_cents : (input.budget_cents == null ? null : Number(input.budget_cents)), due, input.owner_staff_id === undefined ? current.owner_staff_id : String(input.owner_staff_id).slice(0, 200), status, id);
  d.prepare("INSERT INTO audit_log (entity_type, entity_id, action, actor, details_json) VALUES ('deliverable', ?, 'update', ?, ?)").run(id, actor, JSON.stringify({ status }));
  return decorate(d.prepare("SELECT * FROM deliverables WHERE id = ?").get(id));
}

export function linkTask(deliverableId: string, taskId: number, actor = "Founder") {
  const d = db();
  if (!d.prepare("SELECT 1 FROM deliverables WHERE id = ?").get(deliverableId)) throw new Error("Deliverable not found");
  if (!d.prepare("SELECT 1 FROM tasks WHERE id = ?").get(taskId)) throw new Error("Task not found");
  d.prepare("UPDATE tasks SET deliverable_id = ?, updated_at = datetime('now') WHERE id = ?").run(deliverableId, taskId);
  d.prepare("INSERT INTO audit_log (entity_type, entity_id, action, actor, details_json) VALUES ('deliverable', ?, 'link_task', ?, ?)").run(deliverableId, actor, JSON.stringify({ task_id: taskId }));
  return { ok: true };
}
