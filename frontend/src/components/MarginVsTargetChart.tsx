import React, { useMemo } from "react";
import type { ClientRecord } from "../types";

interface MarginVsTargetChartProps {
  clients: ClientRecord[];
  targetMarginPct: number;
  hideMoney: boolean;
  onSelectClient: (clientId: string) => void;
}

export const MarginVsTargetChart: React.FC<MarginVsTargetChartProps> = ({
  clients,
  targetMarginPct,
  hideMoney,
  onSelectClient,
}) => {
  const sorted = useMemo(
    () => [...clients].sort((a, b) => a.net_margin_pct - b.net_margin_pct),
    [clients]
  );

  const maxMargin = Math.max(60, targetMarginPct + 15, ...sorted.map((c) => c.net_margin_pct));

  return (
    <div className="bento-card chart-card">
      <div className="chart-card-head">
        <div>
          <h3 className="chart-card-title">Margin by Client vs. Target</h3>
          <p className="chart-card-sub">Who is dragging margin down? (Click to inspect)</p>
        </div>
        <span className="chart-target-pill num">Target {targetMarginPct}%</span>
      </div>

      <div className="margin-bars-wrap">
        <div
          className="margin-target-line"
          style={{ left: `calc(96px + (100% - 146px) * ${Math.min(1, targetMarginPct / maxMargin)})` }}
          title={`${targetMarginPct}% target`}
        />
        {sorted.map((c) => {
          const pct = Math.max(0, Math.min(100, (c.net_margin_pct / maxMargin) * 100));
          const color =
            c.status === "Over-Scope" || c.net_margin_pct < targetMarginPct
              ? "var(--red)"
              : c.status === "Watch"
                ? "var(--amber)"
                : "var(--green)";
          return (
            <button
              key={c.id}
              type="button"
              className="margin-bar-row"
              onClick={() => onSelectClient(c.id)}
              title={`Open ${c.name} drawer`}
            >
              <span className="margin-bar-name">{c.name}</span>
              <span className="margin-bar-track">
                <span className="margin-bar-fill" style={{ width: `${pct}%`, background: color }} />
              </span>
              <span className={`margin-bar-val num ${hideMoney ? "sensitive-figure" : ""}`} style={{ color }}>
                {c.net_margin_pct.toFixed(1)}%
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
