import { randomUUID } from "node:crypto";
import { db, tx } from "./db.ts";

export type OnboardingStepId =
  | "profile"
  | "locale"
  | "clients"
  | "team"
  | "deliverables"
  | "sources"
  | "targets"
  | "first_import";

export type OnboardingStep = {
  id: OnboardingStepId;
  title: string;
  description: string;
  done: boolean;
  optional?: boolean;
};

export type OnboardingState = {
  values: {
    agency_name: string;
    owner_name: string;
    currency: string;
    timezone: string;
    deliverables_note: string;
    sources_note: string;
    team_confirmed: boolean;
    targets_confirmed: boolean;
    clients: Array<Record<string, unknown>>;
    team_members: Array<Record<string, unknown>>;
    deliverables: Array<Record<string, unknown>>;
    source_answers: { time: string; project: string; invoices: string; cadence: string; local_only: boolean; approver: string };
  };
  steps: OnboardingStep[];
  completed: number;
  total: number;
};

function settingsMap(): Map<string, unknown> {
  const rows = db().prepare("SELECT key, value_json FROM settings WHERE key LIKE 'onboarding.%'").all() as { key: string; value_json: string }[];
  return new Map(rows.map((row) => [row.key.slice("onboarding.".length), JSON.parse(row.value_json)]));
}

function bool(value: unknown): boolean { return value === true; }

function list(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.filter((row): row is Record<string, unknown> => Boolean(row && typeof row === "object")).slice(0, 100) : [];
}

function sourceAnswers(value: unknown): OnboardingState["values"]["source_answers"] {
  const row = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    time: String(row.time ?? "").trim().slice(0, 160),
    project: String(row.project ?? "").trim().slice(0, 160),
    invoices: String(row.invoices ?? "").trim().slice(0, 160),
    cadence: String(row.cadence ?? "").trim().slice(0, 160),
    local_only: row.local_only !== false,
    approver: String(row.approver ?? "").trim().slice(0, 160),
  };
}

export function getOnboarding(): OnboardingState {
  const d = db();
  const values = settingsMap();
  const clients = Number((d.prepare("SELECT COUNT(*) AS n FROM clients WHERE status != 'churned'").get() as { n: number }).n || 0);
  const committedImports = Number((d.prepare("SELECT COUNT(*) AS n FROM import_batches WHERE status = 'committed'").get() as { n: number }).n || 0);
  const connectedSources = Number((d.prepare("SELECT COUNT(*) AS n FROM oauth_tokens WHERE status = 'Connected'").get() as { n: number }).n || 0);
  const configuredRates = Number((d.prepare("SELECT COUNT(*) AS n FROM user_cost_rates WHERE hourly_cost_usd > 0").get() as { n: number }).n || 0);
  const clientRows = list(values.get("clients"));
  const teamRows = list(values.get("team_members"));
  const deliverableRows = list(values.get("deliverables"));
  const profileDone = typeof values.get("agency_name") === "string" && String(values.get("agency_name")).trim().length > 0;
  const localeDone = String(values.get("currency") ?? "").trim().length > 0 && String(values.get("timezone") ?? "").trim().length > 0;
  const sourcesDone = committedImports > 0 || connectedSources > 0 || String(values.get("sources_note") ?? "").trim().length > 0;
  const firstImportDone = committedImports > 0;
  const steps: OnboardingStep[] = [
    { id: "profile", title: "Agency profile", description: "Name the workspace and set an owner for the operating context.", done: profileDone },
    { id: "locale", title: "Currency & timezone", description: "Keep dates, reporting periods, and money calculations consistent.", done: localeDone },
    { id: "clients", title: "Clients", description: "Add or import the client accounts MarginBrief will monitor.", done: clients > 0 || clientRows.length > 0 },
    { id: "team", title: "Team & loaded rates", description: "Confirm the delivery roster and cost basis used for margin.", done: configuredRates > 0 || teamRows.length > 0 || bool(values.get("team_confirmed")) },
    { id: "deliverables", title: "Deliverables", description: "Describe where delivery commitments and status currently live.", done: deliverableRows.length > 0 || String(values.get("deliverables_note") ?? "").trim().length > 0 },
    { id: "sources", title: "Data sources", description: "Record the source of truth for time, finance, and delivery data.", done: sourcesDone },
    { id: "targets", title: "KPI targets", description: "Confirm the margin and burn thresholds for this workspace.", done: bool(values.get("targets_confirmed")) },
    { id: "first_import", title: "First import", description: "Preview, review, and approve the first canonical dataset.", done: firstImportDone },
  ];
  return {
    values: {
      agency_name: String(values.get("agency_name") ?? ""),
      owner_name: String(values.get("owner_name") ?? ""),
      currency: String(values.get("currency") ?? ""),
      timezone: String(values.get("timezone") ?? ""),
      deliverables_note: String(values.get("deliverables_note") ?? ""),
      sources_note: String(values.get("sources_note") ?? ""),
      team_confirmed: bool(values.get("team_confirmed")),
      targets_confirmed: bool(values.get("targets_confirmed")),
      clients: clientRows,
      team_members: teamRows,
      deliverables: deliverableRows,
      source_answers: sourceAnswers(values.get("source_answers")),
    },
    steps,
    completed: steps.filter((step) => step.done).length,
    total: steps.length,
  };
}

export function updateOnboarding(input: Record<string, unknown>, actor = "Founder"): OnboardingState {
  const allowed: Record<string, (value: unknown) => unknown> = {
    agency_name: (v) => String(v ?? "").trim().slice(0, 160),
    owner_name: (v) => String(v ?? "").trim().slice(0, 160),
    currency: (v) => String(v ?? "USD").trim().toUpperCase().slice(0, 10),
    timezone: (v) => String(v ?? "UTC").trim().slice(0, 80),
    deliverables_note: (v) => String(v ?? "").trim().slice(0, 500),
    sources_note: (v) => String(v ?? "").trim().slice(0, 500),
    team_confirmed: (v) => Boolean(v),
    targets_confirmed: (v) => Boolean(v),
    clients: (v) => list(v).map((row) => ({
      name: String(row.name ?? "").trim().slice(0, 160),
      billing_model: ["retainer", "fixed_fee", "tm"].includes(String(row.billing_model)) ? String(row.billing_model) : "retainer",
      fee: Number.isFinite(Number(row.fee)) && Number(row.fee) >= 0 ? Math.round(Number(row.fee) * 100) / 100 : 0,
      hours_cap: Number.isFinite(Number(row.hours_cap)) && Number(row.hours_cap) >= 0 ? Math.round(Number(row.hours_cap) * 100) / 100 : 0,
      overage_rate: Number.isFinite(Number(row.overage_rate)) && Number(row.overage_rate) >= 0 ? Math.round(Number(row.overage_rate) * 100) / 100 : 0,
      renewal: String(row.renewal ?? "").trim().slice(0, 40),
    })).filter((row) => row.name),
    team_members: (v) => list(v).map((row) => ({
      name: String(row.name ?? "").trim().slice(0, 160),
      role: String(row.role ?? "").trim().slice(0, 120),
      salary: Number.isFinite(Number(row.salary)) && Number(row.salary) >= 0 ? Math.round(Number(row.salary) * 100) / 100 : 0,
      hourly_cost: Number.isFinite(Number(row.hourly_cost)) && Number(row.hourly_cost) >= 0 ? Math.round(Number(row.hourly_cost) * 100) / 100 : 0,
    })).filter((row) => row.name),
    deliverables: (v) => list(v).map((row) => ({
      client_name: String(row.client_name ?? "").trim().slice(0, 160),
      name: String(row.name ?? "").trim().slice(0, 240),
      scope_hours: Number.isFinite(Number(row.scope_hours)) && Number(row.scope_hours) >= 0 ? Math.round(Number(row.scope_hours) * 100) / 100 : 0,
      due_date: String(row.due_date ?? "").slice(0, 10),
      owner: String(row.owner ?? "").trim().slice(0, 160),
    })).filter((row) => row.name),
    source_answers: (v) => sourceAnswers(v),
  };
  const d = db();
  tx(d, () => {
    const up = d.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = datetime('now')");
    const changed: Record<string, unknown> = {};
    for (const [key, normalize] of Object.entries(allowed)) {
      if (!(key in input)) continue;
      const value = normalize(input[key]);
      up.run(`onboarding.${key}`, JSON.stringify(value));
      changed[key] = key === 'team_members' ? { count: (value as unknown[]).length } : value;
    }
    d.prepare("INSERT INTO audit_log (entity_type, entity_id, action, actor, details_json) VALUES ('onboarding', 'global', 'update_onboarding', ?, ?)")
      .run(actor, JSON.stringify(changed));
  });
  // Setup entries are explicit user input, so they may become usable workspace
  // records. This does not create time, revenue, or KPI evidence.
  const saved = getOnboarding().values;
  tx(d, () => {
    for (const client of ('clients' in input ? saved.clients : [])) {
      const name = String(client.name ?? "").trim();
      if (!name) continue;
      const existing = d.prepare("SELECT id FROM clients WHERE name = ? AND status != 'churned' LIMIT 1").get(name) as { id?: string } | undefined;
      const id = existing?.id ?? `setup-${randomUUID()}`;
      const fee = Number(client.fee ?? 0);
      const cap = Number(client.hours_cap ?? 0);
      const overage = Number(client.overage_rate ?? 0);
      if (existing?.id) {
        d.prepare(`UPDATE clients SET billing_model = ?, monthly_retainer_usd = ?, monthly_retainer_cents = ?, retainer_hours_cap = ?, overage_rate_usd = ?, overage_rate_cents = ? WHERE id = ?`)
          .run(String(client.billing_model ?? "retainer"), fee, Math.round(fee * 100), cap, overage, Math.round(overage * 100), id);
      } else {
        d.prepare(`INSERT INTO clients (id, name, monthly_retainer_usd, monthly_retainer_cents, retainer_hours_cap, status, billing_model, overage_rate_usd, overage_rate_cents)
          VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)`)
          .run(id, name, fee, Math.round(fee * 100), cap, String(client.billing_model ?? "retainer"), overage, Math.round(overage * 100));
      }
    }
    for (const member of ('team_members' in input ? saved.team_members : [])) {
      const name = String(member.name ?? "").trim();
      if (!name) continue;
      const userId = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
      const salary = Number(member.salary ?? 0);
      const explicit = Number(member.hourly_cost ?? 0);
      const hourly = explicit > 0 ? explicit : salary > 0 ? salary * 1.3 / 1600 : 0;
      if (!userId || hourly <= 0) continue;
      d.prepare(`INSERT INTO user_cost_rates (source_system, user_id, hourly_cost_usd, hourly_cost_cents) VALUES ('onboarding', ?, ?, ?)
        ON CONFLICT (source_system, user_id) DO UPDATE SET hourly_cost_usd = excluded.hourly_cost_usd, hourly_cost_cents = excluded.hourly_cost_cents`)
        .run(userId, Math.round(hourly * 100) / 100, Math.round(hourly * 100));
    }
    for (const item of ('deliverables' in input ? saved.deliverables : [])) {
      const name = String(item.name ?? "").trim();
      const clientName = String(item.client_name ?? "").trim();
      const client = clientName ? d.prepare("SELECT id FROM clients WHERE name = ? AND status != 'churned' LIMIT 1").get(clientName) as { id?: string } | undefined : undefined;
      if (!name || !client?.id) continue;
      const existing = d.prepare("SELECT id FROM deliverables WHERE client_id = ? AND name = ? LIMIT 1").get(client.id, name) as { id?: string } | undefined;
      if (existing?.id) {
        d.prepare("UPDATE deliverables SET scope_hours = ?, due_date = ?, owner_staff_id = ?, updated_at = datetime('now') WHERE id = ?")
          .run(Number(item.scope_hours ?? 0), String(item.due_date ?? "").slice(0, 10) || null, String(item.owner ?? "").trim() || null, existing.id);
      } else {
        d.prepare(`INSERT INTO deliverables (id, client_id, name, scope_hours, due_date, owner_staff_id, status, source)
          VALUES (?, ?, ?, ?, ?, ?, 'planned', 'onboarding')`)
          .run(randomUUID(), client.id, name, Number(item.scope_hours ?? 0), String(item.due_date ?? "").slice(0, 10) || null, String(item.owner ?? "").trim() || null);
      }
    }
  });
  return getOnboarding();
}
