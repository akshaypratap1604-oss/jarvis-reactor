import React from 'react';
import { createPortal } from 'react-dom';
import { MessageSquare } from 'lucide-react';
import { CAPTIONS_KEY, useCaptions, useCaptionsHotkey } from '../hooks/useCaptions';

/** Header button: CAPTIONS ON / OFF (key K). Same look as the other header chips; icon only on narrow screens. */
export default function CaptionsToggle({ slot }) {
  const [on, setOn] = useCaptions();
  useCaptionsHotkey();
  if (!slot) return null;
  const key = CAPTIONS_KEY.toUpperCase();
  return createPortal(
    <button
      type="button"
      className={`view-toggle view-toggle--chip captions-btn ${on ? 'is-on' : ''}`}
      onClick={() => setOn(!on)}
      aria-pressed={on}
      aria-keyshortcuts={key}
      aria-label={`Captions ${on ? 'on' : 'off'}`}
      title={`Show / hide the text under the reactor (what you say, task status) [${key}]`}
    >
      <MessageSquare size={13} aria-hidden="true" />
      <span className="chip-full">{on ? 'CAPTIONS ON' : 'CAPTIONS OFF'}</span>
    </button>,
    slot,
  );
}
