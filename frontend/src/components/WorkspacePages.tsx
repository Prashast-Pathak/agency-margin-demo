import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Calculator,
  Clock,
  DollarSign,
  Download,
  FileBarChart2,
  History,
  Mail,
  Printer,
  RefreshCw,
  Save,
  Sliders,
  Sparkles,
  TrendingUp,
  Users,
} from 'lucide-react';
import { addWatchFolder, approveRawFile, createAction, createDeliverable, fetchActions, fetchChangelog, fetchDataSources, fetchDeliverables, fetchImports, fetchMonthClose, fetchReviewItems, fetchSettings, fetchWatchFolders, generateBrief, removeWatchFolder, saveSettings, undoRawFile, updateAction, updateDataSource, updateDeliverable } from '../api';
import type { ActionItem, ChangelogEntry, ClientRecord, DashboardData, Deliverable, SettingsData } from '../types';
import {
  billingModelLabel,
  exportClientsCsv,
  formatPeriodRange,
  formatUSD,
} from '../utils';
import { SparklineCard } from './SparklineCard';

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function parsePersonLabel(raw: string): { name: string; role: string } {
  const m = /^(.+?)\s*\(([^)]+)\)\s*$/.exec(raw);
  return m ? { name: m[1].trim(), role: m[2].trim() } : { name: raw, role: '' };
}

function ActionAssignment({ action, onSaved, onToast }: { action: ActionItem; onSaved: () => Promise<void>; onToast: (message: string, error?: boolean) => void }) {
  const [owner, setOwner] = useState(action.owner ?? '');
  const [due, setDue] = useState(action.due_date ?? '');
  const [busy, setBusy] = useState(false);
  return <form className="onboarding-inline-actions" onSubmit={async (event) => {
    event.preventDefault(); setBusy(true);
    try { await updateAction(action.id, { owner, due_date: due }); await onSaved(); onToast('Assignment saved'); }
    catch (error) { onToast((error as Error).message, true); }
    finally { setBusy(false); }
  }}><label>Owner<input className="field-input" value={owner} onChange={(event) => setOwner(event.target.value)} /></label><label>Due date<input type="date" className="field-input" value={due} onChange={(event) => setDue(event.target.value)} /></label><button className="pill-btn sm" disabled={busy} type="submit">Save assignment</button></form>;
}

export function DeliverablesPage({ clients, onToast }: { clients: ClientRecord[]; onToast: (msg: string, isErr?: boolean) => void }) {
  const [items, setItems] = useState<Deliverable[]>([]);
  const [actions, setActions] = useState<ActionItem[]>([]);
  const [name, setName] = useState('');
  const [clientId, setClientId] = useState(clients[0]?.id ?? '');
  const [scope, setScope] = useState('');
  const [due, setDue] = useState('');
  const [loading, setLoading] = useState(true);
  const load = async () => { setLoading(true); try { const [deliverables, actionRows] = await Promise.all([fetchDeliverables(), fetchActions()]); setItems(deliverables.deliverables); setActions(actionRows.actions); } catch (err) { onToast((err as Error).message, true); } finally { setLoading(false); } };
  useEffect(() => { load(); }, []);
  const add = async (e: React.FormEvent) => { e.preventDefault(); if (!clientId || !name.trim()) return; try { await createDeliverable({ client_id: clientId, name, scope_hours: scope ? Number(scope) : undefined, due_date: due || undefined }); setName(''); setScope(''); setDue(''); await load(); onToast('Deliverable added'); } catch (err) { onToast((err as Error).message, true); } };
  const openActions = actions.filter((a) => a.status !== 'done');
  const createDeliveryAction = async (item: Deliverable, kind: ActionItem['kind']) => { try { await createAction({ subject_type: 'deliverable', subject_id: item.id, kind, note: `${kind.replace('_', ' ')} for ${item.name}`, include_in_close: kind === 'change_order' }); await load(); onToast(`${kind.replace('_', ' ')} action created`); } catch (err) { onToast((err as Error).message, true); } };
  return <section className="workspace-page" aria-labelledby="deliverables-title">
    <div className="page-heading"><div><p className="eyebrow">Delivery commitments</p><h1 id="deliverables-title">Deliverables</h1><p>Track the work promised to each client and surface risk before hours disappear into an uncategorized total.</p></div></div>
    <div className="bento-card deliverables-add"><form onSubmit={add}><input className="field-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Deliverable name" aria-label="Deliverable name" /><select className="field-input" value={clientId} onChange={(e) => setClientId(e.target.value)} aria-label="Client">{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select><input className="field-input num" value={scope} onChange={(e) => setScope(e.target.value)} placeholder="Scope hours" aria-label="Scope hours" /><input className="field-input" type="date" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due date" /><button className="pill-btn primary" type="submit">Add deliverable</button></form></div>
    {openActions.length > 0 && <div className="bento-card"><p className="eyebrow">Action loop</p><h2>{openActions.length} open delivery action{openActions.length === 1 ? '' : 's'}</h2>{openActions.slice(0, 10).map((action) => <div className="deliverable-row" key={action.id}><div><strong>{action.kind.replace('_', ' ')}</strong><span>{action.note || action.subject_id}{action.owner ? ` · owner ${action.owner}` : ''}{action.due_date ? ` · due ${action.due_date}` : ''}</span></div><ActionAssignment action={action} onSaved={load} onToast={onToast} /><div className="onboarding-inline-actions"><button className="pill-btn sm" type="button" onClick={async () => { await updateAction(action.id, { include_in_close: !action.include_in_close }); await load(); onToast(action.include_in_close ? 'Removed from month close' : 'Included in month close'); }}>{action.include_in_close ? 'In month close' : 'Include in close'}</button><button className="pill-btn sm" type="button" onClick={async () => { await updateAction(action.id, { status: 'done' }); await load(); onToast('Action resolved'); }}>Resolve</button></div></div>)}</div>}
    <div className="deliverables-list">{loading ? <div className="bento-card">Loading deliverables…</div> : items.length === 0 ? <div className="bento-card empty-review">No deliverables yet. Add the first commitment above.</div> : items.map((item) => <div className={`bento-card deliverable-row ${item.risk === 'at_risk' ? 'risk' : ''}`} key={item.id}><div><strong>{item.name}</strong><span>{clients.find((c) => c.id === item.client_id)?.name ?? item.client_id} · {item.hours_used}h used{item.scope_hours == null ? '' : ` / ${item.scope_hours}h scope`}{item.projected_hours == null ? '' : ` · projected ${item.projected_hours}h`}</span>{item.risk_reason && <span>{item.risk_reason} Margin impact: ${Math.round(item.margin_impact_usd ?? 0).toLocaleString()}.</span>}</div><div className="deliverable-meta"><span className={`sem-pill ${item.risk === 'at_risk' ? 'amber' : item.status === 'done' ? 'green' : 'neutral'}`}>{item.risk === 'at_risk' ? `At risk · ${item.risk_level}` : item.status.replace('_', ' ')}</span>{item.risk === 'at_risk' && <div className="onboarding-inline-actions"><button className="pill-btn sm" type="button" onClick={() => createDeliveryAction(item, 'email')}>Draft email</button><button className="pill-btn sm" type="button" onClick={() => createDeliveryAction(item, 'change_order')}>Change order</button><button className="pill-btn sm" type="button" onClick={() => createDeliveryAction(item, 'reassign')}>Assign</button><button className="pill-btn sm" type="button" onClick={() => createDeliveryAction(item, 'absorb')}>Absorb</button><button className="pill-btn sm" type="button" onClick={() => createDeliveryAction(item, 'snooze')}>Snooze</button><button className="pill-btn sm" type="button" onClick={() => createDeliveryAction(item, 'resolve')}>Resolve</button></div>}{item.due_date && <span className="num">Due {item.due_date}</span>}<select className="field-input" value={item.status} onChange={async (e) => { try { await updateDeliverable(item.id, { status: e.target.value as Deliverable['status'] }); await load(); } catch (err) { onToast((err as Error).message, true); } }} aria-label={`Status for ${item.name}`}><option value="planned">Planned</option><option value="in_progress">In progress</option><option value="done">Done</option><option value="blocked">Blocked</option></select></div></div>)}</div>
  </section>;
}

export function DataSourcesPage({ onToast }: { onToast: (msg: string, isErr?: boolean) => void }) {
  const [sources, setSources] = useState<Array<{ id: string; name: string; kind: string; health: string; last_received_at?: string | null; cadence_label?: string | null; cadence_weekday?: number | null; expected_message?: string | null }>>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [cadenceLabel, setCadenceLabel] = useState('Weekly');
  const [cadenceWeekday, setCadenceWeekday] = useState('1');
  const [imports, setImports] = useState<Array<{ id: string; source_type: string; source_name?: string | null; status: string; imported: number; skipped: number; created_at: string; raw_file_id?: string | null }>>([]);
  const [watchFolders, setWatchFolders] = useState<Array<{ path: string; enabled: number; last_scan_at?: string | null }>>([]);
  const [folderPath, setFolderPath] = useState('');
  const load = async () => { try { const [sourcesResult, importsResult, foldersResult] = await Promise.all([fetchDataSources(), fetchImports(), fetchWatchFolders()]); setSources(sourcesResult.sources); setImports(importsResult.imports); setWatchFolders(foldersResult.folders); } catch (e) { onToast((e as Error).message, true); } };
  useEffect(() => { load(); }, []);
  const beginEdit = (source: typeof sources[number]) => { setEditingId(source.id); setCadenceLabel(source.cadence_label ?? 'Weekly'); setCadenceWeekday(String(source.cadence_weekday ?? 1)); };
  const saveCadence = async () => { if (!editingId) return; try { await updateDataSource(editingId, { cadence_label: cadenceLabel.trim() || null, cadence_weekday: cadenceLabel.trim() ? Number(cadenceWeekday) : null }); setEditingId(null); await load(); onToast('Cadence saved'); } catch (e) { onToast((e as Error).message, true); } };
  const saveFolder = async () => { try { const result = await addWatchFolder(folderPath); setFolderPath(''); await load(); onToast(result.queued ? `Folder added; ${result.queued} file${result.queued === 1 ? '' : 's'} queued` : 'Folder added'); } catch (e) { onToast((e as Error).message, true); } };
  const deleteFolder = async (path: string) => { try { await removeWatchFolder(path); await load(); onToast('Folder removed'); } catch (e) { onToast((e as Error).message, true); } };
  return <section className="workspace-page" aria-labelledby="sources-title"><div className="page-heading"><div><p className="eyebrow">Local intake</p><h1 id="sources-title">Data sources</h1><p>Named report formats are remembered, checked for structural drift, and held for review before they can change KPIs.</p></div></div><div className="deliverables-list">{sources.length === 0 ? <div className="bento-card empty-review">No named feeds yet. The first named preview creates a source profile.</div> : sources.map((source) => <div className="bento-card deliverable-row" key={source.id}><div><strong>{source.name}</strong><span>{source.kind} · {source.health === 'received' ? `last received ${source.last_received_at ?? 'recently'}` : 'not received yet'}</span>{source.expected_message && <span>{source.expected_message}</span>}</div><div className="deliverable-meta"><span className={`sem-pill ${source.health === 'received' ? 'green' : source.health === 'late' ? 'amber' : 'neutral'}`}>{source.health.replace('_', ' ')}</span>{source.cadence_label && <span>{source.cadence_label}</span>}<button type="button" className="pill-btn sm" onClick={() => beginEdit(source)}>Set cadence</button>{editingId === source.id && <><input className="field-input" value={cadenceLabel} onChange={(e) => setCadenceLabel(e.target.value)} aria-label={`Cadence label for ${source.name}`} placeholder="Weekly" /><select className="field-input" value={cadenceWeekday} onChange={(e) => setCadenceWeekday(e.target.value)} aria-label={`Cadence day for ${source.name}`}><option value="0">Sunday</option><option value="1">Monday</option><option value="2">Tuesday</option><option value="3">Wednesday</option><option value="4">Thursday</option><option value="5">Friday</option><option value="6">Saturday</option></select><button type="button" className="pill-btn sm" onClick={saveCadence}>Save</button></>}</div></div>)}</div><section className="bento-card" aria-labelledby="folders-title"><div className="capacity-head"><div><h2 id="folders-title">Watched folders</h2><p className="capacity-summary">CSV/XLSX files are fingerprinted, staged, and held for approval. Raw evidence stays on this computer.</p></div></div><div className="deliverables-list">{watchFolders.length === 0 ? <p className="empty-review">No folders configured yet.</p> : watchFolders.map((folder) => <div className="deliverable-row" key={folder.path}><div><strong>{folder.path}</strong><span>{folder.enabled ? 'Watching' : 'Disabled'}{folder.last_scan_at ? ` · last scan ${folder.last_scan_at}` : ''}</span></div></div>)}<div className="deliverables-add"><input className="field-input" value={folderPath} onChange={(e) => setFolderPath(e.target.value)} placeholder="/absolute/path/to/client/inbox" aria-label="Folder path" /><button type="button" className="pill-btn primary" onClick={saveFolder}>Add folder</button></div></div></section><section className="bento-card" aria-labelledby="import-history-title"><div className="capacity-head"><div><h2 id="import-history-title">Import history</h2><p className="capacity-summary">Every received file remains auditable; undo supersedes canonical rows without deleting the raw evidence.</p></div></div>{imports.length === 0 ? <p className="empty-review">No imports yet.</p> : <div className="deliverables-list">{imports.map((item) => <div className="deliverable-row" key={item.id}><div><strong>{item.source_name || item.source_type}</strong><span>{item.status} · {item.imported} imported · {item.skipped} exceptions · {new Date(item.created_at).toLocaleString()}</span></div>{item.raw_file_id && item.status === 'committed' && <button type="button" className="pill-btn sm" onClick={async () => { try { await undoRawFile(item.raw_file_id!); await load(); onToast('Import superseded; raw evidence retained'); } catch (e) { onToast((e as Error).message, true); } }}>Undo import</button>}</div>)}</div>}</section></section>;
}

export function ReviewInboxPage({ onToast }: { onToast: (msg: string, isErr?: boolean) => void }) {
  const [items, setItems] = useState<import('../types').ReviewItem[]>([]);
  const [loading, setLoading] = useState(true);
  const load = async () => { setLoading(true); try { setItems((await fetchReviewItems()).items); } catch (err) { onToast((err as Error).message, true); } finally { setLoading(false); } };
  useEffect(() => { load(); }, []);
  const approve = async (rawFileId?: string | null) => { if (!rawFileId) return; try { await approveRawFile(rawFileId); await load(); onToast('Import approved for canonical reporting'); } catch (err) { onToast((err as Error).message, true); } };
  return <section className="workspace-page" aria-labelledby="review-title"><div className="page-heading"><div><p className="eyebrow">Human decision point</p><h1 id="review-title">Review inbox</h1><p>Uncertain data stays outside canonical reporting until a person approves the raw evidence.</p></div></div>{loading ? <div className="bento-card">Loading review items…</div> : items.length === 0 ? <div className="bento-card empty-review">No import decisions are waiting.</div> : <div className="deliverables-list">{items.map((item) => <div className="bento-card deliverable-row" key={item.id}><div><strong>{item.kind === 'csv_import' ? 'CSV import review' : item.kind}</strong><span>{item.question}</span><span>{item.staging_row_ids.length} staging row{item.staging_row_ids.length === 1 ? '' : 's'} · raw evidence retained</span></div><button className="pill-btn sm" type="button" disabled={!item.raw_file_id} onClick={async () => { if (!item.raw_file_id) return; try { await rejectRawFile(item.raw_file_id); await load(); onToast("Import rejected; original file retained"); } catch (err) { onToast((err as Error).message, true); } }}>Reject file</button><button className="pill-btn primary sm" type="button" disabled={!item.raw_file_id} onClick={() => approve(item.raw_file_id)}>Approve file</button></div>)}</div>}</section>;
}

/* 1. Dedicated AI Margin Brief Page */
export function BriefPage({
  data,
  hideMoney,
  onOpenEmail,
  onSelectClient,
  onRefresh,
  onToast,
}: {
  data: DashboardData;
  hideMoney: boolean;
  onOpenEmail: (c: ClientRecord) => void;
  onSelectClient: (c: ClientRecord) => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, isErr?: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);

  const handleRegenerate = async () => {
    setBusy(true);
    try {
      await generateBrief(data.period_month);
      await onRefresh();
      onToast('AI Brief regenerated');
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const bullets = data.brief?.bullets || [];
  const periodRange = formatPeriodRange(data.period_month, data.day_of_month);
  const periodMeta = `${periodRange} · Day ${data.day_of_month} of ${data.days_in_month}`;
  const overScopeClients = data.clients.filter((c) => c.status === 'Over-Scope');
  const watchCount = data.clients.filter((c) => c.status === 'Watch').length;
  const projUnbilled = data.kpis.unbilled_scope_creep.projected_unbilled_usd ?? 0;
  const overageHours = data.kpis.unbilled_scope_creep.overage_hours ?? 0;
  const projMargin = data.kpis.net_delivery_margin.value_pct;
  const mtdProratedPct = data.kpis.net_delivery_margin.mtd_prorated_margin_pct ?? projMargin;
  const targetMargin = data.kpis.net_delivery_margin.target_pct;
  const topRiskClients = [...data.clients]
    .filter((c) => (c.projected_unbilled_usd ?? 0) > 0)
    .sort((a, b) => (b.projected_unbilled_usd ?? 0) - (a.projected_unbilled_usd ?? 0))
    .slice(0, 2);

  return (
    <div className="workspace-stack">
      <section className="kpi-row-4" aria-label="Brief summary metrics">
        <SparklineCard
          tint="mint"
          icon={<Sparkles size={15} strokeWidth={2.1} />}
          label="Brief Priorities"
          subTag={periodRange}
          subLabel={data.brief?.generator?.startsWith('llm') ? 'AI-written · verified' : 'Deterministic brief'}
          value={String(bullets.length)}
          footerChips={[
            { label: `${overScopeClients.length} Over-Scope` },
            { label: `${watchCount} Watch` },
          ]}
        />

        <SparklineCard
          tint="indigo"
          icon={<TrendingUp size={15} strokeWidth={2.1} />}
          label="Projected EOM Margin"
          subTag={periodRange}
          subLabel={`Target ${targetMargin}%`}
          value={hideMoney ? '••••' : `${projMargin}%`}
          footerChips={[
            { label: `MTD: ${hideMoney ? '••••' : `${mtdProratedPct}%`}` },
            { label: `${data.clients.length} Active Accounts` },
          ]}
        />

        <SparklineCard
          tint="coral"
          icon={<AlertTriangle size={15} strokeWidth={2.1} />}
          label="Projected Unbilled"
          subTag={periodRange}
          subLabel={`${overScopeClients.length} Over-Scope`}
          value={`~${formatUSD(projUnbilled, hideMoney)}`}
          footerChips={
            topRiskClients.length > 0
              ? topRiskClients.map((c) => ({
                  label: `${c.name.split(' ')[0]}: ~${formatUSD(c.projected_unbilled_usd ?? 0, hideMoney)}`,
                  onClick: () => onSelectClient(c),
                }))
              : [{ label: 'At Risk: $0' }, { label: '0 Clients' }]
          }
          onClick={topRiskClients[0] ? () => onSelectClient(topRiskClients[0]) : undefined}
        />

        <SparklineCard
          tint="amber"
          icon={<Clock size={15} strokeWidth={2.1} />}
          label="Current Overage"
          subTag={periodRange}
          subLabel="Hours past monthly cap"
          value={`${overageHours.toFixed(1)}h`}
          footerChips={[
            { label: `Elapsed: ${data.month_elapsed_pct}%` },
            { label: `Day ${data.day_of_month} of ${data.days_in_month}` },
          ]}
        />
      </section>

      <section className="bento-card capacity-page" aria-labelledby="brief-title">
        <div className="capacity-head">
          <div>
            <div className="page-kicker">
              <Sparkles size={14} />
              <span>{data.brief?.generator?.startsWith('llm') ? 'AI-written, numbers verified' : 'Deterministic Margin Brief'}</span>
            </div>
            <h1 id="brief-title">Weekly AI Margin Brief</h1>
            <p className="capacity-summary">
              Prioritized client talking points grounded in projected month-end pace, scope creep, and loaded margin.
            </p>
          </div>
          <div className="page-head-actions">
            <span className="meta-chip num">{periodMeta}</span>
            <button type="button" className="pill-btn primary" onClick={handleRegenerate} disabled={busy}>
              <RefreshCw size={13} className={busy ? 'spin-icon' : ''} />
              {busy ? 'Regenerating…' : 'Regenerate Brief'}
            </button>
          </div>
        </div>

        {bullets.length === 0 ? (
          <div className="empty-state-box">
            No brief generated yet for {data.period_month}. Click <strong>Regenerate Brief</strong> to create one.
          </div>
        ) : (
          <div className="brief-grid">
            {bullets.map((b, idx) => {
              const lower = b.toLowerCase();
              const matched =
                data.clients.find((c) => lower.includes(c.name.toLowerCase())) ||
                data.clients.find((c) => {
                  const first = c.name.split(/\s+/)[0]?.toLowerCase() || '';
                  return first.length >= 4 && lower.includes(first);
                }) ||
                null;
              const statusCls =
                matched?.status === 'Over-Scope'
                  ? 'red'
                  : matched?.status === 'Watch'
                    ? 'amber'
                    : 'green';
              return (
                <article key={idx} className="brief-card">
                  <div className="brief-card-head">
                    <span className="brief-rank num">{String(idx + 1).padStart(2, '0')}</span>
                    {matched && (
                      <button
                        type="button"
                        className="client-name-btn brief-client-title"
                        onClick={() => onSelectClient(matched)}
                      >
                        {matched.name}
                      </button>
                    )}
                    {matched && (
                      <span className={`sem-pill ${statusCls}`} style={{ marginLeft: 'auto' }}>
                        {matched.status}
                      </span>
                    )}
                  </div>

                  <p className="brief-body">{b}</p>

                  {matched && (
                    <div className="brief-metrics num">
                      <span>Burn: <strong>{Math.round(matched.burn_pct)}%</strong> → {Math.round(matched.projected_burn_pct ?? matched.burn_pct)}%</span>
                      <span>Margin: <strong>{hideMoney ? '••••' : `${Math.round(matched.projected_margin_pct ?? matched.net_margin_pct)}%`}</strong></span>
                      <span>Overage: <strong>~{formatUSD(matched.projected_unbilled_usd ?? 0, hideMoney)}</strong></span>
                    </div>
                  )}

                  {matched && (
                    <div className="brief-actions">
                      <button
                        type="button"
                        className="pill-btn primary sm"
                        onClick={() => onOpenEmail(matched)}
                      >
                        <Mail size={13} />
                        Draft email
                      </button>
                      <button
                        type="button"
                        className="pill-btn sm"
                        onClick={() => onSelectClient(matched)}
                      >
                        Inspect account
                        <ArrowUpRight size={13} />
                      </button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

/* 2. Dedicated Audit & Change Log Page */
export function ChangeLogPage({
  clients,
  onSelectClient,
}: {
  clients: ClientRecord[];
  onSelectClient: (c: ClientRecord) => void;
}) {
  const [entries, setEntries] = useState<ChangelogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<'ALL' | 'client' | 'import' | 'mapping' | 'settings'>('ALL');

  const load = () => {
    setLoading(true);
    fetchChangelog()
      .then((res) => setEntries(res.entries || []))
      .catch(() => setEntries([]))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, []);

  const clientById = useMemo(() => new Map(clients.map((c) => [c.id, c])), [clients]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((e) => {
      const entityType = (e.entity_type || '').toLowerCase();
      const action = (e.action || '').toLowerCase();
      if (kindFilter === 'client' && !entityType.includes('client') && !action.includes('email')) return false;
      if (kindFilter === 'import' && !action.includes('csv') && !entityType.includes('import')) return false;
      if (kindFilter === 'mapping' && !entityType.includes('mapping') && !action.includes('map')) return false;
      if (kindFilter === 'settings' && !entityType.includes('setting') && !action.includes('rate')) return false;
      if (!q) return true;
      const client = clientById.get(e.entity_id);
      return (
        action.includes(q) ||
        entityType.includes(q) ||
        (e.entity_id || '').toLowerCase().includes(q) ||
        (client?.name || '').toLowerCase().includes(q) ||
        (e.actor || '').toLowerCase().includes(q) ||
        (e.reason || '').toLowerCase().includes(q)
      );
    });
  }, [entries, kindFilter, search, clientById]);

  const actionTone = (action: string) => {
    const a = action.toLowerCase();
    if (a.includes('email') || a.includes('change_order')) return 'green';
    if (a.includes('absorb') || a.includes('snooz')) return 'amber';
    if (a.includes('error') || a.includes('fail')) return 'red';
    return 'neutral';
  };

  const clientEventsCount = useMemo(
    () =>
      entries.filter(
        (e) =>
          (e.entity_type || '').toLowerCase().includes('client') ||
          (e.action || '').toLowerCase().includes('email'),
      ).length,
    [entries],
  );
  const mappingEventsCount = useMemo(
    () =>
      entries.filter(
        (e) =>
          (e.entity_type || '').toLowerCase().includes('mapping') ||
          (e.action || '').toLowerCase().includes('map'),
      ).length,
    [entries],
  );
  const importEventsCount = useMemo(
    () =>
      entries.filter(
        (e) =>
          (e.action || '').toLowerCase().includes('csv') ||
          (e.entity_type || '').toLowerCase().includes('import'),
      ).length,
    [entries],
  );
  const settingsEventsCount = useMemo(
    () =>
      entries.filter(
        (e) =>
          (e.entity_type || '').toLowerCase().includes('setting') ||
          (e.action || '').toLowerCase().includes('rate'),
      ).length,
    [entries],
  );
  const latestEventDate = entries[0]?.created_at?.slice(0, 10) || '—';

  return (
    <div className="workspace-stack">
      <section className="kpi-row-4" aria-label="Change log summary">
        <SparklineCard
          tint="mint"
          icon={<History size={15} strokeWidth={2.1} />}
          label="Recorded Events"
          subTag="All Time"
          subLabel={`Latest: ${latestEventDate}`}
          value={loading ? '—' : String(entries.length)}
          footerChips={[
            { label: 'Show All', onClick: () => setKindFilter('ALL') },
            { label: `${filtered.length} Shown` },
          ]}
          onClick={() => setKindFilter('ALL')}
        />

        <SparklineCard
          tint="indigo"
          icon={<Mail size={15} strokeWidth={2.1} />}
          label="Client Actions"
          subTag="Triage"
          subLabel="Emails, COs & snoozes"
          value={loading ? '—' : String(clientEventsCount)}
          footerChips={[
            { label: 'Filter Actions', onClick: () => setKindFilter('client') },
            { label: `${clients.length} Clients` },
          ]}
          onClick={() => setKindFilter('client')}
        />

        <SparklineCard
          tint="coral"
          icon={<FileBarChart2 size={15} strokeWidth={2.1} />}
          label="CSV & Mappings"
          subTag="Ingestion"
          subLabel="Imports & re-tagging"
          value={loading ? '—' : String(importEventsCount + mappingEventsCount)}
          footerChips={[
            { label: `${importEventsCount} Imports`, onClick: () => setKindFilter('import') },
            { label: `${mappingEventsCount} Mappings`, onClick: () => setKindFilter('mapping') },
          ]}
          onClick={() => setKindFilter('import')}
        />

        <SparklineCard
          tint="amber"
          icon={<Sliders size={15} strokeWidth={2.1} />}
          label="Rate & Rule Edits"
          subTag="Config"
          subLabel="Guardrails & staff rates"
          value={loading ? '—' : String(settingsEventsCount)}
          footerChips={[
            { label: 'Filter Settings', onClick: () => setKindFilter('settings') },
            { label: loading ? 'Loading…' : 'Audit Verified' },
          ]}
          onClick={() => setKindFilter('settings')}
        />
      </section>

      <section className="bento-card capacity-page" aria-labelledby="changelog-title">
      <div className="capacity-head">
        <div>
          <div className="page-kicker">
            <History size={14} />
            <span>Audit Trail</span>
          </div>
          <h1 id="changelog-title">Audit &amp; Change Log</h1>
          <p className="capacity-summary num">
            {entries.length} recorded {entries.length === 1 ? 'event' : 'events'} across triage decisions, CSV imports, mappings, and rate updates
          </p>
        </div>
        <div className="page-head-actions">
          <button type="button" className="pill-btn sm" onClick={load} disabled={loading}>
            <RefreshCw size={12} className={loading ? 'spin-icon' : ''} />
            Refresh
          </button>
        </div>
      </div>

      <div className="table-toolbar" style={{ marginBottom: 16 }}>
        <div className="main-tab-bar" role="tablist" aria-label="Filter log events" style={{ marginBottom: 0 }}>
          {(
            [
              ['ALL', 'All Events'],
              ['client', 'Client Actions'],
              ['mapping', 'Mappings'],
              ['import', 'CSV Imports'],
              ['settings', 'Settings'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={kindFilter === id}
              className={`main-tab-btn ${kindFilter === id ? 'active' : ''}`}
              onClick={() => setKindFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="table-controls" role="group" aria-label="Search changelog">
          <input
            type="search"
            className="input-pill"
            placeholder="Filter action, client, actor…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Filter changelog"
          />
        </div>
      </div>

      <div className="table-wrap">
        <div className="table-scroll">
          <table className="client-table">
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Action</th>
                <th>Target</th>
                <th>Actor</th>
                <th>Reason / Notes</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={5} style={{ padding: 28, color: 'var(--text-muted)' }}>
                    Loading audit history…
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ padding: 28, color: 'var(--text-muted)' }}>
                    {entries.length === 0
                      ? 'No audit log entries recorded yet for this period.'
                      : 'No audit log entries match the current filter.'}
                  </td>
                </tr>
              ) : (
                filtered.map((e) => {
                  const matchedClient = clientById.get(e.entity_id);
                  return (
                    <tr key={e.id}>
                      <td className="num">
                        <div>{e.created_at.slice(0, 10)}</div>
                        <div className="cell-sub">{e.created_at.slice(11, 19).replace('T', ' ')}</div>
                      </td>
                      <td>
                        <span className={`sem-pill ${actionTone(e.action)}`}>{e.action.replace(/_/g, ' ')}</span>
                      </td>
                      <td>
                        {matchedClient ? (
                          <button
                            type="button"
                            className="client-name-btn"
                            onClick={() => onSelectClient(matchedClient)}
                          >
                            {matchedClient.name}
                          </button>
                        ) : (
                          <strong>{e.entity_id}</strong>
                        )}
                        <div className="cell-sub">{e.entity_type}</div>
                      </td>
                      <td>{e.actor || 'Founder'}</td>
                      <td style={{ maxWidth: 320 }}>
                        <span style={{ color: 'var(--text-secondary)' }}>{e.reason || '—'}</span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
    </div>
  );
}

/* 3. Dedicated Month-Close Executive Report Page */
export function ReportPage({
  data,
  hideMoney,
  onSelectClient,
}: {
  data: DashboardData;
  hideMoney: boolean;
  onSelectClient: (c: ClientRecord) => void;
}) {
  const [monthCloseActions, setMonthCloseActions] = useState<ActionItem[]>([]);
  const [recoveredCents, setRecoveredCents] = useState(0);
  useEffect(() => { fetchMonthClose().then((result) => { setMonthCloseActions(result.actions); setRecoveredCents(result.recovered_cents); }).catch(() => {}); }, [data.period_month]);
  const totalRev = data.kpis.monthly_retainer_revenue.value_usd ?? 0;
  const projMargin = data.kpis.net_delivery_margin.value_pct;
  const mtdMargin = data.kpis.net_delivery_margin.mtd_prorated_margin_pct ?? projMargin;
  const targetMargin = data.kpis.net_delivery_margin.target_pct;
  const projUnbilled = data.clients.reduce((s, c) => s + (c.projected_unbilled_usd ?? 0), 0);
  const loadedCost = data.kpis.net_delivery_margin.loaded_cost_usd;
  const projEomCost = data.kpis.net_delivery_margin.projected_eom_cost_usd;
  const periodRange = formatPeriodRange(data.period_month, data.day_of_month);
  const periodMeta = `${periodRange} · Day ${data.day_of_month} of ${data.days_in_month} (${data.month_elapsed_pct}% elapsed)`;

  const sortedClients = useMemo(
    () =>
      [...data.clients].sort(
        (a, b) =>
          (b.projected_unbilled_usd ?? 0) - (a.projected_unbilled_usd ?? 0) ||
          b.retainer - a.retainer,
      ),
    [data.clients],
  );
  const overScopeRev = data.clients
    .filter((c) => c.status === 'Over-Scope')
    .reduce((sum, c) => sum + c.retainer, 0);
  const safeRev = Math.max(0, totalRev - overScopeRev);
  const topUnbilled = sortedClients.filter((c) => (c.projected_unbilled_usd ?? 0) > 0).slice(0, 2);

  return (
    <div className="workspace-stack">
      <section className="kpi-row-4" aria-label="Month-close summary metrics">
        <SparklineCard
          tint="mint"
          icon={<DollarSign size={15} strokeWidth={2.1} />}
          label="Monthly Revenue"
          subTag={periodRange}
          subLabel={`${data.clients.length} active accounts`}
          value={formatUSD(totalRev, hideMoney)}
          footerChips={[
            { label: `At Risk: ${formatUSD(overScopeRev, hideMoney)}` },
            { label: `Safe: ${formatUSD(safeRev, hideMoney)}` },
          ]}
        />

        <SparklineCard
          tint="indigo"
          icon={<TrendingUp size={15} strokeWidth={2.1} />}
          label="Projected EOM Margin"
          subTag={periodRange}
          subLabel={`Target ${targetMargin}%`}
          value={hideMoney ? '••••' : `${projMargin}%`}
          footerChips={[
            { label: `MTD: ${hideMoney ? '••••' : `${mtdMargin}%`}` },
            { label: `Cost: ${formatUSD(loadedCost, hideMoney)}` },
          ]}
        />

        <SparklineCard
          tint="coral"
          icon={<Clock size={15} strokeWidth={2.1} />}
          label="Projected Unbilled"
          subTag={periodRange}
          subLabel={`${data.kpis.unbilled_scope_creep.over_scope_count} Over-Scope`}
          value={`~${formatUSD(projUnbilled, hideMoney)}`}
          footerChips={
            topUnbilled.length > 0
              ? topUnbilled.map((c) => ({
                  label: `${c.name.split(' ')[0]}: ~${formatUSD(c.projected_unbilled_usd ?? 0, hideMoney)}`,
                  onClick: () => onSelectClient(c),
                }))
              : [{ label: 'At Risk: $0' }, { label: '0 Clients' }]
          }
          onClick={topUnbilled[0] ? () => onSelectClient(topUnbilled[0]) : undefined}
        />

        <SparklineCard
          tint="amber"
          icon={<FileBarChart2 size={15} strokeWidth={2.1} />}
          label="Loaded Cost MTD"
          subTag={periodRange}
          subLabel={`${data.month_elapsed_pct}% month elapsed`}
          value={formatUSD(loadedCost, hideMoney)}
          footerChips={[
            { label: `Proj. EOM: ${formatUSD(projEomCost, hideMoney)}` },
            { label: `Day ${data.day_of_month} of ${data.days_in_month}` },
          ]}
        />
      </section>

      <section className="bento-card capacity-page" aria-labelledby="report-title">
        <div className="capacity-head">
          <div>
            <h1 id="report-title">Month-Close Executive Report</h1>
            <p className="capacity-summary num">{periodMeta}</p>
          </div>
          <div className="page-head-actions overlay-no-print">
            <button
              type="button"
              className="pill-btn sm"
              onClick={() => exportClientsCsv(sortedClients, data.period_month)}
            >
              <Download size={13} />
              Export CSV
            </button>
            <button type="button" className="pill-btn primary sm" onClick={() => window.print()}>
              <Printer size={13} />
              Print / PDF
            </button>
          </div>
        </div>

        <section className="bento-card" aria-labelledby="close-actions-title">
          <div className="capacity-head"><div><h2 id="close-actions-title">Month-close actions</h2><p className="capacity-summary">Open decisions and recovered value are carried into the close package.</p></div><strong className="num">Recovered: {formatUSD(recoveredCents / 100, hideMoney)}</strong></div>
          {monthCloseActions.length === 0 ? <p className="empty-review">No actions included in this close.</p> : <div className="deliverables-list">{monthCloseActions.map((action) => <div className="deliverable-row" key={action.id}><div><strong>{action.kind.replace('_', ' ')}</strong><span>{action.note || action.subject_id} · {action.status}</span></div><span className="num">{formatUSD((action.recovered_cents ?? 0) / 100, hideMoney)}</span></div>)}</div>}
        </section>

        <div className="table-wrap">
          <div className="table-scroll">
            <table className="client-table">
              <thead>
                <tr>
                  <th>Client</th>
                  <th>Model</th>
                  <th>Revenue</th>
                  <th>Hours / Cap</th>
                  <th>Proj. EOM Margin</th>
                  <th>Proj. Overage</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {sortedClients.map((c) => {
                  const statusCls =
                    c.status === 'Over-Scope' ? 'red' : c.status === 'Watch' ? 'amber' : 'green';
                  const marginVal = Math.round(c.projected_margin_pct ?? c.net_margin_pct);
                  return (
                    <tr key={c.id} onClick={() => onSelectClient(c)}>
                      <td>
                        <button
                          type="button"
                          className="client-name-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectClient(c);
                          }}
                        >
                          {c.name}
                        </button>
                        {c.pod && <div className="cell-sub">{c.pod}</div>}
                      </td>
                      <td>{billingModelLabel(c.billing_model)}</td>
                      <td className="num">{formatUSD(c.retainer, hideMoney)}</td>
                      <td className="num">
                        {c.hours_cap > 0 ? `${c.hours_used.toFixed(1)} / ${c.hours_cap}h` : `${c.hours_used.toFixed(1)}h`}
                      </td>
                      <td className="num" style={{ fontWeight: 600 }}>
                        {hideMoney ? '••••' : `${marginVal}%`}
                      </td>
                      <td className="num" style={{ fontWeight: (c.projected_unbilled_usd ?? 0) > 0 ? 700 : 500 }}>
                        {(c.projected_unbilled_usd ?? 0) > 0
                          ? `~${formatUSD(c.projected_unbilled_usd ?? 0, hideMoney)}`
                          : '$0'}
                      </td>
                      <td>
                        <span className={`sem-pill ${statusCls}`}>{c.status}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}

/* 4. Dedicated Agency Settings & Loaded Rates Page */
export function SettingsPage({
  onRefresh,
  onToast,
}: {
  onRefresh: () => Promise<void>;
  onToast: (msg: string, isErr?: boolean) => void;
}) {
  const [settings, setSettings] = useState<SettingsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [salaryInput, setSalaryInput] = useState('120000');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setLoading(true);
    fetchSettings()
      .then(setSettings)
      .catch((err) => onToast((err as Error).message, true))
      .finally(() => setLoading(false));
  }, []);

  const helperRate = Math.round(((Number(salaryInput) || 0) * 1.3) / 1600);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    try {
      await saveSettings({
        target_margin: settings.target_margin,
        watch_threshold: settings.watch_threshold,
        default_overage_rate: settings.default_overage_rate,
        loaded_rates: settings.loaded_rates,
      });
      await onRefresh();
      onToast('Settings & loaded rates saved');
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setSaving(false);
    }
  };

  const avgConfiguredRate = useMemo(() => {
    if (!settings?.loaded_rates.length) return 0;
    const sum = settings.loaded_rates.reduce((acc, r) => acc + Number(r.hourly_cost_usd || 0), 0);
    return Math.round(sum / settings.loaded_rates.length);
  }, [settings]);

  return (
    <form onSubmit={handleSave} className="workspace-stack">
      <section className="kpi-row-4" aria-label="Settings overview">
        <SparklineCard
          tint="indigo"
          icon={<TrendingUp size={15} strokeWidth={2.1} />}
          label="Target Net Margin"
          subTag="Guardrail"
          subLabel="Portfolio benchmark"
          value={settings ? `${settings.target_margin}%` : '—'}
          footerChips={[
            { label: settings ? `Watch: <${settings.target_margin - 10}%` : 'Watch: —' },
            { label: 'Net Delivery Basis' },
          ]}
        />

        <SparklineCard
          tint="coral"
          icon={<AlertTriangle size={15} strokeWidth={2.1} />}
          label="Watch Threshold"
          subTag="Pace"
          subLabel="Early scope flag"
          value={settings ? `${settings.watch_threshold}%` : '—'}
          footerChips={[
            { label: 'Over-Scope: >100%' },
            { label: 'Projected EOM Burn' },
          ]}
        />

        <SparklineCard
          tint="mint"
          icon={<DollarSign size={15} strokeWidth={2.1} />}
          label="Default Overage Rate"
          subTag="Fallback"
          subLabel="Unbilled scope pricing"
          value={settings ? `$${settings.default_overage_rate}/hr` : '—'}
          footerChips={[
            { label: `Helper: $${helperRate}/hr` },
            { label: 'Per-Client Override' },
          ]}
        />

        <SparklineCard
          tint="amber"
          icon={<Users size={15} strokeWidth={2.1} />}
          label="Staff Cost Rates"
          subTag="Payroll"
          subLabel={settings ? `${settings.missing_users.length} missing rates` : 'Loading…'}
          value={settings ? String(settings.loaded_rates.length) : '—'}
          footerChips={[
            { label: `Avg: $${avgConfiguredRate}/hr` },
            { label: 'Salary × 1.3 ÷ 1,600' },
          ]}
        />
      </section>

      <section className="bento-card capacity-page" aria-labelledby="settings-title">
        <div className="capacity-head" style={{ marginBottom: 0 }}>
          <div>
            <h1 id="settings-title">Agency Settings &amp; Loaded Rates</h1>
            <p className="capacity-summary">
              Configure margin guardrails, watch burn thresholds, default overage billing, and loaded staff hourly cost rates.
            </p>
          </div>
          <div className="page-head-actions">
            <button type="submit" className="pill-btn primary" disabled={saving || !settings}>
              <Save size={14} />
              {saving ? 'Saving…' : 'Save Changes'}
            </button>
          </div>
        </div>
      </section>

      {loading || !settings ? (
        <section className="bento-card capacity-page">
          <div style={{ color: 'var(--text-muted)' }}>Loading agency settings…</div>
        </section>
      ) : (
        <div className="settings-grid">
          <section className="bento-card capacity-page" aria-label="Portfolio Guardrails">
            <h2 className="settings-card-title">Portfolio Guardrails</h2>
            <p className="settings-card-sub">
              Used across Overview, Burn flags, and Month-Close projections.
            </p>

            <div className="settings-fields">
              <div className="settings-field-row">
                <div>
                  <label htmlFor="target-margin-input" className="field-label" style={{ marginBottom: 2 }}>
                    Target Net Margin (%)
                  </label>
                  <div className="cell-sub">Accounts more than 10pp below target shift to Watch.</div>
                </div>
                <input
                  id="target-margin-input"
                  type="number"
                  className="field-input num settings-num-input"
                  value={settings.target_margin}
                  onChange={(e) => setSettings({ ...settings, target_margin: Number(e.target.value) })}
                />
              </div>

              <div className="settings-field-row">
                <div>
                  <label htmlFor="watch-threshold-input" className="field-label" style={{ marginBottom: 2 }}>
                    Watch Burn Threshold (%)
                  </label>
                  <div className="cell-sub">Projected end-of-month burn percentage to flag early.</div>
                </div>
                <input
                  id="watch-threshold-input"
                  type="number"
                  className="field-input num settings-num-input"
                  value={settings.watch_threshold}
                  onChange={(e) => setSettings({ ...settings, watch_threshold: Number(e.target.value) })}
                />
              </div>

              <div className="settings-field-row">
                <div>
                  <label htmlFor="overage-rate-input" className="field-label" style={{ marginBottom: 2 }}>
                    Default Overage Rate ($/hr)
                  </label>
                  <div className="cell-sub">Applied to unbilled scope overage when no client rate is set.</div>
                </div>
                <input
                  id="overage-rate-input"
                  type="number"
                  className="field-input num settings-num-input"
                  value={settings.default_overage_rate}
                  onChange={(e) => setSettings({ ...settings, default_overage_rate: Number(e.target.value) })}
                />
              </div>
            </div>

            <div className="section-box rate-helper-box">
              <div className="rate-helper-head">
                <Calculator size={14} />
                <span>Loaded-Rate Helper (Salary × 1.3 ÷ 1,600 billable hrs)</span>
              </div>
              <div className="rate-helper-controls">
                <label htmlFor="salary-helper-input" className="cell-sub" style={{ margin: 0 }}>
                  Annual Salary ($)
                </label>
                <input
                  id="salary-helper-input"
                  type="number"
                  className="field-input num"
                  style={{ width: 130 }}
                  value={salaryInput}
                  onChange={(e) => setSalaryInput(e.target.value)}
                />
                <span className="sem-pill neutral num" style={{ fontSize: 13, padding: '6px 12px' }}>
                  Loaded Cost = ${helperRate}/hr
                </span>
              </div>
            </div>
          </section>

          <section className="bento-card capacity-page" aria-label="Staff Loaded Hourly Cost Rates">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div>
                <h2 className="settings-card-title">Staff Loaded Hourly Cost Rates</h2>
                <p className="settings-card-sub">
                  {settings.loaded_rates.length} configured staff rates · {settings.missing_users.length} missing
                </p>
              </div>
            </div>

            <div className="table-wrap" style={{ marginTop: 14 }}>
              <table className="client-table">
                <thead>
                  <tr>
                    <th>Team Member</th>
                    <th>Source</th>
                    <th>Hourly Cost ($/hr)</th>
                  </tr>
                </thead>
                <tbody>
                  {settings.loaded_rates.map((r, idx) => {
                    const parsed = parsePersonLabel(r.user_id);
                    return (
                      <tr key={`${r.source_system}-${r.user_id}`}>
                        <td>
                          <div className="member-ident">
                            <span className="member-avatar" aria-hidden="true">
                              {getInitials(parsed.name)}
                            </span>
                            <div>
                              <strong>{parsed.name}</strong>
                              {parsed.role && <div className="cell-sub">{parsed.role}</div>}
                            </div>
                          </div>
                        </td>
                        <td>
                          <span className="sem-pill neutral">{r.source_system}</span>
                        </td>
                        <td>
                          <input
                            type="number"
                            aria-label={`Hourly cost for ${parsed.name}`}
                            className="field-input num settings-num-input"
                            value={r.hourly_cost_usd}
                            onChange={(e) => {
                              const next = [...settings.loaded_rates];
                              next[idx] = { ...r, hourly_cost_usd: Number(e.target.value) };
                              setSettings({ ...settings, loaded_rates: next });
                            }}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </form>
  );
}
import { rejectRawFile } from '../api';
