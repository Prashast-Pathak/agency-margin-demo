import { db } from "./db.ts";
import { config } from "./config.ts";
import { log } from "./log.ts";

export async function raiseAlert(kind: string, message: string) {
  const d = db();
  // De-dupe: same alert within 6h is not re-sent.
  const recent = d.prepare(
    "SELECT id FROM alerts WHERE kind = ? AND message = ? AND created_at > datetime('now','-6 hours')"
  ).get(kind, message);
  if (recent) return;
  const { lastInsertRowid } = d.prepare("INSERT INTO alerts(kind, message) VALUES (?, ?)").run(kind, message);
  log.warn("alert", { kind, message });
  if (!config.alertWebhookUrl) return;
  try {
    const r = await fetch(config.alertWebhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: `[${kind}] ${message}` }), // Slack-compatible
      signal: AbortSignal.timeout(10_000),
    });
    if (r.ok) d.prepare("UPDATE alerts SET delivered = 1 WHERE id = ?").run(lastInsertRowid);
  } catch (e) { log.error("alert delivery failed", { err: String(e) }); }
}
