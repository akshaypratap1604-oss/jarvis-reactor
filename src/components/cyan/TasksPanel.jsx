import React, { useEffect, useRef, useState } from 'react';
import { Check, Clock, Plus, Trash2, X } from 'lucide-react';
import usePersistentTasks from '../../hooks/usePersistentTasks';
import CyanPanel from './CyanPanel';

const STATUS_LABEL = {
  completed: 'Completed',
  'in-progress': 'In Progress',
  pending: 'Pending',
};

export default function TasksPanel() {
  const { tasks, openCount, addTask, toggleTask, deleteTask } = usePersistentTasks();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef(null);

  useEffect(() => {
    if (adding) inputRef.current?.focus();
  }, [adding]);

  const handleSubmit = (event) => {
    event.preventDefault();
    if (!draft.trim()) return;
    addTask(draft);
    setDraft('');
    setAdding(false);
  };

  return (
    <CyanPanel
      title="Tasks"
      subtitle={`${openCount} active`}
      badge={`${tasks.length} TOTAL`}
      className="cyan-tasks-panel"
    >
      <ul className="cyan-task-list cyan-scroll" aria-label="Task checklist">
        {tasks.map((task) => (
          <li key={task.id} className={`cyan-task ${task.done ? 'is-done' : ''}`.trim()}>
            <label className="cyan-check">
              <input type="checkbox" checked={task.done} onChange={() => toggleTask(task.id)} />
              <span className="cyan-check-box" aria-hidden="true">
                <Check size={11} />
              </span>
              <span className="cyan-visually-hidden">Toggle task: {task.text}</span>
            </label>

            <div className="cyan-task-main">
              <span className="cyan-task-text">{task.text}</span>
              <div className="cyan-task-meta">
                <span className={`cyan-chip is-${task.status}`}>{STATUS_LABEL[task.status] || 'Pending'}</span>
                <span className="cyan-task-time">
                  <Clock size={11} aria-hidden="true" />
                  {task.time}
                </span>
              </div>
            </div>

            <button
              type="button"
              className="cyan-task-delete"
              onClick={() => deleteTask(task.id)}
              aria-label={`Delete task: ${task.text}`}
            >
              <Trash2 size={13} aria-hidden="true" />
            </button>
          </li>
        ))}
        {tasks.length === 0 ? <li className="cyan-empty">No tasks queued.</li> : null}
      </ul>

      {adding ? (
        <form className="cyan-add-form" onSubmit={handleSubmit}>
          <input
            ref={inputRef}
            type="text"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="New task..."
            aria-label="New task"
            autoComplete="off"
          />
          <button type="submit" className="cyan-mini-btn" disabled={!draft.trim()}>
            <Plus size={14} aria-hidden="true" />
            Add
          </button>
          <button
            type="button"
            className="cyan-icon-btn cyan-icon-btn--ghost"
            onClick={() => {
              setDraft('');
              setAdding(false);
            }}
            aria-label="Cancel new task"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </form>
      ) : (
        <button type="button" className="cyan-add-btn" onClick={() => setAdding(true)}>
          <Plus size={14} aria-hidden="true" />
          Add Task
        </button>
      )}
    </CyanPanel>
  );
}
