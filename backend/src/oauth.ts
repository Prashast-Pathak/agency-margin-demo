import { randomBytes } from "node:crypto";
import { db, nowIso } from "./db.ts";
import { seal, unseal } from "./crypto.ts";
import { config } from "./config.ts";
import { getConnector, CONNECTORS } from "./connectors/index.ts";
import { AuthRevokedError, type TokenSet } from "./connectors/http.ts";
import { raiseAlert } from "./alerts.ts";
import { log } from "./log.ts";
import { withLock } from "./jobs/lock.ts";

export type TokenRow = { provider: string; access_token: string | null; refresh_token: string | null; expires_at: string | null; status: string };

export const redirectUri = (provider: string) => `${config.publicBaseUrl}/api/integrations/${provider}/callback`;

export function storeTokens(provider: string, t: TokenSet) {
  const expires = t.expires_in ? new Date(Date.now() + t.expires_in * 1000).toISOString() : null;
  const prev = getTokenRow(provider);
  db().prepare(`
    INSERT INTO oauth_tokens (provider, access_token, refresh_token, expires_at, status, updated_at)
    VALUES (?, ?, ?, ?, 'Connected', datetime('now'))
    ON CONFLICT (provider) DO UPDATE SET access_token = excluded.access_token,
      refresh_token = excluded.refresh_token, expires_at = excluded.expires_at, status = 'Connected', updated_at = datetime('now')`)
    // Some providers (Xero, QBO) rotate refresh tokens; keep the old one only if a new one wasn't issued.
    .run(provider, seal(t.access_token), seal(t.refresh_token ?? unseal(prev?.refresh_token) ?? null), expires);
}

export function getTokenRow(provider: string): TokenRow | undefined {
  return db().prepare("SELECT * FROM oauth_tokens WHERE provider = ?").get(provider) as TokenRow | undefined;
}

export async function markDisconnected(provider: string, reason: string) {
  db().prepare(`INSERT INTO oauth_tokens (provider, status) VALUES (?, 'Disconnected')
                ON CONFLICT (provider) DO UPDATE SET status = 'Disconnected', updated_at = datetime('now')`).run(provider);
  await raiseAlert("integration_disconnected", `${provider} disconnected: ${reason}. Reconnect from the dashboard.`);
}

/** Begin OAuth: returns the provider's consent URL (state is single-use, 15 min TTL). */
export function beginReconnect(provider: string): { authorize_url?: string; connected?: boolean } {
  const c = getConnector(provider);
  if (!c) throw new Error(`Unknown provider ${provider}`);
  if (!c.isConfigured()) throw new Error(`${provider} is not configured (missing env credentials)`);
  if (!c.usesOAuth) {
    storeTokens(provider, { access_token: config.env("TOGGL_API_TOKEN") });
    return { connected: true };
  }
  const state = randomBytes(24).toString("hex");
  db().prepare("DELETE FROM oauth_states WHERE created_at < datetime('now','-15 minutes')").run();
  db().prepare("INSERT INTO oauth_states (state, provider) VALUES (?, ?)").run(state, provider);
  return { authorize_url: c.authorizeUrl(state, redirectUri(provider)) };
}

export async function completeReconnect(provider: string, code: string, state: string) {
  const row = db().prepare(
    "DELETE FROM oauth_states WHERE state = ? AND provider = ? AND created_at >= datetime('now','-15 minutes') RETURNING state"
  ).get(state, provider);
  if (!row) throw new Error("Invalid or expired OAuth state");
  const c = getConnector(provider)!;
  storeTokens(provider, await c.exchangeCode(code, redirectUri(provider)));
  log.info("oauth connected", { provider });
}

/** Returns a valid access token, refreshing if within 10 min of expiry. Throws if disconnected. */
export async function getAccessToken(provider: string): Promise<string> {
  const row = getTokenRow(provider);
  // 'Error' = last refresh hit a transient failure: retry the refresh instead of giving up.
  if (!row || row.status === "Disconnected" || !row.access_token) throw new AuthRevokedError(provider, "not connected", false);
  const expiring = row.expires_at && new Date(row.expires_at).getTime() - Date.now() < 10 * 60_000;
  if (expiring || row.status === "Error") {
    await refreshProvider(provider);
    const fresh = getTokenRow(provider);
    if (!fresh || fresh.status !== "Connected") throw new AuthRevokedError(provider, `token status ${fresh?.status}`, false);
    return unseal(fresh.access_token)!;
  }
  return unseal(row.access_token)!;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Single-flight refresh, across processes. Providers that rotate refresh tokens (Xero, QuickBooks)
 * invalidate the old one on use, so two concurrent refreshes would make the loser see invalid_grant.
 * Inside the lock we re-read the row and skip if someone else already refreshed.
 */
async function refreshProvider(provider: string) {
  const c = getConnector(provider)!;
  if (!c.usesOAuth) return;
  const before = getTokenRow(provider)?.refresh_token ?? null;
  for (let attempt = 0; attempt < 20; attempt++) {
    const r = await withLock(`refresh:${provider}`, async () => {
      const row = getTokenRow(provider);
      if (!row || row.status === "Disconnected") return "gone";
      if (row.refresh_token !== before && row.status === "Connected") return "done-by-other";
      const rt = unseal(row.refresh_token);
      if (!rt) return "no-refresh-token";
      try {
        storeTokens(provider, await c.refresh(rt));
        return "refreshed";
      } catch (e) {
        if (e instanceof AuthRevokedError && e.revoked) {
          // Only disconnect if the token we used is still the stored one (nobody rotated it meanwhile).
          if (getTokenRow(provider)?.refresh_token === row.refresh_token) await markDisconnected(provider, "refresh token revoked");
          throw e;
        }
        db().prepare("UPDATE oauth_tokens SET status = 'Error', updated_at = datetime('now') WHERE provider = ?").run(provider);
        await raiseAlert("token_refresh_failed", `${provider} token refresh failed: ${String(e).slice(0, 200)}`);
        throw e;
      }
    }, "busy" as const);
    if (r !== "busy") return r;
    await sleep(500); // another process is refreshing; wait, then re-check
  }
  throw new Error(`${provider}: timed out waiting for concurrent token refresh`);
}

/** Cron (every 45 min): proactively refresh every connected token that expires within the next hour. */
export async function refreshAllTokens() {
  const rows = db().prepare("SELECT * FROM oauth_tokens WHERE status IN ('Connected','Error')").all() as TokenRow[];
  const results: Record<string, string> = {};
  for (const r of rows) {
    if (!CONNECTORS[r.provider]?.usesOAuth) { results[r.provider] = "skipped"; continue; }
    const soon = !r.expires_at || new Date(r.expires_at).getTime() - Date.now() < 60 * 60_000;
    if (!soon && r.status === "Connected") { results[r.provider] = "fresh"; continue; }
    try { results[r.provider] = String(await refreshProvider(r.provider)); }
    catch (e) { results[r.provider] = e instanceof AuthRevokedError && e.revoked ? "disconnected" : "error"; }
  }
  log.info("token refresh run", { results, at: nowIso() });
  return results;
}
