import React, { useEffect, useRef, useState } from 'react';
import {
  COLOR_PRESETS,
  DUST_BEHAVIOURS,
  LAYER_BEHAVIOURS,
  PRESETS,
  RANGES,
  RINGS_BEHAVIOURS,
  RINGS_SPEAK_BEHAVIOURS,
  TABS,
  matchingPreset,
} from './settings.js';
import './spectrum-panel.css';

const stopEvent = (e) => e.stopPropagation();
const DIM_AFTER_MS = 5000;

/**
 * Auto-dim: returns true after DIM_AFTER_MS without pointer movement or focus
 * changes. Never dims while a slider is being dragged or while a control inside
 * the panel has keyboard focus. Listeners run in the capture phase on window,
 * because the panel stops pointer propagation (for OrbitControls).
 */
function useAutoDim(panelRef) {
  const [dimmed, setDimmed] = useState(false);
  useEffect(() => {
    let timer;
    let dragging = false;
    const busy = () => dragging || Boolean(panelRef.current?.querySelector(':focus-visible'));
    const check = () => {
      if (busy()) {
        timer = window.setTimeout(check, 1000);
        return;
      }
      setDimmed(true);
    };
    const wake = () => {
      window.clearTimeout(timer);
      setDimmed(false);
      timer = window.setTimeout(check, DIM_AFTER_MS);
    };
    const onPointerDown = (e) => {
      if (e.target?.matches?.('.sp input[type="range"]')) dragging = true;
      wake();
    };
    const onPointerUp = () => {
      dragging = false;
      wake();
    };
    const opts = { capture: true, passive: true };
    window.addEventListener('pointermove', wake, opts);
    window.addEventListener('pointerdown', onPointerDown, opts);
    window.addEventListener('pointerup', onPointerUp, opts);
    window.addEventListener('pointercancel', onPointerUp, opts);
    window.addEventListener('focusin', wake, opts);
    window.addEventListener('keydown', wake, opts);
    wake();
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', wake, opts);
      window.removeEventListener('pointerdown', onPointerDown, opts);
      window.removeEventListener('pointerup', onPointerUp, opts);
      window.removeEventListener('pointercancel', onPointerUp, opts);
      window.removeEventListener('focusin', wake, opts);
      window.removeEventListener('keydown', wake, opts);
    };
  }, [panelRef]);
  return dimmed;
}
const pct = (v) => `${Math.round(v * 100)}%`;
const times = (v) => `${v.toFixed(2)}x`;

function Slider({ id, label, value, range, step = 0.05, format, onChange, className = '', ariaLabel }) {
  return (
    <label className={`sp-row ${className}`} htmlFor={id}>
      <span className="sp-row__label">{label}</span>
      <input
        id={id}
        type="range"
        min={range[0]}
        max={range[1]}
        step={step}
        value={value}
        aria-label={ariaLabel}
        aria-valuetext={format(value)}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <output className="sp-row__value" htmlFor={id}>
        {format(value)}
      </output>
    </label>
  );
}

function Toggle({ label, on, onClick, title }) {
  return (
    <button type="button" className={`sp-btn ${on ? 'is-on' : ''}`} aria-pressed={on} onClick={onClick} title={title}>
      {label}
      <span className="sp-btn__state">{on ? 'ON' : 'OFF'}</span>
    </button>
  );
}

function Segmented({ label, options, value, onChange }) {
  return (
    <div className="sp-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o} type="button" className={`sp-btn ${value === o ? 'is-on' : ''}`} aria-pressed={value === o} onClick={() => onChange(o)}>
          {o}
        </button>
      ))}
    </div>
  );
}

function SelectRow({ id, label, value, options, onChange }) {
  return (
    <label className="sp-select" htmlFor={id}>
      <span className="sp-row__label">{label}</span>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The controls of one tab. */
function TabContent({ tab, s, set }) {
  switch (tab) {
    case 'COLOR':
      return (
        <>
          <div className="sp-swatches" role="group" aria-label="Colour presets">
            {COLOR_PRESETS.map((p) => (
              <button
                key={p.name}
                type="button"
                className={`sp-swatch ${s.color.hue === p.hue ? 'is-on' : ''}`}
                style={{ '--swatch': `hsl(${p.hue}, 100%, 62%)` }}
                aria-pressed={s.color.hue === p.hue}
                onClick={() => set('color', { hue: p.hue })}
              >
                {p.name}
              </button>
            ))}
          </div>
          <Slider id="sp-hue" label="HUE" value={s.color.hue} range={[0, 360]} step={1} format={(v) => `${Math.round(v)}°`} className="sp-row--hue" onChange={(v) => set('color', { hue: v })} />
          <Slider id="sp-speed" label="SPEED" value={s.color.speed} range={RANGES.speed} format={times} onChange={(v) => set('color', { speed: v })} />
          <Slider id="sp-bright" label="BRIGHT" value={s.color.brightness} range={RANGES.brightness} format={(v) => v.toFixed(2)} onChange={(v) => set('color', { brightness: v })} />
          <Slider id="sp-voice" label="VOICE REACT" value={s.color.voiceReact ?? 1} range={RANGES.voiceReact} format={times} onChange={(v) => set('color', { voiceReact: v })} />
        </>
      );
    case 'RINGS':
      return (
        <>
          <div className="sp-line">
            <Toggle label="RINGS" on={s.rings.ringsEnabled} onClick={() => set('rings', (r) => ({ ringsEnabled: !r.ringsEnabled }))} title="Shortcut: R" />
            {[0, 1, 2].map((i) => (
              <button
                key={i}
                type="button"
                className={`sp-btn sp-btn--sq ${s.rings.ringVisible[i] ? 'is-on' : ''}`}
                aria-pressed={s.rings.ringVisible[i]}
                aria-label={`Ring ${i + 1}`}
                onClick={() => set('rings', (r) => ({ ringVisible: r.ringVisible.map((v, j) => (j === i ? !v : v)) }))}
              >
                R{i + 1}
              </button>
            ))}
          </div>
          <div className="sp-grid2">
            <SelectRow id="sp-ring-behaviour" label="BEHAVIOUR" value={s.rings.behaviour} options={RINGS_BEHAVIOURS} onChange={(v) => set('rings', { behaviour: v })} />
            <SelectRow id="sp-ring-speak" label="SPEAKING" value={s.rings.speakBehaviour} options={RINGS_SPEAK_BEHAVIOURS} onChange={(v) => set('rings', { speakBehaviour: v })} />
          </div>
          <Slider id="sp-ring-speed" label="R.SPEED" ariaLabel="Ring speed" value={s.rings.ringSpeed} range={RANGES.ringSpeed} format={times} onChange={(v) => set('rings', { ringSpeed: v })} />
        </>
      );
    case 'LAYER':
      return (
        <>
          <div className="sp-line">
            <Toggle label="LAYER" on={s.layer.enabled} onClick={() => set('layer', (l) => ({ enabled: !l.enabled }))} title="Shortcut: P" />
            <Segmented label="Outer layer behaviour" options={LAYER_BEHAVIOURS} value={s.layer.behaviour} onChange={(v) => set('layer', { behaviour: v })} />
          </div>
          <Slider id="sp-density" label="DENSITY" value={s.layer.density} range={RANGES.density} format={pct} onChange={(v) => set('layer', { density: v })} />
          <Slider id="sp-layer-speed" label="L.SPEED" ariaLabel="Layer speed" value={s.layer.speed} range={RANGES.layerSpeed} format={times} onChange={(v) => set('layer', { speed: v })} />
          <Slider id="sp-layer-size" label="P.SIZE" ariaLabel="Particle size" value={s.layer.size} range={RANGES.size} format={times} onChange={(v) => set('layer', { size: v })} />
        </>
      );
    case 'DUST':
      return (
        <>
          <div className="sp-line">
            <Toggle label="DUST" on={s.dust.enabled} onClick={() => set('dust', (d) => ({ enabled: !d.enabled }))} />
            <Toggle label="VOICE" on={s.dust.reactToVoice} onClick={() => set('dust', (d) => ({ reactToVoice: !d.reactToVoice }))} title="React to voice: brighter and faster while speaking" />
          </div>
          <Segmented label="Dust behaviour" options={DUST_BEHAVIOURS} value={s.dust.behaviour} onChange={(v) => set('dust', { behaviour: v })} />
          <Slider id="sp-dust-amount" label="AMOUNT" value={s.dust.amount} range={RANGES.amount} format={pct} onChange={(v) => set('dust', { amount: v })} />
          <Slider id="sp-dust-size" label="SIZE" ariaLabel="Dust size" value={s.dust.size} range={RANGES.size} format={times} onChange={(v) => set('dust', { size: v })} />
          <Slider id="sp-dust-drift" label="DRIFT" ariaLabel="Dust drift speed" value={s.dust.drift} range={RANGES.drift} format={times} onChange={(v) => set('dust', { drift: v })} />
        </>
      );
    default:
      return null;
  }
}

/** Essentials shown in compact (pill) mode for the active tab. */
function CompactEssentials({ tab, s, set }) {
  switch (tab) {
    case 'COLOR':
      return <Slider id="sp-c-bright" label="BRT" ariaLabel="Brightness" value={s.color.brightness} range={RANGES.brightness} format={(v) => v.toFixed(1)} className="sp-row--mini" onChange={(v) => set('color', { brightness: v })} />;
    case 'RINGS':
      return (
        <>
          <Toggle label="R" on={s.rings.ringsEnabled} onClick={() => set('rings', (r) => ({ ringsEnabled: !r.ringsEnabled }))} title="Rings (R)" />
          <Slider id="sp-c-ring" label="SPD" ariaLabel="Ring speed" value={s.rings.ringSpeed} range={RANGES.ringSpeed} format={(v) => v.toFixed(1)} className="sp-row--mini" onChange={(v) => set('rings', { ringSpeed: v })} />
        </>
      );
    case 'LAYER':
      return (
        <>
          <Toggle label="L" on={s.layer.enabled} onClick={() => set('layer', (l) => ({ enabled: !l.enabled }))} title="Outer layer (P)" />
          <Slider id="sp-c-density" label="DEN" ariaLabel="Density" value={s.layer.density} range={RANGES.density} format={pct} className="sp-row--mini" onChange={(v) => set('layer', { density: v })} />
        </>
      );
    case 'DUST':
      return (
        <>
          <Toggle label="D" on={s.dust.enabled} onClick={() => set('dust', (d) => ({ enabled: !d.enabled }))} title="Dust" />
          <Slider id="sp-c-amount" label="AMT" ariaLabel="Dust amount" value={s.dust.amount} range={RANGES.amount} format={pct} className="sp-row--mini" onChange={(v) => set('dust', { amount: v })} />
        </>
      );
    default:
      return null;
  }
}

/**
 * REACTOR SPECTRUM panel: compact, tabbed controls for colour, rings, the outer
 * layer and dust. Pointer and wheel events are stopped so OrbitControls and the
 * click bursts ignore it.
 */
export default function SpectrumPanel({ settings, onChange, onPreset, onReset }) {
  const { tab, compact, open, hidden } = settings.ui;
  const tabRefs = useRef({});
  const panelRef = useRef(null);
  const dimmed = useAutoDim(panelRef);
  const dimClass = `${dimmed ? 'is-dimmed' : ''} ${hidden ? 'is-hidden' : ''}`;
  // Hidden panel: no clicks, no focus (the settings themselves stay applied to the reactor).
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    el.inert = hidden;
    if (hidden) el.setAttribute('aria-hidden', 'true');
    else el.removeAttribute('aria-hidden');
  }, [hidden, open, compact]);
  const active = matchingPreset(settings);
  const setUi = (patch) => onChange('ui', patch);
  const tabIndex = TABS.indexOf(tab);
  const goTab = (i, focus = false) => {
    const next = TABS[(i + TABS.length) % TABS.length];
    setUi({ tab: next });
    if (focus) requestAnimationFrame(() => tabRefs.current[next]?.focus());
  };

  const onTabKeyDown = (e) => {
    const keys = { ArrowRight: tabIndex + 1, ArrowLeft: tabIndex - 1, Home: 0, End: TABS.length - 1 };
    if (!(e.key in keys)) return;
    e.preventDefault();
    goTab(keys[e.key], true);
  };

  const panelEvents = { onPointerDown: stopEvent, onPointerMove: stopEvent, onPointerUp: stopEvent, onWheel: stopEvent };

  if (open && compact) {
    return (
      <section ref={panelRef} className={`sp sp--compact ${dimClass}`} aria-label="Reactor spectrum (compact)" {...panelEvents}>
        <button type="button" className="sp-icon" aria-label="Previous section" onClick={() => goTab(tabIndex - 1)}>
          ‹
        </button>
        <span className="sp-pill__tab" aria-live="polite">
          {tab}
        </span>
        <button type="button" className="sp-icon" aria-label="Next section" onClick={() => goTab(tabIndex + 1)}>
          ›
        </button>
        <div className="sp-pill__controls">
          <CompactEssentials tab={tab} s={settings} set={onChange} />
        </div>
        <button type="button" className="sp-icon sp-icon--accent" aria-pressed={true} aria-label="Exit compact mode (M)" title="Expand (M)" onClick={() => setUi({ compact: false })}>
          ⤢
        </button>
      </section>
    );
  }

  return (
    <section ref={panelRef} className={`sp ${open ? 'is-open' : 'is-collapsed'} ${dimClass}`} aria-label="Reactor spectrum" {...panelEvents}>
      <header className="sp-head">
        <h2 className="sp-title">REACTOR SPECTRUM</h2>
        <button type="button" className="sp-chip" aria-pressed={compact} onClick={() => setUi({ compact: !compact, open: true })} title="Compact mode (M)">
          COMPACT
        </button>
        <button
          type="button"
          className="sp-icon"
          aria-expanded={open}
          aria-controls="sp-content"
          aria-label={open ? 'Collapse panel' : 'Expand panel'}
          title="Hide/show panel (H)"
          onClick={() => setUi({ open: !open })}
        >
          {open ? '−' : '+'}
        </button>
      </header>

      {open ? (
        <div id="sp-content" className="sp-content">
          <div className="sp-tabs" role="tablist" aria-label="Panel sections" onKeyDown={onTabKeyDown}>
            {TABS.map((t) => (
              <button
                key={t}
                ref={(el) => {
                  tabRefs.current[t] = el;
                }}
                id={`sp-tab-${t}`}
                type="button"
                role="tab"
                aria-selected={tab === t}
                aria-controls={`sp-panel-${t}`}
                tabIndex={tab === t ? 0 : -1}
                className={`sp-tab ${tab === t ? 'is-on' : ''}`}
                onClick={() => setUi({ tab: t })}
              >
                {t}
              </button>
            ))}
          </div>

          <div className="sp-presets" role="group" aria-label="Presets">
            {Object.keys(PRESETS).map((name) => (
              <button key={name} type="button" className={`sp-preset ${active === name ? 'is-on' : ''}`} aria-pressed={active === name} onClick={() => onPreset(name)}>
                {name}
              </button>
            ))}
          </div>

          <div id={`sp-panel-${tab}`} className="sp-body" role="tabpanel" aria-labelledby={`sp-tab-${tab}`} tabIndex={-1}>
            <TabContent tab={tab} s={settings} set={onChange} />
          </div>

          <footer className="sp-foot">
            <span className="sp-keys" title="H hide panel · M compact · C next colour · R rings · P outer layer">
              H hide · M mini · R rings · P layer
            </span>
            <button type="button" className="sp-reset" onClick={onReset}>
              RESET
            </button>
          </footer>
        </div>
      ) : null}
    </section>
  );
}
