import type {
  BriefEmailDraft,
  ChangelogEntry,
  ClientActionType,
  CsvImportResult,
  DashboardData,
  SettingsData,
  UnattributedEntry,
  OnboardingState,
  ReviewItem,
  Deliverable,
} from './types';

function getToken(): string {
  try {
    return localStorage.getItem('marginbrief_api_token') || '';
  } catch {
    return '';
  }
}

function getCsrf(): string {
  try { return localStorage.getItem('marginbrief_csrf') || ''; } catch { return ''; }
}

async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined),
  };
  if (options.body && !headers['content-type']) {
    headers['content-type'] = 'application/json';
  }
  const token = getToken();
  if (token) {
    headers['authorization'] = `Bearer ${token}`;
  }
  const csrf = getCsrf();
  if (csrf && options.method && options.method !== 'GET') headers['x-csrf-token'] = csrf;
  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    const msg =
      (data as { error?: string; message?: string } | null)?.error ||
      (data as { message?: string } | null)?.message ||
      `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}

export async function loginUser(username: string, password: string): Promise<void> {
  const result = await apiFetch<{ csrf_token: string }>(`/api/auth/login`, { method: 'POST', body: JSON.stringify({ username, password }) });
  try { localStorage.setItem('marginbrief_csrf', result.csrf_token); } catch { /* session cookie still applies */ }
}

export function authStatus(): Promise<{ needs_setup: boolean }> { return apiFetch(`/api/auth/status`); }
export function createOwner(username: string, password: string): Promise<void> {
  return apiFetch(`/api/auth/setup`, { method: 'POST', body: JSON.stringify({ username, password }) }).then(() => undefined);
}

export function fetchDashboard(period?: string): Promise<DashboardData> {
  const qs = period ? `?period=${encodeURIComponent(period)}` : '';
  return apiFetch<DashboardData>(`/api/dashboard${qs}`);
}

export function triggerSync(): Promise<{ results: unknown }> {
  return apiFetch(`/api/sync`, { method: 'POST', body: '{}' });
}

export function generateBrief(period?: string): Promise<DashboardData['brief']> {
  const qs = period ? `?period=${encodeURIComponent(period)}` : '';
  return apiFetch(`/api/brief/generate${qs}`, { method: 'POST', body: '{}' });
}

export function approveAndSendEmail(payload: {
  brief_id?: number;
  client_id: string;
  to: string;
  subject: string;
  body: string;
  actor?: string;
}): Promise<{ status: string; sent_at?: string; error?: string }> {
  return apiFetch(`/api/brief/approve-email`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function importCsv(payload: {
  csv: string;
  preview?: boolean;
  column_map?: Record<string, string>;
  client_map?: Record<string, string>;
  actor?: string;
}): Promise<CsvImportResult> {
  return apiFetch(`/api/import/csv`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function postClientAction(
  clientId: string,
  payload: { action: ClientActionType; reason?: string; actor?: string },
  period?: string,
): Promise<{ ok: boolean }> {
  const qs = period ? `?period=${encodeURIComponent(period)}` : '';
  return apiFetch(`/api/clients/${encodeURIComponent(clientId)}/action${qs}`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function patchClient(
  clientId: string,
  payload: {
    billing_model?: string;
    currency?: string;
    overage_rate_usd?: number | null;
    start_date?: string | null;
    end_date?: string | null;
    monthly_retainer_usd?: number;
    retainer_hours_cap?: number;
    actor?: string;
  },
): Promise<{ ok: boolean }> {
  return apiFetch(`/api/clients/${encodeURIComponent(clientId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function fetchSettings(): Promise<SettingsData> {
  return apiFetch(`/api/settings`);
}

export function fetchOnboarding(): Promise<OnboardingState> {
  return apiFetch(`/api/onboarding`);
}

export function saveOnboarding(payload: Partial<OnboardingState['values']> & { actor?: string }): Promise<OnboardingState> {
  return apiFetch(`/api/onboarding`, { method: 'POST', body: JSON.stringify(payload) });
}

export function fetchReviewItems(): Promise<{ items: ReviewItem[] }> {
  return apiFetch(`/api/review-items`);
}

export function fetchImports(): Promise<{ imports: Array<{ id: string; source_type: string; source_name?: string | null; status: string; imported: number; skipped: number; created_at: string; raw_file_id?: string | null }> }> {
  return apiFetch(`/api/imports`);
}

export function approveRawFile(rawFileId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/raw-files/${encodeURIComponent(rawFileId)}/approve`, { method: 'POST', body: '{}' });
}

export function rejectRawFile(rawFileId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/raw-files/${encodeURIComponent(rawFileId)}/reject`, { method: 'POST', body: '{}' });
}

export function undoRawFile(rawFileId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/raw-files/${encodeURIComponent(rawFileId)}/undo`, { method: 'POST', body: '{}' });
}

export function fetchDeliverables(): Promise<{ deliverables: Deliverable[] }> {
  return apiFetch(`/api/deliverables`);
}

export function createDeliverable(payload: { client_id: string; name: string; scope_hours?: number; due_date?: string }): Promise<{ deliverable: Deliverable }> {
  return apiFetch(`/api/deliverables`, { method: 'POST', body: JSON.stringify(payload) });
}

export function updateDeliverable(id: string, payload: { status: Deliverable['status'] }): Promise<{ deliverable: Deliverable }> {
  return apiFetch(`/api/deliverables/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) });
}

export function fetchActions(): Promise<{ actions: import('./types').ActionItem[] }> {
  return apiFetch(`/api/actions`);
}

export function fetchMonthClose(): Promise<{ actions: import('./types').ActionItem[]; recovered_cents: number }> {
  return apiFetch(`/api/month-close`);
}

export function fetchDataSources(): Promise<{ sources: Array<{ id: string; name: string; kind: string; health: string; last_received_at?: string | null; cadence_label?: string | null; cadence_weekday?: number | null; expected_message?: string | null }> }> {
  return apiFetch(`/api/data-sources`);
}

export function updateDataSource(id: string, payload: { cadence_label: string | null; cadence_weekday: number | null }) {
  return apiFetch(`/api/data-sources/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) });
}

export function fetchWatchFolders(): Promise<{ folders: Array<{ path: string; enabled: number; last_scan_at?: string | null }> }> {
  return apiFetch(`/api/watch-folders`);
}

export function addWatchFolder(path: string): Promise<{ path: string; queued: number }> {
  return apiFetch(`/api/watch-folders`, { method: 'POST', body: JSON.stringify({ path }) });
}

export function removeWatchFolder(path: string): Promise<{ removed: string }> {
  return apiFetch(`/api/watch-folders`, { method: 'DELETE', body: JSON.stringify({ path }) });
}

export function createAction(payload: { subject_type: string; subject_id: string; kind: import('./types').ActionKind; owner?: string; due_date?: string; note?: string; include_in_close?: boolean }): Promise<{ action: import('./types').ActionItem }> {
  return apiFetch(`/api/actions`, { method: 'POST', body: JSON.stringify(payload) });
}

export function updateAction(id: string, payload: { status?: import('./types').ActionItem['status']; owner?: string; due_date?: string; note?: string; include_in_close?: boolean }): Promise<{ action: import('./types').ActionItem }> {
  return apiFetch(`/api/actions/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) });
}

export function saveSettings(payload: {
  target_margin: number;
  watch_threshold: number;
  default_overage_rate: number;
  loaded_rates?: Array<{ source_system: string; user_id: string; hourly_cost_usd: number }>;
  actor?: string;
}): Promise<{ ok: boolean }> {
  return apiFetch(`/api/settings`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchChangelog(): Promise<{ entries: ChangelogEntry[] }> {
  return apiFetch(`/api/changelog`);
}

export function fetchUnattributed(): Promise<UnattributedEntry[]> {
  return apiFetch(`/api/unattributed`);
}

export function createMapping(payload: {
  source_system: string;
  external_ref: string;
  client_id: string;
}): Promise<{ reattributed: number }> {
  return apiFetch(`/api/mappings`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function buildEmailDraftForClient(
  client: {
    id: string;
    name: string;
    email?: string;
    hours_used: number;
    hours_cap: number;
    projected_burn_pct?: number | null;
    projected_unbilled_usd?: number;
    overage_rate_usd?: number | null;
    billing_model: string;
    realization_pct?: number | null;
  },
  briefEmail?: BriefEmailDraft | null,
): { to: string; subject: string; body: string } {
  if (briefEmail && briefEmail.client_id === client.id && briefEmail.subject && briefEmail.body) {
    return {
      to: briefEmail.to || client.email || '',
      subject: briefEmail.subject,
      body: briefEmail.body,
    };
  }
  const to = client.email || `team@${client.id}.io`;
  if (client.billing_model === 'tm') {
    return {
      to,
      subject: `${client.name} — Monthly T&M Utilization & Scope Check`,
      body: `Hi team,\n\nQuick mid-month check-in on ${client.name}. We've logged ${client.hours_used.toFixed(1)} hours this period (${Math.round(client.realization_pct ?? 100)}% realization).\n\nLet us know if you'd like to adjust sprint priorities for the remainder of the month.\n\nBest,\nDelivery Team`,
    };
  }
  const projPct = Math.round(client.projected_burn_pct ?? 0);
  const projUnbilled = Math.round(client.projected_unbilled_usd ?? 0);
  const rate = client.overage_rate_usd ?? 175;
  return {
    to,
    subject: `${client.name} — Monthly Retainer Scope & Sprint Alignment`,
    body: `Hi team,\n\nQuick scope check on this month's retainer for ${client.name}. We're currently at ${client.hours_used.toFixed(1)} of ${client.hours_cap} included hours and pacing toward ${projPct}% by month-end (~$${projUnbilled.toLocaleString('en-US')} projected overage at $${rate}/hr).\n\nWould you like us to:\n1. Approve a change order for the additional sprint scope, or\n2. Reprioritize the remaining backlog into next month's retainer?\n\nHappy to jump on a 10-minute call to align.\n\nBest,\nDelivery Team`,
  };
}
