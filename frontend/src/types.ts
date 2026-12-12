export type BillingModel = 'retainer' | 'tm' | 'fixed_fee';
export type ClientStatus = 'Over-Scope' | 'Watch' | 'Healthy';
export type ClientActionType = 'email_sent' | 'change_order' | 'absorbed' | 'snoozed' | 'clear';
export type KpiState = 'current' | 'provisional' | 'stale' | 'unavailable';

export interface KpiHealth {
  value: number | null;
  state: KpiState;
  missing_sources: string[];
  last_trusted_at?: string | null;
}

export interface PersonWeeklyHourPoint {
  week_start: string;
  hours: number;
}

export interface PersonStat {
  user_id: string;
  user_name?: string;
  role?: string;
  hours: number;
  billable_hours?: number;
  hourly_cost_usd?: number | null;
  cost_usd?: number;
  missing_rate?: boolean;
  weekly_hours?: PersonWeeklyHourPoint[];
}

export interface TaskBreakdownItem {
  task?: string;
  task_name?: string;
  name?: string;
  hours: number;
  cost_usd?: number;
  pct?: number;
}

export interface WeeklyHourPoint {
  week?: string;
  label?: string;
  hours: number;
  cap?: number;
}

export interface HandledState {
  client_id: string;
  period_month: string;
  action: ClientActionType;
  reason?: string | null;
  actor?: string | null;
  created_at?: string;
}

export interface ClientCalcBreakdown {
  formula?: string;
  hours_used?: number;
  hours_cap?: number;
  burn_pct?: number;
  projected_burn_pct?: number;
  projected_eom_hours?: number;
  projected_eom_cost_usd?: number;
  projected_margin_pct?: number;
  mtd_prorated_margin_pct?: number;
  overage_hours?: number;
  overage_rate_usd?: number;
  projected_unbilled_usd?: number;
  loaded_cost_usd?: number;
  contractor_cost_usd?: number;
  top_tasks?: TaskBreakdownItem[];
  by_person?: PersonStat[];
  [key: string]: unknown;
}

export interface ClientRecord {
  id: string;
  name: string;
  pod?: string;
  email?: string;
  billing_model: BillingModel;
  currency?: string;
  overage_rate_usd?: number | null;
  start_date?: string | null;
  end_date?: string | null;
  retainer: number;
  hours_used: number;
  hours_cap: number;
  burn_pct: number;
  loaded_cost: number;
  net_margin_pct: number;
  overage_hours: number;
  unbilled_overage_usd: number;
  status: ClientStatus;
  computed_at?: string;
  projected_burn_pct?: number | null;
  run_out_date?: string | null;
  projected_unbilled_usd?: number;
  timeline_pct?: number | null;
  budget_pct?: number | null;
  realization_pct?: number | null;
  projected_eom_cost?: number;
  projected_margin_pct?: number;
  mtd_prorated_margin_pct?: number | null;
  calc_breakdown?: ClientCalcBreakdown;
  top_people?: PersonStat[];
  weekly_hours?: WeeklyHourPoint[];
  handled_state?: HandledState | null;
}

export interface IntegrationHealth {
  provider: string;
  label: string;
  category: string;
  configured: boolean;
  status: string;
  last_synced_at?: string | null;
  last_run_status?: string | null;
  last_error?: string | null;
}

export interface BriefEmailDraft {
  client_id?: string;
  to?: string;
  subject?: string;
  body?: string;
  status?: string;
  sent_at?: string;
}

export interface DashboardData {
  workspace_mode: 'demo' | 'live';
  has_approved_data: boolean;
  setup_progress: { completed: number; total: number };
  period_month: string;
  day_of_month: number;
  days_in_month: number;
  month_elapsed_pct: number;
  computed_at: string;
  data_as_of?: {
    csv?: string | null;
    harvest?: string | null;
    qbo?: string | null;
  };
  missing_cost_rates_count: number;
  missing_cost_rates_users: string[];
  sync_health?: {
    status: string;
    last_synced_at?: string | null;
    integrations?: IntegrationHealth[];
  };
  data_completeness: {
    pct: number;
    untagged_entries: number;
    untagged_hours: number;
    total_entries: number;
    bucket?: string;
  } | null;
  kpis: {
    monthly_retainer_revenue: KpiHealth & {
      value_usd: number | null;
      delta_pct_vs_prev?: number | null;
      active_clients: number;
      calc_breakdown?: {
        formula?: string;
        clients?: Array<{
          id: string;
          name: string;
          billing_model: BillingModel;
          revenue_usd: number;
        }>;
      };
    };
    net_delivery_margin: KpiHealth & {
      value_pct: number | null;
      target_pct: number;
      loaded_cost_usd: number;
      projected_eom_cost_usd: number;
      mtd_prorated_margin_pct?: number | null;
      calc_breakdown?: {
        formula?: string;
        mtd_note?: string;
        revenue_usd: number;
        loaded_cost_usd: number;
        projected_eom_cost_usd: number;
        mtd_prorated_margin_pct?: number | null;
        labor_cost_usd?: number;
        contractor_cost_usd?: number;
        by_person?: PersonStat[];
      };
    };
    unbilled_scope_creep: KpiHealth & {
      value_usd: number | null;
      projected_unbilled_usd: number;
      over_scope_count: number;
      overage_hours: number;
      calc_breakdown?: {
        formula?: string;
        current_unbilled_usd: number;
        projected_unbilled_usd: number;
        clients?: Array<{
          id: string;
          name: string;
          overage_hours: number;
          overage_rate_usd?: number | null;
          unbilled_overage_usd: number;
          projected_unbilled_usd: number;
        }>;
      };
    };
    team_utilization: KpiHealth & {
      value_pct: number | null;
      billable_hours: number;
      available_hours: number;
      calc_breakdown?: {
        formula?: string;
        billable_hours: number;
        available_hours: number;
        roster_complete?: boolean;
        by_person?: PersonStat[];
      };
    };
  };
  clients: ClientRecord[];
  brief?: {
    id: number;
    bullets: string[];
    email?: BriefEmailDraft;
    generator: string;
    created_at: string;
  } | null;
}

export interface SettingsData {
  target_margin: number;
  watch_threshold: number;
  default_overage_rate: number;
  loaded_rates: Array<{
    source_system: string;
    user_id: string;
    hourly_cost_usd: number;
  }>;
  missing_users: string[];
}

export type OnboardingStepId = 'profile' | 'locale' | 'clients' | 'team' | 'deliverables' | 'sources' | 'targets' | 'first_import';

export interface OnboardingStep {
  id: OnboardingStepId;
  title: string;
  description: string;
  done: boolean;
  optional?: boolean;
}

export interface OnboardingState {
  values: {
    agency_name: string;
    owner_name: string;
    currency: string;
    timezone: string;
    deliverables_note: string;
    sources_note: string;
    team_confirmed: boolean;
    targets_confirmed: boolean;
    clients: Array<{ name: string; billing_model: 'retainer' | 'fixed_fee' | 'tm'; fee: number; hours_cap: number; overage_rate: number; renewal: string }>;
    team_members: Array<{ name: string; role: string; salary: number; hourly_cost: number }>;
    deliverables: Array<{ client_name: string; name: string; scope_hours: number; due_date: string; owner: string }>;
    source_answers: { time: string; project: string; invoices: string; cadence: string; local_only: boolean; approver: string };
  };
  steps: OnboardingStep[];
  completed: number;
  total: number;
}

export interface ChangelogEntry {
  id: number;
  entity_type: string;
  entity_id: string;
  action: string;
  actor?: string | null;
  reason?: string | null;
  details_json?: string | null;
  created_at: string;
}

export interface UnattributedEntry {
  id: number;
  source_system: string;
  external_id?: string | null;
  project_id?: string | null;
  user_id: string;
  hours: number;
  logged_at: string;
}

export interface CsvImportResult {
  preview?: boolean;
  imported?: number;
  skipped?: number;
  new_count: number;
  already_imported: number;
  error_rows: number;
  unmatched_clients: string[];
  headers?: string[];
  raw_file_id?: string;
  duplicate?: boolean;
  staged_rows?: number;
  review_item_id?: number;
}

export interface ReviewItem {
  id: number;
  kind: string;
  raw_file_id?: string | null;
  staging_row_ids: number[];
  question: string;
  options: unknown[];
  decision?: string | null;
}

export interface Deliverable {
  id: string;
  client_id: string;
  name: string;
  scope_hours?: number | null;
  budget_cents?: number | null;
  due_date?: string | null;
  owner_staff_id?: string | null;
  status: 'planned' | 'in_progress' | 'at_risk' | 'blocked' | 'done' | 'cancelled';
  source: string;
  hours_used: number;
  hours_remaining?: number | null;
  overdue: boolean;
  risk: string;
  projected_hours?: number | null;
  margin_impact_usd?: number;
  risk_level?: string;
  risk_reason?: string | null;
}

export type ActionKind = 'change_order' | 'email' | 'reassign' | 'reduce_scope' | 'absorb' | 'snooze' | 'resolve';
export interface ActionItem {
  id: string;
  subject_type: string;
  subject_id: string;
  kind: ActionKind;
  owner?: string | null;
  due_date?: string | null;
  status: 'open' | 'in_progress' | 'done' | 'snoozed';
  note?: string | null;
  include_in_close: number;
  recovered_cents?: number;
}
