import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

export type CardTint = 'mint' | 'indigo' | 'coral' | 'amber';
export type BarTone = 'muted' | 'emerald' | 'indigo' | 'coral';

export interface MiniBarItem {
  label: string;
  value: number;
  highlight?: boolean;
  tone?: BarTone;
  title?: string;
}

export interface MiniLineItem {
  label: string;
  value: number;
  highlight?: boolean;
  title?: string;
}

export interface MixBarSegment {
  label: string;
  value: number;
  formattedValue: string;
  tone: 'rose' | 'amber' | 'emerald' | 'crimson' | 'coral';
}

export interface FooterChipItem {
  label: string;
  tone?: 'rose' | 'sky' | 'neutral';
  onClick?: () => void;
}

export type KpiMiniChart =
  | {
      type: 'bars';
      items: MiniBarItem[];
      accentTone: 'emerald' | 'indigo' | 'coral';
      referenceLine?: { value: number; label: string };
      pillLabel: string;
      minValue?: number;
      maxValue?: number;
    }
  | {
      type: 'line';
      items: MiniLineItem[];
      accentTone?: 'amber' | 'emerald';
      referenceLine?: { value: number; label: string };
      pillLabel?: string;
      minValue?: number;
      maxValue?: number;
    }
  | {
      type: 'mix-bar';
      segments: MixBarSegment[];
      ariaLabel?: string;
      emptyLabel?: string;
      showPct?: boolean;
    }
  | {
      type: 'target-progress';
      currentPct: number;
      targetPct: number;
      label: string;
    };

export interface SparklineCardProps {
  label: string;
  subTag?: string;
  subLabel?: string;
  value: string;
  icon?: ReactNode;
  tint?: CardTint;
  chart?: KpiMiniChart;
  footerChips?: FooterChipItem[];
  onClick?: () => void;
  state?: 'current' | 'provisional' | 'stale' | 'unavailable';
}

function MiniBarChart({
  items,
  accentTone,
  referenceLine,
  pillLabel,
  minValue = 0,
  maxValue,
}: Extract<KpiMiniChart, { type: 'bars' }>) {
  const values = items.map((i) => i.value);
  const rawMax = maxValue ?? Math.max(...values, referenceLine?.value ?? 0, 1);
  const effectiveMax = rawMax > minValue ? rawMax : minValue + 1;
  const span = effectiveMax - minValue;

  const refPct =
    referenceLine !== undefined
      ? Math.max(6, Math.min(94, ((referenceLine.value - minValue) / span) * 100))
      : null;

  return (
    <div className="lk-chart-wrap">
      <div className="lk-chart-plot lk-bars-plot">
        {refPct !== null && referenceLine && (
          <div className="lk-ref-line" style={{ bottom: `${refPct}%` }}>
            <span className="lk-ref-label num">{referenceLine.label}</span>
          </div>
        )}
        {pillLabel && <span className="lk-dark-pill num">{pillLabel}</span>}

        <div className="lk-bars-grid">
          {items.map((item, idx) => {
            const pct =
              item.value <= minValue
                ? 8
                : Math.max(12, Math.min(100, ((item.value - minValue) / span) * 100));
            const barTone: BarTone = item.tone ?? (item.highlight ? accentTone : 'muted');
            return (
              <div key={`${item.label}-${idx}`} className="lk-bar-col" title={item.title}>
                <div
                  className={`lk-bar lk-bar--${barTone}`}
                  style={{ height: `${pct}%` }}
                />
              </div>
            );
          })}
        </div>
      </div>

      <div className="lk-x-axis">
        {items.map((item, idx) => (
          <span
            key={`${item.label}-lbl-${idx}`}
            className={`lk-x-label ${item.highlight ? 'is-active' : ''}`}
          >
            {item.label}
          </span>
        ))}
      </div>
    </div>
  );
}

function MiniLineChart({
  items,
  accentTone = 'amber',
  referenceLine,
  pillLabel,
  minValue = 0,
  maxValue,
}: Extract<KpiMiniChart, { type: 'line' }>) {
  const values = items.map((i) => i.value);
  const rawMax = maxValue ?? Math.max(...values, referenceLine?.value ?? 0, 100);
  const effectiveMax = rawMax > minValue ? rawMax : minValue + 1;
  const span = effectiveMax - minValue;

  const refPct =
    referenceLine !== undefined
      ? Math.max(8, Math.min(92, ((referenceLine.value - minValue) / span) * 100))
      : null;

  const n = items.length;
  const coords = items.map((item, idx) => {
    const xPct = n <= 1 ? 50 : 6 + (idx / (n - 1)) * 88;
    const clamped = Math.max(minValue, Math.min(effectiveMax, item.value));
    const yPct = 90 - ((clamped - minValue) / span) * 76;
    return { ...item, xPct, yPct };
  });

  const pointsAttr = coords.map((c) => `${c.xPct},${c.yPct}`).join(' ');
  const activeCoord = coords.find((c) => c.highlight) ?? coords[coords.length - 1];

  return (
    <div className="lk-chart-wrap">
      <div className="lk-chart-plot lk-line-plot">
        {refPct !== null && referenceLine && (
          <div className="lk-ref-line" style={{ bottom: `${refPct}%` }}>
            <span className="lk-ref-label num">{referenceLine.label}</span>
          </div>
        )}
        {pillLabel && <span className="lk-dark-pill num">{pillLabel}</span>}

        {activeCoord && (
          <div
            className="lk-line-focus-band"
            style={{ left: `${activeCoord.xPct}%` }}
            aria-hidden="true"
          />
        )}

        <svg
          className="lk-line-svg"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <polyline
            fill="none"
            className={`lk-line-stroke lk-line-stroke--${accentTone}`}
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            points={pointsAttr}
          />
        </svg>

        {coords.map((c, idx) => {
          const dotStatus = c.value > 95 ? 'overloaded' : c.value < 60 ? 'bench' : 'normal';
          return (
            <span
              key={`${c.label}-dot-${idx}`}
              className={`lk-line-dot lk-line-dot--${accentTone} lk-line-dot--${dotStatus} ${c.highlight ? 'is-active' : ''}`}
              style={{ left: `${c.xPct}%`, top: `${c.yPct}%` }}
              title={c.title}
            />
          );
        })}
      </div>

      <div className="lk-x-axis">
        {items.map((item, idx) => {
          const lblStatus = item.value > 95 ? 'is-overloaded' : item.value < 60 ? 'is-bench' : '';
          return (
            <span
              key={`${item.label}-lbl-${idx}`}
              className={`lk-x-label ${item.highlight ? 'is-active' : ''} ${lblStatus}`}
              title={item.title}
            >
              {item.label}
            </span>
          );
        })}
      </div>
    </div>
  );
}

function MiniMixBar({
  segments,
  ariaLabel = 'Breakdown',
  emptyLabel = 'No active items',
  showPct = false,
}: Extract<KpiMiniChart, { type: 'mix-bar' }>) {
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.value), 0);
  if (segments.length === 0 || total <= 0) {
    return (
      <div className="lk-visual-stack">
        <div className="lk-risk-empty">{emptyLabel}</div>
      </div>
    );
  }

  return (
    <div className="lk-visual-stack">
      <div className="lk-mix-track" role="img" aria-label={ariaLabel}>
        {segments.map((seg) => {
          const pct = Math.max(6, (Math.max(0, seg.value) / total) * 100);
          return (
            <div
              key={seg.label}
              className={`lk-mix-seg lk-mix-seg--${seg.tone}`}
              style={{ width: `${pct}%` }}
              title={`${seg.label}: ${seg.formattedValue}`}
            />
          );
        })}
      </div>
      <div className="lk-mix-inline-legend">
        {segments.map((seg) => {
          const sharePct = Math.round((Math.max(0, seg.value) / total) * 100);
          return (
            <span key={seg.label} className="lk-mix-inline-item num">
              <span className={`lk-mix-dot lk-mix-dot--${seg.tone}`} aria-hidden="true" />
              <span>{showPct ? `${seg.label} ${sharePct}%` : seg.label}</span>
            </span>
          );
        })}
      </div>
    </div>
  );
}

function MiniTargetProgress({
  currentPct,
  targetPct,
  label,
}: Extract<KpiMiniChart, { type: 'target-progress' }>) {
  const maxScale = Math.max(60, currentPct, targetPct);
  const fillPct = Math.max(4, Math.min(100, (currentPct / maxScale) * 100));
  const targetMarkerPct = Math.max(4, Math.min(96, (targetPct / maxScale) * 100));

  return (
    <div className="lk-visual-stack">
      <div className="lk-target-progress">
        <div className="lk-target-track">
          <div className="lk-target-fill" style={{ width: `${fillPct}%` }} />
          <div
            className="lk-target-marker"
            style={{ left: `${targetMarkerPct}%` }}
            title={`Target ${targetPct}%`}
          />
        </div>
        <div className="lk-target-caption num">{label}</div>
      </div>
    </div>
  );
}

function renderChart(chart: KpiMiniChart) {
  switch (chart.type) {
    case 'bars':
      return <MiniBarChart {...chart} />;
    case 'line':
      return <MiniLineChart {...chart} />;
    case 'mix-bar':
      return <MiniMixBar {...chart} />;
    case 'target-progress':
      return <MiniTargetProgress {...chart} />;
  }
}

export function SparklineCard({
  label,
  subTag,
  subLabel,
  value,
  icon,
  tint = 'mint',
  chart,
  footerChips,
  onClick,
  state = 'current',
}: SparklineCardProps) {
  const className = `spark-card lk-card lk-card--${tint}`;

  const content = (
    <>
      <div className="lk-top-row">
        <div className="lk-title-group">
          {icon && <span className={`lk-icon lk-icon--${tint}`}>{icon}</span>}
          <span className="lk-title">{label}</span>
          {subTag && <span className="lk-subtag num">{subTag}</span>}
        </div>
        {onClick && <ChevronRight size={15} className="lk-chevron" aria-hidden="true" />}
      </div>

      <div className="lk-hero">
        <div className="lk-value-row">
          <span className="spark-val num">{value}</span>
        </div>
        {subLabel && <div className="lk-sublabel lk-sublabel-pill num">{subLabel}</div>}
        {state !== 'current' && <div className={`kpi-state-chip kpi-state-${state}`}>{state === 'unavailable' ? 'Unavailable' : state}</div>}
      </div>

      {footerChips && footerChips.length > 0 && (
        <div className="lk-chart-area">
          <div className="lk-footer-chips">
            {footerChips.map((chip, idx) => (
              <span
                key={idx}
                role={chip.onClick ? 'button' : undefined}
                tabIndex={chip.onClick ? 0 : undefined}
                className={`lk-micro-chip lk-micro-chip--${chip.tone ?? 'neutral'} ${chip.onClick ? 'lk-micro-chip-interactive' : ''} num`}
                onClick={
                  chip.onClick
                    ? (e) => {
                        e.stopPropagation();
                        chip.onClick?.();
                      }
                    : undefined
                }
                onKeyDown={
                  chip.onClick
                    ? (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          e.stopPropagation();
                          chip.onClick?.();
                        }
                      }
                    : undefined
                }
              >
                {chip.label}
              </span>
            ))}
          </div>
        </div>
      )}
    </>
  );

  if (onClick) {
    return (
      <button type="button" className={className} onClick={onClick}>
        {content}
      </button>
    );
  }

  return <div className={className}>{content}</div>;
}
