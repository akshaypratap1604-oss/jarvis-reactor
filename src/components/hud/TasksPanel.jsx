import React, { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { mockTasks } from '../../data/mock.js';
import { addTask, deleteTask, toggleTask } from '../../services/tasks.js';
import Panel from './Panel';

export default function TasksPanel({ order }) {
  const [tasks, setTasks] = useState(() => mockTasks.map((task) => ({ ...task })));
  const [draft, setDraft] = useState('');
  const openCount = useMemo(() => tasks.filter((task) => !task.done).length, [tasks]);

  const handleAdd = (event) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;

    const tempId = `temp-${Date.now()}`;
    const optimistic = { id: tempId, text, done: false };
    setTasks((current) => [optimistic, ...current]);
    setDraft('');

    addTask(text)
      .then((saved) => {
        setTasks((current) =>
          current.map((task) => (task.id === tempId ? { ...saved } : task))
        );
      })
      .catch(() => {
        setTasks((current) => current.filter((task) => task.id !== tempId));
      });
  };

  const handleToggle = (id) => {
    setTasks((current) =>
      current.map((task) => (task.id === id ? { ...task, done: !task.done } : task))
    );
    toggleTask(id).catch(() => {});
  };

  const handleDelete = (id) => {
    setTasks((current) => current.filter((task) => task.id !== id));
    deleteTask(id).catch(() => {});
  };

  return (
    <Panel
      title="Active Tasks"
      subtitle={`${openCount} open`}
      order={order}
      className="hud-tasks"
      actions={<span className="hud-badge">{openCount} OPEN</span>}
    >
      <form className="hud-inline-form" onSubmit={handleAdd}>
        <label className="hud-visually-hidden" htmlFor="hud-task-input">
          New task
        </label>
        <input
          id="hud-task-input"
          className="hud-input"
          type="text"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Add a task..."
          autoComplete="off"
        />
        <button type="submit" className="hud-icon-btn" aria-label="Add task" disabled={!draft.trim()}>
          <Plus size={16} aria-hidden="true" />
        </button>
      </form>

      <ul className="hud-list hud-scroll hud-list--tasks" aria-label="Task checklist">
        {tasks.map((task) => (
          <li key={task.id} className={`task-row ${task.done ? 'is-done' : ''}`.trim()}>
            <label className="task-check">
              <input
                type="checkbox"
                checked={task.done}
                onChange={() => handleToggle(task.id)}
              />
              <span className="task-text">{task.text}</span>
            </label>
            <button
              type="button"
              className="hud-icon-btn hud-icon-btn--ghost"
              onClick={() => handleDelete(task.id)}
              aria-label={`Delete task: ${task.text}`}
            >
              <Trash2 size={14} aria-hidden="true" />
            </button>
          </li>
        ))}
        {tasks.length === 0 ? <li className="hud-empty">No tasks queued.</li> : null}
      </ul>
    </Panel>
  );
}
