import { useEffect, useId, useRef } from 'react';

/**
 * Fixed-size ring buffer of samples with several series (NaN = no value for that series):
 * no allocation per point, oldest overwritten first.
 */
export class SampleRing<K extends string = string> {
  readonly t: Float64Array;
  readonly v: Record<K, Float32Array>;
  size = 0;
  private head = 0; // index of the next write
  constructor(
    readonly capacity: number,
    readonly keys: readonly K[],
  ) {
    this.t = new Float64Array(capacity);
    this.v = Object.fromEntries(keys.map((k) => [k, new Float32Array(capacity)])) as Record<K, Float32Array>;
  }
  push(t: number, values: Partial<Record<K, number | null>>) {
    this.t[this.head] = t;
    for (const k of this.keys) {
      const x = values[k];
      this.v[k][this.head] = x === null || x === undefined ? NaN : x;
    }
    this.head = (this.head + 1) % this.capacity;
    this.size = Math.min(this.size + 1, this.capacity);
  }
  /** Raw index of the i-th oldest sample. */
  at(i: number) {
    return (this.head - this.size + i + this.capacity) % this.capacity;
  }
  lastT() {
    return this.size ? this.t[this.at(this.size - 1)] : 0;
  }
}

export type Series<K extends string> = { key: K; label: string; color: string };

// Plot padding inside the box, in CSS px.
const PAD = { l: 8, r: 8, t: 8, b: 4 };
const TICKS = [
  { f: 0, label: '-60s' },
  { f: 0.25, label: '-45s' },
  { f: 0.5, label: '-30s' },
  { f: 0.75, label: '-15s' },
  { f: 1, label: 'Now' },
];
const DOT_R = 2.5;
const REDRAW_MS = 1000;

/**
 * Monotone cubic (Fritsch–Carlson) through points sorted by x: the curve never overshoots
 * the neighbouring values, so it stays inside 0–100%.
 */
function monotonePath(xs: number[], ys: number[], n: number) {
  if (n < 2) return n === 1 ? `M${xs[0].toFixed(1)},${ys[0].toFixed(1)}` : '';
  const m = monotonePath.m;
  for (let i = 0; i < n - 1; i++) m[i] = (ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]);
  const tan = monotonePath.tan;
  tan[0] = m[0];
  tan[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) tan[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      tan[i] = tan[i + 1] = 0;
      continue;
    }
    const a = tan[i] / m[i];
    const b = tan[i + 1] / m[i];
    const s = a * a + b * b;
    if (s > 9) {
      const k = 3 / Math.sqrt(s);
      tan[i] = k * a * m[i];
      tan[i + 1] = k * b * m[i];
    }
  }
  let d = `M${xs[0].toFixed(1)},${ys[0].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = (xs[i + 1] - xs[i]) / 3;
    d += ` C${(xs[i] + h).toFixed(1)},${(ys[i] + tan[i] * h).toFixed(1)} ${(xs[i + 1] - h).toFixed(1)},${(ys[i + 1] - tan[i + 1] * h).toFixed(1)} ${xs[i + 1].toFixed(1)},${ys[i + 1].toFixed(1)}`;
  }
  return d;
}
monotonePath.m = [] as number[];
monotonePath.tan = [] as number[];

type Props<K extends string> = {
  /** Owned and filled by the parent; `version` signals a new sample. */
  samples: SampleRing<K>;
  series: Series<K>[];
  version: number;
  windowMs?: number;
  /** Keep scrolling with time between samples. Off for reduced motion or a hidden page. */
  animate: boolean;
  label: string;
};

/**
 * Line chart of the last `windowMs`, sized from its own box (ResizeObserver) and drawn in real
 * pixels inside a clip rect. Path data is written to the DOM directly, at most once a second, so the
 * dashboard doesn't re-render for the chart. The first series also gets a soft area fill.
 */
export default function LiveChart<K extends string>({ samples, series, version, windowMs = 60_000, animate, label }: Props<K>) {
  const uid = useId().replace(/:/g, '');
  const boxRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const clipRef = useRef<SVGRectElement>(null);
  const gridRef = useRef<SVGGElement>(null);
  const areaRef = useRef<SVGPathElement>(null);
  const lineRefs = useRef<(SVGPathElement | null)[]>([]);
  const dotRefs = useRef<(SVGCircleElement | null)[]>([]);
  const size = useRef({ w: 0, h: 0 });
  const xs = useRef<number[]>([]);
  const ys = useRef<number[]>([]);
  const drawRef = useRef<() => void>(() => {});

  drawRef.current = () => {
    const { w, h } = size.current;
    const svg = svgRef.current;
    if (!svg || w < 20 || h < 20) return;
    const x0 = PAD.l;
    const x1 = w - PAD.r;
    const y0 = PAD.t;
    const y1 = h - PAD.b;
    const pw = x1 - x0;
    const ph = y1 - y0;
    const now = animate ? Date.now() : samples.lastT() || Date.now();
    const tMin = now - windowMs;
    const toX = (t: number) => x0 + ((t - tMin) / windowMs) * pw;
    const toY = (v: number) => y1 - (Math.max(0, Math.min(100, v)) / 100) * ph;

    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    clipRef.current?.setAttribute('x', String(x0));
    clipRef.current?.setAttribute('y', String(y0));
    clipRef.current?.setAttribute('width', String(pw));
    clipRef.current?.setAttribute('height', String(ph));

    const grid = gridRef.current;
    if (grid) {
      const lines = grid.children;
      [0.25, 0.5, 0.75].forEach((f, i) => {
        const hl = lines[i] as SVGLineElement;
        hl.setAttribute('x1', String(x0));
        hl.setAttribute('x2', String(x1));
        hl.setAttribute('y1', String(y1 - f * ph));
        hl.setAttribute('y2', String(y1 - f * ph));
        const vl = lines[i + 3] as SVGLineElement;
        vl.setAttribute('x1', String(x0 + f * pw));
        vl.setAttribute('x2', String(x0 + f * pw));
        vl.setAttribute('y1', String(y0));
        vl.setAttribute('y2', String(y1));
      });
    }

    series.forEach((s, si) => {
      const vals = samples.v[s.key];
      const X = xs.current;
      const Y = ys.current;
      let n = 0;
      for (let i = 0; i < samples.size; i++) {
        const k = samples.at(i);
        const t = samples.t[k];
        const v = vals[k];
        if (Number.isNaN(v)) continue;
        if (t < tMin) {
          // The sample just before the window is cut at exactly "-60s".
          const nk = i + 1 < samples.size ? samples.at(i + 1) : -1;
          if (nk >= 0 && samples.t[nk] > tMin && !Number.isNaN(vals[nk])) {
            const f = (tMin - t) / (samples.t[nk] - t);
            X[n] = x0;
            Y[n] = toY(v + (vals[nk] - v) * f);
            n++;
          }
          continue;
        }
        X[n] = Math.min(x1, toX(t));
        Y[n] = toY(v);
        n++;
      }
      const d = monotonePath(X, Y, n);
      lineRefs.current[si]?.setAttribute('d', d);
      if (si === 0) areaRef.current?.setAttribute('d', n > 1 ? `${d} L${X[n - 1].toFixed(1)},${y1} L${X[0].toFixed(1)},${y1} Z` : '');
      const dot = dotRefs.current[si];
      if (dot) {
        dot.setAttribute('cx', n ? Math.min(x1 - DOT_R, Math.max(x0 + DOT_R, X[n - 1])).toFixed(1) : '-99');
        dot.setAttribute('cy', n ? Math.min(y1 - DOT_R, Math.max(y0 + DOT_R, Y[n - 1])).toFixed(1) : '-99');
      }
    });
  };

  // Size from the chart's own box.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      size.current = { w: Math.round(width), h: Math.round(height) };
      drawRef.current();
    });
    ro.observe(box);
    return () => ro.disconnect();
  }, []);

  // New sample -> draw now; while animating, also move with time once a second (paused in a hidden tab).
  useEffect(() => {
    drawRef.current();
    if (!animate) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) drawRef.current();
    }, REDRAW_MS);
    return () => window.clearInterval(timer);
  }, [samples, version, windowMs, animate, series]);

  return (
    <div className="dp-chart">
      <div ref={boxRef} className="dp-chart__plot">
        <svg ref={svgRef} className="dp-chart__svg" role="img" aria-label={label}>
          <defs>
            <linearGradient id={`${uid}-fill`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={series[0]?.color ?? 'var(--accent)'} stopOpacity="0.28" />
              <stop offset="1" stopColor={series[0]?.color ?? 'var(--accent)'} stopOpacity="0" />
            </linearGradient>
            <clipPath id={`${uid}-clip`}>
              <rect ref={clipRef} />
            </clipPath>
          </defs>
          <g ref={gridRef}>
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <line key={i} className="dp-chart__grid" />
            ))}
          </g>
          <g clipPath={`url(#${uid}-clip)`}>
            <path ref={areaRef} className="dp-chart__area" fill={`url(#${uid}-fill)`} />
            {series.map((s, i) => (
              <path
                key={s.key}
                ref={(el) => {
                  lineRefs.current[i] = el;
                }}
                className="dp-chart__line"
                style={{ stroke: s.color }}
              />
            ))}
            {series.map((s, i) => (
              <circle
                key={s.key}
                ref={(el) => {
                  dotRefs.current[i] = el;
                }}
                className="dp-chart__end"
                r={DOT_R}
                cx="-99"
                cy="-99"
                style={{ fill: s.color }}
              />
            ))}
          </g>
        </svg>
      </div>
      <div className="dp-chart__axis dp-num" aria-hidden="true">
        {TICKS.map(({ f, label: text }) => (
          <span key={text} style={{ left: `calc(${PAD.l}px + ${f} * (100% - ${PAD.l + PAD.r}px))` }} data-edge={f === 0 ? 'start' : f === 1 ? 'end' : undefined}>
            {text}
          </span>
        ))}
      </div>
    </div>
  );
}
