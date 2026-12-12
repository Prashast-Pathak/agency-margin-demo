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

export function getOnboarding(): OnboardingState {
  const d = db();
  const values = settingsMap();
  const clients = Number((d.prepare("SELECT COUNT(*) AS n FROM clients WHERE status != 'churned'").get() as { n: number }).n || 0);
  const committedImports = Number((d.prepare("SELECT COUNT(*) AS n FROM import_batches WHERE status = 'committed'").get() as { n: number }).n || 0);
  const connectedSources = Number((d.prepare("SELECT COUNT(*) AS n FROM oauth_tokens WHERE status = 'Connected'").get() as { n: number }).n || 0);
  const configuredRates = Number((d.prepare("SELECT COUNT(*) AS n FROM user_cost_rates WHERE hourly_cost_usd > 0").get() as { n: number }).n || 0);
  const profileDone = typeof values.get("agency_name") === "string" && String(values.get("agency_name")).trim().length > 0;
  const localeDone = String(values.get("currency") ?? "").trim().length > 0 && String(values.get("timezone") ?? "").trim().length > 0;
  const sourcesDone = committedImports > 0 || connectedSources > 0 || String(values.get("sources_note") ?? "").trim().length > 0;
  const firstImportDone = committedImports > 0;
  const steps: OnboardingStep[] = [
    { id: "profile", title: "Agency profile", description: "Name the workspace and set an owner for the operating context.", done: profileDone },
    { id: "locale", title: "Currency & timezone", description: "Keep dates, reporting periods, and money calculations consistent.", done: localeDone },
    { id: "clients", title: "Clients", description: "Add or import the client accounts MarginBrief will monitor.", done: clients > 0 },
    { id: "team", title: "Team & loaded rates", description: "Confirm the delivery roster and cost basis used for margin.", done: configuredRates > 0 || bool(values.get("team_confirmed")) },
    { id: "deliverables", title: "Deliverables", description: "Describe where delivery commitments and status currently live.", done: String(values.get("deliverables_note") ?? "").trim().length > 0, optional: true },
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
  };
  const d = db();
  tx(d, () => {
    const up = d.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = datetime('now')");
    const changed: Record<string, unknown> = {};
    for (const [key, normalize] of Object.entries(allowed)) {
      if (!(key in input)) continue;
      const value = normalize(input[key]);
      up.run(`onboarding.${key}`, JSON.stringify(value));
      changed[key] = value;
    }
    d.prepare("INSERT INTO audit_log (entity_type, entity_id, action, actor, details_json) VALUES ('onboarding', 'global', 'update_onboarding', ?, ?)")
      .run(actor, JSON.stringify(changed));
  });
  return getOnboarding();
}
