// Seeds the demo clients as if they had been ingested from Harvest/ClickUp/QuickBooks.
// Safe to re-run: every write is an idempotent upsert (and clears stale seed rows).
import { db, currentPeriod, localDate, tx } from "./db.ts";
import { upsertTimeEntries, upsertTasks, upsertInvoicesCosts, type TimeEntryIn } from "./ingest.ts";
import { runAggregation, setWorkspaceMode } from "./engine.ts";
import { generateBrief } from "./brief.ts";

const TEAM = [
  { id: "Elena Rostova (Tech Lead)", rate: 120 },
  { id: "Priya Patel (Senior Dev)", rate: 105 },
  { id: "Liam Vance (Strategist)", rate: 95 },
  { id: "Marcus Chen (Backend Dev)", rate: 85 },
  { id: "Sam Rivera (Product Designer)", rate: 75 },
  { id: "Aisha Khan (QA / Ops)", rate: 55 },
] as const;

const CLIENTS = [
  {
    id: "apex", name: "Apex SaaS", pod: "Core Product Pod", billing_model: "retainer",
    retainer: 30500, cap: 160, overage_rate: 175, contractor_cost: 1200, start_date: null, end_date: null,
    email: "vp-product@apexsaas.io", oos: ["SSO revision (unplanned)", "Billing webhook rework"],
    dailyHours: [7, 7, 6.5, 7, 6.5, 5, 5, 8, 8], // 60h -> 37.5% on Day 9, ~129.2% proj, ~23% proj margin -> Over-Scope
    teamIdx: [0, 1, 3, 5],
  },
  {
    id: "northstar", name: "Northstar FinTech", pod: "Platform Pod", billing_model: "retainer",
    retainer: 24500, cap: 140, overage_rate: 175, contractor_cost: 800, start_date: null, end_date: null,
    email: "engineering@northstarfintech.io", oos: ["Extended compliance QA cycle"],
    dailyHours: [6, 6, 5.5, 6, 5.5, 4, 4, 6.5, 6.5], // 50h -> 35.7% on Day 9, ~123.0% proj, ~27% proj margin -> Over-Scope
    teamIdx: [1, 3, 2, 5],
  },
  {
    id: "kova", name: "Kova Studio", pod: "Design Systems Pod", billing_model: "retainer",
    retainer: 16000, cap: 110, overage_rate: 175, contractor_cost: 0, start_date: null, end_date: null,
    email: "studio@kovadesign.co", oos: [],
    dailyHours: [4, 3.5, 4, 3.5, 4, 2, 2, 4, 4], // 31h -> 28.2% on Day 9, ~97.1% proj, ~38% proj margin -> Watch
    teamIdx: [4, 2, 1],
  },
  {
    id: "vela", name: "Vela Commerce", pod: "Growth Eng Pod", billing_model: "fixed_fee",
    retainer: 28000, cap: 180, overage_rate: 175, contractor_cost: 0, start_date: "2026-11-01", end_date: "2026-12-31",
    email: "ecommerce@velacommerce.com", oos: [],
    dailyHours: [14, 14, 14, 14, 14, 10, 10, 14.5, 14.5], // 119h -> 66.1% budget vs 63.3% timeline, ~33% lifetime proj margin -> Watch
    teamIdx: [0, 1, 3, 4],
  },
  {
    id: "meridian", name: "Meridian Health", pod: "Data & AI Pod", billing_model: "retainer",
    retainer: 19600, cap: 150, overage_rate: 175, contractor_cost: 0, start_date: null, end_date: null,
    email: "ops@meridianhealth.org", oos: [],
    dailyHours: [4.5, 4, 4.5, 4, 4.5, 2.5, 2.5, 4.5, 4], // 35h -> 23.3% on Day 9, ~80.4% proj, ~43% proj margin -> Healthy
    teamIdx: [0, 2, 3, 5],
  },
  {
    id: "driftwood", name: "Driftwood Legal", pod: "Automation Pod", billing_model: "tm",
    retainer: 24200, cap: 0, overage_rate: 152, contractor_cost: 0, start_date: null, end_date: null,
    email: "it@driftwoodlegal.com", oos: [],
    dailyHours: [6, 6, 5.5, 6, 5.5, 4, 4, 6.5, 6.5], // 50h -> ~92% realization, ~41% proj margin -> Healthy
    teamIdx: [1, 3, 4, 5],
  },
  {
    id: "solaris", name: "Solaris Energy", pod: "Growth Pod", billing_model: "retainer",
    retainer: 26000, cap: 135, overage_rate: 175, contractor_cost: 600, start_date: null, end_date: null,
    email: "ops@solarisenergy.io", oos: ["Custom reporting export"],
    dailyHours: [6, 6, 5.5, 6, 5.5, 5, 5, 6, 6], // 51h -> Over-Scope
    teamIdx: [0, 1, 3, 4],
  },
  {
    id: "lumina", name: "Lumina Bio", pod: "Core Product Pod", billing_model: "retainer",
    retainer: 22000, cap: 120, overage_rate: 175, contractor_cost: 400, start_date: null, end_date: null,
    email: "pm@luminabio.com", oos: ["FDA audit PDF tweaks"],
    dailyHours: [5.5, 5.5, 5, 5, 5, 4.5, 4.5, 5.5, 5.5], // 46h -> Over-Scope
    teamIdx: [0, 2, 3, 5],
  },
  {
    id: "cinder", name: "Cinder Logistics", pod: "Automation Pod", billing_model: "retainer",
    retainer: 21000, cap: 115, overage_rate: 165, contractor_cost: 0, start_date: null, end_date: null,
    email: "tech@cinderlogistics.com", oos: ["EDI webhook retry"],
    dailyHours: [5, 5, 5, 5, 4.5, 4, 4, 5, 5.5], // 43h -> Over-Scope
    teamIdx: [1, 2, 3, 4],
  },
  {
    id: "harbor", name: "Harbor Retail", pod: "Brand & Web Pod", billing_model: "retainer",
    retainer: 18500, cap: 105, overage_rate: 160, contractor_cost: 0, start_date: null, end_date: null,
    email: "digital@harborretail.co", oos: [],
    dailyHours: [3.5, 3.5, 3, 3.5, 3, 3, 3, 3.5, 3.5], // 29.5h -> Watch
    teamIdx: [1, 2, 4, 5],
  },
  {
    id: "verge", name: "Verge Mobility", pod: "Core Product Pod", billing_model: "retainer",
    retainer: 24000, cap: 130, overage_rate: 175, contractor_cost: 0, start_date: null, end_date: null,
    email: "eng@vergemobility.io", oos: [],
    dailyHours: [4.5, 4, 4, 4, 4, 3.5, 3.5, 4.5, 4.5], // 36.5h -> Watch
    teamIdx: [0, 1, 3, 4],
  },
  {
    id: "oakridge", name: "Oakridge Wealth", pod: "Automation Pod", billing_model: "retainer",
    retainer: 19500, cap: 110, overage_rate: 165, contractor_cost: 0, start_date: null, end_date: null,
    email: "ops@oakridgewealth.com", oos: [],
    dailyHours: [3.5, 3.5, 3.5, 3.5, 3, 3, 3, 4, 4], // 31h -> Watch
    teamIdx: [1, 2, 3, 5],
  },
  {
    id: "pulse", name: "Pulse Diagnostics", pod: "Growth Pod", billing_model: "fixed_fee",
    retainer: 25000, cap: 160, overage_rate: 175, contractor_cost: 0, start_date: "2026-11-01", end_date: "2026-12-31",
    email: "team@pulsediagnostics.io", oos: [],
    dailyHours: [12, 12, 11, 12, 11, 10, 10, 12, 12], // 102h / 160h -> Watch
    teamIdx: [0, 1, 3, 4],
  },
  {
    id: "nimbus", name: "Nimbus Cloud", pod: "Core Product Pod", billing_model: "retainer",
    retainer: 27000, cap: 145, overage_rate: 180, contractor_cost: 0, start_date: null, end_date: null,
    email: "cto@nimbuscloud.dev", oos: [],
    dailyHours: [5, 5, 4.5, 4.5, 4.5, 4, 4, 5, 5], // 41.5h -> Watch
    teamIdx: [0, 2, 3, 4],
  },
  {
    id: "banyan", name: "Banyan Foods", pod: "Brand & Web Pod", billing_model: "retainer",
    retainer: 17500, cap: 115, overage_rate: 155, contractor_cost: 0, start_date: null, end_date: null,
    email: "brand@banyanfoods.com", oos: [],
    dailyHours: [3, 3, 2.5, 3, 2.5, 2, 2, 3, 3], // 24h -> Healthy
    teamIdx: [2, 3, 4, 5],
  },
  {
    id: "cobalt", name: "Cobalt Security", pod: "Automation Pod", billing_model: "retainer",
    retainer: 23000, cap: 140, overage_rate: 175, contractor_cost: 0, start_date: null, end_date: null,
    email: "sec@cobaltsec.io", oos: [],
    dailyHours: [3.5, 3.5, 3, 3, 3, 2.5, 2.5, 3.5, 3.5], // 28h -> Healthy
    teamIdx: [0, 1, 3, 5],
  },
  {
    id: "juniper", name: "Juniper Home", pod: "Brand & Web Pod", billing_model: "retainer",
    retainer: 16500, cap: 110, overage_rate: 150, contractor_cost: 0, start_date: null, end_date: null,
    email: "hello@juniperhome.co", oos: [],
    dailyHours: [2.5, 2.5, 2.5, 2.5, 2.5, 2, 2, 2.5, 3], // 22h -> Healthy
    teamIdx: [2, 4, 5],
  },
  {
    id: "summit", name: "Summit Freight", pod: "Automation Pod", billing_model: "tm",
    retainer: 21500, cap: 0, overage_rate: 155, contractor_cost: 0, start_date: null, end_date: null,
    email: "dispatch@summitfreight.com", oos: [],
    dailyHours: [5, 5, 4.5, 5, 4.5, 3.5, 3.5, 5.5, 5.5], // 42h -> Healthy T&M
    teamIdx: [1, 3, 4, 5],
  },
];

const d = db();
setWorkspaceMode("demo");
const today = localDate();
const period = currentPeriod();
const maxDay = period === today.slice(0, 7) ? Math.min(9, Math.max(1, Number(today.slice(8, 10)))) : 9;

tx(d, () => {
  d.prepare("DELETE FROM time_entries WHERE source_system = 'harvest'").run();
  d.prepare("DELETE FROM tasks WHERE source_system = 'clickup'").run();
  d.prepare("DELETE FROM invoices_costs WHERE source_system = 'quickbooks'").run();

  const c = d.prepare(`INSERT INTO clients (id, name, monthly_retainer_usd, monthly_retainer_cents, retainer_hours_cap, status, pod, contact_email, billing_model, overage_rate_usd, overage_rate_cents, start_date, end_date)
    VALUES (?,?,?,?,?,'active', ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name=excluded.name, monthly_retainer_usd=excluded.monthly_retainer_usd, monthly_retainer_cents=excluded.monthly_retainer_cents,
    retainer_hours_cap=excluded.retainer_hours_cap, pod=excluded.pod, contact_email=excluded.contact_email,
    billing_model=excluded.billing_model, overage_rate_usd=excluded.overage_rate_usd, overage_rate_cents=excluded.overage_rate_cents, start_date=excluded.start_date, end_date=excluded.end_date`);
  const mp = d.prepare("INSERT OR IGNORE INTO client_mappings (source_system, external_ref, client_id) VALUES (?,?,?)");
  for (const x of CLIENTS) {
    c.run(x.id, x.name, x.retainer, Math.round(x.retainer * 100), x.cap, x.pod, x.email, x.billing_model, x.overage_rate, Math.round(x.overage_rate * 100), x.start_date, x.end_date);
    mp.run("harvest", `proj-${x.id}`, x.id);
    mp.run("clickup", `list:${x.id}`, x.id);
    mp.run("quickbooks", `customer:${x.id}`, x.id);
  }
  const ur = d.prepare(`INSERT INTO user_cost_rates (source_system, user_id, hourly_cost_usd, hourly_cost_cents) VALUES ('harvest', ?, ?, ?)
    ON CONFLICT (source_system, user_id) DO UPDATE SET hourly_cost_usd=excluded.hourly_cost_usd, hourly_cost_cents=excluded.hourly_cost_cents`);
  for (const member of TEAM) ur.run(member.id, member.rate, Math.round(member.rate * 100));

  for (const p of ["harvest", "clickup", "quickbooks"])
    d.prepare(`INSERT INTO oauth_tokens (provider, access_token, status, expires_at) VALUES (?, 'plain:demo', 'Connected', datetime('now','+1 day'))
      ON CONFLICT (provider) DO NOTHING`).run(p);
});

// All entries strictly between period-01 and today (2026-12-01 .. 2026-12-09).
const entries: TimeEntryIn[] = [];
for (const x of CLIENTS) {
  let n = 0;
  for (let dayIdx = 0; dayIdx < x.dailyHours.length; dayIdx++) {
    const day = Math.min(maxDay, dayIdx + 1);
    const loggedAt = `${period}-${String(day).padStart(2, "0")}`;
    if (loggedAt > today) continue;
    let left = x.dailyHours[dayIdx];
    while (left > 0) {
      const h = Math.min(8, Math.round(left * 100) / 100);
      const member = TEAM[x.teamIdx[n % x.teamIdx.length]];
      entries.push({
        source_system: "harvest",
        external_id: `${x.id}-${n}`,
        project_id: `proj-${x.id}`,
        user_id: member.id,
        hours: h,
        billable: true,
        hourly_cost_usd: member.rate,
        logged_at: loggedAt,
      });
      left = Math.round((left - h) * 100) / 100;
      n++;
    }
  }
}

// 6 untagged entries (no project mapping) => "Unattributed / Needs Tagging", all <= today
for (let i = 0; i < 6; i++) {
  const day = Math.min(maxDay, i + 2);
  const loggedAt = `${period}-${String(day).padStart(2, "0")}`;
  const member = TEAM[i % TEAM.length];
  entries.push({
    source_system: "harvest",
    external_id: `untagged-${i}`,
    project_id: null,
    user_id: member.id,
    hours: 1.5,
    billable: false,
    hourly_cost_usd: member.rate,
    logged_at: loggedAt,
  });
}

upsertTimeEntries(entries);
upsertTasks(CLIENTS.flatMap((x) => x.oos.map((name, i) => ({
  source_system: "clickup", external_id: `${x.id}-oos-${i}`,
  external_client_ref: `list:${x.id}`, name, status: "in progress", in_scope: false,
}))));
upsertInvoicesCosts(CLIENTS.map((x) => ({
  source_system: "quickbooks", external_id: `inv:${x.id}:${period}`,
  external_client_ref: `customer:${x.id}`, revenue_usd: x.retainer, contractor_cost_usd: x.contractor_cost, period_month: period,
})));
for (const p of ["harvest", "clickup", "quickbooks"])
  d.prepare("INSERT INTO sync_runs (source_system, kind, status, records, last_synced_at) VALUES (?, 'poll', 'success', 0, ?)").run(p, new Date().toISOString());

const { portfolio } = runAggregation(period);
const brief = await generateBrief(period);
console.log(JSON.stringify({ seeded: CLIENTS.length, entries: entries.length, portfolio, brief: brief.bullets }, null, 2));
