import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Download, Mail, MoreHorizontal } from 'lucide-react';
import type { BillingModel, ClientActionType, ClientRecord, ClientStatus } from '../types';
import { billingModelLabel, exportClientsCsv, formatShortDate, formatUSD, getTopLeakingTask } from '../utils';

type SortKey = 'name' | 'burn' | 'projected' | 'overage' | 'margin' | 'status';

interface Props {
  clients: ClientRecord[];
  periodMonth: string;
  monthElapsedPct: number;
  hideMoney: boolean;
  statusFilter: ClientStatus | 'ALL';
  onStatusFilterChange: (s: ClientStatus | 'ALL') => void;
  onSelectClient: (c: ClientRecord) => void;
  onOpenEmail: (c: ClientRecord) => void;
  onOpenMarginCalc: (c: ClientRecord) => void;
  onOpenWhyFlagged: (c: ClientRecord) => void;
  onClientAction: (clientId: string, action: ClientActionType, reason?: string) => void;
  embedded?: boolean;
}

export function ClientTable({
  clients,
  periodMonth,
  monthElapsedPct,
  hideMoney,
  statusFilter,
  onStatusFilterChange,
  onSelectClient,
  onOpenEmail,
  onOpenMarginCalc,
  onOpenWhyFlagged,
  onClientAction,
  embedded = false,
}: Props) {
  const [search, setSearch] = useState('');
  const [modelFilter, setModelFilter] = useState<BillingModel | 'ALL'>('ALL');
  const [sortKey, setSortKey] = useState<SortKey>('overage');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [healthyExpanded, setHealthyExpanded] = useState(true);
  const [pageSize, setPageSize] = useState<number>(10);
  const [pageIdx, setPageIdx] = useState<number>(0);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'name' ? 'asc' : 'desc');
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return clients.filter((c) => {
      if (statusFilter !== 'ALL' && c.status !== statusFilter) return false;
      if (modelFilter !== 'ALL' && c.billing_model !== modelFilter) return false;
      if (q && !c.name.toLowerCase().includes(q) && !(c.pod || '').toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [clients, search, modelFilter, statusFilter]);

  const sorted = useMemo(() => {
    const statusRank: Record<ClientStatus, number> = { 'Over-Scope': 3, Watch: 2, Healthy: 1 };
    const copy = [...filtered];
    copy.sort((a, b) => {
      let diff = 0;
      if (sortKey === 'name') diff = a.name.localeCompare(b.name);
      else if (sortKey === 'burn') diff = a.burn_pct - b.burn_pct;
      else if (sortKey === 'projected') {
        const pa = a.projected_burn_pct ?? a.realization_pct ?? a.burn_pct;
        const pb = b.projected_burn_pct ?? b.realization_pct ?? b.burn_pct;
        diff = pa - pb;
      } else if (sortKey === 'overage') {
        diff = (a.projected_unbilled_usd ?? 0) - (b.projected_unbilled_usd ?? 0);
      } else if (sortKey === 'margin') {
        diff = (a.projected_margin_pct ?? a.net_margin_pct) - (b.projected_margin_pct ?? b.net_margin_pct);
      } else if (sortKey === 'status') {
        diff = statusRank[a.status] - statusRank[b.status];
      }
      return sortDir === 'asc' ? diff : -diff;
    });
    return copy;
  }, [filtered, sortKey, sortDir]);

  const shouldCollapseHealthy = statusFilter === 'ALL' && !search.trim() && modelFilter === 'ALL';
  const flaggedRows = shouldCollapseHealthy ? sorted.filter((c) => c.status !== 'Healthy') : sorted;
  const healthyRows = shouldCollapseHealthy ? sorted.filter((c) => c.status === 'Healthy') : [];
  const visibleRows = healthyExpanded ? [...flaggedRows, ...healthyRows] : flaggedRows;
  const totalPages = Math.max(1, Math.ceil(visibleRows.length / pageSize));
  const safePage = Math.min(pageIdx, totalPages - 1);
  const pagedRows = visibleRows.slice(safePage * pageSize, (safePage + 1) * pageSize);

  const statusPillClass = (s: ClientStatus) =>
    s === 'Over-Scope' ? 'red' : s === 'Watch' ? 'amber' : 'green';

  const burnBarClass = (s: ClientStatus) =>
    s === 'Over-Scope' ? 'red' : s === 'Watch' ? 'amber' : 'green';

  const content = (
    <>
      <div className="table-toolbar">
        <div>
          <div style={{ fontSize: 16, fontWeight: 700, letterSpacing: '-0.015em' }}>
            Client Margin &amp; Projected Pace
          </div>
        </div>

        <div className="table-controls" role="group" aria-label="Client table controls">
          <input
            type="search"
            className="input-pill"
            placeholder="Search client or pod…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPageIdx(0);
            }}
            aria-label="Search by client or pod"
          />
          <select
            className="input-pill"
            value={modelFilter}
            onChange={(e) => {
              setModelFilter(e.target.value as BillingModel | 'ALL');
              setPageIdx(0);
            }}
            aria-label="Filter by billing model"
          >
            <option value="ALL">All models</option>
            <option value="retainer">Retainer</option>
            <option value="tm">T&amp;M</option>
            <option value="fixed_fee">Fixed-Fee</option>
          </select>
          {statusFilter !== 'ALL' && (
            <button
              type="button"
              className="pill-btn sm"
              onClick={() => onStatusFilterChange('ALL')}
            >
              Clear: {statusFilter} ×
            </button>
          )}
          <button
            type="button"
            className="pill-btn sm"
            disabled={sorted.length === 0}
            title="Export all matching clients"
            onClick={() => exportClientsCsv(sorted, periodMonth)}
          >
            <Download size={13} />
            Export CSV
          </button>
        </div>
      </div>

      <div className="table-scroll">
        <table className="client-table">
          <thead>
            <tr>
              <th className="sortable" onClick={() => toggleSort('name')}>
                Client {sortKey === 'name' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
              </th>
              <th className="sortable" onClick={() => toggleSort('burn')}>
                Burn · Day {Math.round((monthElapsedPct / 100) * 31)} of 31 ({Math.round(monthElapsedPct)}%) {sortKey === 'burn' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
              </th>
              <th className="sortable" onClick={() => toggleSort('projected')}>
                Projected {sortKey === 'projected' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
              </th>
              <th className="sortable" onClick={() => toggleSort('overage')}>
                Projected Overage $ {sortKey === 'overage' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
              </th>
              <th className="sortable" onClick={() => toggleSort('margin')}>
                Margin {sortKey === 'margin' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
              </th>
              <th className="sortable" onClick={() => toggleSort('status')}>
                Status {sortKey === 'status' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
              </th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {pagedRows.map((c) => {
              const isTm = c.billing_model === 'tm';
              const isFixed = c.billing_model === 'fixed_fee';
              const burnVal = isTm ? Math.round(c.realization_pct ?? 100) : Math.round(c.burn_pct || 0);
              const barPct = Math.min(100, Math.max(4, burnVal));
              const markerPct = Math.min(100, Math.max(0, monthElapsedPct || 32));
              const leak = getTopLeakingTask(c);
              const projMargin = Math.round(c.projected_margin_pct ?? c.net_margin_pct);
              const handled = c.handled_state && c.handled_state.action !== 'clear' ? c.handled_state : null;

              return (
                <tr key={c.id}>
                  <td>
                    <button
                      type="button"
                      className="client-name-btn"
                      onClick={() => onSelectClient(c)}
                    >
                      {c.name}
                    </button>
                    <div className="cell-sub num">
                      {billingModelLabel(c.billing_model)} ·{' '}
                      {isTm
                        ? `${c.hours_used.toFixed(1)}h logged · no cap`
                        : `${c.hours_used.toFixed(1)} / ${c.hours_cap}h cap`}
                    </div>
                  </td>

                  <td>
                    {isTm ? (
                      <div className="burn-wrap burn-inter">
                        <span className="num" style={{ fontWeight: 600, fontSize: 12 }}>
                          {Math.round(c.hours_used)} hrs worked
                        </span>
                      </div>
                    ) : (() => {
                      const projPct = Math.round(c.projected_burn_pct ?? c.burn_pct ?? 0);
                      const projHours = c.hours_cap > 0 ? Math.round((c.hours_cap * projPct) / 100) : Math.round(c.hours_used);
                      const barTone = projPct > 110 ? 'red' : projPct >= 95 ? 'amber' : 'green';
                      const runOutText = c.run_out_date ? `runs out ${formatShortDate(c.run_out_date)}` : 'within cap';
                      const tooltipText = `${Math.round(c.hours_used)} of ${Math.round(c.hours_cap)} hrs used · day ${Math.round(monthElapsedPct)}% · on pace for ${projHours} hrs (${projPct}%) · ${runOutText}`;
                      const capBarPct = Math.min(100, Math.max(0, burnVal));
                      const projWidthPct = Math.max(0, Math.min(122, projPct) - capBarPct);
                      return (
                        <div className="burn-wrap burn-inter">
                          <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'baseline', gap: 8, fontSize: 12 }}>
                            <span className="num" style={{ fontWeight: 600 }}>
                              {burnVal}% → {projPct}%
                            </span>
                            {isFixed && (
                              <span className="num" style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>
                                timeline {Math.round(markerPct)}%
                              </span>
                            )}
                          </div>
                          <div className="burn-track-wrap">
                            <div className="burn-track" title={tooltipText} aria-label={tooltipText} role="img">
                              <div className={`burn-fill burn-fill-${barTone}`} style={{ width: `${capBarPct}%` }} />
                              {projWidthPct > 0 && (
                                <div
                                  className={`burn-proj-ext burn-proj-${barTone} ${projPct > 100 ? 'over' : ''}`}
                                  style={{ left: `${capBarPct}%`, width: `${projWidthPct}%` }}
                                />
                              )}
                              <span className="today-marker" style={{ left: `${Math.min(100, markerPct)}%` }} />
                            </div>
                          </div>
                          <div className="cell-sub num" style={{ textAlign: 'center' }}>
                            {Math.round(c.hours_used)} / {Math.round(c.hours_cap)} hrs
                          </div>
                        </div>
                      );
                    })()}
                  </td>

                  <td>
                    {isTm ? (
                      <>
                        <div className="num" style={{ fontWeight: 600 }}>
                          {Number(c.realization_pct ?? 100).toFixed(1)}% realization
                        </div>
                        <div className="cell-sub">T&amp;M · no cap</div>
                      </>
                    ) : (
                      <>
                        <div className="num" style={{ fontWeight: 600 }}>
                          {Math.round(c.projected_burn_pct ?? c.burn_pct)}% EOM
                        </div>
                        <div className="cell-sub">
                          {isFixed
                            ? `Budget ${Math.round(c.budget_pct ?? c.burn_pct)}% vs ${Math.round(c.timeline_pct ?? markerPct)}% time`
                            : c.run_out_date
                              ? `Cap hit ~${c.run_out_date}`
                              : 'Within monthly cap'}
                        </div>
                      </>
                    )}
                  </td>

                  <td>
                    <div
                      className="num"
                      style={{
                        fontWeight: 700,
                        color: (c.projected_unbilled_usd ?? 0) > 0 ? 'var(--red)' : 'var(--text-primary)',
                      }}
                    >
                      {(c.projected_unbilled_usd ?? 0) > 0
                        ? `~${formatUSD(c.projected_unbilled_usd, hideMoney)}`
                        : formatUSD(0, hideMoney)}
                    </div>
                    {leak && (
                      <div className="cell-sub" title={leak.name}>
                        Top: {leak.name.length > 24 ? `${leak.name.slice(0, 24)}…` : leak.name} ({leak.hours}h)
                      </div>
                    )}
                  </td>

                  <td>
                    <button
                      type="button"
                      className="sem-pill neutral num"
                      onClick={() => onOpenMarginCalc(c)}
                      title="Click for Margin Calculation Breakdown"
                    >
                      {projMargin}%
                    </button>
                  </td>

                  <td>
                    <button
                      type="button"
                      className={`sem-pill ${statusPillClass(c.status)}`}
                      onClick={() => onOpenWhyFlagged(c)}
                      title="Click to see Why Flagged"
                    >
                      <span className={`dot ${statusPillClass(c.status)}`} />
                      {c.status}
                    </button>
                    {handled && (
                      <div className="cell-sub" style={{ color: 'var(--green)', fontWeight: 600 }}>
                        ✓ {handled.action.replace('_', ' ')}
                      </div>
                    )}
                  </td>

                  <td>
                    <div className="action-cell">
                      <button
                        type="button"
                        className="pill-btn sm"
                        onClick={() => onOpenEmail(c)}
                      >
                        <Mail size={12} />
                        Draft email
                      </button>
                      <button
                        type="button"
                        className="icon-dot-btn"
                        aria-label={`More actions for ${c.name}`}
                        onClick={() => setOpenMenuId((cur) => (cur === c.id ? null : c.id))}
                      >
                        <MoreHorizontal size={14} />
                      </button>
                      {openMenuId === c.id && (
                        <div className="dropdown-menu" onMouseLeave={() => setOpenMenuId(null)}>
                          <button
                            type="button"
                            className="dropdown-item"
                            onClick={() => {
                              setOpenMenuId(null);
                              onClientAction(c.id, 'change_order', 'Change order approved');
                            }}
                          >
                            Log Change Order
                          </button>
                          <button
                            type="button"
                            className="dropdown-item"
                            onClick={() => {
                              setOpenMenuId(null);
                              onClientAction(c.id, 'absorbed', 'Absorbed as strategic investment');
                            }}
                          >
                            Mark Absorbed
                          </button>
                          <button
                            type="button"
                            className="dropdown-item"
                            onClick={() => {
                              setOpenMenuId(null);
                              onClientAction(c.id, 'snoozed', 'Snoozed for this week');
                            }}
                          >
                            Snooze 7 Days
                          </button>
                          {handled && (
                            <button
                              type="button"
                              className="dropdown-item"
                              onClick={() => {
                                setOpenMenuId(null);
                                onClientAction(c.id, 'clear');
                              }}
                            >
                              Clear Handled State
                            </button>
                          )}
                          <button
                            type="button"
                            className="dropdown-item"
                            onClick={() => {
                              setOpenMenuId(null);
                              onSelectClient(c);
                            }}
                          >
                            Open Client Drawer
                          </button>
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}

            {shouldCollapseHealthy && healthyRows.length > 0 && (
              <tr className="healthy-toggle-row">
                <td colSpan={7}>
                  <button
                    type="button"
                    className="pill-btn sm"
                    onClick={() => setHealthyExpanded((v) => !v)}
                  >
                    {healthyExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    {healthyRows.length} healthy {healthyExpanded ? '▾' : '▸'}
                  </button>
                </td>
              </tr>
            )}

            {visibleRows.length === 0 && (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}>
                  No matching clients for the current filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="table-pagination-bar">
        <div className="table-page-size">
          <span>Rows:</span>
          <select
            className="chart-select"
            aria-label="Rows per page"
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPageIdx(0);
            }}
          >
            <option value={10}>Top 10</option>
            <option value={20}>Top 20</option>
            <option value={50}>Top 50</option>
            <option value={100}>Top 100</option>
            <option value={500}>Top 500</option>
            <option value={10000}>All</option>
          </select>
        </div>
        <div className="table-page-info num">
          Showing {visibleRows.length === 0 ? 0 : safePage * pageSize + 1}–
          {Math.min(visibleRows.length, (safePage + 1) * pageSize)} of {visibleRows.length}
        </div>
        <div className="table-page-nav">
          <button
            type="button"
            className="pill-btn sm"
            disabled={safePage === 0}
            onClick={() => setPageIdx((p) => Math.max(0, p - 1))}
          >
            Prev
          </button>
          <button
            type="button"
            className="pill-btn sm"
            disabled={safePage >= totalPages - 1}
            onClick={() => setPageIdx((p) => Math.min(totalPages - 1, p + 1))}
          >
            Next
          </button>
        </div>
      </div>
    </>
  );

  return embedded ? content : <div className="bento-card">{content}</div>;
}
