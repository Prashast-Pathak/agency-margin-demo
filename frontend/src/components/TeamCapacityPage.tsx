import { useRef, useState } from 'react';
import { Clock3, DollarSign, Flame, UserCheck, X } from 'lucide-react';
import type { DashboardData } from '../types';
import { buildPeriodWeeks, formatPeriodRange, formatUSD, type TeamMetrics } from '../utils';
import { SparklineCard } from './SparklineCard';

type Member = TeamMetrics['people'][number];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function TeamCapacityPage({
  data,
  metrics,
  hideMoney,
  embedded = false,
}: {
  data: DashboardData;
  metrics: TeamMetrics;
  hideMoney: boolean;
  embedded?: boolean;
}) {
  const people = [...metrics.people].sort((a, b) => b.capPct - a.capPct || a.name.localeCompare(b.name));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const activeMember = selectedId ? people.find((p) => p.user_id === selectedId) ?? null : null;

  const periodRange = formatPeriodRange(data.period_month, data.day_of_month);
  const periodMeta = `${periodRange} · Day ${data.day_of_month} of ${data.days_in_month}`;
  const estLabel = metrics.perPersonCap > 0 ? `${metrics.perPersonCap.toFixed(1)}h` : '—';
  const benchText = metrics.rosterComplete
    ? `${metrics.benchCount} on bench (<60%)`
    : `${metrics.benchCount} below 60% among known staff (no active directory)`;
  const totalLoggedHours = people.reduce((sum, p) => sum + p.hours, 0);
  const totalCostMtd = people.reduce((sum, p) => sum + Number(p.cost_usd ?? 0), 0);
  const avgHourlyRate = totalLoggedHours > 0 ? totalCostMtd / totalLoggedHours : 0;
  const billableSharePct =
    totalLoggedHours > 0 ? Math.round((metrics.billableHours / totalLoggedHours) * 100) : 0;
  const peakMember = people[0] ?? null;

  const weeks = buildPeriodWeeks(
    data.period_month,
    data.day_of_month,
    data.days_in_month,
    metrics.totalMonthlyCap,
    people.length,
  );

  function showMember(person: Member) {
    setSelectedId(person.user_id);
    panel.current?.showModal();
  }

  function closePanel() {
    panel.current?.close();
  }

  const heroStrip = !embedded && (
    <section className="kpi-row-4" aria-label="Team capacity summary">
      <SparklineCard
        tint="mint"
        icon={<Clock3 size={15} strokeWidth={2.1} />}
        label="Billable Utilization"
        subTag={periodRange}
        subLabel={`Billable · ${metrics.utilLabel}`}
        value={`${metrics.utilPct}%`}
        footerChips={[
          { label: `${metrics.billableHours.toFixed(1)}h Billable` },
          { label: `${metrics.mtdAvailableHours}h MTD Cap` },
        ]}
      />

      <SparklineCard
        tint="indigo"
        icon={<DollarSign size={15} strokeWidth={2.1} />}
        label="Team Cost MTD"
        subTag={periodRange}
        subLabel={`${totalLoggedHours.toFixed(1)}h logged`}
        value={formatUSD(totalCostMtd, hideMoney)}
        footerChips={[
          { label: `Avg: ${formatUSD(avgHourlyRate, hideMoney)}/hr` },
          { label: `${billableSharePct}% Billable` },
        ]}
      />

      <SparklineCard
        tint="coral"
        icon={<Flame size={15} strokeWidth={2.1} />}
        label="Overloaded Staff"
        subTag={periodRange}
        subLabel={`>95% of ~${estLabel} share`}
        value={String(metrics.overloadedCount)}
        footerChips={[
          {
            label: peakMember ? `Peak: ${peakMember.name.split(' ')[0]} (${peakMember.capPct}%)` : 'Peak: —',
            onClick: peakMember ? () => showMember(peakMember) : undefined,
          },
          { label: `Est: ${estLabel}/person` },
        ]}
        onClick={peakMember ? () => showMember(peakMember) : undefined}
      />

      <SparklineCard
        tint="amber"
        icon={<UserCheck size={15} strokeWidth={2.1} />}
        label={metrics.rosterComplete ? 'On Bench (<60%)' : 'Below 60% Load'}
        subTag={periodRange}
        subLabel={metrics.rosterComplete ? 'Active staff roster' : 'Among known staff'}
        value={String(metrics.benchCount)}
        footerChips={[
          { label: `${people.length} Known Staff` },
          { label: metrics.rosterComplete ? 'Full Directory' : 'No HR Directory' },
        ]}
      />
    </section>
  );

  const tableCardContent = (
    <>
      <div className="capacity-head">
        <div>
          {embedded ? (
            <h2 id="capacity-title" className="capacity-title-embedded">
              Team Capacity
            </h2>
          ) : (
            <h1 id="capacity-title">Team Capacity</h1>
          )}
          <p className="capacity-summary num">
            {metrics.utilPct}% billable utilization ({metrics.billableHours.toFixed(1)}h / {metrics.mtdAvailableHours}h MTD cap · {metrics.utilLabel}) ·{' '}
            {metrics.overloadedCount} overloaded (&gt;95%) · {benchText}
            {metrics.unassignedHours > 0 && ` · ${metrics.unassignedHours.toFixed(1)}h unassigned`}
          </p>
        </div>
        <span className="meta-chip num" title="Reporting window included in MTD totals">
          {periodMeta}
        </span>
      </div>

      <div className="table-wrap">
        <div className="table-scroll">
          <table className="client-table">
            <thead>
              <tr>
                <th>Team Member</th>
                <th>Hours Logged</th>
                <th>Billable</th>
                <th>Workload</th>
                <th>Hourly Cost</th>
                <th>Cost MTD</th>
              </tr>
            </thead>
            <tbody>
              {people.map((p) => {
                const pillCls = p.capPct > 95 ? 'red' : p.capPct < 60 ? 'amber' : 'green';
                const billableHrs = Number(p.billable_hours ?? p.hours);
                const billableShare = p.hours > 0 ? Math.round((billableHrs / p.hours) * 100) : 0;
                const fillPct = Math.min(100, Math.max(p.capPct > 0 ? 5 : 0, p.capPct));
                return (
                  <tr key={p.user_id} onClick={() => showMember(p)}>
                    <td>
                      <div className="member-ident">
                        <span className="member-avatar" aria-hidden="true">
                          {getInitials(p.name)}
                        </span>
                        <div>
                          <button
                            type="button"
                            className="client-name-btn"
                            aria-haspopup="dialog"
                            onClick={(event) => {
                              event.stopPropagation();
                              showMember(p);
                            }}
                          >
                            {p.name}
                          </button>
                          {p.roleLabel && <div className="cell-sub">{p.roleLabel}</div>}
                        </div>
                      </div>
                    </td>
                    <td className="num">
                      <strong>{p.hours.toFixed(1)}h</strong>
                    </td>
                    <td className="num">
                      <div>{billableHrs.toFixed(1)}h</div>
                      <div className="cell-sub">{p.hours > 0 ? `${billableShare}% billable` : 'No logs'}</div>
                    </td>
                    <td>
                      <div className="workload-cell">
                        <span className={`sem-pill ${pillCls} num`}>{p.capPct}%</span>
                        <div className="burn-track workload-track" aria-hidden="true">
                          <div
                            className={`burn-fill burn-fill-${pillCls}`}
                            style={{ width: `${fillPct}%` }}
                          />
                        </div>
                        <div className="cell-sub num">
                          {p.hours.toFixed(1)}h / {estLabel} est.
                        </div>
                      </div>
                    </td>
                    <td className="num">{formatUSD(p.hourly_cost_usd ?? 0, hideMoney)}/hr</td>
                    <td className="num" style={{ fontWeight: 700 }}>
                      {formatUSD(p.cost_usd ?? 0, hideMoney)}
                    </td>
                  </tr>
                );
              })}
              {!people.length && (
                <tr>
                  <td colSpan={6} style={{ padding: 28, color: 'var(--text-muted)' }}>
                    No team capacity data for this period.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <dialog
        ref={panel}
        className="member-panel"
        aria-labelledby="member-title"
        onClose={() => setSelectedId(null)}
        onClick={(e) => {
          if (e.target === panel.current) closePanel();
        }}
      >
        {activeMember && (
          <div className="member-content">
            <div className="member-header">
              <div className="member-ident">
                <span className="member-avatar lg" aria-hidden="true">
                  {getInitials(activeMember.name)}
                </span>
                <div>
                  <h2 id="member-title">{activeMember.name}</h2>
                  {activeMember.roleLabel && <p className="member-role">{activeMember.roleLabel}</p>}
                  <p className="member-period num">{periodMeta}</p>
                </div>
              </div>
              <button
                type="button"
                className="close-x"
                aria-label="Close member details"
                onClick={closePanel}
              >
                <X size={16} />
              </button>
            </div>

            <dl className="member-stats">
              <dt>Logged hours (all)</dt>
              <dd className="num">{activeMember.hours.toFixed(1)} h</dd>
              <dt>Billable hours</dt>
              <dd className="num">{Number(activeMember.billable_hours ?? activeMember.hours).toFixed(1)} h</dd>
              <dt>Estimated available (MTD)</dt>
              <dd className="num">{estLabel}</dd>
              <dt>Workload vs estimated</dt>
              <dd>
                <span
                  className={`sem-pill ${activeMember.capPct > 95 ? 'red' : activeMember.capPct < 60 ? 'amber' : 'green'} num`}
                >
                  {activeMember.capPct}%
                </span>
              </dd>
              <dt>Loaded rate · Cost MTD</dt>
              <dd className="num">
                {formatUSD(activeMember.hourly_cost_usd ?? 0, hideMoney)}/hr ·{' '}
                {formatUSD(activeMember.cost_usd ?? 0, hideMoney)}
              </dd>
            </dl>

            <div className="member-weekly">
              <h3>Weekly Breakdown</h3>
              {activeMember.weekly_hours === undefined ? (
                <p className="member-note">Weekly log breakdown unavailable — re-run aggregation.</p>
              ) : weeks.length === 0 ? (
                <p className="member-note">No reporting days in this period yet.</p>
              ) : (
                <div className="weekly-list">
                  {(() => {
                    const byWeek = new Map(
                      activeMember.weekly_hours.map((w) => [w.week_start, Number(w.hours || 0)]),
                    );
                    return weeks.map((w) => {
                      const hrs = byWeek.get(w.weekStart) ?? 0;
                      const pct = w.estCapHours > 0 ? Math.round((hrs / w.estCapHours) * 100) : 0;
                      const cls = pct > 95 ? 'red' : pct < 60 ? 'amber' : 'green';
                      const weekEstLabel = w.estCapHours > 0 ? `${w.estCapHours.toFixed(1)}h` : '—';
                      return (
                        <div className="weekly-row" key={w.weekStart}>
                          <div className="weekly-row-top">
                            <span className="weekly-label num">
                              {w.label} <span className="weekly-days">({w.days}d)</span>
                            </span>
                            <span className="weekly-figs num">
                              {hrs.toFixed(1)}h / {weekEstLabel} est.
                            </span>
                            <span className={`sem-pill ${cls} num`}>{pct}%</span>
                          </div>
                          <div className="weekly-bar-track" aria-hidden="true">
                            <div
                              className={`weekly-bar-fill ${cls}`}
                              style={{ width: `${Math.min(100, Math.max(pct > 0 ? 4 : 0, pct))}%` }}
                            />
                          </div>
                        </div>
                      );
                    });
                  })()}
                </div>
              )}
            </div>

            <p className="member-note">
              Summary utilization uses billable hours ({metrics.billableHours.toFixed(1)}h / {metrics.mtdAvailableHours}h).
              Individual workload divides {metrics.totalMonthlyCap}h monthly team capacity prorated through day{' '}
              {data.day_of_month} of {data.days_in_month} equally across {people.length} known{' '}
              {people.length === 1 ? 'person' : 'staff'}.
              {!metrics.rosterComplete &&
                ' Roster reflects time logs and configured cost rates only; staff with zero activity and no rate entry are omitted.'}
            </p>
          </div>
        )}
      </dialog>
    </>
  );

  if (embedded) {
    return (
      <div className="team-capacity-panel" aria-labelledby="capacity-title">
        {tableCardContent}
      </div>
    );
  }

  return (
    <div className="workspace-stack">
      {heroStrip}
      <section className="bento-card capacity-page" aria-labelledby="capacity-title">
        {tableCardContent}
      </section>
    </div>
  );
}
