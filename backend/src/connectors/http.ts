import { AsyncLocalStorage } from "node:async_hooks";

/** `revoked: true` = the provider rejected our grant; `false` = we simply have no usable token right now. */
export class AuthRevokedError extends Error {
  provider: string; revoked: boolean;
  constructor(provider: string, detail: string, revoked = true) {
    super(`${provider} authorization ${revoked ? "revoked" : "unavailable"}: ${detail}`);
    this.provider = provider; this.revoked = revoked;
  }
}
export class DeadlineError extends Error {}

// Per-sync deadline: every outbound request in a sync checks it, so no sync can run unbounded.
const deadlineStore = new AsyncLocalStorage<number>();
export const withDeadline = <T>(ms: number, fn: () => Promise<T>) => deadlineStore.run(Date.now() + ms, fn);
function checkDeadline() {
  const d = deadlineStore.getStore();
  if (d && Date.now() > d) throw new DeadlineError("sync deadline exceeded");
}

/** Guards a pagination loop: caps pages and stops on a repeated cursor (providers that loop forever). */
export function pageGuard(max = 500) {
  const seen = new Set<string>(); let n = 0;
  return (cursor: string | number | null | undefined): boolean => {
    if (cursor == null || cursor === "") return false;
    const k = String(cursor);
    if (seen.has(k)) throw new Error(`pagination loop detected at cursor ${k.slice(0, 120)}`);
    if (++n > max) throw new Error(`pagination exceeded ${max} pages`);
    seen.add(k); return true;
  };
}
export class HttpError extends Error {
  status: number; body: string;
  constructor(status: number, body: string, url: string) { super(`HTTP ${status} on ${url}: ${body.slice(0, 300)}`); this.status = status; this.body = body; }
}

/** fetch with timeout + exponential backoff on 429/5xx (honours Retry-After). */
export async function request(url: string, init: RequestInit = {}, tries = 5): Promise<Response> {
  let delay = 1000;
  for (let i = 0; ; i++) {
    checkDeadline();
    let res: Response | null = null;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      if (i >= tries - 1) throw e;
    }
    if (res) {
      if (res.ok) return res;
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || i >= tries - 1) throw new HttpError(res.status, await res.text(), url);
      const ra = Number(res.headers.get("retry-after"));
      if (Number.isFinite(ra) && ra > 0) delay = Math.min(ra * 1000, 60_000);
    }
    await new Promise((r) => setTimeout(r, delay + Math.random() * 250));
    delay = Math.min(delay * 2, 30_000);
  }
}

export async function getJson<T = any>(url: string, headers: Record<string, string>): Promise<T> {
  return (await request(url, { headers: { accept: "application/json", ...headers } })).json() as Promise<T>;
}

export type TokenSet = { access_token: string; refresh_token?: string | null; expires_in?: number | null };

/** Standard OAuth2 token endpoint call. invalid_grant => AuthRevokedError. */
export async function tokenRequest(
  provider: string, url: string, params: Record<string, string>,
  opts: { basicAuth?: [string, string]; jsonBody?: boolean } = {},
): Promise<TokenSet> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (opts.basicAuth) headers.authorization = "Basic " + Buffer.from(opts.basicAuth.join(":")).toString("base64");
  let body: string;
  if (opts.jsonBody) { headers["content-type"] = "application/json"; body = JSON.stringify(params); }
  else { headers["content-type"] = "application/x-www-form-urlencoded"; body = new URLSearchParams(params).toString(); }
  try {
    // Single attempt: auth codes and rotating refresh tokens are single-use, so a blind retry after a lost
    // response would present an already-consumed token and look like a revocation.
    const res = await request(url, { method: "POST", headers, body }, 1);
    return await res.json() as TokenSet;
  } catch (e) {
    if (e instanceof HttpError && (e.status === 400 || e.status === 401) && /invalid_grant|invalid_token|revoked|unauthorized/i.test(e.body))
      throw new AuthRevokedError(provider, e.body.slice(0, 200));
    throw e;
  }
}
