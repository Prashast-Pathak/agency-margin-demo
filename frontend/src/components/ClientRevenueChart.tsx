import { useState } from 'react';
import type { ClientRecord } from '../types';
import { formatUSD } from '../utils';

interface Props {
  clients: ClientRecord[];
  hideMoney: boolean;
  onSelectClient: (client: ClientRecord) => void;
}

export function ClientRevenueChart({ clients, hideMoney, onSelectClient }: Props) {
  const [hoverId, setHoverId] = useState<string | null>(null);

  const items = clients.slice(0, 6).map((c) => {
    const rev = Number(c.retainer || 0);
    const projCost = Number(c.projected_eom_cost ?? c.loaded_cost ?? 0);
    const shortName = c.name.split(' ')[0];
    return { client: c, shortName, rev, projCost };
  });

  const maxVal = Math.max(
    1000,
    ...items.map((i) => Math.max(i.rev, i.projCost)),
  );
  const yMax = Math.ceil(maxVal / 5000) * 5000;
  const hovered = items.find((i) => i.client.id === hoverId) || null;

  return (
    <div className="bento-card chart-card">
      <div className="card-title-row">
        <div>
          <div className="card-eyebrow">Client Revenue vs. Projected Cost</div>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 3 }}>
            EOM cost pace across all {items.length} active accounts
          </div>
        </div>
        <div className="chart-legend">
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: 'var(--bg-obsidian)' }} />
            Revenue
          </span>
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: '#10b981' }} />
            Healthy
          </span>
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: 'var(--amber)' }} />
            Watch
          </span>
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: 'var(--red)' }} />
            Over-Scope
          </span>
        </div>
      </div>

      <div style={{ position: 'relative', width: '100%', paddingTop: 6 }}>
        <svg viewBox="0 0 420 185" style={{ width: '100%', height: 185, display: 'block', overflow: 'visible' }}>
          {[0, 0.25, 0.5, 0.75, 1].map((t) => {
            const y = 152 - t * 124;
            const val = Math.round(yMax * t);
            return (
              <g key={t}>
                <line
                  x1={38}
                  x2={412}
                  y1={y}
                  y2={y}
                  stroke="var(--border)"
                  strokeDasharray={t === 0 ? undefined : '3 3'}
                  strokeWidth={1}
                />
                <text
                  x={32}
                  y={y + 4}
                  textAnchor="end"
                  fontSize={10}
                  fill="var(--text-muted)"
                  className="num"
                >
                  {hideMoney ? '••' : val === 0 ? '$0' : `$${Math.round(val / 1000)}k`}
                </text>
              </g>
            );
          })}

          {items.map((item, idx) => {
            const groupW = 368 / Math.max(1, items.length);
            const cx = 42 + idx * groupW + groupW / 2;
            const barW = 14;
            const revH = Math.max(2, (item.rev / yMax) * 124);
            const costH = Math.max(2, (item.projCost / yMax) * 124);
            const topY = 152 - Math.max(revH, costH);
            const marginPct = Number(item.client.projected_margin_pct ?? item.client.net_margin_pct ?? 0);
            const costColor =
              item.client.status === 'Over-Scope'
                ? 'var(--red)'
                : item.client.status === 'Watch'
                  ? 'var(--amber)'
                  : '#10b981';
            const marginColor =
              item.client.status === 'Over-Scope'
                ? 'var(--red)'
                : item.client.status === 'Watch'
                  ? 'var(--amber)'
                  : '#059669';

            return (
              <g
                key={item.client.id}
                className="client-bar-group"
                data-client-id={item.client.id}
                style={{ cursor: 'pointer' }}
                onMouseEnter={() => setHoverId(item.client.id)}
                onMouseLeave={() => setHoverId(null)}
                onClick={() => onSelectClient(item.client)}
              >
                <rect
                  x={cx - barW - 6}
                  y={8}
                  width={barW * 2 + 12}
                  height={168}
                  fill="transparent"
                />
                <text
                  x={cx}
                  y={Math.max(12, topY - 6)}
                  textAnchor="middle"
                  fontSize={9.5}
                  fontWeight={700}
                  fill={marginColor}
                  className="num"
                >
                  {marginPct.toFixed(1)}%
                </text>
                <rect
                  x={cx - barW - 2}
                  y={152 - revH}
                  width={barW}
                  height={revH}
                  rx={4}
                  fill="var(--bg-obsidian)"
                />
                <rect
                  x={cx + 2}
                  y={152 - costH}
                  width={barW}
                  height={costH}
                  rx={4}
                  fill={costColor}
                />
                <text
                  x={cx}
                  y={170}
                  textAnchor="middle"
                  fontSize={10.5}
                  fontWeight={hoverId === item.client.id ? 700 : 500}
                  fill={hoverId === item.client.id ? 'var(--text-primary)' : 'var(--text-secondary)'}
                >
                  {item.shortName}
                </text>
              </g>
            );
          })}
        </svg>

        {hovered && (
          <div
            style={{
              position: 'absolute',
              top: 4,
              right: 4,
              background: 'var(--bg-obsidian)',
              color: '#FFFFFF',
              borderRadius: 10,
              padding: '7px 11px',
              fontSize: 11.5,
              pointerEvents: 'none',
              boxShadow: 'var(--shadow-pop)',
            }}
          >
            <div style={{ fontWeight: 700, marginBottom: 2 }}>{hovered.client.name}</div>
            <div className="num">
              Rev: {formatUSD(hovered.rev, hideMoney)} · Cost: {formatUSD(hovered.projCost, hideMoney)}
            </div>
            <div className="num" style={{ opacity: 0.85 }}>
              Margin: {Math.round(hovered.client.projected_margin_pct ?? hovered.client.net_margin_pct)}% ({hovered.client.status})
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
