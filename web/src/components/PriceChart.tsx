import { useMemo, useState } from "react";
import type { PriceEvent } from "../api";
import { formatPrice, shorten } from "../format";
import { Card } from "./Card";

const W = 640;
const H = 240;
const PAD = { top: 16, right: 16, bottom: 24, left: 64 };
// Colour-blind-friendly palette for lineage members; also distinguished by legend text.
const COLORS = ["#a9b85a", "#ba9f5c", "#58a6ff", "#d29922", "#f778ba", "#79c0ff"];

export function PriceChart({ events }: { events: PriceEvent[] | undefined }) {
  const [hover, setHover] = useState<number | null>(null);

  const chart = useMemo(() => {
    if (!events || events.length === 0) return null;
    const pts = [...events].reverse(); // oldest first
    const values = pts.map((p) => Number(formatPrice(p.price))); // chart scale only, display uses string math
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || max * 0.01 || 1;
    const lo = min - span * 0.1;
    const hi = max + span * 0.1;
    const iw = W - PAD.left - PAD.right;
    const ih = H - PAD.top - PAD.bottom;
    const contracts = [...new Set(pts.map((p) => p.contract_id))];
    const coords = pts.map((p, i) => ({
      event: p,
      x: PAD.left + (pts.length === 1 ? iw / 2 : (i / (pts.length - 1)) * iw),
      y: PAD.top + ih - ((values[i]! - lo) / (hi - lo)) * ih,
      colorIndex: contracts.indexOf(p.contract_id) % COLORS.length,
    }));
    return { coords, contracts, lo, hi };
  }, [events]);

  const active = chart && hover !== null ? chart.coords[hover] : undefined;

  return (
    <Card title="Price history" id="chart-title" aside={<span className="muted">last {events?.length ?? 0} events</span>}>
      {!chart ? (
        <p className="empty">No price events to chart yet.</p>
      ) : (
        <>
          <div className="chart-wrap">
            <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="XLM/USD price line chart, points coloured by contract instance" className="chart">
              {[chart.lo, (chart.lo + chart.hi) / 2, chart.hi].map((v) => {
                const y = PAD.top + (H - PAD.top - PAD.bottom) * (1 - (v - chart.lo) / (chart.hi - chart.lo));
                return (
                  <g key={v}>
                    <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} className="grid-line" />
                    <text x={PAD.left - 8} y={y + 4} textAnchor="end" className="axis-label">
                      {v.toFixed(5)}
                    </text>
                  </g>
                );
              })}
              <polyline className="series" points={chart.coords.map((c) => `${c.x},${c.y}`).join(" ")} />
              {chart.coords.map((c, i) => (
                <circle
                  key={c.event.id}
                  cx={c.x}
                  cy={c.y}
                  r={hover === i ? 6 : 3.5}
                  className={`dot dot-${c.colorIndex}`}
                  tabIndex={0}
                  role="img"
                  aria-label={`Round ${c.event.round}, $${formatPrice(c.event.price)}, contract ${shorten(c.event.contract_id)}`}
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={() => setHover(null)}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                />
              ))}
            </svg>
            {active && (
              <div className="tooltip" role="status">
                <strong>${formatPrice(active.event.price)}</strong>
                <span>Round {active.event.round}</span>
                <span>{new Date(active.event.ledger_closed_at).toLocaleString()}</span>
                <span className="mono">{shorten(active.event.contract_id)}</span>
              </div>
            )}
          </div>
          <ul className="legend">
            {chart.contracts.map((id, i) => (
              <li key={id}>
                <span className={`swatch swatch-${i % COLORS.length}`} aria-hidden="true" />
                <span className="mono">{shorten(id)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
