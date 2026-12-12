import { config } from "../config.ts";
import type { Connector } from "./types.ts";
import type { TimeEntryIn } from "../ingest.ts";
import { getJson, tokenRequest, pageGuard, request } from "./http.ts";
import { localDate } from "../db.ts";

const env = config.env;

export const harvest: Connector = {
  provider: "harvest", label: "Harvest", category: "time", usesOAuth: true,
  isConfigured: () => !!(env("HARVEST_CLIENT_ID") && env("HARVEST_CLIENT_SECRET") && env("HARVEST_ACCOUNT_ID")),
  authorizeUrl: (state) =>
    `https://id.getharvest.com/oauth2/authorize?${new URLSearchParams({ client_id: env("HARVEST_CLIENT_ID"), response_type: "code", state })}`,
  exchangeCode: (code) => tokenRequest("harvest", "https://id.getharvest.com/api/v2/oauth2/token", {
    code, client_id: env("HARVEST_CLIENT_ID"), client_secret: env("HARVEST_CLIENT_SECRET"), grant_type: "authorization_code" }),
  refresh: (refresh_token) => tokenRequest("harvest", "https://id.getharvest.com/api/v2/oauth2/token", {
    refresh_token, client_id: env("HARVEST_CLIENT_ID"), client_secret: env("HARVEST_CLIENT_SECRET"), grant_type: "refresh_token" }),
  async fetchSince(token, since) {
    const headers = { authorization: `Bearer ${token}`, "Harvest-Account-Id": env("HARVEST_ACCOUNT_ID"), "user-agent": "AgencyMarginCommandCenter" };
    return { time: await harvestPull(headers, `updated_since=${encodeURIComponent(since)}`) };
  },
  // Complete set of entries *spent* in [fromDate, today]: lets reconcile tombstone entries deleted upstream.
  async fetchWindow(token, fromDate) {
    const headers = { authorization: `Bearer ${token}`, "Harvest-Account-Id": env("HARVEST_ACCOUNT_ID"), "user-agent": "AgencyMarginCommandCenter" };
    return { time: await harvestPull(headers, `from=${fromDate}`), complete_time_from: fromDate };
  },
};

async function harvestPull(headers: Record<string, string>, query: string): Promise<TimeEntryIn[]> {
    const out: TimeEntryIn[] = [];
    const more = pageGuard();
    let url: string | null = `https://api.harvestapp.com/v2/time_entries?per_page=2000&${query}`;
    while (url) {
      const page: any = await getJson(url, headers);
      for (const e of page.time_entries ?? []) {
        out.push({
          source_system: "harvest", external_id: String(e.id),
          project_id: e.project?.id != null ? String(e.project.id) : null,
          external_client_ref: e.client?.id != null ? `client:${e.client.id}` : null,
          user_id: e.user?.id != null ? String(e.user.id) : null,
          hours: Number(e.hours) || 0, billable: !!e.billable,
          hourly_cost_usd: e.cost_rate != null ? Number(e.cost_rate) : null,
          logged_at: e.spent_date,
        });
      }
      const next = page.links?.next ?? null;
      url = more(next) ? next : null;
    }
    return out;
}

// Toggl Track uses a workspace API token (no OAuth). We use the Reports API v3 detailed search, which is
// WORKSPACE-WIDE (every team member), unlike /me/time_entries which only returns the token owner's time.
export const toggl: Connector = {
  provider: "toggl", label: "Toggl Track", category: "time", usesOAuth: false,
  isConfigured: () => !!(env("TOGGL_API_TOKEN") && env("TOGGL_WORKSPACE_ID")),
  authorizeUrl: () => { throw new Error("Toggl uses an API token; set TOGGL_API_TOKEN"); },
  exchangeCode: async () => ({ access_token: env("TOGGL_API_TOKEN") }),
  refresh: async () => ({ access_token: env("TOGGL_API_TOKEN") }),
  // Reports API has no updated_since: re-read by start date (1 day margin). Edits to older entries
  // and deletions are picked up by the nightly complete-window reconcile.
  async fetchSince(token, since) {
    return { time: await togglReport(token, dayBefore(new Date(since).toISOString().slice(0, 10))) };
  },
  async fetchWindow(token, fromDate) {
    // fetch one extra day so timezone shifts can't hide entries near midnight on fromDate
    return { time: await togglReport(token, dayBefore(fromDate)), complete_time_from: fromDate };
  },
};

const dayBefore = (d: string) => new Date(new Date(d + "T00:00:00Z").getTime() - 864e5).toISOString().slice(0, 10);

async function togglReport(token: string, startDate: string): Promise<TimeEntryIn[]> {
  const ws = env("TOGGL_WORKSPACE_ID");
  const headers = { authorization: "Basic " + Buffer.from(`${token}:api_token`).toString("base64"),
    "content-type": "application/json", accept: "application/json" };
  const endDate = new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10);
  const projects: any[] = await getJson(`https://api.track.toggl.com/api/v9/workspaces/${ws}/projects?active=both&per_page=500`, headers);
  const projClient = new Map(projects.map((p) => [p.id, p.client_id]));
  const out: TimeEntryIn[] = [];
  const more = pageGuard(1000);
  let firstRow: number | null = 1;
  while (firstRow != null) {
    const res = await request(`https://api.track.toggl.com/reports/api/v3/workspace/${ws}/search/time_entries`, {
      method: "POST", headers,
      body: JSON.stringify({ start_date: startDate, end_date: endDate, page_size: 1000, first_row_number: firstRow }),
    });
    const groups: any[] = await res.json();
    for (const g of groups) {
      for (const e of g.time_entries ?? []) {
        if (!(e.seconds >= 0) || !e.start) continue; // running timers have no final duration yet
        out.push({
          source_system: "toggl", external_id: String(e.id),
          project_id: g.project_id != null ? String(g.project_id) : null,
          external_client_ref: projClient.get(g.project_id) != null ? `client:${projClient.get(g.project_id)}` : null,
          user_id: g.user_id != null ? String(g.user_id) : null,
          hours: e.seconds / 3600, billable: !!g.billable, hourly_cost_usd: null,
          logged_at: localDate(e.start),
        });
      }
    }
    const next = Number(res.headers.get("x-next-row-number"));
    firstRow = Number.isFinite(next) && next > 0 && more(next) ? next : null;
  }
  return out;
}
