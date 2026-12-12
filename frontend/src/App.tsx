import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  DollarSign,
  Eye,
  EyeOff,
  FileBarChart2,
  History,
  LayoutGrid,
  Moon,
  Settings,
  Sparkles,
  Sun,
  TrendingUp,
  Upload,
  Users,
} from 'lucide-react';
import { authStatus, createOwner, fetchDashboard, fetchDeliverables, fetchReviewItems, loginUser, postClientAction } from './api';
import { ClientDrawer } from './components/ClientDrawer';
import { TeamCapacityPage } from './components/TeamCapacityPage';
import { BriefPage, ChangeLogPage, DataSourcesPage, DeliverablesPage, ReportPage, ReviewInboxPage, SettingsPage } from './components/WorkspacePages';
import { ClientTable } from './components/ClientTable';
import { EmailModal } from './components/EmailModal';
import { SparklineCard } from './components/SparklineCard';
import {
  CalcModal,
  type CalcModalState,
  CsvImportModal,
  ReviewInboxModal,
  SetupChecklistModal,
  UnattributedModal,
} from './components/ModalsAndDrawers';
import type { ClientActionType, ClientRecord, ClientStatus, DashboardData, Deliverable } from './types';
import {
  computeSetupSteps,
  computeTeamMetrics,
  formatDataAsOf,
  formatPersonName,
  formatPersonRole,
  formatUSD,
  getStaleDays,
} from './utils';

type NavTab = 'overview' | 'team' | 'brief' | 'deliverables' | 'data-sources' | 'review' | 'changelog' | 'report' | 'settings';

function EmptyWorkspace({ onStart, progress = 0 }: { onStart: () => void; progress?: number }) {
  return (
    <section className="empty-workspace" aria-labelledby="empty-workspace-title">
      <div className="empty-workspace-icon"><Upload size={22} /></div>
      <p className="eyebrow">Live workspace</p>
      <h1 id="empty-workspace-title">Your workspace is ready.</h1>
      <p>Add your operating data to begin. Nothing is calculated until approved data is available.</p>
      <button type="button" className="pill-btn primary empty-workspace-cta" onClick={onStart}>Start setup <ArrowRight size={15} /></button>
      <div className="empty-setup-progress"><span>Setup progress</span><strong>{progress} / 8</strong></div>
      <div className="empty-setup-grid">
        {['Agency profile', 'Currency & timezone', 'Clients', 'Team & rates', 'Deliverables', 'Data sources', 'KPI targets', 'First import'].map((step, i) => (
          <div className="empty-setup-step" key={step}><span>{i + 1}</span>{step}</div>
        ))}
      </div>
    </section>
  );
}

function LoginModal({ onSuccess }: { onSuccess: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [needsSetup, setNeedsSetup] = useState(false);
  useEffect(() => { authStatus().then((s) => setNeedsSetup(s.needs_setup)).catch(() => {}); }, []);
  return <div className="overlay"><div className="modal-card login-modal" role="dialog" aria-label={needsSetup ? 'Create owner account' : 'Sign in'}><div className="modal-head"><strong>{needsSetup ? 'Create your owner account' : 'Sign in to MarginBrief'}</strong></div><div className="modal-body"><p className="onboarding-description">{needsSetup ? 'This account stays on the client computer and controls workspace access.' : 'Use the workspace account created during installation. Your data remains on this computer.'}</p><form className="onboarding-fields" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setMessage(null); try { if (needsSetup) await createOwner(username, password); await loginUser(username, password); onSuccess(); } catch (err) { setMessage((err as Error).message); } finally { setBusy(false); } }}><label>Username<input className="field-input" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus /></label><label>Password<input className="field-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>{message && <p className="form-error">{message}</p>}<button className="pill-btn primary" type="submit" disabled={busy}>{busy ? 'Working…' : needsSetup ? 'Create account' : 'Sign in'}</button></form></div></div></div>;
}

function parseHashNav(): NavTab {
  const h = location.hash.replace(/^#/, '');
  if (h === 'team' || h === 'brief' || h === 'deliverables' || h === 'data-sources' || h === 'review' || h === 'changelog' || h === 'report' || h === 'settings') {
    return h;
  }
  return 'overview';
}

export function App() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [hideMoney, setHideMoney] = useState(false);
  const [activeNav, setActiveNav] = useState<NavTab>(() => parseHashNav());
  useEffect(() => {
    const syncPage = () => setActiveNav(parseHashNav());
    window.addEventListener('hashchange', syncPage);
    return () => window.removeEventListener('hashchange', syncPage);
  }, []);
  const [statusFilter, setStatusFilter] = useState<ClientStatus | 'ALL'>('ALL');
  const [bottomTab, setBottomTab] = useState<'clients' | 'team'>('clients');

  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [emailClient, setEmailClient] = useState<ClientRecord | null>(null);
  const [calcModal, setCalcModal] = useState<CalcModalState | null>(null);
  const [csvOpen, setCsvOpen] = useState(false);
  const [unattribOpen, setUnattribOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewItems, setReviewItems] = useState<import('./types').ReviewItem[]>([]);
  const [atRiskDeliverables, setAtRiskDeliverables] = useState<Deliverable[]>([]);

  const [toast, setToast] = useState<{ msg: string; isErr?: boolean } | null>(null);

  const showToast = useCallback((msg: string, isErr = false) => {
    setToast({ msg, isErr });
    setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const loadDashboard = useCallback(async () => {
    try {
      const [res, review, deliverables] = await Promise.all([fetchDashboard(), fetchReviewItems(), fetchDeliverables()]);
      setData(res);
      setReviewItems(review.items);
      setAtRiskDeliverables(deliverables.deliverables.filter((item) => item.risk === 'at_risk'));
      setError(null);
    } catch (err) {
      if ((err as Error).message === 'Unauthorized') setData(null);
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const clients = data?.clients || [];
  const selectedClient = useMemo(
    () => clients.find((c) => c.id === selectedClientId) || null,
    [clients, selectedClientId],
  );

  const handleNavClick = (tab: NavTab) => {
    location.hash = tab;
    setActiveNav(tab);
  };

  const handleClientAction = async (
    clientId: string,
    action: ClientActionType,
    reason?: string,
  ) => {
    try {
      await postClientAction(clientId, { action, reason }, data?.period_month);
      await loadDashboard();
      showToast(action === 'clear' ? 'Cleared handled state' : `Logged ${action.replace('_', ' ')}`);
    } catch (err) {
      showToast((err as Error).message, true);
    }
  };

  // Derived KPI & Bento metrics
  const revenueKpi = data?.kpis?.monthly_retainer_revenue;
  const marginKpi = data?.kpis?.net_delivery_margin;
  const unbilledKpi = data?.kpis?.unbilled_scope_creep;
  const utilizationKpi = data?.kpis?.team_utilization;
  const totalRevenue = revenueKpi?.value_usd ?? 0;
  const overScopeClients = clients.filter((c) => c.status === 'Over-Scope');
  const overScopeRevenue = overScopeClients.reduce((s, c) => s + (c.retainer || 0), 0);
  const watchRevenue = clients
    .filter((c) => c.status === 'Watch')
    .reduce((s, c) => s + (c.retainer || 0), 0);

  const projMarginPct = marginKpi?.value_pct ?? 0;
  const mtdProratedPct = marginKpi?.mtd_prorated_margin_pct ?? projMarginPct;
  const targetMarginPct = marginKpi?.target_pct ?? 35;
  const marginDeltaPp = Math.round(projMarginPct - targetMarginPct);
  const marginDeltaLabel = `${marginDeltaPp >= 0 ? `+${marginDeltaPp}` : marginDeltaPp}pp vs ${targetMarginPct}% target`;
  const loadedCostMtd = Math.round(marginKpi?.loaded_cost_usd ?? 0);
  const projEomCost = Math.round(marginKpi?.projected_eom_cost_usd ?? 0);

  const projUnbilledTotal = clients.reduce((s, c) => s + (c.projected_unbilled_usd ?? 0), 0);
  const currentUnbilled = clients.reduce((s, c) => s + (c.unbilled_overage_usd ?? 0), 0);
  const topUnbilledClients = useMemo(
    () =>
      [...clients]
        .filter((c) => (c.projected_unbilled_usd ?? 0) > 0)
        .sort((a, b) => (b.projected_unbilled_usd ?? 0) - (a.projected_unbilled_usd ?? 0))
        .slice(0, 2),
    [clients],
  );

  const teamMetrics = useMemo(() => computeTeamMetrics(data), [data]);
  const setupSteps = useMemo(() => computeSetupSteps(data), [data]);
  const setupDone = data?.setup_progress?.completed ?? setupSteps.filter((s) => s.done).length;
  const isLiveEmpty = data?.workspace_mode === 'live' && !data.has_approved_data;
  const authRequired = error === 'Unauthorized' && !data;

  const periodSubTag = useMemo(() => {
    if (!data?.period_month) return 'Dec 1–10';
    const [yr, mo] = data.period_month.split('-').map(Number);
    const monthName =
      yr && mo
        ? new Date(yr, mo - 1, 1).toLocaleDateString('en-US', { month: 'short' })
        : 'Dec';
    const day = data.day_of_month || 10;
    return `${monthName} 1–${day}`;
  }, [data?.period_month, data?.day_of_month]);

  const healthyRevenue = Math.max(0, totalRevenue - overScopeRevenue - watchRevenue);
  const fmtCompactK = (v: number) =>
    hideMoney ? '••••' : `$${Number((v / 1000).toFixed(1))}k`;

  // Conditional Alert Strip
  const completenessPct = data?.data_completeness?.pct ?? 100;
  const staleDays = getStaleDays(data);
  const missingRatesCount = data?.missing_cost_rates_count ?? 0;
  const showAlertStrip = Boolean(data);

  // Calc Breakdown openers
  const openRevenueCalc = () => {
    const list = data?.kpis?.monthly_retainer_revenue?.calc_breakdown?.clients || [];
    setCalcModal({
      title: 'Monthly Revenue — Calculation Breakdown',
      formula: data?.kpis?.monthly_retainer_revenue?.calc_breakdown?.formula || 'Sum of active client retainers & fees',
      summaryRows: [
        { label: 'Total Monthly Revenue', value: formatUSD(totalRevenue, hideMoney) },
        { label: 'Active Accounts', value: String(clients.length) },
      ],
      detailRows: list.map((c) => ({
        left: `${c.name} (${c.billing_model})`,
        right: formatUSD(c.revenue_usd, hideMoney),
      })),
    });
  };

  const openMarginCalc = () => {
    const cb = data?.kpis?.net_delivery_margin?.calc_breakdown;
    setCalcModal({
      title: 'Projected EOM Margin — Calculation Breakdown',
      formula: cb?.formula || '(Revenue - Projected EOM Cost) / Revenue',
      summaryRows: [
        { label: 'Projected EOM Margin', value: `${projMarginPct}%` },
        { label: 'Target Margin', value: `${targetMarginPct}%` },
        { label: 'Loaded Cost MTD', value: formatUSD(loadedCostMtd, hideMoney) },
        { label: 'Projected EOM Cost', value: formatUSD(projEomCost, hideMoney) },
      ],
      detailRows: (cb?.by_person || []).map((p) => ({
        left: `${formatPersonName(p)} (${p.hours}h @ $${p.hourly_cost_usd ?? 0}/hr)`,
        right: formatUSD(p.cost_usd ?? 0, hideMoney),
      })),
      note: cb?.mtd_note,
    });
  };

  const openUnbilledCalc = () => {
    const cb = data?.kpis?.unbilled_scope_creep?.calc_breakdown;
    setCalcModal({
      title: 'Projected Unbilled Scope Creep — Breakdown',
      formula: cb?.formula || 'Sum of max(0, Projected Hours - Cap) × Overage Rate',
      summaryRows: [
        { label: 'Current Unbilled MTD', value: formatUSD(currentUnbilled, hideMoney) },
        { label: 'Projected EOM Unbilled', value: `~${formatUSD(projUnbilledTotal, hideMoney)}` },
      ],
      detailRows: (cb?.clients || []).map((c) => ({
        left: `${c.name} ($${c.overage_rate_usd ?? 175}/hr)`,
        right: `~${formatUSD(c.projected_unbilled_usd, hideMoney)}`,
      })),
    });
  };

  const openUtilCalc = () => {
    const estLabel = teamMetrics.perPersonCap > 0 ? `${teamMetrics.perPersonCap.toFixed(1)}h` : '—';
    setCalcModal({
      title: 'Team Utilization — Pro-Rated MTD Breakdown',
      formula: 'Billable Hours / MTD Pro-Rated Available Cap (person workload = all logged hours / est. equal share)',
      summaryRows: [
        { label: 'Billable Utilization', value: `${teamMetrics.utilPct}% (${teamMetrics.utilLabel})` },
        { label: 'Overloaded (>95%)', value: `${teamMetrics.overloadedCount} staff` },
        {
          label: teamMetrics.rosterComplete ? 'On Bench (<60%)' : 'Below 60% (known staff)',
          value: `${teamMetrics.benchCount} staff`,
        },
        { label: 'Billable Hours MTD', value: `${teamMetrics.billableHours}h` },
        { label: 'MTD Available Cap', value: `${teamMetrics.mtdAvailableHours}h (${teamMetrics.totalMonthlyCap}h mo)` },
      ],
      detailRows: teamMetrics.people.map((p) => ({
        left: `${p.name} (${p.roleLabel || 'Delivery'})`,
        right: `${p.hours.toFixed(1)}h / ${estLabel} est. · ${p.capPct}%`,
      })),
      note: teamMetrics.rosterComplete
        ? undefined
        : 'Known staff includes people with logged hours or configured cost rates (no active staff directory).',
    });
  };

  const openClientMarginCalc = (c: ClientRecord) => {
    const projCost = Math.round(c.projected_eom_cost ?? c.loaded_cost);
    const projMargin = Math.round(c.projected_margin_pct ?? c.net_margin_pct);
    setCalcModal({
      title: `${c.name} — Margin Calculation`,
      formula: '(Client Revenue - Projected EOM Loaded Cost) / Client Revenue',
      summaryRows: [
        { label: 'Client Revenue', value: formatUSD(c.retainer, hideMoney) },
        { label: 'Loaded Cost MTD', value: formatUSD(c.loaded_cost, hideMoney) },
        { label: 'Projected EOM Cost', value: formatUSD(projCost, hideMoney) },
        { label: 'Projected EOM Margin', value: `${projMargin}%` },
      ],
      detailRows: (c.top_people || []).map((p) => ({
        left: `${formatPersonName(p)} (${p.hours}h)`,
        right: formatUSD(p.cost_usd ?? 0, hideMoney),
      })),
    });
  };

  const openWhyFlagged = (c: ClientRecord) => {
    const isTm = c.billing_model === 'tm';
    const rule = isTm
      ? `T&M realization (${Math.round(c.realization_pct ?? 100)}%) vs 90% target, or net margin (${Math.round(c.net_margin_pct)}%) vs ${targetMarginPct}% target.`
      : `Projected EOM burn (${Math.round(c.projected_burn_pct ?? c.burn_pct)}%) vs ${c.hours_cap}h cap, or projected margin (${Math.round(c.projected_margin_pct ?? c.net_margin_pct)}%) vs ${targetMarginPct}% target.`;
    setCalcModal({
      title: `${c.name} — Why Flagged (${c.status})`,
      formula: rule,
      summaryRows: [
        { label: 'Current Burn', value: `${Math.round(c.burn_pct)}% (${c.hours_used.toFixed(1)}/${c.hours_cap}h)` },
        { label: 'Projected EOM Burn', value: `${Math.round(c.projected_burn_pct ?? c.burn_pct)}%` },
        { label: 'Projected Overage', value: formatUSD(c.projected_unbilled_usd ?? 0, hideMoney) },
        { label: 'Run-Out Date', value: c.run_out_date || 'Within cap' },
      ],
      detailRows: (c.calc_breakdown?.top_tasks || []).slice(0, 4).map((t) => ({
        left: t.task_name || t.task || t.name || 'Task',
        right: `${Number(t.hours || 0).toFixed(1)}h`,
      })),
    });
  };

  return (
    <div className="app-shell">
      {/* Slim Left Icon Rail (64px) */}
      <aside className="left-rail" aria-label="Primary navigation">
        <div className="rail-group">
          <div className="rail-brand" title="MarginBrief">M</div>
          <button
            type="button"
            className="rail-btn"
            onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            title={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
            aria-label="Toggle light or dark mode"
          >
            {theme === 'light' ? <Moon size={18} /> : <Sun size={18} />}
          </button>
        </div>

        <nav className="rail-group rail-nav" aria-label="Quick navigation">
          <button
            type="button"
            className={`rail-btn ${activeNav === 'overview' ? 'active' : ''}`}
            onClick={() => handleNavClick('overview')}
            title="Overview"
            aria-label="Overview"
          >
            <LayoutGrid size={18} />
          </button>
          <button
            type="button"
            className={`rail-btn ${activeNav === 'team' ? 'active' : ''}`}
            onClick={() => handleNavClick('team')}
            title={
              teamMetrics.overloadedCount > 0
                ? `Team & Capacity (${teamMetrics.overloadedCount} overloaded)`
                : 'Team & Capacity'
            }
            aria-label="Team & Capacity"
          >
            <Users size={18} />
            {teamMetrics.overloadedCount > 0 && (
              <span className="rail-dot-badge num" aria-hidden="true">
                {teamMetrics.overloadedCount}
              </span>
            )}
          </button>
          <button
            type="button"
            className={`rail-btn ${activeNav === 'brief' ? 'active' : ''}`}
            onClick={() => handleNavClick('brief')}
            title="AI Brief"
            aria-label="AI Brief"
          >
            <Sparkles size={18} />
          </button>
          <button
            type="button"
            className={`rail-btn ${activeNav === 'changelog' ? 'active' : ''}`}
            onClick={() => handleNavClick('changelog')}
            title="Change Log"
            aria-label="Change Log"
          >
            <History size={18} />
          </button>
          <button
            type="button"
            className={`rail-btn ${activeNav === 'report' ? 'active' : ''}`}
            onClick={() => handleNavClick('report')}
            title="Month-Close Report"
            aria-label="Month-Close Report"
          >
            <FileBarChart2 size={18} />
          </button>
          <button
            type="button"
            className={`rail-btn ${activeNav === 'settings' ? 'active' : ''}`}
            onClick={() => handleNavClick('settings')}
            title="Settings"
            aria-label="Settings"
          >
            <Settings size={18} />
          </button>
        </nav>

        <div className="rail-group">
          <button
            type="button"
            className={`rail-btn ${hideMoney ? 'active' : ''}`}
            onClick={() => setHideMoney((h) => !h)}
            title={hideMoney ? 'Show dollar amounts' : 'Hide dollar amounts'}
            aria-label="Toggle hide dollar amounts"
          >
            {hideMoney ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
          {setupDone < (data?.setup_progress?.total ?? 8) && (
            <button
              type="button"
              className="rail-setup-badge num"
              onClick={() => setSetupOpen(true)}
              title={`Setup checklist (${setupDone}/${data?.setup_progress?.total ?? 8})`}
            >
              {setupDone}/{data?.setup_progress?.total ?? 8}
            </button>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <main className="main-wrap">
        {/* Top Horizontal Pill Nav */}
        <header className="top-nav">
          <nav className="top-nav-left" aria-label="Workspace sections">
            {(
              [
                ['overview', 'Overview'],
                ['team', 'Team & Capacity'],
                ['brief', 'AI Brief'],
                ['deliverables', 'Deliverables'],
                ['data-sources', 'Data sources'],
                ['changelog', 'Change Log'],
                ['report', 'Month-Close Report'],
                ['settings', 'Settings'],
              ] as Array<[NavTab, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`nav-pill ${activeNav === id ? 'active' : ''}`}
                onClick={() => handleNavClick(id)}
              >
                {label}
              </button>
            ))}
            {reviewItems.length > 0 && <button type="button" className={`nav-pill ${activeNav === 'review' ? 'active' : ''}`} onClick={() => handleNavClick('review')}>Review inbox <span className="nav-count">{reviewItems.length}</span></button>}
          </nav>

          <div className="top-nav-right">
            <span className="meta-chip num">{formatDataAsOf(data)}</span>
            {data?.workspace_mode === 'demo' && <span className="demo-badge">Demo data</span>}
            <button type="button" className="pill-btn" onClick={() => setCsvOpen(true)}>
              <Upload size={14} />
              Import CSV
            </button>
            <button
              type="button"
              className={`setup-pill num ${setupDone >= 4 ? 'done' : ''}`}
              onClick={() => setSetupOpen(true)}
            >
              Setup {setupDone}/{data?.setup_progress?.total ?? 8}
            </button>
          </div>
        </header>

        {/* Conditional Alert Strip */}
        {showAlertStrip && (
          <div className="alert-strip" role="status">
            <div className="alert-strip-left">
              <AlertTriangle size={16} color="var(--amber)" />
              <span className="num">
                {reviewItems.length > 0 ? `${reviewItems.length} import review item${reviewItems.length === 1 ? '' : 's'} need approval. ` : !data?.has_approved_data ? 'Data status: Awaiting approved data. ' : 'Data status: Current. '}
                {completenessPct < 97 &&
                  `Data completeness is ${completenessPct}% (${data?.data_completeness?.untagged_entries ?? 0} untagged entries · ${data?.data_completeness?.untagged_hours ?? 0}h). `}
                {staleDays > 3 && `Feeds last updated ${staleDays}d ago. `}
                {missingRatesCount > 0 && `${missingRatesCount} staff missing loaded hourly cost rates.`}
              </span>
            </div>
            <div className="alert-strip-actions">
              {reviewItems.length > 0 && (
                <button type="button" className="pill-btn sm" onClick={() => setReviewOpen(true)}>
                  Review imports
                </button>
              )}
              {completenessPct < 97 && (
                <button type="button" className="pill-btn sm" onClick={() => setUnattribOpen(true)}>
                  Map untagged entries
                </button>
              )}
              {missingRatesCount > 0 && (
                <button type="button" className="pill-btn sm" onClick={() => handleNavClick('settings')}>
                  Set cost rates
                </button>
              )}
            </div>
          </div>
        )}

        {error && (
          <div className="bento-card" style={{ borderColor: 'var(--red-border)', background: 'var(--red-bg)' }}>
            <strong>Unable to load dashboard:</strong> {error}{' '}
            <button type="button" className="pill-btn sm" onClick={loadDashboard} style={{ marginLeft: 8 }}>
              Retry
            </button>
          </div>
        )}

        {authRequired ? (
          <section className="empty-workspace" aria-labelledby="auth-required-title"><p className="eyebrow">Protected workspace</p><h1 id="auth-required-title">Sign in to continue.</h1><p>Your workspace data is hidden until a local account is authenticated.</p></section>
        ) : activeNav === 'team' ? (
          data ? (
            <TeamCapacityPage data={data} metrics={teamMetrics} hideMoney={hideMoney} />
          ) : (
            loading && <p role="status">Loading team capacity…</p>
          )
        ) : activeNav === 'brief' ? (
          data ? (
            <BriefPage
              data={data}
              hideMoney={hideMoney}
              onOpenEmail={(c) => setEmailClient(c)}
              onSelectClient={(c) => setSelectedClientId(c.id)}
              onRefresh={loadDashboard}
              onToast={showToast}
            />
          ) : (
            loading && <p role="status">Loading AI brief…</p>
          )
        ) : activeNav === 'review' ? (
          <ReviewInboxPage onToast={showToast} />
        ) : activeNav === 'deliverables' ? (
          <DeliverablesPage clients={clients} onToast={showToast} />
        ) : activeNav === 'data-sources' ? (
          <DataSourcesPage onToast={showToast} />
        ) : activeNav === 'changelog' ? (
          <ChangeLogPage
            clients={clients}
            onSelectClient={(c) => setSelectedClientId(c.id)}
          />
        ) : activeNav === 'report' ? (
          data ? (
            <ReportPage
              data={data}
              hideMoney={hideMoney}
              onSelectClient={(c) => setSelectedClientId(c.id)}
            />
          ) : (
            loading && <p role="status">Loading report…</p>
          )
        ) : activeNav === 'settings' ? (
          <SettingsPage onRefresh={loadDashboard} onToast={showToast} />
        ) : isLiveEmpty ? (
          <EmptyWorkspace onStart={() => setSetupOpen(true)} progress={setupDone} />
        ) : <>
        {atRiskDeliverables.length > 0 && <section className="bento-card at-risk-overview" aria-labelledby="at-risk-title"><div className="page-section-head"><div><p className="eyebrow">Delivery risk</p><h2 id="at-risk-title">At-risk deliverables</h2><p>Commitments that need a human decision before margin is lost.</p></div><button type="button" className="pill-btn sm" onClick={() => handleNavClick('deliverables')}>Open all</button></div><div className="at-risk-list">{atRiskDeliverables.slice(0, 5).map((item) => <div className="at-risk-row" key={item.id}><div><strong>{item.name}</strong><span>{clients.find((client) => client.id === item.client_id)?.name ?? item.client_id} · {item.hours_used}h used{item.scope_hours == null ? '' : ` / ${item.scope_hours}h scope`}{item.projected_hours == null ? '' : ` · projected ${item.projected_hours}h`}</span><span>{item.risk_reason ?? 'Delivery requires review.'}</span></div><div className="deliverable-meta"><span className="sem-pill amber">Risk {item.risk_level}</span>{item.due_date && <span className="num">Due {item.due_date}</span>}<button type="button" className="pill-btn sm" onClick={() => handleNavClick('deliverables')}>Act</button></div></div>)}</div></section>}
        <section className="kpi-row-4" aria-label="Portfolio overview">
          {/* Card 1: Monthly Revenue */}
          <SparklineCard
            tint="mint"
            icon={<DollarSign size={15} strokeWidth={2.1} />}
            label="Monthly Revenue"
            subTag={periodSubTag}
            subLabel={`${clients.length} active accounts`}
            value={loading ? '—' : revenueKpi?.state === 'unavailable' ? 'Unavailable' : formatUSD(totalRevenue, hideMoney)}
            state={revenueKpi?.state}
            chart={{
              type: 'mix-bar',
              ariaLabel: 'Revenue mix breakdown',
              segments: [
                {
                  label: 'Over-Scope',
                  value: overScopeRevenue,
                  formattedValue: loading ? '—' : fmtCompactK(overScopeRevenue),
                  tone: 'rose',
                },
                {
                  label: 'Watch',
                  value: watchRevenue,
                  formattedValue: loading ? '—' : fmtCompactK(watchRevenue),
                  tone: 'amber',
                },
                {
                  label: 'Healthy',
                  value: healthyRevenue,
                  formattedValue: loading ? '—' : fmtCompactK(healthyRevenue),
                  tone: 'emerald',
                },
              ],
            }}
            footerChips={[
              {
                label: loading ? 'At Risk: —' : `At Risk: ${fmtCompactK(overScopeRevenue)}`,
                tone: 'rose',
                onClick: () => {
                  setBottomTab('clients');
                  setStatusFilter('Over-Scope');
                },
              },
              {
                label: loading ? 'Safe: —' : `Safe: ${fmtCompactK(Math.max(0, totalRevenue - overScopeRevenue))}`,
                tone: 'neutral',
                onClick: () => {
                  setBottomTab('clients');
                  setStatusFilter('Healthy');
                },
              },
            ]}
            onClick={openRevenueCalc}
          />

          {/* Card 2: Projected EOM Margin */}
          <SparklineCard
            tint="indigo"
            icon={<TrendingUp size={15} strokeWidth={2.1} />}
            label="Projected EOM Margin"
            subTag={periodSubTag}
            subLabel={`Target ${targetMarginPct}%`}
            value={loading ? '—' : marginKpi?.state === 'unavailable' ? 'Unavailable' : `${projMarginPct}%`}
            state={marginKpi?.state}
            chart={{
              type: 'target-progress',
              currentPct: projMarginPct,
              targetPct: targetMarginPct,
              label: loading ? '—' : marginDeltaLabel,
            }}
            footerChips={[
              {
                label: loading ? 'MTD: —' : `MTD: ${mtdProratedPct}%`,
              },
              {
                label: loading ? 'Cost: —' : `Cost: ${formatUSD(loadedCostMtd, hideMoney)}`,
              },
            ]}
            onClick={openMarginCalc}
          />

          {/* Card 3: Projected Unbilled */}
          <SparklineCard
            tint="coral"
            icon={<Clock size={15} strokeWidth={2.1} />}
            label="Projected Unbilled"
            subTag={periodSubTag}
            subLabel={`${overScopeClients.length} Over-Scope`}
            value={loading ? '—' : unbilledKpi?.state === 'unavailable' ? 'Unavailable' : `~${formatUSD(projUnbilledTotal, hideMoney)}`}
            state={unbilledKpi?.state}
            chart={{
              type: 'mix-bar',
              ariaLabel: 'Projected unbilled share by client',
              emptyLabel: 'All clients within scope',
              showPct: true,
              segments: topUnbilledClients.map((c, idx) => ({
                label: c.name.split(' ')[0],
                value: c.projected_unbilled_usd ?? 0,
                formattedValue: `~${formatUSD(c.projected_unbilled_usd ?? 0, hideMoney)}`,
                tone: idx === 0 ? 'crimson' : 'amber',
              })),
            }}
            footerChips={
              topUnbilledClients.length > 0
                ? topUnbilledClients.map((c) => ({
                    label: `${c.name.split(' ')[0]}: ~${formatUSD(c.projected_unbilled_usd ?? 0, hideMoney)}`,
                  }))
                : [{ label: 'At Risk: $0' }, { label: '0 Clients' }]
            }
            onClick={openUnbilledCalc}
          />

          {/* Card 4: Team Utilization */}
          <SparklineCard
            tint="amber"
            icon={<Users size={15} strokeWidth={2.1} />}
            label="Team Utilization"
            subTag={periodSubTag}
            subLabel={`Billable · ${teamMetrics.utilLabel}`}
            value={loading ? '—' : utilizationKpi?.state === 'unavailable' ? 'Unavailable' : `${teamMetrics.utilPct}%`}
            state={utilizationKpi?.state}
            chart={{
              type: 'line',
              accentTone: 'amber',
              referenceLine: { value: 80, label: '80% target' },
              minValue: 0,
              maxValue: Math.max(120, ...teamMetrics.people.map((p) => p.capPct)),
              items: (() => {
                const peakCap = Math.max(...teamMetrics.people.map((p) => p.capPct), 0);
                const estStr = teamMetrics.perPersonCap > 0 ? `${teamMetrics.perPersonCap.toFixed(1)}h est.` : '—';
                return teamMetrics.people.map((p) => ({
                  label: p.name.split(' ')[0],
                  value: p.capPct,
                  highlight: p.capPct === peakCap && peakCap > 0,
                  title: `${p.name}: ${p.capPct}% workload (${p.hours.toFixed(1)}h / ${estStr})`,
                }));
              })(),
            }}
            footerChips={[
              {
                label: `${teamMetrics.overloadedCount} Overloaded`,
                tone: 'rose',
              },
              {
                label: teamMetrics.rosterComplete
                  ? `${teamMetrics.benchCount} Bench`
                  : `${teamMetrics.benchCount} Bench (known)`,
                tone: 'sky',
              },
            ]}
            onClick={openUtilCalc}
          />
        </section>

        {/* Bottom Full-Width Row: Tabbed Clients | Team Capacity Card */}
        <section className="bento-table-row" aria-label="Clients and Team Capacity">
          <div className="bento-card tabbed-main-card">
            <div className="main-tab-bar" role="tablist" aria-label="Primary table view">
              <button
                type="button"
                role="tab"
                aria-selected={bottomTab === 'clients'}
                className={`main-tab-btn ${bottomTab === 'clients' ? 'active' : ''}`}
                onClick={() => setBottomTab('clients')}
              >
                Clients
                <span className="main-tab-count num">{clients.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={bottomTab === 'team'}
                className={`main-tab-btn ${bottomTab === 'team' ? 'active' : ''}`}
                onClick={() => setBottomTab('team')}
              >
                Team Capacity
                <span className="main-tab-count num">{teamMetrics.people.length}</span>
              </button>
            </div>

            {bottomTab === 'clients' ? (
              <ClientTable
                embedded
                clients={clients}
                periodMonth={data?.period_month || '2026-12'}
                monthElapsedPct={data?.month_elapsed_pct ?? 32.3}
                hideMoney={hideMoney}
                statusFilter={statusFilter}
                onStatusFilterChange={setStatusFilter}
                onSelectClient={(c) => setSelectedClientId(c.id)}
                onOpenEmail={(c) => setEmailClient(c)}
                onOpenMarginCalc={openClientMarginCalc}
                onOpenWhyFlagged={openWhyFlagged}
                onClientAction={handleClientAction}
              />
            ) : data ? (
              <TeamCapacityPage embedded data={data} metrics={teamMetrics} hideMoney={hideMoney} />
            ) : (
              <div className="team-capacity-panel" style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>
                No team capacity data available.
              </div>
            )}
          </div>
        </section>
        </>}
      </main>

      {/* Modals & Drawers */}
      <ClientDrawer
        client={selectedClient}
        hideMoney={hideMoney}
        onClose={() => setSelectedClientId(null)}
        onOpenEmail={(c) => setEmailClient(c)}
        onClientAction={handleClientAction}
        onRefresh={loadDashboard}
        onToast={showToast}
      />

      <EmailModal
        client={emailClient}
        briefId={data?.brief?.id}
        briefEmail={data?.brief?.email}
        periodMonth={data?.period_month || '2026-12'}
        onClose={() => setEmailClient(null)}
        onRefresh={loadDashboard}
        onToast={showToast}
      />

      <CalcModal modal={calcModal} onClose={() => setCalcModal(null)} />

      <CsvImportModal
        open={csvOpen}
        clients={clients}
        onClose={() => setCsvOpen(false)}
        onRefresh={loadDashboard}
        onToast={showToast}
      />

      <UnattributedModal
        open={unattribOpen}
        clients={clients}
        onClose={() => setUnattribOpen(false)}
        onRefresh={loadDashboard}
        onToast={showToast}
      />

      <SetupChecklistModal
        open={setupOpen}
        data={data}
        onClose={() => setSetupOpen(false)}
        onSaved={loadDashboard}
        onAction={(target) => {
          if (target === 'csv') setCsvOpen(true);
          else if (target === 'settings') handleNavClick('settings');
          else if (target === 'unattributed') setUnattribOpen(true);
          else if (target === 'brief') handleNavClick('brief');
        }}
      />

      <ReviewInboxModal
        open={reviewOpen}
        items={reviewItems}
        onClose={() => setReviewOpen(false)}
        onRefresh={loadDashboard}
        onToast={showToast}
      />

      {error === 'Unauthorized' && !data && <LoginModal onSuccess={() => { setError(null); setLoading(true); loadDashboard(); }} />}

      {toast && (
        <div className={`toast ${toast.isErr ? 'error' : ''}`} role="status">
          {toast.msg}
        </div>
      )}
    </div>
  );
}

export default App;
