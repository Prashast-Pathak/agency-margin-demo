/**
 * Deterministic margin & aggregation engine. Pure arithmetic over SQL aggregates.
 * Money is computed in integer cents to avoid float drift. No LLM is ever involved here.
 */
import { db, tx, currentPeriod, nowIso, localDate } from "./db.ts";
import { config } from "./config.ts";

export type Status = "Healthy" | "Watch" | "Over-Scope";
export type BillingModel = "retainer" | "fixed_fee" | "tm";

export type ClientInput = {
  retainer_usd: number; hours_cap: number; hours_used: number;
  labor_cost_usd: number; contractor_cost_usd: number; overage_rate_usd: number;
  billing_model?: BillingModel;
  start_date?: string | null;
  end_date?: string | null;
};

export type ComputeOpts = {
  watchBurnPct: number;
  targetMarginPct: number;
  daysElapsed?: number;
  daysInMonth?: number;
  period?: string;
  asOfDate?: string;
  trailingDailyPace?: number;
  dataDays?: number;
};

export type ClientMetrics = {
  revenue_usd: number; hours_used: number; hours_cap: number; burn_pct: number; loaded_cost: number;
  projected_eom_cost: number; projected_margin_pct: number; mtd_prorated_margin_pct: number | null;
  overage_hours: number; unbilled_overage_usd: number; net_margin_pct: number; status: Status;
  projected_burn_pct: number | null; run_out_date: string | null; projected_unbilled_usd: number;
  timeline_pct: number | null; budget_pct: number | null; realization_pct: number | null;
};

const cents = (usd: number) => Math.round(usd * 100);
const usd = (c: number) => c / 100;
const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

function addDays(isoDate: string, days: number): string {
  const dt = new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * 86_400_000);
  return dt.toISOString().slice(0, 10);
}

function daysBetween(startIso: string, endIso: string): number {
  return Math.round((Date.parse(`${endIso}T00:00:00Z`) - Date.parse(`${startIso}T00:00:00Z`)) / 86_400_000);
}

export function parsePerson(userId: string): { user_name: string; role: string | null } {
  const m = /^(.+?)\s*\(([^)]+)\)\s*$/.exec(userId);
  return m ? { user_name: m[1].trim(), role: m[2].trim() } : { user_name: userId, role: null };
}

export function getEffectiveSettings() {
  const d = db();
  const rows = d.prepare("SELECT key, value_json FROM settings").all() as { key: string; value_json: string }[];
  const map = new Map(rows.map((r) => [r.key, JSON.parse(r.value_json)]));
  return {
    target_margin: typeof map.get("target_margin") === "number" ? map.get("target_margin") : config.targetMarginPct,
    watch_threshold: typeof map.get("watch_threshold") === "number" ? map.get("watch_threshold") : config.watchBurnPct,
    default_overage_rate: typeof map.get("default_overage_rate") === "number" ? map.get("default_overage_rate") : config.defaultOverageRateUsd,
  };
}

export type WorkspaceMode = "demo" | "live";

export function getWorkspaceMode(): WorkspaceMode {
  const row = db().prepare("SELECT value_json FROM settings WHERE key = 'workspace.mode'").get() as { value_json: string } | undefined;
  return row?.value_json === '"demo"' ? "demo" : "live";
}

export function setWorkspaceMode(mode: WorkspaceMode) {
  db().prepare(`INSERT INTO settings (key, value_json, updated_at) VALUES ('workspace.mode', ?, datetime('now'))
    ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`).run(JSON.stringify(mode));
}

export function periodPace(period: string, asOfDate = localDate()) {
  const [y, m] = period.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cur = asOfDate.slice(0, 7);
  let daysElapsed: number;
  if (period < cur) daysElapsed = daysInMonth;
  else if (period > cur) daysElapsed = 0;
  else daysElapsed = Math.min(daysInMonth, Math.max(1, Number(asOfDate.slice(8, 10))));
  const month_elapsed_pct = daysInMonth > 0 ? r1((daysElapsed / daysInMonth) * 100) : 100;
  return { daysInMonth, daysElapsed, month_elapsed_pct, asOfDate };
}

export function computeClient(
  i: ClientInput,
  opts: ComputeOpts = { watchBurnPct: config.watchBurnPct, targetMarginPct: config.targetMarginPct }
): ClientMetrics {
  const billingModel: BillingModel = i.billing_model ?? "retainer";
  const revenueC = cents(i.retainer_usd);
  const loadedC = cents(i.labor_cost_usd) + cents(i.contractor_cost_usd);
  const hoursUsed = r2(i.hours_used);
  const overage = i.hours_cap > 0 ? Math.max(0, r2(hoursUsed - i.hours_cap)) : 0;
  const unbilledC = billingModel === "tm" ? 0 : Math.round(overage * cents(i.overage_rate_usd));
  const burn = i.hours_cap > 0 ? (hoursUsed / i.hours_cap) * 100 : (hoursUsed > 0 && billingModel !== "tm" ? Infinity : 0);

  const hasPace = opts.daysElapsed !== undefined && opts.daysInMonth !== undefined
    && opts.daysElapsed > 0 && opts.daysElapsed < opts.daysInMonth;
  const hasInsufficientData = opts.dataDays !== undefined
    ? opts.dataDays < 7
    : (opts.daysElapsed !== undefined && opts.daysElapsed < 7);

  let projectedHours = hoursUsed;
  let projectedBurn: number | null = burn;
  let timeline_pct: number | null = null;
  let budget_pct: number | null = null;
  let realization_pct: number | null = null;

  if (billingModel === "fixed_fee") {
    budget_pct = i.hours_cap > 0 ? r1((hoursUsed / i.hours_cap) * 100)
      : (revenueC > 0 ? r1((loadedC / revenueC) * 100) : 0);
    if (i.start_date && i.end_date) {
      const asOf = opts.asOfDate ?? localDate();
      const totalMs = Date.parse(i.end_date) - Date.parse(i.start_date);
      const elapsedMs = Date.parse(asOf) - Date.parse(i.start_date);
      timeline_pct = totalMs > 0 ? r1(Math.max(0, Math.min(100, (elapsedMs / totalMs) * 100))) : 100;
    } else {
      timeline_pct = hasPace ? r1((opts.daysElapsed! / opts.daysInMonth!) * 100) : 100;
    }
    if (hasInsufficientData) {
      projectedHours = hoursUsed;
      projectedBurn = null;
    } else {
      projectedHours = timeline_pct > 0 && timeline_pct < 100 ? hoursUsed * (100 / timeline_pct) : hoursUsed;
      projectedBurn = timeline_pct > 0 && timeline_pct < 100 ? budget_pct * (100 / timeline_pct) : budget_pct;
    }
  } else if (billingModel === "tm") {
    if (hasInsufficientData) {
      projectedHours = hoursUsed;
      projectedBurn = null;
    } else if (hasPace) {
      const remainingDays = Math.max(0, opts.daysInMonth! - opts.daysElapsed!);
      const dailyPace = opts.trailingDailyPace ?? (hoursUsed / opts.daysElapsed!);
      projectedHours = hoursUsed + dailyPace * remainingDays;
      projectedBurn = i.hours_cap > 0 ? (projectedHours / i.hours_cap) * 100 : 0;
    } else {
      projectedHours = hoursUsed;
      projectedBurn = i.hours_cap > 0 ? (projectedHours / i.hours_cap) * 100 : 0;
    }
    const realizationHours = projectedBurn !== null ? projectedHours : hoursUsed;
    const potentialBillableC = Math.round(realizationHours * cents(i.overage_rate_usd));
    realization_pct = realizationHours > 0 && potentialBillableC > 0 ? r1((revenueC / potentialBillableC) * 100) : (revenueC > 0 ? 100 : 0);
  } else {
    if (hasInsufficientData) {
      projectedHours = hoursUsed;
      projectedBurn = null;
    } else if (hasPace) {
      const remainingDays = Math.max(0, opts.daysInMonth! - opts.daysElapsed!);
      const dailyPace = opts.trailingDailyPace ?? (hoursUsed / opts.daysElapsed!);
      projectedHours = hoursUsed + dailyPace * remainingDays;
      projectedBurn = i.hours_cap > 0 ? (projectedHours / i.hours_cap) * 100 : (projectedHours > 0 ? Infinity : 0);
    } else {
      projectedHours = hoursUsed;
      projectedBurn = burn;
    }
  }

  const projectedEomCostC = (hoursUsed > 0 && projectedBurn !== null)
    ? Math.round(loadedC * (projectedHours / hoursUsed))
    : loadedC;
  const margin = revenueC > 0
    ? ((revenueC - projectedEomCostC) / revenueC) * 100
    : (projectedEomCostC > 0 ? -100 : 0);

  const proratedRevenueC = (opts.daysElapsed !== undefined && opts.daysInMonth !== undefined && opts.daysInMonth > 0 && opts.daysElapsed > 0)
    ? Math.round(revenueC * (opts.daysElapsed / opts.daysInMonth))
    : revenueC;
  const mtdProratedMargin = billingModel === "fixed_fee"
    ? null
    : (proratedRevenueC > 0
      ? ((proratedRevenueC - loadedC) / proratedRevenueC) * 100
      : (loadedC > 0 ? -100 : 0));

  const projectedOverage = i.hours_cap > 0 ? Math.max(0, r2(projectedHours - i.hours_cap)) : 0;
  const projectedUnbilledC = billingModel === "retainer" ? Math.round(projectedOverage * cents(i.overage_rate_usd)) : 0;

  let run_out_date: string | null = null;
  if (!hasInsufficientData && i.hours_cap > 0 && hoursUsed > 0 && opts.daysElapsed && opts.daysElapsed > 0 && opts.daysInMonth && opts.period) {
    const dailyRate = opts.trailingDailyPace ?? (hoursUsed / opts.daysElapsed);
    if (hoursUsed >= i.hours_cap) {
      run_out_date = opts.asOfDate ?? `${opts.period}-${String(Math.max(1, opts.daysElapsed)).padStart(2, "0")}`;
    } else if (dailyRate > 0) {
      const dayOfRunOut = opts.daysElapsed + Math.ceil((i.hours_cap - hoursUsed) / dailyRate);
      if (dayOfRunOut <= opts.daysInMonth) {
        run_out_date = `${opts.period}-${String(Math.max(1, dayOfRunOut)).padStart(2, "0")}`;
      }
    }
  }

  let status: Status = "Healthy";
  if (billingModel === "fixed_fee") {
    if (overage > 0 || (projectedBurn !== null && projectedBurn > 110)) status = "Over-Scope";
    else if ((projectedBurn !== null && projectedBurn >= opts.watchBurnPct) || (budget_pct ?? 0) >= opts.watchBurnPct || (timeline_pct !== null && (budget_pct ?? 0) > timeline_pct) || (revenueC + loadedC > 0 && margin < opts.targetMarginPct - 10)) status = "Watch";
  } else if (billingModel === "tm") {
    if (i.hours_cap > 0 && (overage > 0 || (projectedBurn !== null && projectedBurn > 100))) status = "Over-Scope";
    else if ((i.hours_cap > 0 && projectedBurn !== null && projectedBurn >= opts.watchBurnPct) || (revenueC + loadedC > 0 && margin < opts.targetMarginPct - 10) || (hoursUsed > 0 && (realization_pct ?? 100) < 80)) status = "Watch";
  } else {
    if (overage > 0 || (projectedBurn !== null && projectedBurn > 100)) status = "Over-Scope";
    else if ((projectedBurn !== null && projectedBurn >= opts.watchBurnPct) || burn >= opts.watchBurnPct || (revenueC + loadedC > 0 && margin < opts.targetMarginPct - 10)) status = "Watch";
  }

  const effectiveBurn = billingModel === "fixed_fee" && i.hours_cap <= 0 ? (budget_pct ?? 0) : burn;

  return {
    revenue_usd: usd(revenueC), hours_used: hoursUsed, hours_cap: i.hours_cap,
    burn_pct: Number.isFinite(effectiveBurn) ? r1(effectiveBurn) : 999, loaded_cost: usd(loadedC),
    projected_eom_cost: usd(projectedEomCostC), projected_margin_pct: r1(margin), mtd_prorated_margin_pct: mtdProratedMargin === null ? null : r1(mtdProratedMargin),
    overage_hours: overage, unbilled_overage_usd: usd(unbilledC), net_margin_pct: r1(margin), status,
    projected_burn_pct: projectedBurn === null ? null : (Number.isFinite(projectedBurn) ? r1(projectedBurn) : 999),
    run_out_date,
    projected_unbilled_usd: usd(projectedUnbilledC),
    timeline_pct, budget_pct, realization_pct,
  };
}

export function periodBounds(period: string) {
  const [y, m] = period.split("-").map(Number);
  const start = `${period}-01`;
  const end = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10); // exclusive
  return { start, end };
}

/** Scheduled job: recompute client_metrics + portfolio_metrics for a period (default: current month). */
export function runAggregation(period = currentPeriod()) {
  const d = db();
  const { start, end } = periodBounds(period);
  const eff = getEffectiveSettings();
  const pace = periodPace(period);
  const asOfDate = pace.asOfDate;
  const trailStart = addDays(asOfDate, -13);

  const clients = d.prepare(`
    SELECT c.id, c.name, c.monthly_retainer_usd, c.retainer_hours_cap,
      COALESCE(c.billing_model, 'retainer') AS billing_model,
      COALESCE(c.currency, 'USD') AS currency,
      c.start_date, c.end_date,
      COALESCE(c.overage_rate_cents, CAST(ROUND(COALESCE(c.overage_rate_usd, ?) * 100) AS INTEGER), CAST(? * 100 AS INTEGER)) / 100.0 AS overage_rate,
      COALESCE((SELECT SUM(hours) FROM time_entries t WHERE t.client_id = c.id AND t.deleted = 0 AND t.logged_at >= ? AND t.logged_at < ? AND t.logged_at <= ?), 0) AS hours,
      COALESCE((SELECT SUM(hours * COALESCE(hourly_cost_cents, ROUND(hourly_cost_usd * 100)) / 100.0) FROM time_entries t WHERE t.client_id = c.id AND t.deleted = 0 AND t.logged_at >= ? AND t.logged_at < ? AND t.logged_at <= ?), 0) AS labor,
      COALESCE((SELECT SUM(contractor_cost_cents) / 100.0 FROM invoices_costs i WHERE i.client_id = c.id AND i.period_month = ? AND COALESCE(i.superseded, 0) = 0), 0) AS contractor
    FROM clients c WHERE c.status = 'active' ORDER BY c.name`)
    .all(eff.default_overage_rate, eff.default_overage_rate, start, end, asOfDate, start, end, asOfDate, period) as any[];

  const trailRows = d.prepare(`
    SELECT client_id,
      COALESCE(SUM(hours), 0) AS trail_hours,
      COUNT(DISTINCT logged_at) AS data_days,
      MIN(logged_at) AS min_date
    FROM time_entries
    WHERE deleted = 0 AND client_id IS NOT NULL AND logged_at >= ? AND logged_at <= ?
    GROUP BY client_id`).all(trailStart, asOfDate) as { client_id: string; trail_hours: number; data_days: number; min_date: string | null }[];
  const trailMap = new Map(trailRows.map((r) => [r.client_id, r]));

  const clientPeopleStmt = d.prepare(`
    SELECT COALESCE(user_id, 'unassigned') AS user_id,
      ROUND(SUM(hours), 2) AS hours,
      ROUND(COALESCE(SUM(hours * COALESCE(hourly_cost_cents, ROUND(hourly_cost_usd * 100)) / 100.0) / NULLIF(SUM(hours), 0), 0), 2) AS hourly_cost_usd,
      ROUND(SUM(hours * COALESCE(hourly_cost_cents, ROUND(hourly_cost_usd * 100)) / 100.0), 2) AS cost_usd
    FROM time_entries
    WHERE client_id = ? AND deleted = 0 AND logged_at >= ? AND logged_at < ? AND logged_at <= ?
    GROUP BY COALESCE(user_id, 'unassigned')
    ORDER BY cost_usd DESC, hours DESC`);

  const at = nowIso();
  const results: (ClientMetrics & { client_id: string; name: string })[] = [];
  const up = d.prepare(`
    INSERT INTO client_metrics (client_id, period_month, revenue_usd, hours_used, hours_cap, burn_pct, loaded_cost,
      overage_hours, unbilled_overage_usd, net_margin_pct, status,
      projected_burn_pct, run_out_date, projected_unbilled_usd, timeline_pct, budget_pct, realization_pct, calc_breakdown_json, computed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT (client_id, period_month) DO UPDATE SET revenue_usd=excluded.revenue_usd, hours_used=excluded.hours_used,
      hours_cap=excluded.hours_cap, burn_pct=excluded.burn_pct, loaded_cost=excluded.loaded_cost, overage_hours=excluded.overage_hours,
      unbilled_overage_usd=excluded.unbilled_overage_usd, net_margin_pct=excluded.net_margin_pct, status=excluded.status,
      projected_burn_pct=excluded.projected_burn_pct, run_out_date=excluded.run_out_date, projected_unbilled_usd=excluded.projected_unbilled_usd,
      timeline_pct=excluded.timeline_pct, budget_pct=excluded.budget_pct, realization_pct=excluded.realization_pct,
      calc_breakdown_json=excluded.calc_breakdown_json, computed_at=excluded.computed_at`);

  const ent = d.prepare(`
    SELECT COUNT(*) AS total, SUM(is_tagged = 0) AS untagged, COALESCE(SUM(hours),0) AS hours,
      COALESCE(SUM(CASE WHEN is_tagged = 0 THEN hours END),0) AS untagged_hours,
      COALESCE(SUM(CASE WHEN billable = 1 THEN hours END),0) AS billable_hours
    FROM time_entries WHERE deleted = 0 AND logged_at >= ? AND logged_at < ? AND logged_at <= ?`).get(start, end, asOfDate) as any;

  const missingUsers = (d.prepare(`
    SELECT DISTINCT COALESCE(user_id, 'unassigned') AS user_id
    FROM time_entries
    WHERE deleted = 0 AND logged_at >= ? AND logged_at < ? AND logged_at <= ? AND hourly_cost_usd <= 0 AND hours > 0`)
    .all(start, end, asOfDate) as { user_id: string }[]).map((r) => r.user_id);

  const byPersonRaw = d.prepare(`
    SELECT COALESCE(user_id, 'unassigned') AS user_id,
      ROUND(SUM(hours), 2) AS hours,
      ROUND(SUM(CASE WHEN billable = 1 THEN hours ELSE 0 END), 2) AS billable_hours,
      ROUND(COALESCE(SUM(hours * hourly_cost_usd) / NULLIF(SUM(hours), 0), 0), 2) AS hourly_cost_usd,
      ROUND(SUM(hours * COALESCE(hourly_cost_cents, ROUND(hourly_cost_usd * 100)) / 100.0), 2) AS cost_usd
    FROM time_entries
    WHERE deleted = 0 AND logged_at >= ? AND logged_at < ? AND logged_at <= ?
    GROUP BY COALESCE(user_id, 'unassigned')
    ORDER BY cost_usd DESC, hours DESC`).all(start, end, asOfDate) as any[];

  const byPerson = byPersonRaw.map((p) => {
    const { user_name, role } = parsePerson(p.user_id);
    return { ...p, user_name, role, missing_rate: p.hourly_cost_usd <= 0 && p.hours > 0 };
  });

  const personWeeklyRows = d.prepare(`
    SELECT COALESCE(user_id, 'unassigned') AS user_id,
      date(logged_at, '-' || ((CAST(strftime('%w', logged_at) AS INTEGER) + 6) % 7) || ' days') AS week_start,
      ROUND(SUM(hours), 2) AS hours
    FROM time_entries
    WHERE deleted = 0 AND logged_at >= ? AND logged_at < ? AND logged_at <= ?
    GROUP BY COALESCE(user_id, 'unassigned'), week_start
    ORDER BY week_start ASC`).all(start, end, asOfDate) as { user_id: string; week_start: string; hours: number }[];
  const weeklyByPerson = new Map<string, Array<{ week_start: string; hours: number }>>();
  for (const r of personWeeklyRows) {
    const list = weeklyByPerson.get(r.user_id) ?? [];
    list.push({ week_start: r.week_start, hours: r.hours });
    weeklyByPerson.set(r.user_id, list);
  }

  const seenUsers = new Set(byPerson.map((p) => p.user_id));
  const rateOnlyPeople = (d.prepare(`
    SELECT user_id, ROUND(MAX(COALESCE(hourly_cost_cents, ROUND(hourly_cost_usd * 100))) / 100.0, 2) AS hourly_cost_usd
    FROM user_cost_rates
    WHERE user_id IS NOT NULL AND TRIM(user_id) != ''
    GROUP BY user_id
    ORDER BY user_id ASC`).all() as { user_id: string; hourly_cost_usd: number }[])
    .filter((r) => !seenUsers.has(r.user_id))
    .map((r) => {
      const { user_name, role } = parsePerson(r.user_id);
      return {
        user_id: r.user_id,
        hours: 0,
        billable_hours: 0,
        hourly_cost_usd: r.hourly_cost_usd,
        cost_usd: 0,
        user_name,
        role,
        missing_rate: r.hourly_cost_usd <= 0,
        weekly_hours: [] as Array<{ week_start: string; hours: number }>,
      };
    });

  const teamByPerson = [
    ...byPerson.map((p) => ({ ...p, weekly_hours: weeklyByPerson.get(p.user_id) ?? [] })),
    ...rateOnlyPeople,
  ];

  const portfolio = tx(d, () => {
    let totalLaborC = 0;
    let totalContractorC = 0;
    for (const c of clients) {
      const trail = trailMap.get(c.id);
      const dataDays = Number(trail?.data_days ?? 0);
      const trailHours = Number(trail?.trail_hours ?? 0);
      const spanDays = trail?.min_date ? Math.min(14, Math.max(1, daysBetween(trail.min_date, asOfDate) + 1)) : 0;
      const trailingDailyPace = spanDays > 0 ? trailHours / spanDays : 0;

      const m = computeClient({
        retainer_usd: c.monthly_retainer_usd, hours_cap: c.retainer_hours_cap, hours_used: c.hours,
        labor_cost_usd: c.labor, contractor_cost_usd: c.contractor, overage_rate_usd: c.overage_rate,
        billing_model: c.billing_model as BillingModel, start_date: c.start_date, end_date: c.end_date,
      }, {
        watchBurnPct: eff.watch_threshold,
        targetMarginPct: eff.target_margin,
        daysElapsed: pace.daysElapsed,
        daysInMonth: pace.daysInMonth,
        period,
        asOfDate,
        trailingDailyPace,
        dataDays,
      });
      totalLaborC += cents(c.labor);
      totalContractorC += cents(c.contractor);
      const people = (clientPeopleStmt.all(c.id, start, end, asOfDate) as any[]).map((p) => {
        const { user_name, role } = parsePerson(p.user_id);
        return {
          user_id: p.user_id,
          user_name,
          role,
          hours: p.hours,
          hourly_cost_usd: p.hourly_cost_usd,
          cost_usd: p.cost_usd,
          missing_rate: p.hourly_cost_usd <= 0 && p.hours > 0,
        };
      });
      const breakdown = {
        billing_model: c.billing_model,
        revenue_usd: m.revenue_usd,
        labor_cost_usd: usd(cents(c.labor)),
        contractor_cost_usd: usd(cents(c.contractor)),
        loaded_cost_usd: m.loaded_cost,
        projected_eom_cost_usd: m.projected_eom_cost,
        projected_margin_pct: m.projected_margin_pct,
        mtd_prorated_margin_pct: m.mtd_prorated_margin_pct,
        overage_rate_usd: c.overage_rate,
        overage_hours: m.overage_hours,
        unbilled_overage_usd: m.unbilled_overage_usd,
        projected_unbilled_usd: m.projected_unbilled_usd,
        trailing_daily_pace: r2(trailingDailyPace),
        data_days: dataDays,
        by_person: people,
        top_people: people.slice(0, 3),
      };
      up.run(
        c.id, period, m.revenue_usd, m.hours_used, m.hours_cap, m.burn_pct, m.loaded_cost, m.overage_hours,
        m.unbilled_overage_usd, m.net_margin_pct, m.status,
        m.projected_burn_pct, m.run_out_date, m.projected_unbilled_usd,
        m.timeline_pct, m.budget_pct, m.realization_pct, JSON.stringify(breakdown), at
      );
      results.push({ client_id: c.id, name: c.name, billing_model: c.billing_model, ...m });
    }
    const revC = results.reduce((s, r) => s + cents(r.revenue_usd), 0);
    const costC = results.reduce((s, r) => s + cents(r.loaded_cost), 0);
    const projCostC = results.reduce((s, r) => s + cents(r.projected_eom_cost), 0);
    const nonFixed = results.filter((r) => r.billing_model !== "fixed_fee");
    const nonFixedRevC = nonFixed.reduce((s, r) => s + cents(r.revenue_usd), 0);
    const nonFixedCostC = nonFixed.reduce((s, r) => s + cents(r.loaded_cost), 0);
    const nonFixedProratedRevC = pace.daysInMonth > 0 ? Math.round(nonFixedRevC * (pace.daysElapsed / pace.daysInMonth)) : nonFixedRevC;
    const total = Number(ent.total) || 0;
    const untagged = Number(ent.untagged) || 0;
    const p = {
      period_month: period,
      day_of_month: pace.daysElapsed,
      days_in_month: pace.daysInMonth,
      month_elapsed_pct: pace.month_elapsed_pct,
      retainer_revenue_usd: usd(revC),
      loaded_cost_usd: usd(costC),
      projected_eom_cost_usd: usd(projCostC),
      labor_cost_usd: usd(totalLaborC),
      contractor_cost_usd: usd(totalContractorC),
      net_margin_pct: revC > 0 ? r1(((revC - projCostC) / revC) * 100) : 0,
      mtd_prorated_margin_pct: nonFixedProratedRevC > 0 ? r1(((nonFixedProratedRevC - nonFixedCostC) / nonFixedProratedRevC) * 100) : 0,
      target_margin_pct: eff.target_margin,
      unbilled_overage_usd: usd(results.reduce((s, r) => s + cents(r.unbilled_overage_usd), 0)),
      projected_unbilled_usd: usd(results.reduce((s, r) => s + cents(r.projected_unbilled_usd), 0)),
      overage_hours: r2(results.reduce((s, r) => s + r.overage_hours, 0)),
      over_scope_count: results.filter((r) => r.status === "Over-Scope").length,
      watch_count: results.filter((r) => r.status === "Watch").length,
      active_clients: results.length,
      billable_hours: r2(Number(ent.billable_hours)),
      available_hours: config.teamAvailableHours,
      utilization_pct: config.teamAvailableHours > 0 ? Math.round((Number(ent.billable_hours) / config.teamAvailableHours) * 100) : 0,
      data_completeness_pct: total > 0 ? Math.round(((total - untagged) / total) * 100) : 100,
      untagged_entries: untagged,
      untagged_hours: r2(Number(ent.untagged_hours)),
      total_entries: total,
      missing_cost_rates_count: missingUsers.length,
      missing_cost_rates_users: missingUsers,
      by_person: byPerson,
      team_by_person: teamByPerson,
      roster_complete: false,
      top_people: byPerson.slice(0, 5),
    };
    d.prepare(`INSERT INTO portfolio_metrics (period_month, payload_json, computed_at) VALUES (?,?,?)
               ON CONFLICT (period_month) DO UPDATE SET payload_json = excluded.payload_json, computed_at = excluded.computed_at`)
      .run(period, JSON.stringify(p), at);
    return p;
  });
  return { portfolio, clients: results };
}

export type Portfolio = ReturnType<typeof runAggregation>["portfolio"];
