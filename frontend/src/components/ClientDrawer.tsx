import { useEffect, useState } from 'react';
import { Mail, X } from 'lucide-react';
import { patchClient } from '../api';
import type { BillingModel, ClientActionType, ClientRecord } from '../types';
import { billingModelLabel, formatPersonName, formatPersonRole, formatShortDate, formatUSD } from '../utils';

interface Props {
  client: ClientRecord | null;
  hideMoney: boolean;
  onClose: () => void;
  onOpenEmail: (c: ClientRecord) => void;
  onClientAction: (clientId: string, action: ClientActionType, reason?: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, isErr?: boolean) => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function ClientDrawer({
  client,
  hideMoney,
  onClose,
  onOpenEmail,
  onClientAction,
  onRefresh,
  onToast,
}: Props) {
  const [billingModel, setBillingModel] = useState<BillingModel>('retainer');
  const [retainer, setRetainer] = useState('0');
  const [hoursCap, setHoursCap] = useState('0');
  const [overageRate, setOverageRate] = useState('175');
  const [currency, setCurrency] = useState('USD');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!client) return;
    setBillingModel(client.billing_model || 'retainer');
    setRetainer(String(client.retainer ?? 0));
    setHoursCap(String(client.hours_cap ?? 0));
    setOverageRate(String(client.overage_rate_usd ?? client.calc_breakdown?.overage_rate_usd ?? 175));
    setCurrency(client.currency || 'USD');
    setStartDate(client.start_date || '');
    setEndDate(client.end_date || '');
  }, [client]);

  if (!client) return null;

  const cb = client.calc_breakdown || {};
  const weeks = client.weekly_hours && client.weekly_hours.length
    ? client.weekly_hours.map((w, idx) => ({
        key: w.week || w.label || `W${idx + 1}`,
        hours: Number(w.hours || 0),
      }))
    : [
        { key: 'W1', hours: Math.round(client.hours_used * 0.32) },
        { key: 'W2', hours: Math.round(client.hours_used * 0.68) },
      ];
  const maxWk = Math.max(1, ...weeks.map((w) => w.hours));
  const topPeople = client.top_people && client.top_people.length ? client.top_people : cb.by_person || [];
  const maxPersonHours = Math.max(1, ...topPeople.map((p) => Number(p.hours || 0)));
  const topTasks = cb.top_tasks || [];
  const maxTaskHours = Math.max(1, ...topTasks.map((t) => Number(t.hours || 0)));
  const statusCls = client.status === 'Over-Scope' ? 'red' : client.status === 'Watch' ? 'amber' : 'green';
  const projMargin = Math.round(client.projected_margin_pct ?? client.net_margin_pct);

  const handleSaveContract = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await patchClient(client.id, {
        billing_model: billingModel,
        monthly_retainer_usd: Number(retainer),
        retainer_hours_cap: Number(hoursCap),
        overage_rate_usd: overageRate ? Number(overageRate) : null,
        currency,
        start_date: startDate || null,
        end_date: endDate || null,
      });
      await onRefresh();
      onToast(`Updated ${client.name} contract settings`);
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="overlay drawer-right" onClick={onClose}>
      <div id="clientDrawer" className="drawer-panel" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`${client.name} details`}>
        <div className="modal-head">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 18, fontWeight: 700, letterSpacing: '-0.02em' }}>{client.name}</span>
              <span className={`sem-pill ${statusCls}`}>{client.status}</span>
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 3 }}>
              {client.pod || 'Delivery Pod'} · {billingModelLabel(client.billing_model)}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button type="button" className="pill-btn primary sm" onClick={() => onOpenEmail(client)}>
              <Mail size={13} />
              Draft Email
            </button>
            <button type="button" className="close-x" onClick={onClose} aria-label="Close drawer">
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="modal-body">
          {/* Section 1: Scope & Pace Summary */}
          <div className="section-box">
            <div className="section-box-title">1. Scope &amp; Pace Summary</div>
            <div className="client-stat-grid">
              <div className="client-stat-tile">
                <div className="client-stat-label">Revenue</div>
                <div className="client-stat-val num">{formatUSD(client.retainer, hideMoney)}</div>
              </div>
              <div className="client-stat-tile">
                <div className="client-stat-label">Burn / Cap</div>
                <div className="client-stat-val num">
                  {client.billing_model === 'tm'
                    ? `${client.hours_used.toFixed(1)}h`
                    : `${Math.round(client.burn_pct)}%`}
                </div>
                <div className="client-stat-sub num">
                  {client.hours_cap > 0 ? `${client.hours_used.toFixed(1)} / ${client.hours_cap}h` : 'No monthly cap'}
                </div>
              </div>
              <div className="client-stat-tile">
                <div className="client-stat-label">Proj. EOM Margin</div>
                <div className="client-stat-val num">{hideMoney ? '••••' : `${projMargin}%`}</div>
              </div>
              <div className="client-stat-tile">
                <div className="client-stat-label">Loaded Cost MTD</div>
                <div className="client-stat-val num">{formatUSD(client.loaded_cost, hideMoney)}</div>
              </div>
              <div className="client-stat-tile">
                <div className="client-stat-label">Proj. Overage</div>
                <div
                  className="client-stat-val num"
                  style={{ color: (client.projected_unbilled_usd ?? 0) > 0 ? 'var(--red)' : 'inherit' }}
                >
                  {formatUSD(client.projected_unbilled_usd ?? 0, hideMoney)}
                </div>
              </div>
              <div className="client-stat-tile">
                <div className="client-stat-label">Run-Out Date</div>
                <div className="client-stat-val num">
                  {client.run_out_date ? formatShortDate(client.run_out_date) : 'On track'}
                </div>
              </div>
            </div>
          </div>

          {/* Section 2: Weekly Hours Trend */}
          <div className="section-box">
            <div className="section-box-title">2. Weekly Hours Trend</div>
            <div className="drawer-week-chart">
              {weeks.map((w) => {
                const h = Math.max(8, Math.round((w.hours / maxWk) * 58));
                return (
                  <div key={w.key} className="drawer-week-col">
                    <span className="num drawer-week-val">{w.hours.toFixed(1).replace(/\.0$/, '')}h</span>
                    <div className="drawer-week-bar" style={{ height: h }} />
                    <span className="drawer-week-lbl">{w.key}</span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Section 3: Top Contributors */}
          <div className="section-box">
            <div className="section-box-title">3. Top Contributors</div>
            {topPeople.length === 0 ? (
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>No contributor entries logged.</div>
            ) : (
              <div className="drawer-item-list">
                {topPeople.slice(0, 5).map((p) => {
                  const name = formatPersonName(p);
                  const pct = Math.min(100, Math.round((Number(p.hours || 0) / maxPersonHours) * 100));
                  return (
                    <div key={p.user_id} className="drawer-item-row">
                      <div className="drawer-item-top">
                        <div className="member-ident">
                          <span className="member-avatar sm" aria-hidden="true">{getInitials(name)}</span>
                          <div>
                            <strong>{name}</strong>
                            {formatPersonRole(p) && <div className="cell-sub">{formatPersonRole(p)}</div>}
                          </div>
                        </div>
                        <div className="num" style={{ fontWeight: 600 }}>
                          {Number(p.hours || 0).toFixed(1)}h · {formatUSD(p.cost_usd ?? 0, hideMoney)}
                        </div>
                      </div>
                      <div className="drawer-bar-track" aria-hidden="true">
                        <div className="drawer-bar-fill" style={{ width: `${Math.max(4, pct)}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Section 4: Top Tasks / Scope Leak */}
          <div className="section-box">
            <div className="section-box-title">4. Top Tasks &amp; Scope Breakdown</div>
            {topTasks.length === 0 ? (
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>No task-level breakdown available.</div>
            ) : (
              <div className="drawer-item-list">
                {topTasks.slice(0, 5).map((t, i) => {
                  const hrs = Number(t.hours || 0);
                  const pct = Math.min(100, Math.round((hrs / maxTaskHours) * 100));
                  return (
                    <div key={`${t.task_name || t.task || i}`} className="drawer-item-row">
                      <div className="drawer-item-top">
                        <span style={{ fontWeight: 600 }}>{t.task_name || t.task || t.name || 'Task'}</span>
                        <span className="num" style={{ fontWeight: 600 }}>
                          {hrs.toFixed(1)}h
                          {t.cost_usd != null ? ` · ${formatUSD(t.cost_usd, hideMoney)}` : ''}
                        </span>
                      </div>
                      <div className="drawer-bar-track" aria-hidden="true">
                        <div className="drawer-bar-fill subtle" style={{ width: `${Math.max(4, pct)}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Section 5: Contract & Billing Settings */}
          <form className="section-box" onSubmit={handleSaveContract}>
            <div className="section-box-title">5. Contract &amp; Billing Settings</div>
            <div className="form-grid">
              <div>
                <label className="field-label">Billing Model</label>
                <select
                  className="field-input"
                  value={billingModel}
                  onChange={(e) => setBillingModel(e.target.value as BillingModel)}
                >
                  <option value="retainer">Retainer</option>
                  <option value="tm">T&amp;M</option>
                  <option value="fixed_fee">Fixed-Fee</option>
                </select>
              </div>
              <div>
                <label className="field-label">Monthly Revenue / Fee ($)</label>
                <input
                  type="number"
                  className="field-input num"
                  value={retainer}
                  onChange={(e) => setRetainer(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">Hours Cap</label>
                <input
                  type="number"
                  className="field-input num"
                  value={hoursCap}
                  onChange={(e) => setHoursCap(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">Overage Rate ($/hr)</label>
                <input
                  type="number"
                  className="field-input num"
                  value={overageRate}
                  onChange={(e) => setOverageRate(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">Start Date</label>
                <input
                  type="date"
                  className="field-input"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">End Date</label>
                <input
                  type="date"
                  className="field-input"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                />
              </div>
            </div>
            <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
              <button type="submit" className="pill-btn primary sm" disabled={saving}>
                {saving ? 'Saving…' : 'Save Contract'}
              </button>
            </div>
          </form>

          {/* Section 6: Triage & Handled Action History */}
          <div className="section-box">
            <div className="section-box-title">6. Triage &amp; Handled State</div>
            <div style={{ fontSize: 12.5, marginBottom: 10 }}>
              Current status:{' '}
              <strong>
                {client.handled_state && client.handled_state.action !== 'clear'
                  ? `${client.handled_state.action.replace(/_/g, ' ')} (${client.handled_state.reason || 'logged'})`
                  : 'Needs triage'}
              </strong>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              <button
                type="button"
                className="pill-btn sm"
                onClick={() => onClientAction(client.id, 'change_order', 'Change order approved')}
              >
                Log Change Order
              </button>
              <button
                type="button"
                className="pill-btn sm"
                onClick={() => onClientAction(client.id, 'absorbed', 'Absorbed')}
              >
                Mark Absorbed
              </button>
              <button
                type="button"
                className="pill-btn sm"
                onClick={() => onClientAction(client.id, 'snoozed', 'Snoozed 7 days')}
              >
                Snooze
              </button>
              {client.handled_state && (
                <button
                  type="button"
                  className="pill-btn sm"
                  onClick={() => onClientAction(client.id, 'clear')}
                >
                  Clear State
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
