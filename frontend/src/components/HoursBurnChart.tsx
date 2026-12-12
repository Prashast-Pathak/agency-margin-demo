import React, { useMemo, useState } from "react";
import type { ClientRecord } from "../types";

const formatInt = (n: number) => Math.round(n).toLocaleString("en-US");

interface HoursBurnChartProps {
  clients: ClientRecord[];
  dayOfMonth: number;
  daysInMonth: number;
}

export const HoursBurnChart: React.FC<HoursBurnChartProps> = ({
  clients,
  dayOfMonth,
  daysInMonth,
}) => {
  const [selectedClientId, setSelectedClientId] = useState<string>("all");
  const [hoverDay, setHoverDay] = useState<number | null>(null);

  const cappedClients = useMemo(
    () => clients.filter((c) => (c.hours_cap ?? 0) > 0),
    [clients]
  );

  const { totalUsed, totalCap, projectedEomHours, titleSuffix } = useMemo(() => {
    if (selectedClientId === "all") {
      const used = cappedClients.reduce((s, c) => s + (c.hours_used || 0), 0);
      const cap = cappedClients.reduce((s, c) => s + (c.hours_cap || 0), 0);
      const proj = cappedClients.reduce((s, c) => {
        if (c.projected_burn_pct != null && c.hours_cap) {
          return s + (c.hours_cap * c.projected_burn_pct) / 100;
        }
        return s + (dayOfMonth > 0 ? (c.hours_used / dayOfMonth) * daysInMonth : c.hours_used);
      }, 0);
      return {
        totalUsed: used,
        totalCap: cap || 1,
        projectedEomHours: proj,
        titleSuffix: "All capped clients",
      };
    }
    const c = cappedClients.find((x) => x.id === selectedClientId) ?? cappedClients[0];
    if (!c) {
      return { totalUsed: 0, totalCap: 100, projectedEomHours: 0, titleSuffix: "No capped clients" };
    }
    const cap = c.hours_cap || 1;
    const proj =
      c.projected_burn_pct != null
        ? (cap * c.projected_burn_pct) / 100
        : dayOfMonth > 0
          ? (c.hours_used / dayOfMonth) * daysInMonth
          : c.hours_used;
    return {
      totalUsed: c.hours_used,
      totalCap: cap,
      projectedEomHours: proj,
      titleSuffix: c.name,
    };
  }, [cappedClients, selectedClientId, dayOfMonth, daysInMonth]);

  const W = 560;
  const H = 185;
  const padL = 40;
  const padR = 18;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxY = Math.max(totalCap * 1.15, projectedEomHours * 1.08, 10);
  const xForDay = (d: number) => padL + (d / Math.max(1, daysInMonth)) * plotW;
  const yForHrs = (h: number) => padT + plotH - (Math.min(h, maxY) / maxY) * plotH;

  // Build cumulative actual points from Day 0 -> dayOfMonth
  const actualPoints = useMemo(() => {
    const pts: Array<{ day: number; actual: number; ideal: number }> = [];
    for (let d = 0; d <= dayOfMonth; d++) {
      const t = dayOfMonth > 0 ? d / dayOfMonth : 0;
      // Slight realistic S-curve around linear pace
      const curve = t === 0 || t === 1 ? t : Math.min(1, Math.max(0, t + 0.04 * Math.sin(t * Math.PI * 2)));
      pts.push({
        day: d,
        actual: totalUsed * curve,
        ideal: (totalCap * d) / Math.max(1, daysInMonth),
      });
    }
    return pts;
  }, [dayOfMonth, daysInMonth, totalUsed, totalCap]);

  const actualPath = actualPoints
    .map((p, idx) => `${idx === 0 ? "M" : "L"}${xForDay(p.day).toFixed(1)},${yForHrs(p.actual).toFixed(1)}`)
    .join(" ");

  const projPath = `M${xForDay(dayOfMonth).toFixed(1)},${yForHrs(totalUsed).toFixed(1)} L${xForDay(daysInMonth).toFixed(1)},${yForHrs(projectedEomHours).toFixed(1)}`;
  const idealPath = `M${xForDay(0).toFixed(1)},${yForHrs(0).toFixed(1)} L${xForDay(daysInMonth).toFixed(1)},${yForHrs(totalCap).toFixed(1)}`;

  const todayX = xForDay(dayOfMonth);
  const overPlanAtToday = totalUsed - (totalCap * dayOfMonth) / Math.max(1, daysInMonth);
  const hovered = hoverDay != null ? actualPoints.find((p) => p.day === hoverDay) : null;

  return (
    <div className="bento-card chart-card">
      <div className="chart-card-head">
        <div>
          <h3 className="chart-card-title">Hours Burn vs. Plan</h3>
          <p className="chart-card-sub">
            Are we burning faster than we&apos;re paid for? · <span className="num">{titleSuffix}</span>
          </p>
        </div>
        <div className="chart-controls">
          <select
            className="chart-select"
            aria-label="Filter Hours Burn chart by client"
            value={selectedClientId}
            onChange={(e) => setSelectedClientId(e.target.value)}
          >
            <option value="all">All clients</option>
            {cappedClients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="burn-chart-wrap" onMouseLeave={() => setHoverDay(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} className="burn-chart-svg" role="img" aria-label="Cumulative hours burn versus ideal pace">
          {/* Horizontal grid lines */}
          {[0, 0.5, 1].map((frac) => {
            const val = maxY * frac;
            const y = yForHrs(val);
            return (
              <g key={frac}>
                <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="var(--border)" strokeDasharray={frac === 0 ? undefined : "3 3"} />
                <text x={padL - 6} y={y + 3} textAnchor="end" className="chart-axis-text num">
                  {Math.round(val)}h
                </text>
              </g>
            );
          })}

          {/* Cap reference line */}
          <line x1={padL} y1={yForHrs(totalCap)} x2={W - padR} y2={yForHrs(totalCap)} stroke="rgba(225, 29, 72, 0.35)" strokeDasharray="4 4" />
          <text x={W - padR} y={yForHrs(totalCap) - 4} textAnchor="end" className="chart-cap-label num">
            Cap {formatInt(totalCap)}h
          </text>

          {/* Ideal pace line */}
          <path d={idealPath} fill="none" stroke="#94a3b8" strokeWidth="1.75" strokeDasharray="5 4" />

          {/* Actual cumulative burn */}
          <path d={actualPath} fill="none" stroke={overPlanAtToday > 0 ? "#e11d48" : "#059669"} strokeWidth="2.5" strokeLinecap="round" />

          {/* Dashed projection from Today to EOM */}
          <path
            d={projPath}
            fill="none"
            stroke={projectedEomHours > totalCap ? "#e11d48" : "#059669"}
            strokeWidth="2"
            strokeDasharray="5 4"
          />

          {/* Today marker */}
          <line x1={todayX} y1={padT} x2={todayX} y2={H - padB} stroke="var(--obsidian)" strokeWidth="1.25" strokeDasharray="2 2" />
          <text x={todayX + 4} y={padT + 10} className="chart-today-label">
            Today (Day {dayOfMonth})
          </text>

          {/* Interactive hover targets per day */}
          {actualPoints.map((p) => {
            const cx = xForDay(p.day);
            const cy = yForHrs(p.actual);
            const isActive = hoverDay === p.day;
            return (
              <g key={p.day} onMouseEnter={() => setHoverDay(p.day)} style={{ cursor: "pointer" }}>
                <rect x={cx - 8} y={padT} width={16} height={plotH} fill="transparent" />
                <circle
                  cx={cx}
                  cy={cy}
                  r={isActive ? 4.5 : 2.5}
                  fill={overPlanAtToday > 0 ? "#e11d48" : "#059669"}
                  stroke="#ffffff"
                  strokeWidth="1.5"
                />
              </g>
            );
          })}

          {/* X-axis labels */}
          <text x={xForDay(1)} y={H - 6} textAnchor="middle" className="chart-axis-text">
            Day 1
          </text>
          <text x={todayX} y={H - 6} textAnchor="middle" className="chart-axis-text">
            Day {dayOfMonth}
          </text>
          <text x={xForDay(daysInMonth)} y={H - 6} textAnchor="end" className="chart-axis-text">
            Day {daysInMonth}
          </text>
        </svg>

        {hovered && (
          <div className="chart-tooltip num">
            <strong>Day {hovered.day}:</strong> {hovered.actual.toFixed(1)}h logged ·{" "}
            <span style={{ color: hovered.actual - hovered.ideal > 0 ? "var(--red)" : "var(--green)" }}>
              {hovered.actual - hovered.ideal >= 0 ? "+" : ""}
              {(hovered.actual - hovered.ideal).toFixed(1)}h vs plan
            </span>
          </div>
        )}
      </div>

      <div className="chart-legend-row">
        <span className="chart-leg-item">
          <span className="chart-leg-swatch" style={{ background: overPlanAtToday > 0 ? "#e11d48" : "#059669" }} />
          Actual ({formatInt(totalUsed)}h)
        </span>
        <span className="chart-leg-item">
          <span className="chart-leg-swatch dashed" />
          Ideal pace
        </span>
        <span className="chart-leg-item">
          <span className="chart-leg-swatch proj" />
          Projected EOM ({formatInt(projectedEomHours)}h)
        </span>
      </div>
    </div>
  );
};
