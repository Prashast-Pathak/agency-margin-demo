import { config } from "../config.ts";
import type { Connector } from "./types.ts";
import type { TaskIn } from "../ingest.ts";
import { getJson, tokenRequest, pageGuard } from "./http.ts";

const env = config.env;
const OUT_OF_SCOPE = /out[- ]?of[- ]?scope|change[- ]?request|unplanned/i;

export const clickup: Connector = {
  provider: "clickup", label: "ClickUp", category: "tasks", usesOAuth: true,
  isConfigured: () => !!(env("CLICKUP_CLIENT_ID") && env("CLICKUP_CLIENT_SECRET") && env("CLICKUP_TEAM_ID")),
  authorizeUrl: (state, redirect_uri) =>
    `https://app.clickup.com/api?${new URLSearchParams({ client_id: env("CLICKUP_CLIENT_ID"), redirect_uri, state })}`,
  exchangeCode: (code) => tokenRequest("clickup", "https://api.clickup.com/api/v2/oauth/token", {
    client_id: env("CLICKUP_CLIENT_ID"), client_secret: env("CLICKUP_CLIENT_SECRET"), code }, { jsonBody: true }),
  // ClickUp tokens do not expire; refresh is a no-op that keeps the existing token.
  refresh: async (rt) => ({ access_token: rt }),
  async fetchSince(token, since) {
    const out: TaskIn[] = [];
    const gt = new Date(since).getTime();
    const more = pageGuard();
    for (let page = 0; more(page + 1); page++) {
      const r: any = await getJson(
        `https://api.clickup.com/api/v2/team/${env("CLICKUP_TEAM_ID")}/task?include_closed=true&subtasks=true&date_updated_gt=${gt}&page=${page}`,
        { authorization: token });
      for (const t of r.tasks ?? []) {
        const tags = (t.tags ?? []).map((x: any) => x.name).join(" ");
        out.push({
          source_system: "clickup", external_id: t.id, name: t.name, status: t.status?.status ?? null,
          in_scope: !OUT_OF_SCOPE.test(tags),
          external_client_ref: t.list?.id ? `list:${t.list.id}` : null,
          external_client_refs: [t.folder?.id && `folder:${t.folder.id}`, t.space?.id && `space:${t.space.id}`].filter(Boolean),
        });
      }
      if (r.last_page || !(r.tasks?.length)) break;
    }
    return { tasks: out };
  },
};

export const asana: Connector = {
  provider: "asana", label: "Asana", category: "tasks", usesOAuth: true,
  isConfigured: () => !!(env("ASANA_CLIENT_ID") && env("ASANA_CLIENT_SECRET") && env("ASANA_WORKSPACE_ID")),
  authorizeUrl: (state, redirect_uri) =>
    `https://app.asana.com/-/oauth_authorize?${new URLSearchParams({ client_id: env("ASANA_CLIENT_ID"), redirect_uri, response_type: "code", state })}`,
  exchangeCode: (code, redirect_uri) => tokenRequest("asana", "https://app.asana.com/-/oauth_token", {
    grant_type: "authorization_code", client_id: env("ASANA_CLIENT_ID"), client_secret: env("ASANA_CLIENT_SECRET"), redirect_uri, code }),
  refresh: (refresh_token) => tokenRequest("asana", "https://app.asana.com/-/oauth_token", {
    grant_type: "refresh_token", client_id: env("ASANA_CLIENT_ID"), client_secret: env("ASANA_CLIENT_SECRET"), refresh_token }),
  async fetchSince(token, since) {
    const h = { authorization: `Bearer ${token}` };
    const base = "https://app.asana.com/api/1.0";
    const out: TaskIn[] = [];
    const projects: any = await getJson(`${base}/projects?workspace=${env("ASANA_WORKSPACE_ID")}&limit=100`, h);
    for (const p of projects.data ?? []) {
      const more = pageGuard();
      let url: string | null = `${base}/projects/${p.gid}/tasks?limit=100&modified_since=${encodeURIComponent(since)}&opt_fields=name,completed,tags.name`;
      while (url) {
        const r: any = await getJson(url, h);
        for (const t of r.data ?? []) {
          out.push({
            source_system: "asana", external_id: t.gid, name: t.name, status: t.completed ? "complete" : "open",
            in_scope: !OUT_OF_SCOPE.test((t.tags ?? []).map((x: any) => x.name).join(" ")),
            external_client_ref: `project:${p.gid}`,
          });
        }
        const next = r.next_page?.uri ?? null;
        url = more(next) ? next : null;
      }
    }
    return { tasks: out };
  },
};
