import { db } from "./db.ts";
import { config } from "./config.ts";
import { log } from "./log.ts";
import { createHash } from "node:crypto";
import { raiseAlert } from "./alerts.ts";

export type ApproveEmailIn = { idempotency_key: string; brief_id?: number; client_id?: string; to: string; subject: string; body: string; approved_by: string };

const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

export function validateApproval(b: any): ApproveEmailIn {
  const err = (m: string) => { throw Object.assign(new Error(m), { status: 400 }); };
  if (!b || typeof b !== "object") err("JSON body required");
  const to = String(b.to ?? "").trim();
  if (!EMAIL_RE.test(to)) err("`to` must be a single valid email address");
  const subject = String(b.subject ?? "").trim();
  const body = String(b.body ?? "").trim();
  if (!subject || subject.length > 300 || /[\r\n]/.test(subject)) err("`subject` required (single line, <=300 chars)");
  if (!body || body.length > 10_000) err("`body` required (<=10000 chars)");
  const approved_by = String(b.approved_by ?? "").trim();
  if (!approved_by) err("`approved_by` required: a human must explicitly approve");
  if (b.client_id && !db().prepare("SELECT 1 FROM clients WHERE id = ?").get(String(b.client_id))) err("unknown client_id");
  if (b.brief_id != null && !db().prepare("SELECT 1 FROM briefs WHERE id = ?").get(Number(b.brief_id))) err("unknown brief_id");
  const key = String(b.idempotency_key ?? "");
  if (!/^[A-Za-z0-9._:-]{8,100}$/.test(key)) err("`idempotency_key` required: 8-100 chars [A-Za-z0-9._:-], one per draft");
  return { idempotency_key: key, brief_id: b.brief_id ? Number(b.brief_id) : undefined, client_id: b.client_id ? String(b.client_id) : undefined, to, subject, body, approved_by };
}

const hashPayload = (e: ApproveEmailIn) => createHash("sha256").update(JSON.stringify([e.to, e.subject, e.body])).digest("hex");

export class ConflictError extends Error { status = 409; }

/**
 * Sends via EMAIL_WEBHOOK_URL (e.g. your Resend/Postmark/SES relay) or just logs it. Always audited.
 * - One idempotency key per draft. The audit row is claimed BEFORE sending (unique index), so a double-click
 *   or client retry returns the first result instead of sending twice. The key is forwarded to the relay too.
 * - The key is bound to the payload: reusing it with a different recipient/subject/body is a 409.
 * - A 'failed' send can be retried with the same key (re-claimed atomically). Rows stuck in 'sending'
 *   (process died mid-send) are swept to 'unknown' and alerted, never auto-resent.
 */
export async function approveAndSend(e: ApproveEmailIn) {
  const d = db();
  const key = e.idempotency_key;
  const hash = hashPayload(e);
  const existing = () => d.prepare("SELECT id, status, error_message, payload_hash FROM email_log WHERE idempotency_key = ?").get(key) as any;
  let id: number;
  let prev = existing();
  if (prev && prev.payload_hash && prev.payload_hash !== hash) throw new ConflictError("idempotency_key was already used for a different email");
  if (prev && prev.status === "failed") {
    const re = d.prepare("UPDATE email_log SET status = 'sending', error_message = NULL WHERE id = ? AND status = 'failed'").run(prev.id);
    if (Number(re.changes) === 0) { prev = existing(); return { id: prev.id, status: prev.status, error: prev.error_message, duplicate: true }; }
    id = prev.id;
  } else if (prev) {
    return { id: prev.id, status: prev.status, error: prev.error_message, duplicate: true };
  } else {
    try {
      id = Number(d.prepare(`INSERT INTO email_log (idempotency_key, payload_hash, brief_id, client_id, recipient, subject, body, approved_by, status)
        VALUES (?,?,?,?,?,?,?,?, 'sending')`).run(key, hash, e.brief_id ?? null, e.client_id ?? null, e.to, e.subject, e.body, e.approved_by).lastInsertRowid);
    } catch (x) {
      const p = existing(); // lost a race with a concurrent identical request
      if (p) return { id: p.id, status: p.status, error: p.error_message, duplicate: true };
      throw x;
    }
  }
  let status = "logged"; let error: string | null = null;
  if (config.emailWebhookUrl) {
    try {
      const r = await fetch(config.emailWebhookUrl, {
        method: "POST", signal: AbortSignal.timeout(15_000),
        headers: { "content-type": "application/json", "idempotency-key": key },
        body: JSON.stringify({ from: config.emailFrom, to: e.to, subject: e.subject, text: e.body }),
      });
      status = r.ok ? "sent" : "failed";
      if (!r.ok) error = `HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`;
    } catch (x) { status = "failed"; error = String(x).slice(0, 200); }
  }
  d.prepare("UPDATE email_log SET status = ?, error_message = ? WHERE id = ?").run(status, error, id);
  log.info("scope email approved", { id, status });
  return { id, status, error, duplicate: false };
}

/** Rows left in 'sending' by a crashed process: outcome unknown, so flag for a human instead of resending. */
export async function sweepStuckEmails() {
  const rows = db().prepare(`UPDATE email_log SET status = 'unknown', error_message = 'process exited mid-send; verify with relay before resending'
    WHERE status = 'sending' AND created_at < datetime('now', '-5 minutes') RETURNING id`).all() as { id: number }[];
  if (rows.length) await raiseAlert("email_outcome_unknown", `${rows.length} approved email(s) have unknown delivery status (ids ${rows.map((r) => r.id).join(", ")})`);
  return rows.length;
}
