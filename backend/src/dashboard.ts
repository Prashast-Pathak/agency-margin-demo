import { db, currentPeriod } from "./db.ts";
import { CONNECTORS } from "./connectors/index.ts";
import { latestBrief } from "./brief.ts";
import { getWorkspaceMode, periodPace, periodBounds } from "./engine.ts";
import { getOnboarding } from "./onboarding.ts";

const prevPeriod = (p: string) => {
  const [y, m] = p.split("-").map(Number);
  return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
};

function latestTs(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a > b ? a : b;
}

export function getDashboard(period = currentPeriod()) {
  const d = db();
  const workspace_mode = getWorkspaceMode();
  const p = JSON.parse((d.prepare("SELECT payload_json FROM portfolio_metrics WHERE period_month = ?").get(period) as any)?.payload_json ?? "null");
  const prev = JSON.parse((d.prepare("SELECT payload_json FROM portfolio_metrics WHERE period_month = ?").get(prevPeriod(period)) as any)?.payload_json ?? "null");
  const pace = periodPace(period);

  const integrations = Object.values(CONNECTORS).map((c) => {
    const tok = d.prepare("SELECT status FROM oauth_tokens WHERE provider = ?").get(c.provider) as any;
    const last = d.prepare("SELECT status, last_synced_at, error_message, started_at FROM sync_runs WHERE source_system = ? AND status != 'running' ORDER BY id DESC LIMIT 1").get(c.provider) as any;
    const ok = d.prepare("SELECT last_synced_at FROM sync_runs WHERE source_system = ? AND status = 'success' ORDER BY id DESC LIMIT 1").get(c.provider) as any;
    return {
      provider: c.provider, label: c.label, category: c.category, configured: c.isConfigured(),
      status: tok?.status ?? "Disconnected", last_synced_at: ok?.last_synced_at ?? null,
      last_run_status: last?.status ?? null, last_error: last?.status === "error" ? last.error_message : null,
    };
  }).filter((i) => i.configured || i.status !== "Disconnected" || i.last_synced_at);

  const connected = integrations.filter((i) => i.status === "Connected");
  const lastSync = connected.map((i) => i.last_synced_at).filter(Boolean).sort().at(0) ?? null; // oldest = weakest link
  const health = integrations.some((i) => i.status !== "Connected") ? "degraded"
    : integrations.some((i) => i.last_run_status === "error") ? "warning" : "healthy";

  const csvTs = (d.prepare("SELECT MAX(updated_at) AS ts FROM time_entries WHERE source_system = 'csv' AND deleted = 0").get() as any)?.ts ?? null;
  const harvestEntryTs = (d.prepare("SELECT MAX(updated_at) AS ts FROM time_entries WHERE source_system = 'harvest' AND deleted = 0").get() as any)?.ts ?? null;
  const harvestSyncTs = (d.prepare("SELECT last_synced_at AS ts FROM sync_runs WHERE source_system = 'harvest' AND status = 'success' ORDER BY id DESC LIMIT 1").get() as any)?.ts ?? null;
  const qboInvTs = (d.prepare("SELECT MAX(updated_at) AS ts FROM invoices_costs WHERE source_system = 'quickbooks'").get() as any)?.ts ?? null;
  const qboSyncTs = (d.prepare("SELECT last_synced_at AS ts FROM sync_runs WHERE source_system = 'quickbooks' AND status = 'success' ORDER BY id DESC LIMIT 1").get() as any)?.ts ?? null;

  const data_as_of = {
    csv: csvTs,
    harvest: latestTs(harvestSyncTs, harvestEntryTs),
    qbo: latestTs(qboSyncTs, qboInvTs),
  };

  const handledRows = d.prepare("SELECT client_id, action, reason, actor, created_at FROM handled_state WHERE period_month = ?").all(period) as any[];
  const handledMap = new Map(handledRows.map((h) => [h.client_id, { action: h.action, reason: h.reason, actor: h.actor, created_at: h.created_at }]));

  const { start, end } = periodBounds(period);
  const approvedTimeRows = Number((d.prepare("SELECT COUNT(*) AS n FROM time_entries WHERE deleted = 0 AND logged_at >= ? AND logged_at < ?").get(start, end) as any)?.n ?? 0);
  const approvedRevenueRows = Number((d.prepare("SELECT COUNT(*) AS n FROM invoices_costs WHERE period_month = ?").get(period) as any)?.n ?? 0);
  const lastTrustedAt = latestTs(
    (d.prepare("SELECT MAX(updated_at) AS ts FROM time_entries WHERE deleted = 0 AND logged_at >= ? AND logged_at < ?").get(start, end) as any)?.ts,
    (d.prepare("SELECT MAX(updated_at) AS ts FROM invoices_costs WHERE period_month = ?").get(period) as any)?.ts,
  );
  const hasApprovedData = Boolean(p) && (approvedTimeRows > 0 || approvedRevenueRows > 0 || workspace_mode === "demo");
  const stale = lastTrustedAt ? (Date.now() - Date.parse(lastTrustedAt.replace(" ", "T") + (lastTrustedAt.endsWith("Z") ? "" : "Z"))) > 3 * 86400000 : false;
  const partial = Boolean(p && (Number(p.data_completeness_pct ?? 100) < 100 || Number(p.missing_cost_rates_count ?? 0) > 0));
  const kpiState = (value: number | null, missing_sources: string[], required: boolean): { value: number | null; state: "current" | "provisional" | "stale" | "unavailable"; missing_sources: string[]; last_trusted_at: string | null } => ({
    value: required && missing_sources.length ? null : value,
    state: missing_sources.length ? "unavailable" : partial ? "provisional" : stale ? "stale" : "current",
    missing_sources,
    last_trusted_at: lastTrustedAt,
  });
  const weeklyRows = d.prepare(`
    SELECT client_id,
      CAST((CAST(substr(logged_at, 9, 2) AS INTEGER) - 1) / 7 AS INTEGER) AS week_idx,
      ROUND(SUM(hours), 2) AS hours
    FROM time_entries
    WHERE deleted = 0 AND client_id IS NOT NULL AND logged_at >= ? AND logged_at < ? AND logged_at <= ?
    GROUP BY client_id, week_idx
    ORDER BY week_idx ASC`).all(start, end, pace.asOfDate) as { client_id: string; week_idx: number; hours: number }[];
  const weeklyMap = new Map<string, { label: string; hours: number }[]>();
  for (const r of weeklyRows) {
    const arr = weeklyMap.get(r.client_id) ?? [];
    arr.push({ label: `W${r.week_idx + 1}`, hours: r.hours });
    weeklyMap.set(r.client_id, arr);
  }

  const clients = (d.prepare(`
    SELECT c.id, c.name, c.pod, c.contact_email AS email,
      COALESCE(c.billing_model, 'retainer') AS billing_model,
      COALESCE(c.currency, 'USD') AS currency,
      c.overage_rate_usd, c.start_date, c.end_date,
      m.revenue_usd AS retainer, m.hours_used, m.hours_cap, m.burn_pct,
      m.loaded_cost, m.net_margin_pct, m.overage_hours, m.unbilled_overage_usd, m.status, m.computed_at,
      m.projected_burn_pct, m.run_out_date, m.projected_unbilled_usd,
      m.timeline_pct, m.budget_pct, m.realization_pct, m.calc_breakdown_json
    FROM client_metrics m JOIN clients c ON c.id = m.client_id
    WHERE m.period_month = ? AND c.status = 'active' ORDER BY c.name`).all(period) as any[]).map((c) => {
    const { calc_breakdown_json, ...rest } = c;
    const calc_breakdown = calc_breakdown_json ? JSON.parse(calc_breakdown_json) : null;
    return {
      ...rest,
      projected_eom_cost: calc_breakdown?.projected_eom_cost_usd ?? rest.loaded_cost,
      projected_margin_pct: calc_breakdown?.projected_margin_pct ?? rest.net_margin_pct,
      mtd_prorated_margin_pct: calc_breakdown?.mtd_prorated_margin_pct ?? null,
      calc_breakdown,
      top_people: calc_breakdown?.top_people ?? (calc_breakdown?.by_person ?? []).slice(0, 3),
      weekly_hours: weeklyMap.get(c.id) ?? [],
      handled_state: handledMap.get(c.id) ?? null,
    };
  });

  const delta = p && prev && prev.retainer_revenue_usd > 0
    ? Math.round(((p.retainer_revenue_usd - prev.retainer_revenue_usd) / prev.retainer_revenue_usd) * 1000) / 10 : null;

  const revenueMissing = workspace_mode === "live" && approvedRevenueRows === 0 ? ["revenue"] : [];
  const timeMissing = workspace_mode === "live" && approvedTimeRows === 0 ? ["time"] : [];
  const kpis = {
    monthly_retainer_revenue: {
      ...kpiState(p?.retainer_revenue_usd ?? null, revenueMissing, true),
      value_usd: kpiState(p?.retainer_revenue_usd ?? null, revenueMissing, true).value,
      delta_pct_vs_prev: delta, active_clients: p?.active_clients ?? 0,
      calc_breakdown: p ? { formula: "Sum of active client revenue / retainers", clients: clients.map((c) => ({ id: c.id, name: c.name, billing_model: c.billing_model, revenue_usd: c.retainer })) } : undefined,
    },
    net_delivery_margin: {
      ...kpiState(p?.net_margin_pct ?? null, [...revenueMissing, ...timeMissing], true),
      value_pct: kpiState(p?.net_margin_pct ?? null, [...revenueMissing, ...timeMissing], true).value,
      target_pct: p?.target_margin_pct ?? 35, loaded_cost_usd: p?.loaded_cost_usd ?? null, projected_eom_cost_usd: p?.projected_eom_cost_usd ?? null,
      mtd_prorated_margin_pct: p?.mtd_prorated_margin_pct ?? null,
      calc_breakdown: p ? { formula: "(Revenue - Projected EOM Cost) / Revenue", mtd_note: "MTD pro-rated margin excludes fixed-fee projects (tracked on lifetime margin).", revenue_usd: p.retainer_revenue_usd, loaded_cost_usd: p.loaded_cost_usd, projected_eom_cost_usd: p.projected_eom_cost_usd ?? p.loaded_cost_usd, mtd_prorated_margin_pct: p.mtd_prorated_margin_pct ?? p.net_margin_pct, labor_cost_usd: p.labor_cost_usd ?? 0, contractor_cost_usd: p.contractor_cost_usd ?? 0, by_person: p.by_person ?? [], top_people: p.top_people ?? (p.by_person ?? []).slice(0, 5) } : undefined,
    },
    unbilled_scope_creep: {
      ...kpiState(p?.unbilled_overage_usd ?? null, timeMissing, true),
      value_usd: kpiState(p?.unbilled_overage_usd ?? null, timeMissing, true).value,
      projected_unbilled_usd: p?.projected_unbilled_usd ?? null, over_scope_count: p?.over_scope_count ?? null, overage_hours: p?.overage_hours ?? null,
      calc_breakdown: p ? { formula: "Sum of max(0, Hours Used - Hours Cap) * Overage Rate", current_unbilled_usd: p.unbilled_overage_usd, projected_unbilled_usd: p.projected_unbilled_usd ?? 0, clients: clients.filter((c) => c.unbilled_overage_usd > 0 || c.projected_unbilled_usd > 0).map((c) => ({ id: c.id, name: c.name, overage_hours: c.overage_hours, overage_rate_usd: c.overage_rate_usd, unbilled_overage_usd: c.unbilled_overage_usd, projected_unbilled_usd: c.projected_unbilled_usd })) } : undefined,
    },
    team_utilization: {
      ...kpiState(p?.utilization_pct ?? null, timeMissing, true),
      value_pct: kpiState(p?.utilization_pct ?? null, timeMissing, true).value,
      billable_hours: p?.billable_hours ?? null, available_hours: p?.available_hours ?? null,
      calc_breakdown: p ? { formula: "Billable Hours / Team Available Hours", billable_hours: p.billable_hours, available_hours: p.available_hours, roster_complete: p.roster_complete ?? false, by_person: p.team_by_person ?? p.by_person ?? [], top_people: p.top_people ?? (p.by_person ?? []).slice(0, 5) } : undefined,
    },
  };

  const onboarding = getOnboarding();
  return {
    workspace_mode,
    has_approved_data: hasApprovedData,
    setup_progress: { completed: workspace_mode === "demo" ? 8 : onboarding.completed, total: onboarding.total },
    period_month: period,
    day_of_month: p?.day_of_month ?? pace.daysElapsed,
    days_in_month: p?.days_in_month ?? pace.daysInMonth,
    month_elapsed_pct: p?.month_elapsed_pct ?? pace.month_elapsed_pct,
    computed_at: clients[0]?.computed_at ?? null,
    data_as_of,
    missing_cost_rates_count: p?.missing_cost_rates_count ?? 0,
    missing_cost_rates_users: p?.missing_cost_rates_users ?? [],
    sync_health: { status: health, last_synced_at: lastSync, integrations },
    data_completeness: p && hasApprovedData ? {
      pct: p.data_completeness_pct, untagged_entries: p.untagged_entries, untagged_hours: p.untagged_hours,
      total_entries: p.total_entries, bucket: "Unattributed / Needs Tagging",
    } : null,
    kpis,
    clients,
    brief: latestBrief(period),
  };
}
