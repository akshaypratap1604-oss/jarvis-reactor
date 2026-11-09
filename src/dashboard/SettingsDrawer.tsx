import { useRef } from 'react';
import { X } from 'lucide-react';
import { speechSupported, useChatStore } from '../store/chat';
import { THEMES, useJarvisStore, type Theme } from '../store/jarvis';
import { NEON_PATTERNS, useNeonStore, type NeonPattern } from '../store/neon';
import { useDialogFocus, useReducedMotion } from './hooks';
import PersonalizationSection from './PersonalizationSection';
import { useSettingsStore } from '../store/settings';

/** A label on the left and a 40 x 22 pill switch on the right (the whole row toggles). */
export function SwitchRow({ label, checked, disabled = false, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className={`dp-switch-row ${disabled ? 'is-disabled' : ''}`}>
      <span>{label}</span>
      <button type="button" role="switch" className="dp-switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} />
    </label>
  );
}

function NeonSection() {
  const { brightness, glow, pattern, speed, set, reset } = useNeonStore();
  const reduced = useReducedMotion();
  const motionOff = reduced || pattern === 'static';
  return (
    <fieldset className="dp-fieldset">
      <legend>Neon</legend>
      <label className="dp-range">
        Brightness
        <output className="dp-num">{Math.round(brightness * 100)}%</output>
        <input type="range" min={0} max={150} step={5} value={Math.round(brightness * 100)} onChange={(e) => set({ brightness: Number(e.target.value) / 100 })} />
      </label>
      <label className="dp-range">
        Glow
        <output className="dp-num">{glow}px</output>
        <input type="range" min={0} max={24} step={1} value={glow} onChange={(e) => set({ glow: Number(e.target.value) })} />
      </label>

      <span className="dp-range__label" id="dp-neon-pattern-label">
        Pattern
      </span>
      <div className="dp-patterns" role="radiogroup" aria-labelledby="dp-neon-pattern-label">
        {NEON_PATTERNS.map((p) => (
          <label key={p.id} className={`dp-pattern ${(reduced ? 'static' : pattern) === p.id ? 'is-on' : ''} ${reduced && p.id !== 'static' ? 'is-disabled' : ''}`}>
            <input type="radio" name="dp-neon-pattern" value={p.id} checked={(reduced ? 'static' : pattern) === p.id} disabled={reduced} onChange={() => set({ pattern: p.id as NeonPattern })} />
            <span className={`neon-prev neon-prev--${p.id}`} aria-hidden="true" />
            {p.label}
          </label>
        ))}
      </div>

      <label className={`dp-range ${motionOff ? 'is-disabled' : ''}`}>
        Speed
        <output className="dp-num">{speed.toFixed(speed % 1 ? 2 : 0).replace(/0$/, '')}×</output>
        <input type="range" min={0.5} max={2} step={0.25} value={speed} disabled={motionOff} onChange={(e) => set({ speed: Number(e.target.value) })} />
      </label>
      {reduced ? <p className="dp-hint">Motion reduced by your system setting.</p> : null}
      <p className="dp-hint">
        Saved in this browser.{' '}
        <button type="button" className="dp-neon-reset" onClick={reset}>
          Reset
        </button>
      </p>
    </fieldset>
  );
}

export default function SettingsDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const theme = useJarvisStore((s) => s.theme);
  const setTheme = useJarvisStore((s) => s.setTheme);
  const voiceOn = useChatStore((s) => s.voiceOn);
  const hasMessages = useChatStore((s) => s.messages.length > 0);
  const { setVoiceOn, clear } = useChatStore.getState();
  const assistantName = useSettingsStore((s) => s.assistantName);
  useDialogFocus(open, panelRef, onClose);

  if (!open) return null;

  return (
    <div className="dp-layer">
      <div className="dp-backdrop" onClick={onClose} aria-hidden="true" />
      <div ref={panelRef} id="dp-settings" className="dp-drawer" role="dialog" aria-modal="true" aria-labelledby="dp-settings-title">
        <header className="dp-drawer__head">
          <h2 id="dp-settings-title" className="dp-panel__title">
            Settings
          </h2>
          <button type="button" className="dp-icon-btn" aria-label="Close settings" onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <PersonalizationSection />

        <fieldset className="dp-fieldset">
          <legend>Theme</legend>
          <div className="dp-swatches">
            {(Object.keys(THEMES) as Theme[]).map((id) => (
              <label key={id} className={`dp-swatch ${theme === id ? 'is-on' : ''}`}>
                <input type="radio" name="dp-theme" value={id} checked={theme === id} onChange={() => setTheme(id)} />
                <span className="dp-swatch__chip" style={{ background: THEMES[id].accent }} aria-hidden="true" />
                {THEMES[id].label}
              </label>
            ))}
          </div>
          <p className="dp-hint">Orange matches the reactor. Saved in this browser.</p>
        </fieldset>

        <NeonSection />

        <fieldset className="dp-fieldset">
          <legend>Voice</legend>
          <SwitchRow label={`${assistantName} speaks replies`} checked={voiceOn} disabled={!speechSupported()} onChange={setVoiceOn} />
          {!speechSupported() ? <p className="dp-hint">Speech synthesis is not available in this browser.</p> : null}
        </fieldset>

        <fieldset className="dp-fieldset">
          <legend>Chat</legend>
          <button type="button" className="dp-btn dp-btn--ghost" onClick={() => void clear()} disabled={!hasMessages}>
            Clear chat history
          </button>
        </fieldset>

        <p className="dp-hint dp-drawer__foot">
          Press <kbd>D</kbd> to switch between the reactor and the dashboard.
        </p>
      </div>
    </div>
  );
}
