import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { config, ROOT, startupConfigErrors } from "./config.ts";
import { db, tx, currentPeriod } from "./db.ts";
import { getDashboard } from "./dashboard.ts";
import { getOnboarding, updateOnboarding } from "./onboarding.ts";
import { beginReconnect, completeReconnect } from "./oauth.ts";
import { syncAll, syncProvider, closeAbandonedRuns } from "./sync.ts";
import { getDataQuality } from "./quality.ts";
import { runAggregation, getEffectiveSettings } from "./engine.ts";
import { generateBrief } from "./brief.ts";
import { validateApproval, approveAndSend, sweepStuckEmails } from "./email.ts";
import { reattributeUntagged, resolveClient, upsertTimeEntries, upsertTasks, upsertInvoicesCosts, tombstoneInvoices } from "./ingest.ts";
import { getConnector } from "./connectors/index.ts";
import { startScheduler } from "./jobs/scheduler.ts";
import { addWatchFolder, configuredFolders, listWatchFolders, removeWatchFolder, startFolderWatcher } from "./watcher.ts";
import { createDeliverable, listDeliverables, linkTask, updateDeliverable } from "./deliverables.ts";
import { contextFromRequest, createUser, login, logout, roleAllowed, sessionToken, userCount, type AuthContext, type Role } from "./auth.ts";
import { backupNow, listBackups } from "./backup.ts";
import { log } from "./log.ts";
import { approveRawFile, rejectRawFile, listReviewItems, recordRawCsv, stageRawCsv, undoRawFile } from "./staging.ts";
import { createAction, listActions, updateAction } from "./actions.ts";
import { markSourceReceived, matchSourceProfile } from "./sourceProfiles.ts";
import { supportBundle } from "./support.ts";
import { importCsvFeed } from "./csvFeeds.ts";
import { unseal } from "./crypto.ts";
import { listDataSources, updateDataSource } from "./dataSources.ts";

class HttpErr extends Error { status: number; constructor(status: number, msg: string) { super(msg); this.status = status; } }

const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(body));
};

async function readJson(req: IncomingMessage): Promise<any> {
  let size = 0; const chunks: Buffer[] = [];
  for await (const c of req) { size += c.length; if (size > config.maxBodyBytes) throw new HttpErr(413, "Body too large"); chunks.push(c); }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new HttpErr(400, "Invalid JSON"); }
}

const safeEq = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

// Fixed-window rate limits (in-memory; single-process v1). Separate buckets so that bad-token spam from one
// client can never throttle authenticated users or verified webhooks.
const hits = new Map<string, { n: number; reset: number }>();
function bump(key: string, limit: number, windowMs = 60_000): boolean {
  const now = Date.now();
  let h = hits.get(key);
  if (!h || h.reset < now) { h = { n: 0, reset: now + windowMs }; hits.set(key, h); }
  h.n += 1;
  if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
  return h.n > limit;
}
const overLimit = (key: string, limit: number) => (hits.get(key)?.n ?? 0) >= limit && (hits.get(key)!.reset > Date.now());

/** Client IP. Behind a reverse proxy set TRUST_PROXY=1 so X-Forwarded-For (left-most hop) is used. */
function clientIp(req: IncomingMessage): string {
  if (config.trustProxy) {
    const xff = String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim();
    if (xff) return xff;
  }
  return req.socket.remoteAddress ?? "?";
}

const redactUrl = (u?: string) => (u ?? "").split("?")[0];

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const period = (u: URL) => {
  const p = u.searchParams.get("period") ?? currentPeriod();
  if (!PERIOD_RE.test(p)) throw new HttpErr(400, "period must be YYYY-MM");
  return p;
};

// Webhook nudges are debounced per provider: a burst of 200 webhooks => one incremental sync.
const pending = new Map<string, NodeJS.Timeout>();
function nudge(provider: string) {
  if (pending.has(provider)) return;
  pending.set(provider, setTimeout(() => {
    pending.delete(provider);
    syncProvider(provider, "webhook").then((r: any) => {
      // A sync already in flight may have fetched before this change landed: re-run once it's done.
      if (r?.status === "skipped") return void nudge(provider);
      runAggregation();
    }).catch((e) => log.error("webhook sync failed", { provider, err: String(e) }));
  }, 20_000));
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const CSV_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CSV_REQUIRED_COLS = ["project_id", "user_id", "hours", "billable", "hourly_cost_usd", "logged_at"] as const;

function parseCsvLine(line: string): string[] | null {
  const out: string[] = [];
  let cur = "", inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') { inQuotes = false; }
      else { cur += ch; }
    } else if (ch === '"') {
      if (cur.length > 0) return null;
      inQuotes = true;
    } else if (ch === ",") {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (inQuotes) return null;
  out.push(cur.trim());
  return out;
}

function parseBool(v: string): boolean | null {
  const s = v.toLowerCase();
  if (s === "true" || s === "1" || s === "yes") return true;
  if (s === "false" || s === "0" || s === "no") return false;
  return null;
}

function isValidIsoDate(s: string): boolean {
  if (!CSV_DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

type CsvErrorRow = { row: number; reason: string };

type CsvImportOpts = {
  preview?: boolean;
  column_map?: Record<string, string>;
  client_map?: Record<string, string>;
  raw_file_id?: string;
};

function importCsvTimeEntries(csvText: string, opts: CsvImportOpts = {}) {
  const lines = csvText.replace(/\r\n?/g, "\n").split("\n").filter((l) => l.trim().length > 0);
  if (!lines.length) throw new HttpErr(400, "csv is empty");
  const header = parseCsvLine(lines[0]);
  if (!header) throw new HttpErr(400, "Invalid CSV header");
  const colIdx = new Map<string, number>();
  header.forEach((h, i) => colIdx.set(h.toLowerCase(), i));

  // Resolve canonical column -> CSV header index (via column_map or direct name)
  const resolvedIdx = new Map<string, number>();
  const colMap = opts.column_map && typeof opts.column_map === "object" ? opts.column_map : {};
  for (const canonical of [...CSV_REQUIRED_COLS, "client_id"]) {
    const mappedName = typeof colMap[canonical] === "string" ? colMap[canonical].trim().toLowerCase() : "";
    if (mappedName && colIdx.has(mappedName)) {
      resolvedIdx.set(canonical, colIdx.get(mappedName)!);
    } else if (colIdx.has(canonical)) {
      resolvedIdx.set(canonical, colIdx.get(canonical)!);
    }
  }

  const missingCols = CSV_REQUIRED_COLS.filter((c) => !resolvedIdx.has(c));
  if (missingCols.length) throw new HttpErr(400, `Missing required CSV columns: ${missingCols.join(", ")}`);

  const dataLines = lines.slice(1);
  if (dataLines.length > 2000) throw new HttpErr(400, "Too many rows (max 2000)");

  const d = db();
  const clientById = d.prepare("SELECT id FROM clients WHERE id = ?");
  const clientByName = d.prepare("SELECT id FROM clients WHERE LOWER(name) = LOWER(?)");
  const rateStmt = d.prepare("SELECT hourly_cost_usd FROM user_cost_rates WHERE source_system = 'csv' AND user_id = ?");
  const existingEntry = d.prepare("SELECT 1 FROM time_entries WHERE source_system = 'csv' AND external_id = ? AND deleted = 0");
  const existingEntryForHistory = opts.raw_file_id
    ? d.prepare("SELECT * FROM time_entries WHERE source_system = 'csv' AND external_id = ?")
    : null;
  const historyStmt = opts.raw_file_id
    ? d.prepare(`INSERT OR IGNORE INTO canonical_history (entity_type, entity_id, raw_file_id, previous_json)
                 VALUES ('time_entry', ?, ?, ?)`)
    : null;
  const mapStmt = d.prepare("INSERT OR REPLACE INTO client_mappings (source_system, external_ref, client_id) VALUES ('csv', ?, ?)");
  const aliasStmt = d.prepare("INSERT OR IGNORE INTO aliases (kind, raw_value, canonical_id, created_by) VALUES ('client', ?, ?, 'import')");
  const upsertStmt = d.prepare(`
    INSERT INTO time_entries (client_id, project_id, user_id, hours, billable, hourly_cost_usd, hourly_cost_cents,
                              source_system, external_id, logged_at, is_tagged, deleted, updated_at, raw_file_id, staging_row_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'csv', ?, ?, ?, 0, datetime('now'), ?, ?)
    ON CONFLICT (source_system, external_id) DO UPDATE SET
      client_id = excluded.client_id, project_id = excluded.project_id, user_id = excluded.user_id,
      hours = excluded.hours, billable = excluded.billable, hourly_cost_usd = excluded.hourly_cost_usd, hourly_cost_cents = excluded.hourly_cost_cents,
      logged_at = excluded.logged_at, is_tagged = excluded.is_tagged, deleted = 0,
      missing_since = NULL, raw_file_id = excluded.raw_file_id, staging_row_id = excluded.staging_row_id, superseded = 0, updated_at = datetime('now')`);
  const stagingRowStmt = opts.raw_file_id ? d.prepare("SELECT id FROM staging_rows WHERE raw_file_id = ? AND row_no = ?") : null;

  const get = (row: string[], col: string) => {
    const idx = resolvedIdx.get(col);
    return idx === undefined ? "" : (row[idx] ?? "");
  };
  const clientMap = opts.client_map && typeof opts.client_map === "object" ? opts.client_map : {};

  const resolveKnownClient = (raw: string): string | null => {
    if (!raw) return null;
    const mapped = clientMap[raw];
    if (mapped && clientById.get(mapped)) return mapped;
    const byId = clientById.get(raw) as { id: string } | undefined;
    if (byId) return byId.id;
    const byName = clientByName.get(raw) as { id: string } | undefined;
    if (byName) return byName.id;
    return null;
  };

  const runImport = () => {
    let imported = 0, skipped = 0, new_count = 0, already_imported = 0;
    const error_rows: CsvErrorRow[] = [];
    const unmatchedSet = new Set<string>();
    const seen = new Map<string, number>();

    for (let i = 0; i < dataLines.length; i++) {
      const rowNum = i + 2;
      const cells = parseCsvLine(dataLines[i]);
      if (!cells || cells.length < header.length) {
        skipped++;
        error_rows.push({ row: rowNum, reason: "Malformed CSV row or column count mismatch" });
        continue;
      }

      const projectId = get(cells, "project_id") || null;
      const userId = get(cells, "user_id") || null;
      const hoursRaw = get(cells, "hours");
      const billableRaw = get(cells, "billable");
      const costRaw = get(cells, "hourly_cost_usd");
      const loggedAt = get(cells, "logged_at").slice(0, 10);
      const clientIdRaw = get(cells, "client_id");

      if ((projectId && projectId.length > 200) || (userId && userId.length > 200)) {
        skipped++;
        error_rows.push({ row: rowNum, reason: "project_id or user_id exceeds 200 chars" });
        continue;
      }
      if (!hoursRaw) {
        skipped++;
        error_rows.push({ row: rowNum, reason: "Missing hours" });
        continue;
      }
      const hours = Number(hoursRaw);
      if (!Number.isFinite(hours) || hours < 0 || hours > 24 * 31) {
        skipped++;
        error_rows.push({ row: rowNum, reason: `Invalid hours: ${hoursRaw}` });
        continue;
      }
      const billable = parseBool(billableRaw);
      if (billable === null) {
        skipped++;
        error_rows.push({ row: rowNum, reason: `Invalid billable flag: ${billableRaw}` });
        continue;
      }

      let hourlyCost: number;
      if (costRaw === "") {
        const hit = userId ? rateStmt.get(userId) as { hourly_cost_usd: number } | undefined : undefined;
        hourlyCost = hit?.hourly_cost_usd ?? 0;
      } else {
        hourlyCost = Number(costRaw);
        if (!Number.isFinite(hourlyCost) || hourlyCost < 0 || hourlyCost > 100_000) {
          skipped++;
          error_rows.push({ row: rowNum, reason: `Invalid hourly_cost_usd: ${costRaw}` });
          continue;
        }
      }
      if (!isValidIsoDate(loggedAt)) {
        skipped++;
        error_rows.push({ row: rowNum, reason: `Invalid logged_at date: ${loggedAt}` });
        continue;
      }

      let clientId: string | null = null;
      if (clientIdRaw) {
        const resolved = resolveKnownClient(clientIdRaw);
        if (!resolved) {
          skipped++;
          unmatchedSet.add(clientIdRaw);
          error_rows.push({ row: rowNum, reason: `Unknown client: ${clientIdRaw}` });
          continue;
        }
        clientId = resolved;
      } else if (projectId) {
        const mappedFromProject = clientMap[projectId] && clientById.get(clientMap[projectId])
          ? clientMap[projectId]
          : null;
        clientId = mappedFromProject ?? resolveClient("csv", projectId);
        if (!clientId) unmatchedSet.add(projectId);
      }

      const canonical = `${projectId ?? ""}\0${userId ?? ""}\0${loggedAt}\0${round2(hours)}\0${billable ? 1 : 0}\0${round2(hourlyCost)}\0${clientIdRaw}`;
      const occ = seen.get(canonical) ?? 0;
      seen.set(canonical, occ + 1);
      const hash = createHash("sha256").update(canonical).digest("hex").slice(0, 32);
      const externalId = occ === 0 ? `csv:${hash}` : `csv:${hash}:${occ}`;

      if (existingEntry.get(externalId)) already_imported++;
      else new_count++;

      if (!opts.preview) {
        if (projectId && clientId && clientMap[projectId] === clientId) {
          mapStmt.run(projectId, clientId);
        }
        if (clientIdRaw && clientId && clientMap[clientIdRaw] === clientId) aliasStmt.run(clientIdRaw, clientId);
        const stagingRowId = stagingRowStmt ? (stagingRowStmt.get(opts.raw_file_id, rowNum) as { id: number } | undefined)?.id ?? null : null;
        const previous = existingEntryForHistory?.get(externalId) as Record<string, unknown> | undefined;
        if (previous) historyStmt!.run(String(previous.id), opts.raw_file_id, JSON.stringify(previous));
        upsertStmt.run(clientId, projectId, userId, round2(hours), billable ? 1 : 0, round2(hourlyCost), Math.round(hourlyCost * 100),
          externalId, loggedAt, clientId ? 1 : 0, opts.raw_file_id ?? null, stagingRowId);
        imported++;
      }
    }
    return {
      imported,
      skipped,
      new_count,
      already_imported,
      error_rows,
      unmatched_clients: Array.from(unmatchedSet),
      headers: header,
    };
  };

  return opts.preview ? runImport() : tx(d, runImport);
}

function importFingerprint(csv: string): string {
  return createHash("sha256").update(csv.replace(/\r\n?/g, "\n"), "utf8").digest("hex");
}

function promoteRawFile(rawFileId: string, actor: string) {
  const raw = db().prepare("SELECT id, feed, stored_path, status FROM raw_files WHERE id = ?").get(rawFileId) as { id: string; feed: string; stored_path: string; status: string } | undefined;
  if (!raw) throw new HttpErr(404, "Raw file not found");
  if (raw.status === "held") throw new HttpErr(409, "Structural drift is held; map the new format before approval");
  if (raw.status === "superseded") throw new HttpErr(409, "Raw file is already superseded");
  const csv = unseal(readFileSync(raw.stored_path, "utf8"));
  if (csv == null) throw new HttpErr(500, "Raw file could not be decrypted");
  const providerFeed = !["csv", "time", "revenue", "tasks"].includes(raw.feed);
  let feed = raw.feed === "revenue" || raw.feed === "tasks" ? raw.feed : "time";
  let result: any;
  if (providerFeed) {
    const payload = JSON.parse(csv) as any;
    const t = Array.isArray(payload.time) ? payload.time : [];
    const tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
    const invoices = Array.isArray(payload.invoices) ? payload.invoices : [];
    const timeResult = t.length ? upsertTimeEntries(t) : { accepted: 0, skipped: 0 };
    const taskResult = tasks.length ? upsertTasks(tasks) : { accepted: 0, skipped: 0 };
    const invoiceResult = invoices.length ? upsertInvoicesCosts(invoices) : { accepted: 0, skipped: 0 };
    const tag = (table: string, ids: string[]) => { const stmt = db().prepare(`UPDATE ${table} SET raw_file_id = ? WHERE source_system = ? AND external_id = ?`); ids.forEach((id) => stmt.run(raw.id, raw.feed, id)); };
    tag("time_entries", t.map((r) => String(r.external_id))); tag("tasks", tasks.map((r) => String(r.external_id))); tag("invoices_costs", invoices.map((r) => String(r.external_id)));
    if (Array.isArray(payload.deleted_invoice_prefixes)) tombstoneInvoices(raw.feed, payload.deleted_invoice_prefixes);
    result = { imported: timeResult.accepted + taskResult.accepted + invoiceResult.accepted, skipped: timeResult.skipped + taskResult.skipped + invoiceResult.skipped, new_count: 0, already_imported: 0, error_rows: [], unmatched_clients: [] };
  } else {
    result = feed === "time" ? importCsvTimeEntries(csv, { preview: false, raw_file_id: raw.id }) : importCsvFeed(csv, feed, { preview: false, raw_file_id: raw.id });
  }
  approveRawFile(raw.id, actor);
  reattributeUntagged();
  const batch = db().prepare("SELECT id FROM import_batches WHERE raw_file_id = ? ORDER BY created_at DESC LIMIT 1").get(raw.id) as { id: string } | undefined;
  const importId = batch?.id ?? randomUUID();
  db().prepare(`INSERT OR IGNORE INTO import_batches
    (id, source_type, source_name, fingerprint, status, imported, skipped, new_count, already_imported, error_rows_json, unmatched_json, actor, committed_at, raw_file_id)
    VALUES (?, ?, ?, ?, 'committed', ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)`).run(
      importId, feed, null, importFingerprint(csv), result.imported, result.skipped, result.new_count, result.already_imported,
      JSON.stringify(result.error_rows), JSON.stringify(result.unmatched_clients), actor, raw.id);
  db().prepare(`UPDATE import_batches SET status = 'committed', imported = ?, skipped = ?, new_count = ?, already_imported = ?, error_rows_json = ?, unmatched_json = ?, actor = ?, committed_at = datetime('now') WHERE id = ?`)
    .run(result.imported, result.skipped, result.new_count, result.already_imported, JSON.stringify(result.error_rows), JSON.stringify(result.unmatched_clients), actor, importId);
  const portfolio = runAggregation().portfolio;
  return { import_id: importId, imported: result.imported, skipped: result.skipped, new_count: result.new_count, already_imported: result.already_imported, portfolio };
}

const FRONTEND = resolve(ROOT, "..", "index.html");

export async function handle(req: IncomingMessage, res: ServerResponse) {
  const u = new URL(req.url ?? "/", "http://x");
  const path = u.pathname.replace(/\/+$/, "") || "/";
  const m = req.method ?? "GET";
  let match: RegExpMatchArray | null;
  const ip = clientIp(req);

  if (m === "GET" && (path === "/" || path === "/index.html")) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return res.end(readFileSync(FRONTEND));
  }
  if (m === "GET" && path === "/api/health") {
    db().prepare("SELECT 1").get();
    return send(res, 200, { ok: true, service: "marginbrief", time: new Date().toISOString() });
  }
  if (m === "GET" && path === "/api/ready") {
    try {
      db().prepare("SELECT 1").get();
      return send(res, 200, { ok: true, checks: { database: "ok" } });
    } catch (e) {
      log.error("readiness check failed", { err: String(e) });
      return send(res, 503, { ok: false, checks: { database: "failed" } });
    }
  }
  if (m === "GET" && path === "/api/auth/status") return send(res, 200, { needs_setup: userCount() === 0 });
  if (m === "POST" && path === "/api/auth/setup") {
    if (userCount() > 0) throw new HttpErr(409, "Owner account already exists");
    const b = await readJson(req);
    try { return send(res, 201, { user: createUser(String(b?.username ?? ""), String(b?.password ?? ""), "owner") }); }
    catch (e) { throw new HttpErr(400, (e as Error).message); }
  }
  if (m === "POST" && path === "/api/auth/login") {
    if (bump(`login:${ip}`, 10, 15 * 60_000)) throw new HttpErr(429, "Too many login attempts; try again later");
    const b = await readJson(req);
    const result = login(String(b?.username ?? ""), String(b?.password ?? ""));
    if (!result) { bump(`login:${ip}`, 10, 15 * 60_000); throw new HttpErr(401, "Invalid username or password"); }
    res.setHeader("set-cookie", `mb_session=${result.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`);
    return send(res, 200, { user: result.user, csrf_token: result.csrf_token });
  }
  if (m === "POST" && path === "/api/auth/logout") {
    const token = sessionToken(req); if (token) logout(token);
    res.setHeader("set-cookie", "mb_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
    return send(res, 200, { ok: true });
  }
  if (m === "GET" && path === "/api/auth/me") {
    const ctx = contextFromRequest(req, config.apiToken);
    if (!ctx) throw new HttpErr(401, "Unauthorized");
    return send(res, 200, { user: { user_id: ctx.user_id, username: ctx.username, role: ctx.role }, csrf_token: ctx.csrf_token ?? null });
  }
  // OAuth callback comes from the provider's redirect: protected by single-use state, not bearer auth.
  if (m === "GET" && (match = path.match(/^\/api\/integrations\/([a-z]+)\/callback$/))) {
    const provider = match[1];
    const err = u.searchParams.get("error");
    if (err) { res.writeHead(302, { location: `/?integration_error=${encodeURIComponent(provider)}` }); return res.end(); }
    if (!getConnector(provider)) throw new HttpErr(404, "Unknown provider");
    try { await completeReconnect(provider, u.searchParams.get("code") ?? "", u.searchParams.get("state") ?? ""); }
    catch (e) {
      log.warn("oauth callback failed", { provider, err: String((e as Error).message).slice(0, 300) });
      res.writeHead(302, { location: `/?integration_error=${encodeURIComponent(provider)}` });
      return res.end();
    }
    syncProvider(provider, "reconcile").then(() => runAggregation())
      .catch((e) => log.error("post-connect sync failed", { provider, err: String(e) }));
    res.writeHead(302, { location: `/?connected=${encodeURIComponent(provider)}` });
    return res.end();
  }
  if (m === "POST" && (match = path.match(/^\/api\/webhooks\/([a-z]+)$/))) {
    // Shared secret via header (preferred) or ?secret=. Payloads are untrusted: they only trigger an idempotent sync.
    const given = String(req.headers["x-webhook-secret"] ?? u.searchParams.get("secret") ?? "");
    if (!config.webhookSecret || !safeEq(given, config.webhookSecret)) {
      if (overLimit(`fail:${ip}`, 30)) throw new HttpErr(429, "Too many requests");
      bump(`fail:${ip}`, 30); throw new HttpErr(401, "Unauthorized");
    }
    if (bump(`wh:${match[1]}`, 600)) throw new HttpErr(429, "Too many requests");
    if (!getConnector(match[1])) throw new HttpErr(404, "Unknown provider");
    await readJson(req).catch(() => ({})); // payload is not trusted; it only triggers an idempotent sync
    nudge(match[1]);
    return send(res, 202, { accepted: true });
  }

  if (!path.startsWith("/api/")) throw new HttpErr(404, "Not found");
  // Failed-auth throttling only ever applies to requests that fail auth: a valid token is never locked out.
  const auth = contextFromRequest(req, config.apiToken);
  if (!auth) {
    if (overLimit(`fail:${ip}`, 30)) throw new HttpErr(429, "Too many requests");
    bump(`fail:${ip}`, 30); throw new HttpErr(401, "Unauthorized");
  }
  if (m !== "GET" && m !== "HEAD" && auth.csrf_token && String(req.headers["x-csrf-token"] ?? "") !== auth.csrf_token) {
    throw new HttpErr(403, "CSRF token required");
  }
  const requireRole = (...roles: Role[]) => { if (!roleAllowed(auth, roles)) throw new HttpErr(403, "Insufficient role"); };
  if (bump(`api:${ip}`, 600)) throw new HttpErr(429, "Too many requests");

  if (m === "GET" && path === "/api/dashboard") return send(res, 200, getDashboard(period(u)));

  const onboardingForRole = () => {
    const state = getOnboarding();
    if (auth.role === 'delivery_lead' || auth.role === 'viewer') state.values.team_members = [];
    return state;
  };
  if (m === "GET" && path === "/api/onboarding") return send(res, 200, onboardingForRole());
  if (m === "POST" && path === "/api/onboarding") {
    requireRole("owner", "finance", "delivery_lead");
    const b = await readJson(req);
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new HttpErr(400, "onboarding object required");
    if ('team_members' in b) requireRole('owner', 'finance');
    updateOnboarding(b as Record<string, unknown>, auth.username);
    return send(res, 200, onboardingForRole());
  }

  if (m === "GET" && path === "/api/data-quality") return send(res, 200, getDataQuality(period(u)));
  if (m === "GET" && path === "/api/review-items") return send(res, 200, { items: listReviewItems() });
  if (m === "GET" && path === "/api/intake-jobs") {
    return send(res, 200, { jobs: db().prepare(`SELECT id, kind, path, fingerprint, status, attempts, raw_file_id, error_message, created_at, started_at, finished_at FROM intake_jobs ORDER BY id DESC LIMIT 100`).all() });
  }
  if (m === "GET" && path === "/api/actions") return send(res, 200, { actions: listActions(u.searchParams.get("status") ?? undefined) });
  if (m === "GET" && path === "/api/month-close") {
    const actions = db().prepare("SELECT * FROM actions WHERE include_in_close = 1 ORDER BY status = 'done', due_date IS NULL, due_date").all();
    const recovered_cents = (actions as any[]).reduce((sum, action) => sum + Number(action.recovered_cents ?? 0), 0);
    return send(res, 200, { actions, recovered_cents });
  }
  if (m === "GET" && path === "/api/data-sources") return send(res, 200, { sources: listDataSources() });
  if (m === "GET" && path === "/api/watch-folders") { requireRole("owner", "delivery_lead", "viewer"); return send(res, 200, { folders: listWatchFolders() }); }
  if (m === "POST" && path === "/api/watch-folders") {
    requireRole("owner", "delivery_lead");
    try { return send(res, 201, addWatchFolder(String((await readJson(req)).path ?? ""))); }
    catch (e) { throw new HttpErr(400, (e as Error).message); }
  }
  if (m === "DELETE" && path === "/api/watch-folders") {
    requireRole("owner", "delivery_lead");
    try { return send(res, 200, removeWatchFolder(String((await readJson(req)).path ?? ""))); }
    catch (e) { throw new HttpErr(400, (e as Error).message); }
  }
  if (m === "PATCH" && (match = path.match(/^\/api\/data-sources\/([^/]+)$/))) {
    requireRole("owner", "delivery_lead");
    try { return send(res, 200, { source: updateDataSource(decodeURIComponent(match[1]), await readJson(req)) }); }
    catch (e) { throw new HttpErr(400, (e as Error).message); }
  }
  if (m === "POST" && path === "/api/actions") {
    requireRole("owner", "delivery_lead", "finance");
    try { return send(res, 201, { action: createAction(await readJson(req), auth.username) }); }
    catch (e) { throw new HttpErr(400, (e as Error).message); }
  }
  if (m === "PATCH" && (match = path.match(/^\/api\/actions\/([^/]+)$/))) {
    requireRole("owner", "delivery_lead", "finance");
    try { return send(res, 200, { action: updateAction(decodeURIComponent(match[1]), await readJson(req), auth.username) }); }
    catch (e) { throw new HttpErr(400, (e as Error).message); }
  }
  if (m === "GET" && path === "/api/backups") return send(res, 200, { backups: listBackups().map(({ name }) => ({ name })) });
  if (m === "GET" && path === "/api/support-bundle") return send(res, 200, supportBundle());
  if (m === "POST" && path === "/api/backups") { requireRole("owner"); return send(res, 201, backupNow()); }
  if (m === "GET" && path === "/api/deliverables") return send(res, 200, { deliverables: listDeliverables(u.searchParams.get("client_id") ?? undefined) });
  if (m === "POST" && path === "/api/deliverables") {
    requireRole("owner", "delivery_lead");
    try { return send(res, 201, { deliverable: createDeliverable(await readJson(req)) }); }
    catch (e) { throw new HttpErr(400, (e as Error).message); }
  }
  if (m === "PATCH" && (match = path.match(/^\/api\/deliverables\/([^/]+)$/))) {
    requireRole("owner", "delivery_lead");
    try { return send(res, 200, { deliverable: updateDeliverable(decodeURIComponent(match[1]), await readJson(req)) }); }
    catch (e) { throw new HttpErr(400, (e as Error).message); }
  }
  if (m === "POST" && (match = path.match(/^\/api\/deliverables\/([^/]+)\/tasks$/))) {
    requireRole("owner", "delivery_lead");
    const body = await readJson(req);
    try { return send(res, 200, linkTask(decodeURIComponent(match[1]), Number(body.task_id))); }
    catch (e) { throw new HttpErr(400, (e as Error).message); }
  }
  if (m === "POST" && (match = path.match(/^\/api\/raw-files\/([^/]+)\/reject$/))) {
    requireRole("owner", "finance", "delivery_lead");
    try { rejectRawFile(decodeURIComponent(match[1]), auth.username); }
    catch (e) { throw new HttpErr(409, (e as Error).message); }
    return send(res, 200, { ok: true });
  }
  if (m === "POST" && (match = path.match(/^\/api\/raw-files\/([^/]+)\/approve$/))) {
    requireRole("owner", "finance", "delivery_lead");
    return send(res, 200, { ok: true, ...promoteRawFile(decodeURIComponent(match[1]), auth.username) });
  }
  if (m === "POST" && (match = path.match(/^\/api\/raw-files\/([^/]+)\/undo$/))) {
    requireRole("owner", "finance");
    undoRawFile(decodeURIComponent(match[1]), "Founder");
    runAggregation();
    return send(res, 200, { ok: true });
  }

  if (m === "GET" && path === "/api/imports") {
    const rawLimit = Number(u.searchParams.get("limit") ?? 50);
    const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(rawLimit, 200)) : 50;
    return send(res, 200, { imports: db().prepare(`SELECT id, source_type, source_name, fingerprint, status, imported,
      skipped, new_count, already_imported, error_rows_json, unmatched_json, actor, raw_file_id, created_at, committed_at
      FROM import_batches ORDER BY created_at DESC LIMIT ?`).all(limit).map((r: any) => ({
        ...r, error_rows: JSON.parse(r.error_rows_json), unmatched_clients: JSON.parse(r.unmatched_json),
        error_rows_json: undefined, unmatched_json: undefined,
      })) });
  }

  if (m === "GET" && path === "/api/integrations") {
    const dashboard = getDashboard(period(u));
    return send(res, 200, { integrations: dashboard.sync_health.integrations, status: dashboard.sync_health.status });
  }

  if (m === "GET" && path === "/api/sync/runs") {
    const rawLimit = Number(u.searchParams.get("limit") ?? 50);
    const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(rawLimit, 200)) : 50;
    const provider = u.searchParams.get("provider");
    const rows = provider
      ? db().prepare(`SELECT id, source_system, kind, status, records, started_at, last_synced_at, error_message
          FROM sync_runs WHERE source_system = ? ORDER BY id DESC LIMIT ?`).all(provider, limit)
      : db().prepare(`SELECT id, source_system, kind, status, records, started_at, last_synced_at, error_message
          FROM sync_runs ORDER BY id DESC LIMIT ?`).all(limit);
    return send(res, 200, { runs: rows });
  }

  if (m === "POST" && (match = path.match(/^\/api\/integrations\/([a-z]+)\/reconnect$/))) {
    if (!getConnector(match[1])) throw new HttpErr(404, "Unknown provider");
    try { return send(res, 200, beginReconnect(match[1])); }
    catch (e) { throw new HttpErr(400, (e as Error).message); }
  }
  if (m === "POST" && path === "/api/sync") {
    requireRole("owner", "finance");
    const results = await syncAll("poll");
    runAggregation();
    return send(res, 200, { results });
  }
  if (m === "POST" && path === "/api/aggregate") { requireRole("owner", "finance"); return send(res, 200, runAggregation(period(u)).portfolio); }
  if (m === "POST" && path === "/api/brief/generate") {
    requireRole("owner", "finance", "delivery_lead");
    runAggregation(period(u));
    return send(res, 200, await generateBrief(period(u)));
  }
  if (m === "POST" && path === "/api/brief/approve-email") {
    requireRole("owner", "finance", "delivery_lead");
    const input = validateApproval(await readJson(req));
    let r;
    try { r = await approveAndSend(input); }
    catch (e) { if ((e as any)?.status === 409) throw new HttpErr(409, (e as Error).message); throw e; }
    return send(res, r.status === "failed" ? 502 : 200, r);
  }
  if (m === "POST" && path === "/api/import/csv") {
    requireRole("owner", "finance", "delivery_lead");
    const b = await readJson(req);
    if (!b || typeof b !== "object" || typeof b.csv !== "string") throw new HttpErr(400, "csv string required");
    const preview = b.preview === true;
    const sourceType = ["time", "revenue", "tasks"].includes(String(b.source_type)) ? String(b.source_type) : "time";
    const feedKind = sourceType as "time" | "revenue" | "tasks";
    const fingerprint = importFingerprint(b.csv);
    const actor = typeof b.actor === "string" && b.actor.trim() ? b.actor.trim().slice(0, 100) : "Founder";
    const existingBatch = !preview && typeof b.import_id === "string" && b.import_id.trim()
      ? db().prepare("SELECT fingerprint, status, raw_file_id FROM import_batches WHERE id = ?").get(b.import_id.trim()) as { fingerprint: string; status: string; raw_file_id?: string | null } | undefined
      : undefined;
    if (!preview && typeof b.import_id === "string" && b.import_id.trim()) {
      if (!existingBatch) throw new HttpErr(400, "Unknown import_id; run a fresh preview");
      if (existingBatch.fingerprint !== fingerprint) throw new HttpErr(409, "CSV changed after preview; run a fresh preview");
      if (existingBatch.status === "committed") throw new HttpErr(409, "Import batch already committed");
    }
    const raw = existingBatch?.raw_file_id
      ? { id: existingBatch.raw_file_id, sha256: fingerprint, duplicate: false, status: "staged" }
      : recordRawCsv(b.csv, typeof b.source_name === "string" ? b.source_name.slice(0, 200) : null, actor, feedKind);
    if (db().prepare("SELECT 1 FROM staging_rows WHERE raw_file_id = ? AND status = 'rejected' LIMIT 1").get(raw.id)) {
      throw new HttpErr(409, "This file was rejected; submit a corrected file for review");
    }
    const sourceName = typeof b.source_name === "string" && b.source_name.trim() ? b.source_name.trim().slice(0, 200) : null;
    const incomingHeaders = parseCsvLine(b.csv.replace(/\r\n?/g, "\n").split("\n")[0] ?? "") ?? [];
    const sourceProfile = matchSourceProfile(sourceName, feedKind, incomingHeaders);
    if (sourceProfile.profile && sourceProfile.structuralDrift) {
      const reason = "STRUCTURAL DRIFT: report headers changed. Previous approved data remains live.";
      const staged = raw.status === "received" ? stageRawCsv(raw.id, b.csv, reason) : { rows: 0, review_item_id: 0 };
      db().prepare("UPDATE raw_files SET status = 'held', source_profile_id = ? WHERE id = ?").run(sourceProfile.profile.id, raw.id);
      const importId = randomUUID();
      db().prepare(`INSERT INTO import_batches
        (id, source_type, source_name, fingerprint, status, imported, skipped, new_count, already_imported, error_rows_json, unmatched_json, actor, raw_file_id)
        VALUES (?, 'csv', ?, ?, 'previewed', 0, 0, 0, 0, ?, '[]', ?, ?)`)
        .run(importId, sourceName, fingerprint, JSON.stringify([{ row: 1, reason }]), actor, raw.id);
      return send(res, 200, { preview: true, held: true, structural_drift: true, import_id: importId, fingerprint, raw_file_id: raw.id, staged_rows: staged.rows, review_item_id: staged.review_item_id, error_rows: [{ row: 1, reason }], unmatched_clients: [], headers: incomingHeaders });
    }
    if (sourceProfile.profile) db().prepare("UPDATE raw_files SET source_profile_id = ? WHERE id = ?").run(sourceProfile.profile.id, raw.id);
    let result: any;
    try {
      result = feedKind === "time"
        ? importCsvTimeEntries(b.csv, { preview, column_map: b.column_map, client_map: b.client_map, raw_file_id: raw.id })
        : importCsvFeed(b.csv, feedKind, { preview, client_map: b.client_map, raw_file_id: raw.id });
    } catch (error) {
      if (!preview) throw error;
      const reason = `Structural drift: ${(error as Error).message}`;
      const staged = raw.status === "received" ? stageRawCsv(raw.id, b.csv, reason) : { rows: 0, review_item_id: 0 };
      const importId = randomUUID();
      db().prepare(`INSERT INTO import_batches
        (id, source_type, source_name, fingerprint, status, imported, skipped, new_count, already_imported, error_rows_json, unmatched_json, actor, raw_file_id)
        VALUES (?, ?, ?, ?, 'previewed', 0, 0, 0, 0, ?, '[]', ?, ?)`).run(
        importId, feedKind, typeof b.source_name === "string" ? b.source_name.slice(0, 200) : null, fingerprint,
        JSON.stringify([{ row: 1, reason }]), actor, raw.id);
      return send(res, 200, { preview: true, held: true, structural_drift: true, import_id: importId, fingerprint, raw_file_id: raw.id, staged_rows: staged.rows, review_item_id: staged.review_item_id, error_rows: [{ row: 1, reason }], unmatched_clients: [], headers: parseCsvLine(b.csv.split(/\r?\n/)[0]) ?? [] });
    }
    if (preview) {
      const staged = raw.status === "received" ? stageRawCsv(raw.id, b.csv) : { rows: 0, review_item_id: 0 };
      const importId = randomUUID();
      db().prepare(`INSERT INTO import_batches
        (id, source_type, source_name, fingerprint, status, imported, skipped, new_count, already_imported, error_rows_json, unmatched_json, actor, raw_file_id)
        VALUES (?, ?, ?, ?, 'previewed', 0, ?, ?, ?, ?, ?, ?, ?)`).run(
        importId, feedKind, typeof b.source_name === "string" ? b.source_name.slice(0, 200) : null, fingerprint,
        result.skipped, result.new_count, result.already_imported, JSON.stringify(result.error_rows), JSON.stringify(result.unmatched_clients), actor, raw.id);
      return send(res, 200, {
        preview: true,
        import_id: importId,
        fingerprint,
        raw_file_id: raw.id,
        duplicate: raw.duplicate,
        staged_rows: staged.rows,
        review_item_id: staged.review_item_id,
        new_count: result.new_count,
        already_imported: result.already_imported,
        error_rows: result.error_rows,
        unmatched_clients: result.unmatched_clients,
        headers: result.headers,
      });
    }
    approveRawFile(raw.id, actor);
    reattributeUntagged();
    const { portfolio } = runAggregation(u.searchParams.has("period") ? period(u) : undefined);
    const importId = typeof b.import_id === "string" && b.import_id.trim() ? b.import_id.trim() : randomUUID();
    db().prepare(`INSERT OR IGNORE INTO import_batches
      (id, source_type, source_name, fingerprint, status, imported, skipped, new_count, already_imported, error_rows_json, unmatched_json, actor, committed_at, raw_file_id)
      VALUES (?, ?, ?, ?, 'committed', ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)`).run(
        importId, feedKind, typeof b.source_name === "string" ? b.source_name.slice(0, 200) : null, fingerprint,
        result.imported, result.skipped, result.new_count, result.already_imported, JSON.stringify(result.error_rows), JSON.stringify(result.unmatched_clients), actor, raw.id);
    db().prepare("UPDATE import_batches SET status = 'committed', imported = ?, skipped = ?, new_count = ?, already_imported = ?, error_rows_json = ?, unmatched_json = ?, committed_at = datetime('now') WHERE id = ?")
      .run(result.imported, result.skipped, result.new_count, result.already_imported, JSON.stringify(result.error_rows), JSON.stringify(result.unmatched_clients), importId);
    db().prepare("INSERT INTO audit_log (entity_type, entity_id, action, actor, details_json) VALUES ('csv_import', ?, 'import_csv', ?, ?)")
      .run(importId, actor,
        JSON.stringify({ imported: result.imported, skipped: result.skipped }));
    markSourceReceived(sourceProfile.profile?.id);
    return send(res, 200, {
      import_id: importId,
      fingerprint,
      imported: result.imported,
      skipped: result.skipped,
      new_count: result.new_count,
      already_imported: result.already_imported,
      error_rows: result.error_rows,
      unmatched_clients: result.unmatched_clients,
      portfolio,
    });
  }
  if (m === "POST" && (match = path.match(/^\/api\/clients\/([^/]+)\/action$/))) {
    requireRole("owner", "finance", "delivery_lead");
    const clientId = decodeURIComponent(match[1]);
    const d = db();
    if (!d.prepare("SELECT 1 FROM clients WHERE id = ?").get(clientId)) throw new HttpErr(404, "Client not found");
    const b = await readJson(req);
    const action = typeof b?.action === "string" ? b.action.trim() : "";
    const validActions = new Set(["email_sent", "change_order", "absorbed", "snoozed", "clear"]);
    if (!validActions.has(action)) throw new HttpErr(400, "Invalid action");
    const actor = typeof b?.actor === "string" && b.actor.trim() ? b.actor.trim().slice(0, 100) : "Founder";
    const reason = typeof b?.reason === "string" && b.reason.trim() ? b.reason.trim().slice(0, 500) : null;
    const p = period(u);
    tx(d, () => {
      if (action === "clear") {
        d.prepare("DELETE FROM handled_state WHERE client_id = ? AND period_month = ?").run(clientId, p);
      } else {
        d.prepare(`INSERT INTO handled_state (client_id, period_month, action, reason, actor, created_at)
          VALUES (?, ?, ?, ?, ?, datetime('now'))
          ON CONFLICT (client_id, period_month) DO UPDATE SET
            action = excluded.action, reason = excluded.reason, actor = excluded.actor, created_at = datetime('now')`)
          .run(clientId, p, action, reason, actor);
      }
      d.prepare("INSERT INTO audit_log (entity_type, entity_id, action, actor, reason, details_json) VALUES ('client', ?, ?, ?, ?, ?)")
        .run(clientId, action, actor, reason, JSON.stringify({ period_month: p }));
    });
    const handled = d.prepare("SELECT client_id, action, reason, actor, created_at FROM handled_state WHERE client_id = ? AND period_month = ?").get(clientId, p) ?? null;
    return send(res, 200, { ok: true, client_id: clientId, period_month: p, handled_state: handled });
  }
  if (m === "PATCH" && (match = path.match(/^\/api\/clients\/([^/]+)$/))) {
    requireRole("owner", "finance");
    const clientId = decodeURIComponent(match[1]);
    const d = db();
    const cur = d.prepare("SELECT * FROM clients WHERE id = ?").get(clientId) as any;
    if (!cur) throw new HttpErr(404, "Client not found");
    const b = await readJson(req);
    const billingModel = b?.billing_model !== undefined ? String(b.billing_model) : cur.billing_model;
    if (!["retainer", "fixed_fee", "tm"].includes(billingModel)) throw new HttpErr(400, "Invalid billing_model");
    const currency = b?.currency !== undefined ? String(b.currency).toUpperCase().slice(0, 10) : (cur.currency ?? "USD");
    const overageRate = b?.overage_rate_usd !== undefined ? (b.overage_rate_usd === null ? null : Number(b.overage_rate_usd)) : cur.overage_rate_usd;
    if (overageRate !== null && (!Number.isFinite(overageRate) || overageRate < 0)) throw new HttpErr(400, "Invalid overage_rate_usd");
    const startDate = b?.start_date !== undefined ? (b.start_date ? String(b.start_date).slice(0, 10) : null) : cur.start_date;
    const endDate = b?.end_date !== undefined ? (b.end_date ? String(b.end_date).slice(0, 10) : null) : cur.end_date;
    const retainer = b?.monthly_retainer_usd !== undefined ? Number(b.monthly_retainer_usd) : cur.monthly_retainer_usd;
    const cap = b?.retainer_hours_cap !== undefined ? Number(b.retainer_hours_cap) : cur.retainer_hours_cap;
    if (!Number.isFinite(retainer) || retainer < 0 || !Number.isFinite(cap) || cap < 0) throw new HttpErr(400, "Invalid retainer or hours cap");
    d.prepare(`UPDATE clients SET billing_model = ?, currency = ?, overage_rate_usd = ?, overage_rate_cents = ?, start_date = ?, end_date = ?,
      monthly_retainer_usd = ?, monthly_retainer_cents = ?, retainer_hours_cap = ? WHERE id = ?`)
      .run(billingModel, currency, overageRate, overageRate == null ? null : Math.round(overageRate * 100), startDate, endDate, retainer, Math.round(retainer * 100), cap, clientId);
    const actor = typeof b?.actor === "string" && b.actor.trim() ? b.actor.trim().slice(0, 100) : "Founder";
    d.prepare("INSERT INTO audit_log (entity_type, entity_id, action, actor, details_json) VALUES ('client', ?, 'update_client', ?, ?)")
      .run(clientId, actor, JSON.stringify({ billing_model: billingModel, currency, overage_rate_usd: overageRate, start_date: startDate, end_date: endDate }));
    runAggregation();
    return send(res, 200, { ok: true, client: d.prepare("SELECT * FROM clients WHERE id = ?").get(clientId) });
  }
  if (m === "GET" && path === "/api/settings") {
    requireRole("owner", "finance", "delivery_lead", "viewer");
    const d = db();
    const eff = getEffectiveSettings();
      const loaded_rates = d.prepare("SELECT source_system, user_id, hourly_cost_usd FROM user_cost_rates ORDER BY user_id, source_system").all();
    const p = period(u);
    const start = `${p}-01`;
    const [py, pm] = p.split("-").map(Number);
    const end = new Date(Date.UTC(py, pm, 1)).toISOString().slice(0, 10);
    const missing_users = (d.prepare("SELECT DISTINCT COALESCE(user_id, 'unassigned') AS user_id FROM time_entries WHERE deleted = 0 AND logged_at >= ? AND logged_at < ? AND hourly_cost_usd <= 0 AND hours > 0").all(start, end) as { user_id: string }[]).map((r) => r.user_id);
    // Delivery leads and viewers can see operating guardrails, but never salary-derived cost rates.
    return send(res, 200, auth.role === "delivery_lead" || auth.role === "viewer"
      ? { target_margin: eff.target_margin, watch_threshold: eff.watch_threshold, default_overage_rate: eff.default_overage_rate }
      : { ...eff, loaded_rates, missing_users });
  }
  if (m === "POST" && path === "/api/settings") {
    requireRole("owner", "finance");
    const d = db();
    const b = await readJson(req);
    const actor = typeof b?.actor === "string" && b.actor.trim() ? b.actor.trim().slice(0, 100) : "Founder";
    const updates: Record<string, unknown> = {};
    const upSet = d.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = datetime('now')");
    tx(d, () => {
      if (b?.target_margin !== undefined) {
        const v = Number(b.target_margin);
        if (!Number.isFinite(v) || v < 0 || v > 100) throw new HttpErr(400, "Invalid target_margin");
        upSet.run("target_margin", JSON.stringify(v));
        updates.target_margin = v;
      }
      if (b?.watch_threshold !== undefined) {
        const v = Number(b.watch_threshold);
        if (!Number.isFinite(v) || v < 1 || v > 200) throw new HttpErr(400, "Invalid watch_threshold");
        upSet.run("watch_threshold", JSON.stringify(v));
        updates.watch_threshold = v;
      }
      if (b?.default_overage_rate !== undefined) {
        const v = Number(b.default_overage_rate);
        if (!Number.isFinite(v) || v < 0 || v > 100_000) throw new HttpErr(400, "Invalid default_overage_rate");
        upSet.run("default_overage_rate", JSON.stringify(v));
        updates.default_overage_rate = v;
      }
      if (Array.isArray(b?.loaded_rates)) {
        const upRate = d.prepare("INSERT INTO user_cost_rates (source_system, user_id, hourly_cost_usd, hourly_cost_cents) VALUES (?, ?, ?, ?) ON CONFLICT (source_system, user_id) DO UPDATE SET hourly_cost_usd = excluded.hourly_cost_usd, hourly_cost_cents = excluded.hourly_cost_cents");
        const fillMissing = d.prepare("UPDATE time_entries SET hourly_cost_usd = ?, hourly_cost_cents = ? WHERE user_id = ? AND COALESCE(hourly_cost_cents, ROUND(hourly_cost_usd * 100)) <= 0 AND deleted = 0");
        for (const r of b.loaded_rates) {
          const uid = typeof r?.user_id === "string" ? r.user_id.trim() : "";
          const rate = Number(r?.hourly_cost_usd);
          const src = typeof r?.source_system === "string" && r.source_system.trim() ? r.source_system.trim() : "csv";
          if (!uid || !Number.isFinite(rate) || rate < 0 || rate > 100_000) throw new HttpErr(400, "Invalid loaded_rates entry");
          upRate.run(src, uid, round2(rate), Math.round(rate * 100));
          fillMissing.run(round2(rate), Math.round(rate * 100), uid);
        }
        updates.loaded_rates_count = b.loaded_rates.length;
      }
      d.prepare("INSERT INTO audit_log (entity_type, entity_id, action, actor, details_json) VALUES ('settings', 'global', 'update_settings', ?, ?)")
        .run(actor, JSON.stringify(updates));
    });
    const { portfolio } = runAggregation();
    const eff = getEffectiveSettings();
    const loaded_rates = d.prepare("SELECT source_system, user_id, hourly_cost_usd FROM user_cost_rates ORDER BY user_id, source_system").all();
    return send(res, 200, { ...eff, loaded_rates, portfolio });
  }
  if (m === "GET" && path === "/api/changelog") {
    const rows = db().prepare("SELECT id, entity_type, entity_id, action, actor, reason, details_json, created_at FROM audit_log ORDER BY id DESC LIMIT 100").all().map((r: any) => ({
      ...r,
      details_json: (auth.role === 'delivery_lead' || auth.role === 'viewer') && r.entity_type === 'onboarding' ? null : r.details_json,
      details: (auth.role === 'delivery_lead' || auth.role === 'viewer') && r.entity_type === 'onboarding' ? null : r.details_json ? JSON.parse(r.details_json) : null,
    }));
    return send(res, 200, { entries: rows });
  }
  if (m === "GET" && path === "/api/unattributed") {
    return send(res, 200, db().prepare(`SELECT id, source_system, external_id, project_id, user_id, hours, logged_at
      FROM time_entries WHERE client_id IS NULL AND deleted = 0 ORDER BY logged_at DESC LIMIT 500`).all());
  }
  if (m === "POST" && path === "/api/mappings") {
    requireRole("owner", "finance", "delivery_lead");
    const b = await readJson(req);
    if (!b.source_system || !b.external_ref || !b.client_id) throw new HttpErr(400, "source_system, external_ref, client_id required");
    if (!db().prepare("SELECT 1 FROM clients WHERE id = ?").get(String(b.client_id))) throw new HttpErr(400, "unknown client_id");
    db().prepare("INSERT OR REPLACE INTO client_mappings (source_system, external_ref, client_id) VALUES (?,?,?)")
      .run(String(b.source_system), String(b.external_ref), String(b.client_id));
    const n = reattributeUntagged();
    runAggregation();
    return send(res, 200, { reattributed: n });
  }
  throw new HttpErr(404, "Not found");
}

export function createApp() {
  const server = createServer((req, res) => {
    const requestId = randomUUID();
    res.setHeader("x-request-id", requestId);
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-frame-options", "DENY");
    res.setHeader("content-security-policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    handle(req, res).catch((e) => {
      const status = e instanceof HttpErr ? e.status : (e?.status ?? 500);
      if (status >= 500) log.error("request failed", { request_id: requestId, url: redactUrl(req.url), err: String(e?.stack ?? e) });
      if (res.headersSent) return res.end();
      send(res, status, { error: status >= 500 ? "Internal error" : e.message, request_id: requestId }, { "x-request-id": requestId });
    });
  });
  server.requestTimeout = 120_000;   // long enough for a manual multi-provider sync
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 65_000;
  server.maxHeadersCount = 100;
  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const configErrors = startupConfigErrors();
  if (configErrors.length) {
    log.error("refusing to start: invalid configuration", { errors: configErrors });
    process.exit(1);
  }
  if (!config.apiToken) log.warn("API_TOKEN not set: API is unauthenticated (dev mode only)");
  if (!config.tokenEncKey) log.warn("TOKEN_ENC_KEY not set: OAuth tokens stored unencrypted (dev mode only)");
  process.on("unhandledRejection", (e) => log.error("unhandled rejection", { err: String((e as any)?.stack ?? e) }));
  process.on("uncaughtException", (e) => { log.error("uncaught exception", { err: String(e?.stack ?? e) }); process.exit(1); });
  db();
  sweepStuckEmails().catch((e) => log.error("email sweep failed", { err: String(e) }));
  const abandoned = closeAbandonedRuns();
  if (abandoned) log.warn("closed abandoned sync runs", { abandoned });
  runAggregation();
  const server = createApp().listen(config.port, config.bindHost, () => log.info("listening", { host: config.bindHost, port: config.port }));
  const stopScheduler = process.env.DISABLE_SCHEDULER !== "1" ? startScheduler() : () => {};
  const persistedFolders = (listWatchFolders() as Array<{ path: string; enabled: number }>).filter((folder) => folder.enabled).map((folder) => folder.path);
  const stopWatcher = startFolderWatcher([...new Set([...configuredFolders(), ...persistedFolders])]);
  // Graceful shutdown: stop taking work, let in-flight requests finish, close the DB cleanly.
  const shutdown = (sig: string) => {
    log.info("shutting down", { sig });
    stopScheduler();
    stopWatcher();
    server.close(() => { try { db().close(); } catch {} process.exit(0); });
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}
