import React, { useEffect } from 'react';
import { useTaskStore, setExecutingTask, taskDone, taskFailed, clearTask } from '../store/task';
import { useChatStore } from '../store/chat';

const THINKING = 'Thinking…';

/**
 * One-line "what is Jarvis doing" readout, centred under the reactor.
 * Commands report themselves through store/task.ts; Gemini requests are picked up here by watching
 * the chat store (read-only, the chat logic itself is untouched).
 */
export default function TaskPill() {
  const { text, phase, visible } = useTaskStore();

  useEffect(
    () =>
      useChatStore.subscribe((s, prev) => {
        if (s.waiting && !prev.waiting) {
          setExecutingTask(THINKING);
        } else if (!s.waiting && prev.waiting) {
          // First token arrived, the request failed, or it was stopped.
          if (useTaskStore.getState().text !== THINKING) return;
          if (s.sendError) taskFailed(s.sendError);
          else if (s.streaming) taskDone();
          else clearTask();
        }
      }),
    [],
  );

  const mark = phase === 'done' ? '✓' : phase === 'failed' ? '✕' : '▸';
  return (
    <div className={`task-pill ${visible ? 'is-visible' : ''} is-${phase}`} role="status" aria-live="polite">
      {phase === 'running' ? (
        <span className="task-pill__dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      ) : null}
      <span className="task-pill__text">
        {mark} {text}
      </span>
    </div>
  );
}
