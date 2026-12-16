import { useState } from 'preact/hooks';
import { summarizeStats, useReadingStats, type StoredStats } from './reading-stats';

export interface StatsViewProps {
  /** Chart width in px (popup is narrower than the settings sheet) */
  width?: number;
  /** Tests / previews: use these instead of the stored statistics */
  stats?: StoredStats;
  now?: Date;
}

const fmt = (n: number) => n.toLocaleString();

function dayLabel(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

/**
 * Reading statistics (21C): totals, words per day for 30 days, and the weekly speed
 * trend as its own line. Plain numbers, no streaks or goals.
 */
export function StatsView(props: StatsViewProps) {
  const stored = useReadingStats();
  const s = summarizeStats(props.stats ?? stored, props.now);
  const width = props.width ?? 380;
  const [tip, setTip] = useState<{ x: number; text: string } | null>(null);

  const hgt = 54;
  const bw = width / 30;
  const max = Math.max(1, ...s.last30.map((d) => d.words));

  const speeds = s.weeklyWpm;
  const known = speeds.filter((v) => v > 0);
  const lineW = Math.max(60, width - 130);
  const lineH = 26;
  let points = '';
  let last: [number, number] | null = null;
  if (known.length >= 2) {
    const lo = Math.min(...known) - 4;
    const hi = Math.max(...known) + 4;
    const pts: [number, number][] = [];
    speeds.forEach((v, i) => {
      if (v <= 0) return;
      pts.push([(i / (speeds.length - 1)) * (lineW - 6) + 3, lineH - 3 - ((v - lo) / (hi - lo)) * (lineH - 6)]);
    });
    points = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    last = pts[pts.length - 1];
  }

  return (
    <div class="nova-stats">
      <div class="nova-stats-nums">
        <span>
          Today <b>{fmt(s.today)}</b>
        </span>
        <span>
          Week <b>{fmt(s.week)}</b>
        </span>
        <span>
          Month <b>{fmt(s.month)}</b>
        </span>
        <span>
          Total <b>{fmt(s.total)}</b>
        </span>
      </div>
      <div class="nova-stats-cap">Words per day, last 30 days</div>
      <div class="nova-stats-chart">
        <svg
          width={width}
          height={hgt + 14}
          viewBox={`0 0 ${width} ${hgt + 14}`}
          role="img"
          aria-label={`Words read per day, last 30 days. Today ${fmt(s.today)}.`}
        >
          <line x1={0} x2={width} y1={hgt + 0.5} y2={hgt + 0.5} class="nova-stats-axis" />
          {s.last30.map((d, i) => {
            const bh = Math.max(d.words ? 2 : 0, (d.words / max) * (hgt - 4));
            return (
              <g key={d.key}>
                <rect
                  class="nova-stats-hit"
                  x={i * bw}
                  y={0}
                  width={bw}
                  height={hgt}
                  onPointerEnter={() =>
                    setTip({
                      x: Math.min(width - 150, Math.max(0, i * bw - 60)),
                      text: `${dayLabel(d.key)} · ${d.words ? `${fmt(d.words)} words` : 'no reading'}`,
                    })
                  }
                  onPointerLeave={() => setTip(null)}
                />
                <rect
                  class={`nova-stats-bar${i === 29 ? ' is-today' : ''}`}
                  x={i * bw + 1}
                  y={hgt - bh}
                  width={Math.max(1, bw - 2)}
                  height={bh}
                  rx={1}
                />
              </g>
            );
          })}
          <text x={0} y={hgt + 12}>
            {dayLabel(s.last30[0].key)}
          </text>
          <text x={width} y={hgt + 12} text-anchor="end">
            Today
          </text>
        </svg>
        {tip && (
          <div class="nova-stats-tip" style={{ left: `${tip.x}px` }}>
            {tip.text}
          </div>
        )}
      </div>
      <div class="nova-stats-cap">Average speed per week, last 8 weeks</div>
      {known.length >= 2 ? (
        <div class="nova-stats-trend">
          <span class="nova-stats-muted">{known[0]} wpm</span>
          <svg
            width={lineW}
            height={lineH}
            viewBox={`0 0 ${lineW} ${lineH}`}
            role="img"
            aria-label={`Average speed per week, last 8 weeks: ${known.join(', ')} wpm`}
          >
            <polyline class="nova-stats-line" points={points} />
            {last && <circle class="nova-stats-dot" cx={last[0]} cy={last[1]} r={2.5} />}
          </svg>
          <b>{known[known.length - 1]} wpm</b>
        </div>
      ) : (
        <div class="nova-stats-muted nova-stats-empty">Shows after two weeks of reading</div>
      )}
    </div>
  );
}
