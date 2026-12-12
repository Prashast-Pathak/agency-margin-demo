import type { ClientRecord, DashboardData, PersonStat } from './types';

export function formatUSD(val: number | null | undefined, hideMoney = false): string {
  if (hideMoney) return '••••';
  const n = Number(val ?? 0);
  if (!Number.isFinite(n)) return '$0';
  const abs = Math.abs(Math.round(n));
  return (n < 0 ? '-$' : '$') + abs.toLocaleString('en-US');
}

export function formatPct(val: number | null | undefined, decimals = 0): string {
  const n = Number(val ?? 0);
  if (!Number.isFinite(n)) return '0%';
  return `${n.toFixed(decimals)}%`;
}

export function formatShortDate(iso?: string | null): string | undefined {
  if (!iso) return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!m) return iso;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function formatPersonName(p: PersonStat): string {
  if (p.user_name) return p.user_name;
  const raw = p.user_id || 'Unknown';
  const idx = raw.indexOf(' (');
  return idx > 0 ? raw.slice(0, idx) : raw;
}

export function formatPersonRole(p: PersonStat): string {
  if (p.role) return p.role;
  const raw = p.user_id || '';
  const m = raw.match(/\(([^)]+)\)/);
  return m ? m[1] : '';
}

export function formatDataAsOf(data: DashboardData | null): string {
  if (!data) return 'Sign in required';
  if (data?.workspace_mode === 'live' && !data.has_approved_data) return 'No data yet';
  if (!data?.data_as_of) return 'Data as of Dec 9';
  const dates = [data.data_as_of.csv, data.data_as_of.harvest, data.data_as_of.qbo]
    .filter(Boolean)
    .map((s) => new Date(s as string).getTime())
    .filter((t) => Number.isFinite(t));
  if (!dates.length) return data?.workspace_mode === 'live' ? 'No data yet' : 'Demo data';
  const latest = new Date(Math.max(...dates));
  return `Data as of ${latest.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}

export function getStaleDays(data: DashboardData | null): number {
  if (!data?.data_as_of) return 0;
  const dates = [data.data_as_of.csv, data.data_as_of.harvest, data.data_as_of.qbo]
    .filter(Boolean)
    .map((s) => new Date(s as string).getTime())
    .filter((t) => Number.isFinite(t));
  if (!dates.length) return 0;
  const latest = Math.max(...dates);
  const now = data.computed_at ? new Date(data.computed_at).getTime() : Date.now();
  return Math.max(0, Math.floor((now - latest) / 86_400_000));
}

export function getTopLeakingTask(c: ClientRecord): { name: string; hours: number } | null {
  const tasks = c.calc_breakdown?.top_tasks;
  if (!tasks || !tasks.length) return null;
  const top = tasks[0];
  const name = top.task_name || top.task || top.name || 'Scope tasks';
  return { name, hours: Number(top.hours || 0) };
}

export interface PeriodWeekSlice {
  weekStart: string;
  clippedStart: string;
  clippedEnd: string;
  days: number;
  label: string;
  estCapHours: number;
}

export interface TeamMetrics {
  utilPct: number;
  utilLabel: 'Optimal' | 'High' | 'Low';
  billableHours: number;
  mtdAvailableHours: number;
  totalMonthlyCap: number;
  perPersonCap: number;
  overloadedCount: number;
  benchCount: number;
  rosterComplete: boolean;
  unassignedHours: number;
  people: Array<PersonStat & { capPct: number; name: string; roleLabel: string }>;
}

function isoDateUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function parseUtcDay(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

export function formatPeriodRange(periodMonth: string, dayOfMonth: number): string {
  const startIso = `${periodMonth}-01`;
  const endIso = `${periodMonth}-${String(Math.max(1, dayOfMonth)).padStart(2, '0')}`;
  const startShort = formatShortDate(startIso) || startIso;
  if (dayOfMonth <= 1) return startShort;
  const startDate = new Date(parseUtcDay(startIso));
  const endDate = new Date(parseUtcDay(endIso));
  if (startDate.getUTCMonth() === endDate.getUTCMonth()) {
    return `${startShort}–${endDate.getUTCDate()}`;
  }
  return `${startShort}–${formatShortDate(endIso) || endIso}`;
}

export function buildPeriodWeeks(
  periodMonth: string,
  dayOfMonth: number,
  daysInMonth: number,
  totalMonthlyCap: number,
  peopleCount: number,
): PeriodWeekSlice[] {
  const [y, m] = periodMonth.split('-').map(Number);
  if (!y || !m || daysInMonth <= 0 || dayOfMonth <= 0) return [];
  const startMs = Date.UTC(y, m - 1, 1);
  const clampedDay = Math.min(daysInMonth, Math.max(1, dayOfMonth));
  const endMs = Date.UTC(y, m - 1, clampedDay);
  const startDow = (new Date(startMs).getUTCDay() + 6) % 7; // 0 = Mon
  let weekMonMs = startMs - startDow * 86_400_000;
  const perPersonMonthly = peopleCount > 0 ? totalMonthlyCap / peopleCount : 0;
  const weeks: PeriodWeekSlice[] = [];

  while (weekMonMs <= endMs) {
    const weekSunMs = weekMonMs + 6 * 86_400_000;
    const clippedStartMs = Math.max(weekMonMs, startMs);
    const clippedEndMs = Math.min(weekSunMs, endMs);
    const days = Math.round((clippedEndMs - clippedStartMs) / 86_400_000) + 1;
    const clippedStart = isoDateUtc(clippedStartMs);
    const clippedEnd = isoDateUtc(clippedEndMs);
    const startLabel = formatShortDate(clippedStart) || clippedStart;
    const sameMonth = new Date(clippedStartMs).getUTCMonth() === new Date(clippedEndMs).getUTCMonth();
    const label =
      days === 1
        ? startLabel
        : sameMonth
          ? `${startLabel}–${new Date(clippedEndMs).getUTCDate()}`
          : `${startLabel}–${formatShortDate(clippedEnd) || clippedEnd}`;
    weeks.push({
      weekStart: isoDateUtc(weekMonMs),
      clippedStart,
      clippedEnd,
      days,
      label,
      estCapHours: perPersonMonthly > 0 ? (perPersonMonthly * days) / daysInMonth : 0,
    });
    weekMonMs += 7 * 86_400_000;
  }

  return weeks;
}

export function computeTeamMetrics(data: DashboardData | null): TeamMetrics {
  const t = data?.kpis?.team_utilization;
  const byPerson =
    t?.calc_breakdown?.by_person && t.calc_breakdown.by_person.length
      ? t.calc_breakdown.by_person
      : data?.kpis?.net_delivery_margin?.calc_breakdown?.by_person || [];
  const day = data?.day_of_month || data?.days_in_month || 1;
  const daysInMonth = data?.days_in_month || 30;
  const totalMonthlyCap = Number(t?.available_hours || 0);
  const mtdAvailableHours = Math.round(totalMonthlyCap * (day / daysInMonth));
  const billableHours = Number(t?.billable_hours || 0);
  const utilPct =
    mtdAvailableHours > 0
      ? Number(((billableHours / mtdAvailableHours) * 100).toFixed(1))
      : Number(t?.value_pct || 0);
  const utilLabel: 'Optimal' | 'High' | 'Low' =
    utilPct >= 70 && utilPct <= 90 ? 'Optimal' : utilPct > 90 ? 'High' : 'Low';

  const rosterComplete = Boolean(t?.calc_breakdown?.roster_complete);
  const unassignedRow = byPerson.find((p) => p.user_id === 'unassigned');
  const unassignedHours = Number(unassignedRow?.hours || 0);
  const namedPeople = byPerson.filter((p) => p.user_id !== 'unassigned');

  const perPersonCap = namedPeople.length > 0 ? mtdAvailableHours / namedPeople.length : 0;
  const people = namedPeople.map((p) => {
    const hours = Number(p.hours || 0);
    const capPct = perPersonCap > 0 ? Math.round((hours / perPersonCap) * 100) : 0;
    return {
      ...p,
      hours,
      capPct,
      name: formatPersonName(p),
      roleLabel: formatPersonRole(p),
    };
  });

  const overloadedCount = people.filter((p) => p.capPct > 95).length;
  const benchCount = people.filter((p) => p.capPct < 60).length;

  return {
    utilPct,
    utilLabel,
    billableHours,
    mtdAvailableHours,
    totalMonthlyCap,
    perPersonCap,
    overloadedCount,
    benchCount,
    rosterComplete,
    unassignedHours,
    people,
  };
}

export interface SetupStep {
  id: string;
  title: string;
  detail: string;
  done: boolean;
  actionLabel: string;
  actionTarget: 'csv' | 'settings' | 'unattributed' | 'brief';
}

export function computeSetupSteps(data: DashboardData | null): SetupStep[] {
  const hasCsvOrSync = Boolean(
    data?.data_as_of?.csv || data?.data_as_of?.harvest || data?.data_as_of?.qbo,
  );
  const allRatesSet = (data?.missing_cost_rates_count ?? 0) === 0;
  const taggedComplete = (data?.data_completeness?.pct ?? 0) >= 97;
  const hasHandledOrEmail = Boolean(
    data?.clients?.some((c) => c.handled_state && c.handled_state.action !== 'clear'),
  );

  return [
    {
      id: 'import',
      title: 'Connect time & finance data',
      detail: hasCsvOrSync ? 'Time & invoice feeds active' : 'Import Harvest CSV or sync integrations',
      done: hasCsvOrSync,
      actionLabel: 'Import CSV',
      actionTarget: 'csv',
    },
    {
      id: 'rates',
      title: 'Set loaded hourly cost rates',
      detail: allRatesSet
        ? 'All active staff have loaded rates'
        : `${data?.missing_cost_rates_count ?? 0} staff missing cost rates`,
      done: allRatesSet,
      actionLabel: 'Configure Rates',
      actionTarget: 'settings',
    },
    {
      id: 'tag',
      title: 'Resolve untagged time entries (≥97%)',
      detail: taggedComplete
        ? `${data?.data_completeness?.pct ?? 100}% attributed`
        : `${data?.data_completeness?.untagged_entries ?? 0} entries (${data?.data_completeness?.untagged_hours ?? 0}h) unattributed`,
      done: taggedComplete,
      actionLabel: 'Map Entries',
      actionTarget: 'unattributed',
    },
    {
      id: 'triage',
      title: 'Triage flagged client accounts',
      detail: hasHandledOrEmail
        ? 'At least one flagged account handled'
        : 'Review Over-Scope / Watch accounts and send or log action',
      done: hasHandledOrEmail,
      actionLabel: 'Open AI Brief',
      actionTarget: 'brief',
    },
  ];
}

export function billingModelLabel(m: string): string {
  if (m === 'tm') return 'T&M';
  if (m === 'fixed_fee') return 'Fixed-Fee';
  return 'Retainer';
}

export function exportClientsCsv(clients: ClientRecord[], periodMonth: string) {
  const headers = [
    'Client',
    'Pod',
    'Billing Model',
    'Revenue USD',
    'Hours Used',
    'Hours Cap',
    'Burn %',
    'Projected Burn %',
    'Loaded Cost USD',
    'Projected EOM Cost USD',
    'Net Margin %',
    'Projected Margin %',
    'Projected Overage USD',
    'Status',
    'Handled Action',
  ];
  const rows = clients.map((c) => [
    c.name,
    c.pod || '',
    billingModelLabel(c.billing_model),
    c.retainer,
    c.hours_used,
    c.hours_cap,
    c.burn_pct,
    c.projected_burn_pct ?? '',
    c.loaded_cost,
    c.projected_eom_cost ?? '',
    c.net_margin_pct,
    c.projected_margin_pct ?? '',
    c.projected_unbilled_usd ?? 0,
    c.status,
    c.handled_state?.action || '',
  ]);
  const csv = [headers, ...rows]
    .map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
    .join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `marginbrief-clients-${periodMonth || 'export'}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
