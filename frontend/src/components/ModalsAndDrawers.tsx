import { useEffect, useState } from 'react';
import { CheckCircle2, Circle, FileSpreadsheet, Upload, X } from 'lucide-react';
import {
  createMapping,
  fetchUnattributed,
  importCsv,
  saveOnboarding,
  approveRawFile,
} from '../api';
import type {
  ClientRecord,
  CsvImportResult,
  DashboardData,
  OnboardingState,
  ReviewItem,
  UnattributedEntry,
} from '../types';

/* 1. Calculation Breakdown / Why Flagged Modal */
export interface CalcModalState {
  title: string;
  formula?: string;
  summaryRows: Array<{ label: string; value: string }>;
  detailRows?: Array<{ left: string; right: string }>;
  note?: string;
}

export function ReviewInboxModal({
  open,
  items,
  onClose,
  onRefresh,
  onToast,
}: {
  open: boolean;
  items: ReviewItem[];
  onClose: () => void;
  onRefresh: () => void;
  onToast: (message: string, isError?: boolean) => void;
}) {
  if (!open) return null;
  const approve = async (rawFileId: string | null | undefined) => {
    if (!rawFileId) return;
    try { await approveRawFile(rawFileId); onToast('Import approved for canonical reporting'); onRefresh(); }
    catch (err) { onToast((err as Error).message, true); }
  };
  return <div className="overlay" onClick={onClose}><div className="modal-card review-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Review inbox">
    <div className="modal-head"><div><strong>Review inbox</strong><div className="onboarding-subtitle">Nothing enters canonical reporting until you approve it.</div></div><button type="button" className="close-x" onClick={onClose} aria-label="Close modal"><X size={15} /></button></div>
    <div className="modal-body">{items.length === 0 ? <div className="empty-review">No import decisions are waiting.</div> : <div className="review-list">{items.map((item) => <div className="review-item" key={item.id}><div><strong>{item.kind === 'csv_import' ? 'CSV import review' : item.kind}</strong><p>{item.question}</p><span>{item.staging_row_ids.length} staging row{item.staging_row_ids.length === 1 ? '' : 's'} · raw evidence retained</span></div><button type="button" className="pill-btn primary sm" disabled={!item.raw_file_id} onClick={() => approve(item.raw_file_id)}>Approve file</button></div>)}</div>}</div>
  </div></div>;
}

export function CalcModal({
  modal,
  onClose,
}: {
  modal: CalcModalState | null;
  onClose: () => void;
}) {
  if (!modal) return null;
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={modal.title}>
        <div className="modal-head">
          <div>
            <div style={{ fontSize: 17, fontWeight: 700, letterSpacing: '-0.02em' }}>{modal.title}</div>
            {modal.formula && (
              <div className="calc-formula-pill">{modal.formula}</div>
            )}
          </div>
          <button type="button" className="close-x" onClick={onClose} aria-label="Close modal">
            <X size={15} />
          </button>
        </div>
        <div className="modal-body">
          <div className="client-stat-grid">
            {modal.summaryRows.map((r) => (
              <div key={r.label} className="client-stat-tile">
                <div className="client-stat-label">{r.label}</div>
                <div className="client-stat-val num">{r.value}</div>
              </div>
            ))}
          </div>
          {modal.detailRows && modal.detailRows.length > 0 && (
            <div className="section-box">
              <div className="section-box-title">Line-Item Breakdown</div>
              <div className="calc-detail-list">
                {modal.detailRows.map((d, idx) => (
                  <div key={idx} className="calc-detail-row">
                    <span>{d.left}</span>
                    <span className="num" style={{ fontWeight: 700 }}>{d.right}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {modal.note && (
            <div style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-secondary)' }}>{modal.note}</div>
          )}
        </div>
        <div className="modal-foot">
          <button type="button" className="pill-btn primary sm" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

/* 2. CSV Import Modal */
export function CsvImportModal({
  open,
  clients,
  onClose,
  onRefresh,
  onToast,
}: {
  open: boolean;
  clients: ClientRecord[];
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, isErr?: boolean) => void;
}) {
  const [csvText, setCsvText] = useState('');
  const [preview, setPreview] = useState<CsvImportResult | null>(null);
  const [clientMap, setClientMap] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      setCsvText(String(reader.result || ''));
      setPreview(null);
    };
    reader.readAsText(f);
  };

  const handlePreview = async () => {
    if (!csvText.trim()) return onToast('Paste or upload CSV data first', true);
    setBusy(true);
    try {
      const res = await importCsv({ csv: csvText, preview: true, client_map: clientMap });
      setPreview(res);
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    if (!csvText.trim()) return;
    setBusy(true);
    try {
      const res = await importCsv({ csv: csvText, preview: false, client_map: clientMap });
      await onRefresh();
      onToast(`Imported ${res.imported ?? 0} entries (${res.skipped ?? 0} skipped)`);
      onClose();
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Import CSV">
        <div className="modal-head">
          <div>
            <div style={{ fontSize: 17, fontWeight: 700, letterSpacing: '-0.02em' }}>Import Time Entries CSV</div>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 2 }}>
              Upload a Harvest or Toggl export, preview deduplication, and map unmatched clients
            </div>
          </div>
          <button type="button" className="close-x" onClick={onClose} aria-label="Close modal">
            <X size={15} />
          </button>
        </div>
        <div className="modal-body">
          <label className="dropzone-box">
            <span className="dropzone-icon" aria-hidden="true">
              <FileSpreadsheet size={18} />
            </span>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 700, fontSize: 13.5 }}>Choose a Harvest or Toggl `.csv` file</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                Expected columns: Date, Client, Project, Person, Hours, Billable
              </div>
            </div>
            <span className="pill-btn sm">
              <Upload size={13} />
              Browse CSV
            </span>
            <input type="file" accept=".csv,text/csv" hidden onChange={handleFile} />
          </label>
          <textarea
            className="field-input"
            rows={6}
            placeholder="Or paste raw CSV rows here…"
            value={csvText}
            onChange={(e) => {
              setCsvText(e.target.value);
              setPreview(null);
            }}
          />
          {preview && (
            <div className="section-box">
              <div className="section-box-title">Preview Summary</div>
              <div className="client-stat-grid">
                <div className="client-stat-tile">
                  <div className="client-stat-label">New Rows</div>
                  <div className="client-stat-val num" style={{ color: 'var(--green)' }}>{preview.new_count}</div>
                </div>
                <div className="client-stat-tile">
                  <div className="client-stat-label">Already Imported</div>
                  <div className="client-stat-val num">{preview.already_imported}</div>
                </div>
                <div className="client-stat-tile">
                  <div className="client-stat-label">Error Rows</div>
                  <div
                    className="client-stat-val num"
                    style={{ color: preview.error_rows > 0 ? 'var(--red)' : 'inherit' }}
                  >
                    {preview.error_rows}
                  </div>
                </div>
              </div>
              {preview.unmatched_clients.length > 0 && (
                <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--amber)' }}>
                    Map Unmatched Clients ({preview.unmatched_clients.length})
                  </div>
                  {preview.unmatched_clients.map((raw) => (
                    <div key={raw} className="calc-detail-row" style={{ gap: 10 }}>
                      <span style={{ flex: 1, fontWeight: 600 }}>{raw}</span>
                      <select
                        className="field-input"
                        style={{ flex: 1 }}
                        value={clientMap[raw] || ''}
                        onChange={(e) => setClientMap((m) => ({ ...m, [raw]: e.target.value }))}
                      >
                        <option value="">-- Leave unattributed --</option>
                        {clients.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="modal-foot">
          <button type="button" className="pill-btn sm" onClick={handlePreview} disabled={busy}>
            Preview
          </button>
          <button type="button" className="pill-btn primary sm" onClick={handleImport} disabled={busy || !csvText.trim()}>
            {busy ? 'Importing…' : 'Import CSV'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* 3. Unattributed Time Mapping Modal */
export function UnattributedModal({
  open,
  clients,
  onClose,
  onRefresh,
  onToast,
}: {
  open: boolean;
  clients: ClientRecord[];
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, isErr?: boolean) => void;
}) {
  const [entries, setEntries] = useState<UnattributedEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedClient, setSelectedClient] = useState<Record<number, string>>({});

  const load = async () => {
    setLoading(true);
    try {
      const list = await fetchUnattributed();
      setEntries(list);
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) load();
  }, [open]);

  if (!open) return null;

  const handleMap = async (entry: UnattributedEntry) => {
    const clientId = selectedClient[entry.id];
    if (!clientId) return onToast('Select a client first', true);
    const ref = entry.project_id || entry.external_id || String(entry.id);
    try {
      const res = await createMapping({
        source_system: entry.source_system,
        external_ref: ref,
        client_id: clientId,
      });
      await onRefresh();
      await load();
      onToast(`Mapped & reattributed ${res.reattributed} entries`);
    } catch (err) {
      onToast((err as Error).message, true);
    }
  };

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Unattributed entries">
        <div className="modal-head">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 17, fontWeight: 700, letterSpacing: '-0.02em' }}>Unattributed Time Entries</span>
              <span className="sem-pill neutral num">{entries.length} pending</span>
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 2 }}>
              Map untagged entries to clients to bring data completeness to 100%
            </div>
          </div>
          <button type="button" className="close-x" onClick={onClose} aria-label="Close modal">
            <X size={15} />
          </button>
        </div>
        <div className="modal-body">
          {loading ? (
            <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Loading unattributed entries…</div>
          ) : entries.length === 0 ? (
            <div className="empty-state-box">
              <CheckCircle2 size={20} color="var(--green)" style={{ marginBottom: 6 }} />
              <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>All time entries are attributed</div>
              <div style={{ fontSize: 12.5, marginTop: 2 }}>100% of logged entries are mapped to active clients.</div>
            </div>
          ) : (
            entries.slice(0, 20).map((e) => (
              <div key={e.id} className="calc-detail-row" style={{ padding: '10px 12px', gap: 10 }}>
                <div style={{ fontSize: 13 }}>
                  <strong>{e.user_id}</strong> · <span className="sem-pill neutral num">{e.hours}h</span>
                  <div className="cell-sub num">
                    {e.logged_at} · ref: {e.project_id || e.external_id || e.id}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <select
                    className="field-input"
                    style={{ width: 175 }}
                    value={selectedClient[e.id] || ''}
                    onChange={(ev) => setSelectedClient((m) => ({ ...m, [e.id]: ev.target.value }))}
                  >
                    <option value="">Select client…</option>
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                  <button type="button" className="pill-btn primary sm" onClick={() => handleMap(e)}>
                    Map
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

/* 4. Setup Checklist Modal */
export function SetupChecklistModal({
  open,
  data,
  onClose,
  onAction,
  onSaved,
}: {
  open: boolean;
  data: DashboardData | null;
  onClose: () => void;
  onAction: (target: 'csv' | 'settings' | 'unattributed' | 'brief') => void;
  onSaved?: () => void;
}) {
  if (!open || !data) return null;
  return <OnboardingWizard data={data} onClose={onClose} onAction={onAction} onSaved={onSaved} />;
}

function OnboardingWizard({
  data,
  onClose,
  onAction,
  onSaved,
}: {
  data: DashboardData;
  onClose: () => void;
  onAction: (target: 'csv' | 'settings' | 'unattributed' | 'brief') => void;
  onSaved?: () => void;
}) {
  const [state, setState] = useState<OnboardingState | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [draft, setDraft] = useState<OnboardingState['values'] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/onboarding').then((r) => r.json()).then((next: OnboardingState) => {
      if (!cancelled) { setState(next); setDraft(next.values); }
    }).catch((err) => { if (!cancelled) setError((err as Error).message); });
    return () => { cancelled = true; };
  }, []);

  if (!state || !draft) {
    return (
      <div className="overlay" onClick={onClose}>
        <div className="modal-card onboarding-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Workspace setup">
          <div className="modal-head"><strong>Set up your workspace</strong><button type="button" className="close-x" onClick={onClose} aria-label="Close modal"><X size={15} /></button></div>
          <div className="modal-body">{error ? `Unable to load setup: ${error}` : 'Loading setup…'}</div>
        </div>
      </div>
    );
  }

  const step = state.steps[activeIndex];
  const save = async (values: Partial<OnboardingState['values']>) => {
    setSaving(true); setError(null);
    try {
      const changes = Object.fromEntries(Object.entries(values).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(state.values[key as keyof typeof state.values])));
      const next = await saveOnboarding(changes);
      setState(next); setDraft(next.values); onSaved?.();
      return next;
    } catch (err) {
      setError((err as Error).message); return null;
    } finally { setSaving(false); }
  };
  const next = async () => {
    const saved = await save(draft);
    if (saved && activeIndex < saved.steps.length - 1) setActiveIndex(activeIndex + 1);
  };
  const finishOrNext = async () => {
    if (activeIndex === state.steps.length - 1) { if (await save(draft)) onClose(); }
    else await next();
  };

  const updateList = <K extends 'clients' | 'team_members' | 'deliverables'>(key: K, index: number, field: string, value: string | number) => {
    const rows = [...draft[key]] as Array<Record<string, unknown>>;
    rows[index] = { ...rows[index], [field]: value };
    setDraft({ ...draft, [key]: rows } as typeof draft);
  };
  const addRow = (key: 'clients' | 'team_members' | 'deliverables') => {
    const row = key === 'clients'
      ? { name: '', billing_model: 'retainer' as const, fee: 0, hours_cap: 0, overage_rate: 0, renewal: '' }
      : key === 'team_members'
        ? { name: '', role: '', salary: 0, hourly_cost: 0 }
        : { client_name: '', name: '', scope_hours: 0, due_date: '', owner: '' };
    setDraft({ ...draft, [key]: [...draft[key], row] } as typeof draft);
  };
  const removeRow = (key: 'clients' | 'team_members' | 'deliverables', index: number) => {
    setDraft({ ...draft, [key]: draft[key].filter((_, rowIndex) => rowIndex !== index) } as typeof draft);
  };

  const renderEditor = () => {
    switch (step.id) {
      case 'profile': return <div className="onboarding-fields"><label>Agency name<input className="field-input" value={draft.agency_name} onChange={(e) => setDraft({ ...draft, agency_name: e.target.value })} placeholder="e.g. Northstar Studio" autoFocus /></label><label>Owner or operator<input className="field-input" value={draft.owner_name} onChange={(e) => setDraft({ ...draft, owner_name: e.target.value })} placeholder="e.g. Priya Shah" /></label></div>;
      case 'locale': return <div className="onboarding-fields"><label>Currency<select className="field-input" value={draft.currency || 'USD'} onChange={(e) => setDraft({ ...draft, currency: e.target.value })}><option>USD</option><option>EUR</option><option>GBP</option><option>CAD</option><option>AUD</option><option>INR</option></select></label><label>Timezone<input className="field-input" value={draft.timezone} onChange={(e) => setDraft({ ...draft, timezone: e.target.value })} placeholder="e.g. America/New_York" /></label></div>;
      case 'clients': return <div className="onboarding-fields"><p className="onboarding-help">Enter only known accounts. These are setup records, not invented performance data; actual KPIs still require approved imports.</p>{draft.clients.map((client, i) => <div className="onboarding-row" key={i}><input className="field-input" value={client.name} onChange={(e) => updateList('clients', i, 'name', e.target.value)} placeholder="Client name" aria-label={`Client ${i + 1} name`} /><select className="field-input" value={client.billing_model} onChange={(e) => updateList('clients', i, 'billing_model', e.target.value)} aria-label={`Billing model for client ${i + 1}`}><option value="retainer">Retainer</option><option value="fixed_fee">Fixed fee</option><option value="tm">T&M</option></select><input className="field-input num" type="number" min="0" value={client.fee} onChange={(e) => updateList('clients', i, 'fee', Number(e.target.value))} placeholder="Fee" aria-label={`Fee for client ${i + 1}`} /><input className="field-input num" type="number" min="0" value={client.hours_cap} onChange={(e) => updateList('clients', i, 'hours_cap', Number(e.target.value))} placeholder="Hours cap" aria-label={`Hours cap for client ${i + 1}`} /><button type="button" className="pill-btn sm" onClick={() => removeRow('clients', i)}>Remove</button></div>)}<button type="button" className="pill-btn" onClick={() => addRow('clients')}>Add client</button><button type="button" className="pill-btn" onClick={() => { onClose(); onAction('csv'); }}><Upload size={14} /> Import instead</button></div>;
      case 'team': return <div className="onboarding-fields"><p className="onboarding-help">Loaded cost = salary × 1.3 ÷ 1,600. Enter a salary or an explicit hourly override; the system keeps this separate from client-facing revenue.</p>{draft.team_members.map((member, i) => <div className="onboarding-row" key={i}><input className="field-input" value={member.name} onChange={(e) => updateList('team_members', i, 'name', e.target.value)} placeholder="Name" aria-label={`Team member ${i + 1} name`} /><input className="field-input" value={member.role} onChange={(e) => updateList('team_members', i, 'role', e.target.value)} placeholder="Role" aria-label={`Role for team member ${i + 1}`} /><input className="field-input num" type="number" min="0" value={member.salary} onChange={(e) => updateList('team_members', i, 'salary', Number(e.target.value))} placeholder="Annual salary" aria-label={`Salary for team member ${i + 1}`} /><input className="field-input num" type="number" min="0" value={member.hourly_cost} onChange={(e) => updateList('team_members', i, 'hourly_cost', Number(e.target.value))} placeholder="Hourly override" aria-label={`Hourly override for team member ${i + 1}`} /><button type="button" className="pill-btn sm" onClick={() => removeRow('team_members', i)}>Remove</button></div>)}<button type="button" className="pill-btn" onClick={() => addRow('team_members')}>Add team member</button><button type="button" className="pill-btn" onClick={() => { onClose(); onAction('settings'); }}>Open rate settings</button></div>;
      case 'deliverables': return <div className="onboarding-fields"><p className="onboarding-help">Capture known commitments now, even if the source is a task tool. Hours and risk are calculated only after time data is approved.</p>{draft.deliverables.map((item, i) => <div className="onboarding-row" key={i}><input className="field-input" value={item.client_name} onChange={(e) => updateList('deliverables', i, 'client_name', e.target.value)} placeholder="Client" aria-label={`Client for deliverable ${i + 1}`} /><input className="field-input" value={item.name} onChange={(e) => updateList('deliverables', i, 'name', e.target.value)} placeholder="Deliverable" aria-label={`Deliverable ${i + 1} name`} /><input className="field-input num" type="number" min="0" value={item.scope_hours} onChange={(e) => updateList('deliverables', i, 'scope_hours', Number(e.target.value))} placeholder="Scope hours" aria-label={`Scope hours for deliverable ${i + 1}`} /><input className="field-input" type="date" value={item.due_date} onChange={(e) => updateList('deliverables', i, 'due_date', e.target.value)} aria-label={`Due date for deliverable ${i + 1}`} /><button type="button" className="pill-btn sm" onClick={() => removeRow('deliverables', i)}>Remove</button></div>)}<button type="button" className="pill-btn" onClick={() => addRow('deliverables')}>Add deliverable</button><label>Where else do deliverables live?<textarea className="field-input onboarding-textarea" value={draft.deliverables_note} onChange={(e) => setDraft({ ...draft, deliverables_note: e.target.value })} placeholder="e.g. ClickUp spaces, Linear projects, or a weekly client document" /></label></div>;
      case 'sources': return <div className="onboarding-fields"><label>Where do you track time?<input className="field-input" value={draft.source_answers.time} onChange={(e) => setDraft({ ...draft, source_answers: { ...draft.source_answers, time: e.target.value } })} placeholder="e.g. Harvest, Toggl, spreadsheet" /></label><label>Where do you track project work?<input className="field-input" value={draft.source_answers.project} onChange={(e) => setDraft({ ...draft, source_answers: { ...draft.source_answers, project: e.target.value } })} placeholder="e.g. ClickUp, Linear, Asana" /></label><label>Where do invoices live?<input className="field-input" value={draft.source_answers.invoices} onChange={(e) => setDraft({ ...draft, source_answers: { ...draft.source_answers, invoices: e.target.value } })} placeholder="e.g. QuickBooks, Xero, spreadsheet" /></label><label>How often can reports be exported?<input className="field-input" value={draft.source_answers.cadence} onChange={(e) => setDraft({ ...draft, source_answers: { ...draft.source_answers, cadence: e.target.value } })} placeholder="e.g. Weekly Monday" /></label><label>Who approves uncertain rows?<input className="field-input" value={draft.source_answers.approver} onChange={(e) => setDraft({ ...draft, source_answers: { ...draft.source_answers, approver: e.target.value } })} placeholder="e.g. Finance lead" /></label><label className="checkbox-line"><input type="checkbox" checked={draft.source_answers.local_only} onChange={(e) => setDraft({ ...draft, source_answers: { ...draft.source_answers, local_only: e.target.checked } })} /> Process data locally only</label><p className="onboarding-help">These answers guide the recommended feed and cadence. No connector is required; local CSV/XLSX intake remains the default.</p></div>;
      case 'targets': return <div className="onboarding-action-card"><strong>{draft.targets_confirmed ? 'KPI targets confirmed' : 'Confirm the operating guardrails'}</strong><span>MarginBrief currently uses the configured target margin, burn threshold, and overage rate. You can edit them in Settings at any time.</span><div className="onboarding-inline-actions"><button type="button" className="pill-btn" onClick={() => { onClose(); onAction('settings'); }}>Open KPI settings</button><button type="button" className="pill-btn primary" onClick={() => setDraft({ ...draft, targets_confirmed: true })}>Confirm targets</button></div></div>;
      case 'first_import': return <div className="onboarding-action-card"><strong>{step.done ? 'First dataset approved' : 'Bring in the first dataset'}</strong><span>Use preview first. Review invalid rows and unmatched clients, then commit the exact fingerprinted file.</span><button type="button" className="pill-btn primary" onClick={() => { onClose(); onAction('csv'); }}><FileSpreadsheet size={14} /> Open import review</button></div>;
    }
  };

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal-card onboarding-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Workspace setup">
        <div className="modal-head">
          <div style={{ flex: 1 }}><div className="onboarding-title-row"><strong>Set up your workspace</strong><span className="sem-pill amber num">{state.completed}/{state.total}</span></div><div className="onboarding-subtitle">A guided setup for trustworthy margin and delivery reporting.</div><div className="checklist-progress" aria-hidden="true"><div className="checklist-progress-fill" style={{ width: `${Math.round((state.completed / state.total) * 100)}%` }} /></div></div>
          <button type="button" className="close-x" onClick={onClose} aria-label="Close modal">
            <X size={15} />
          </button>
        </div>
        <div className="modal-body">
          <div className="onboarding-layout"><div className="onboarding-step-list">{state.steps.map((s, i) => <button type="button" key={s.id} className={`onboarding-step ${i === activeIndex ? 'active' : ''}`} onClick={() => setActiveIndex(i)}><span className={`checklist-icon ${s.done ? 'done' : ''}`}>{s.done ? <CheckCircle2 size={17} /> : <Circle size={17} />}</span><span><strong>{i + 1}. {s.title}</strong>{s.optional && <em>Optional</em>}</span></button>)}</div><div className="onboarding-editor"><p className="eyebrow">Step {activeIndex + 1} of {state.total}</p><h2>{step.title}</h2><p className="onboarding-description">{step.description}</p>{renderEditor()}{error && <p className="form-error">{error}</p>}<div className="onboarding-footer"><button type="button" className="pill-btn" disabled={saving} onClick={async () => { if (await save(draft)) onClose(); }}>Save and exit</button><button type="button" className="pill-btn primary" disabled={saving} onClick={finishOrNext}>{saving ? 'Saving…' : activeIndex === state.steps.length - 1 ? 'Finish setup' : 'Save & continue'} </button></div></div></div>
        </div>
      </div>
    </div>
  );
}
