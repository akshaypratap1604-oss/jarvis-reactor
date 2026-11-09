import { useEffect, useId, useState, type FormEvent } from 'react';
import { MAX_NAME, MAX_PHRASE, SETTINGS_DEFAULTS, autoClose, autoWake, useSettingsStore, type Personalization } from '../store/settings';

/**
 * Personalization: assistant name, wake / close phrases and the user's name.
 * Edits stay in the form until Save; Save writes localStorage and applies at once (wake trigger,
 * call loop, HUD text and the AI prompt all read store/settings.ts). Reset restores the defaults.
 */
export default function PersonalizationSection() {
  const saved = useSettingsStore();
  const pick = (s: Personalization): Personalization => ({ assistantName: s.assistantName, wakeCommand: s.wakeCommand, closeCommand: s.closeCommand, userName: s.userName, replyMode: s.replyMode });
  const [form, setForm] = useState<Personalization>(() => pick(saved));
  const [status, setStatus] = useState('');
  const id = useId();

  // Saved elsewhere (another tab, Reset): show the stored values.
  useEffect(() => {
    setForm(pick(saved));
  }, [saved.assistantName, saved.wakeCommand, saved.closeCommand, saved.userName, saved.replyMode]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!status) return undefined;
    const t = window.setTimeout(() => setStatus(''), 2500);
    return () => window.clearTimeout(t);
  }, [status]);

  // A phrase still equal to the automatic one ("hey <name>", "close <name>") follows a rename.
  const setName = (assistantName: string) =>
    setForm((f) => ({
      ...f,
      assistantName,
      wakeCommand: !f.wakeCommand.trim() || f.wakeCommand === autoWake(f.assistantName) ? autoWake(assistantName.trim()) : f.wakeCommand,
      closeCommand: !f.closeCommand.trim() || f.closeCommand === autoClose(f.assistantName) ? autoClose(assistantName.trim()) : f.closeCommand,
    }));

  const name = form.assistantName.trim() || SETTINGS_DEFAULTS.assistantName;
  const dirty = JSON.stringify(form) !== JSON.stringify(pick(saved));
  const sameWords = form.wakeCommand.trim() && form.wakeCommand.trim().toLowerCase() === form.closeCommand.trim().toLowerCase();

  const onSave = (e: FormEvent) => {
    e.preventDefault();
    if (sameWords) return;
    setForm(pick(saved.save(form)));
    setStatus('Saved. Active now.');
  };
  const onReset = () => {
    setForm(pick(saved.reset()));
    setStatus('Defaults restored.');
  };

  return (
    <form className="dp-fieldset dp-persona" onSubmit={onSave} aria-labelledby={`${id}-legend`}>
      <span id={`${id}-legend`} className="dp-persona__legend">
        Personalization
      </span>

      <label className="dp-persona__field">
        <span>Assistant name</span>
        <input className="dp-input" value={form.assistantName} maxLength={MAX_NAME} placeholder={SETTINGS_DEFAULTS.assistantName} onChange={(e) => setName(e.target.value)} autoComplete="off" spellCheck={false} />
      </label>

      <label className="dp-persona__field">
        <span>Wake command</span>
        <input className="dp-input" value={form.wakeCommand} maxLength={MAX_PHRASE} placeholder={autoWake(name)} onChange={(e) => setForm((f) => ({ ...f, wakeCommand: e.target.value }))} autoComplete="off" spellCheck={false} />
      </label>

      <label className="dp-persona__field">
        <span>Close command</span>
        <input className="dp-input" value={form.closeCommand} maxLength={MAX_PHRASE} placeholder={autoClose(name)} onChange={(e) => setForm((f) => ({ ...f, closeCommand: e.target.value }))} autoComplete="off" spellCheck={false} />
      </label>

      <label className="dp-persona__field">
        <span>Your name</span>
        <input className="dp-input" value={form.userName} maxLength={MAX_NAME} placeholder={SETTINGS_DEFAULTS.userName} onChange={(e) => setForm((f) => ({ ...f, userName: e.target.value }))} autoComplete="off" spellCheck={false} />
      </label>

      <label className="dp-persona__field">
        <span>Voice replies</span>
        <select
          className="dp-input"
          value={form.replyMode}
          onChange={(e) => {
            const v = e.target.value;
            setForm((f) => ({ ...f, replyMode: v === 'addressed' || v === 'always' ? v : 'smart' }));
          }}
        >
          <option value="smart">Smart: name, commands, or while talking (ignores room talk / TV)</option>
          <option value="always">Always reply</option>
          <option value="addressed">Reply only when addressed</option>
        </select>
      </label>

      {sameWords ? (
        <p className="dp-hint dp-persona__warn" role="alert">
          Wake and close commands must be different.
        </p>
      ) : (
        <p className="dp-hint">
          Say “{form.wakeCommand.trim() || autoWake(name)}” or clap twice to wake {name}; “{form.closeCommand.trim() || autoClose(name)}” sends {name} back to standby.
        </p>
      )}

      <div className="dp-persona__actions">
        <button type="submit" className="dp-btn dp-btn--primary dp-btn--sm" disabled={!dirty || Boolean(sameWords)}>
          Save
        </button>
        <button type="button" className="dp-btn dp-btn--ghost dp-btn--sm" onClick={onReset}>
          Reset to default
        </button>
        <span className="dp-persona__status" role="status" aria-live="polite">
          {status}
        </span>
      </div>
    </form>
  );
}
