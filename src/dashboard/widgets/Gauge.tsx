const R = 34;
const C = 2 * Math.PI * R;

/** value null = not available (shown as N/A, no arc). Ring turns amber above 75 %, red above 90 %. */
type Props = { label: string; value: number | null; detail?: string; title?: string };

/** Circular gauge; the arc eases to its value through a CSS transition on stroke-dashoffset. */
export default function Gauge({ label, value, detail, title }: Props) {
  const known = value !== null && Number.isFinite(value);
  const v = known ? Math.max(0, Math.min(100, value)) : 0;
  const tone = !known ? 'muted' : v > 90 ? 'danger' : v > 75 ? 'warn' : 'accent';
  return (
    <figure className={`dp-gauge2 dp-gauge2--${tone}`} title={title}>
      <div
        className="dp-gauge2__ring"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={known ? Math.round(v) : undefined}
        aria-valuetext={known ? `${Math.round(v)}%` : 'not available'}
      >
        <svg viewBox="0 0 80 80" aria-hidden="true">
          <circle className="dp-gauge2__track" cx="40" cy="40" r={R} />
          <circle className="dp-gauge2__arc" cx="40" cy="40" r={R} strokeDasharray={C} strokeDashoffset={C * (1 - v / 100)} transform="rotate(-90 40 40)" />
        </svg>
        <span className="dp-gauge2__value dp-num">{known ? `${Math.round(v)}%` : 'N/A'}</span>
      </div>
      <figcaption className="dp-gauge2__cap">
        <span className="dp-gauge2__label">{label}</span>
        {detail ? <span className="dp-gauge2__detail">{detail}</span> : null}
      </figcaption>
    </figure>
  );
}
