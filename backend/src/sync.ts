import { db, nowIso, localDate } from "./db.ts";
import { getConnector } from "./connectors/index.ts";
import { AuthRevokedError, withDeadline } from "./connectors/http.ts";
import { getAccessToken, markDisconnected } from "./oauth.ts";
import { reattributeUntagged } from "./ingest.ts";
import { recordRawPayload, stageRawPayload } from "./staging.ts";
import { raiseAlert } from "./alerts.ts";
import { withLock } from "./jobs/lock.ts";
import { log } from "./log.ts";

export type SyncKind = "poll" | "webhook" | "reconcile";

const OVERLAP_MS = 10 * 60_000;            // re-read 10 min of history every poll (clock skew, late commits)
const RECONCILE_LOOKBACK_DAYS = 35;        // nightly: full current month + margin for late edits
const SYNC_DEADLINE_MS = 20 * 60_000;      // hard cap per provider sync

function lastSuccess(provider: string): string | null {
  const r = db().prepare(
    "SELECT last_synced_at FROM sync_runs WHERE source_system = ? AND status = 'success' ORDER BY id DESC LIMIT 1"
  ).get(provider) as { last_synced_at: string } | undefined;
  return r?.last_synced_at ?? null;
}

export async function syncProvider(provider: string, kind: SyncKind = "poll") {
  const c = getConnector(provider);
  if (!c) throw new Error(`Unknown provider ${provider}`);
  return withLock(`sync:${provider}`, async () => {
    const startedAt = nowIso();
    const runId = db().prepare("INSERT INTO sync_runs (source_system, kind, status) VALUES (?, ?, 'running')")
      .run(provider, kind).lastInsertRowid;
    let since: string;
    const prev = lastSuccess(provider);
    if (kind === "reconcile" || !prev) since = new Date(Date.now() - RECONCILE_LOOKBACK_DAYS * 864e5).toISOString();
    else since = new Date(new Date(prev).getTime() - OVERLAP_MS).toISOString();
    try {
      const res = await withDeadline(SYNC_DEADLINE_MS, async () => {
        const token = await getAccessToken(provider);
        // Reconcile prefers a complete logged-date window so upstream deletions can be detected.
        if (kind === "reconcile" && c.fetchWindow) {
          const fromDate = localDate(new Date(Date.now() - RECONCILE_LOOKBACK_DAYS * 864e5));
          const win = await c.fetchWindow(token, fromDate);
          const inc = await c.fetchSince(token, since); // tasks/invoices still come from the incremental pull
          return { ...inc, time: win.time, complete_time_from: win.complete_time_from };
        }
        return c.fetchSince(token, since);
      });
      const payload = { time: res.time ?? [], tasks: res.tasks ?? [], invoices: res.invoices ?? [], deleted_invoice_prefixes: res.deleted_invoice_prefixes ?? [], complete_time_from: res.complete_time_from ?? null };
      const total = payload.time.length + payload.tasks.length + payload.invoices.length;
      const raw = recordRawPayload(payload, provider, `${provider}-${startedAt}.json`, "provider-sync");
      if (!raw.duplicate) {
        if (payload.time.length) stageRawPayload(raw.id, payload.time, "time", `${provider} time records require review before approval`);
        if (payload.tasks.length) stageRawPayload(raw.id, payload.tasks, "tasks", `${provider} task records require review before approval`);
        if (payload.invoices.length) stageRawPayload(raw.id, payload.invoices, "revenue", `${provider} revenue records require review before approval`);
      }
      const n = total; const skipped = 0; const tombstoned = 0;
      db().prepare("UPDATE sync_runs SET status = 'success', records = ?, last_synced_at = ?, error_message = ? WHERE id = ?")
        .run(n, startedAt, skipped ? `${skipped} malformed records skipped` : null, runId);
      if (skipped) await raiseAlert("sync_skipped_records", `${provider}: ${skipped} malformed records skipped`);
      log.info("sync staged", { provider, kind, records: n, skipped, tombstoned, since });
      return { provider, status: "success", records: n, skipped, tombstoned };
    } catch (e) {
      const msg = String((e as Error).message ?? e).slice(0, 500);
      db().prepare("UPDATE sync_runs SET status = 'error', error_message = ? WHERE id = ?").run(msg, runId);
      if (e instanceof AuthRevokedError) { if (e.revoked) await markDisconnected(provider, msg); }
      else {
        // Alert on 3 consecutive failures, not on every blip.
        const recent = db().prepare("SELECT status FROM sync_runs WHERE source_system = ? ORDER BY id DESC LIMIT 3").all(provider) as { status: string }[];
        if (recent.length === 3 && recent.every((r) => r.status === "error")) await raiseAlert("sync_failing", `${provider} sync failed 3x: ${msg}`);
      }
      log.error("sync failed", { provider, kind, err: msg });
      return { provider, status: "error", error: msg };
    }
  }, { provider, status: "skipped", reason: "already running" });
}

/** On startup: runs left 'running' by a crashed process are closed out so health is accurate. */
export function closeAbandonedRuns() {
  return Number(db().prepare(`UPDATE sync_runs SET status = 'error', error_message = 'abandoned (process exited mid-sync)'
    WHERE status = 'running' AND started_at < datetime('now', '-25 minutes')`).run().changes);
}

export function connectedProviders(): string[] {
  // Error/expired integrations are intentionally paused. The OAuth refresh or an explicit
  // reconnect can move them back to Connected; polling them every scheduler tick only creates
  // noisy failures and can trigger provider rate limits.
  return (db().prepare("SELECT provider FROM oauth_tokens WHERE status = 'Connected'").all() as { provider: string }[])
    .map((r) => r.provider).filter((p) => getConnector(p));
}

export async function syncAll(kind: SyncKind = "poll") {
  const out = [];
  for (const p of connectedProviders()) out.push(await syncProvider(p, kind));
  return out;
}
