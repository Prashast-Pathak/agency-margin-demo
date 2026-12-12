import { useEffect, useState } from 'react';
import { CheckCircle2, Circle, FileSpreadsheet, Upload, X } from 'lucide-react';
import {
  createMapping,
  fetchUnattributed,
  importCsv,
} from '../api';
import type {
  ClientRecord,
  CsvImportResult,
  DashboardData,
  UnattributedEntry,
} from '../types';
import { computeSetupSteps } from '../utils';

/* 1. Calculation Breakdown / Why Flagged Modal */
export interface CalcModalState {
  title: string;
  formula?: string;
  summaryRows: Array<{ label: string; value: string }>;
  detailRows?: Array<{ left: string; right: string }>;
  note?: string;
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
}: {
  open: boolean;
  data: DashboardData | null;
  onClose: () => void;
  onAction: (target: 'csv' | 'settings' | 'unattributed' | 'brief') => void;
}) {
  if (!open || !data) return null;
  const steps = computeSetupSteps(data);
  const doneCount = steps.filter((s) => s.done).length;
  const pct = Math.round((doneCount / steps.length) * 100);

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Setup Checklist">
        <div className="modal-head">
          <div style={{ flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 17, fontWeight: 700, letterSpacing: '-0.02em' }}>
                Pilot Setup Checklist
              </span>
              <span className={`sem-pill ${doneCount >= steps.length ? 'green' : 'amber'} num`}>
                {doneCount}/{steps.length} · {pct}%
              </span>
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 2 }}>
              Complete these 4 steps for 100% margin &amp; pace accuracy
            </div>
            <div className="checklist-progress" aria-hidden="true">
              <div className="checklist-progress-fill" style={{ width: `${pct}%` }} />
            </div>
          </div>
          <button type="button" className="close-x" onClick={onClose} aria-label="Close modal">
            <X size={15} />
          </button>
        </div>
        <div className="modal-body">
          {steps.map((s) => (
            <div key={s.id} className={`checklist-row ${s.done ? 'done' : ''}`}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span className={`checklist-icon ${s.done ? 'done' : ''}`} aria-hidden="true">
                  {s.done ? <CheckCircle2 size={17} /> : <Circle size={17} />}
                </span>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>{s.title}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>{s.detail}</div>
                </div>
              </div>
              <button
                type="button"
                className={`pill-btn sm ${s.done ? '' : 'primary'}`}
                onClick={() => {
                  onClose();
                  onAction(s.actionTarget);
                }}
              >
                {s.actionLabel}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
