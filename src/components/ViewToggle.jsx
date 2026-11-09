import React from 'react';
import { Bot, LayoutDashboard } from 'lucide-react';
import { useJarvisStore, THEMES } from '../store/jarvis';

/** Same switch as below, to the AGENTS view (sits next to it in the top bar). */
export function AgentsToggle({ onClick }) {
  const theme = useJarvisStore((s) => s.theme);
  const { accent, line } = THEMES[theme];
  return (
    <button type="button" className="view-toggle" onClick={onClick} aria-label="Open the agents view" title="Agents" style={{ '--toggle-accent': accent, '--toggle-line': line }}>
      <Bot className="chip-icon" size={13} aria-hidden="true" />
      <span className="chip-full">AGENTS</span>
      <span className="chip-short">AGT</span>
    </button>
  );
}

/** Fixed top-center switch from the reactor to the dashboard. Styled in styles/shell.css. */
export default function ViewToggle({ onToggle }) {
  const theme = useJarvisStore((s) => s.theme);
  const { accent, line } = THEMES[theme];
  return (
    <button
      type="button"
      className="view-toggle"
      onClick={onToggle}
      aria-label="Switch to dashboard view (shortcut D)"
      aria-keyshortcuts="D"
      title="Dashboard [D]"
      style={{ '--toggle-accent': accent, '--toggle-line': line }}
    >
      <LayoutDashboard className="chip-icon" size={13} aria-hidden="true" />
      <span className="chip-full">
        DASHBOARD <span className="view-toggle__key" aria-hidden="true">[D]</span>
      </span>
      <span className="chip-short">DASH</span>
    </button>
  );
}
