import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Check, ListChecks, Loader2, Plus, Trash2, X } from 'lucide-react';
import { api, ApiError, type Task, type TaskPriority } from '../../lib/api';
import { useJarvisStore } from '../../store/jarvis';
import Panel from '../Panel';

type Tab = 'all' | 'today' | 'upcoming' | 'completed';
const TABS: { id: Tab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'today', label: 'Today' },
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'completed', label: 'Completed' },
];
const PRIORITY_LABEL: Record<TaskPriority, string> = { high: 'High', medium: 'Medium', low: 'Low' };
const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Request failed');

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const isToday = (iso: string | null, now: Date) => Boolean(iso) && startOfDay(new Date(iso!)) === startOfDay(now);
const isUpcoming = (iso: string | null, now: Date) => Boolean(iso) && startOfDay(new Date(iso!)) > startOfDay(now);

/** "Today, 7:00 PM" / "Tomorrow, 9:30 AM" / "3 Nov" (11:59 pm = a day without a time). */
function dueLabel(iso: string, now = new Date()) {
  const d = new Date(iso);
  const days = Math.round((startOfDay(d) - startOfDay(now)) / 86_400_000);
  const day = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days === -1 ? 'Yesterday' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const allDay = d.getHours() === 23 && d.getMinutes() === 59;
  return allDay ? day : `${day}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** TASKS: stored on the server (/api/tasks). Jarvis adds them too ("add task study at 7 pm"). */
function TasksPanel({ order }: { order: number }) {
  const connection = useJarvisStore((s) => s.connection);
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('all');
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      setTasks((await api.tasks.list()).items);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    if (connection === 'online') void load();
  }, [connection, load]);

  // CHAT quick action "Create Task".
  useEffect(() => {
    const onAdd = () => setAdding(true);
    window.addEventListener('jarvis:add-task', onAdd);
    return () => window.removeEventListener('jarvis:add-task', onAdd);
  }, []);

  // A task added by voice / chat arrives as a /ws event.
  useEffect(() => {
    const onChange = () => void load();
    window.addEventListener('jarvis:tasks-changed', onChange);
    return () => window.removeEventListener('jarvis:tasks-changed', onChange);
  }, [load]);

  const now = new Date();
  const counts = useMemo(() => {
    const list = tasks ?? [];
    const open = list.filter((t) => !t.done);
    return {
      all: list.length,
      today: open.filter((t) => isToday(t.due, now)).length,
      upcoming: open.filter((t) => isUpcoming(t.due, now)).length,
      completed: list.length - open.length,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- counts follow the task list; the day changes rarely
  }, [tasks]);

  const shown = (tasks ?? []).filter((t) =>
    tab === 'all' ? true : tab === 'completed' ? t.done : !t.done && (tab === 'today' ? isToday(t.due, now) : isUpcoming(t.due, now)),
  );

  const patch = async (task: Task, change: Partial<Pick<Task, 'done' | 'priority'>>) => {
    setTasks((list) => list?.map((t) => (t.id === task.id ? { ...t, ...change } : t)) ?? null);
    try {
      const saved = await api.tasks.update(task.id, change);
      setTasks((list) => list?.map((t) => (t.id === task.id ? saved : t)) ?? null);
    } catch (err) {
      setError(errorText(err));
      void load();
    }
  };

  const remove = async (task: Task) => {
    setTasks((list) => list?.filter((t) => t.id !== task.id) ?? null);
    try {
      await api.tasks.remove(task.id);
    } catch (err) {
      setError(errorText(err));
      void load();
    }
  };

  return (
    <Panel
      id="tasks"
      icon={ListChecks}
      title="Tasks"
      order={order}
      area="tasks"
      className="dp-tasks2"
      badge={
        <button type="button" className="dp-chip-btn" onClick={() => setAdding((v) => !v)} aria-expanded={adding}>
          {adding ? <X size={12} aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />} {adding ? 'Close' : 'Add task'}
        </button>
      }
    >
      <div className="dp-tabs" role="tablist" aria-label="Task filter">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className="dp-tabs__btn" onClick={() => setTab(t.id)}>
            {t.label} <span className="dp-num">{counts[t.id]}</span>
          </button>
        ))}
      </div>

      {adding ? (
        <AddTask
          onAdded={(task) => {
            setTasks((list) => [task, ...(list ?? [])]);
            setAdding(false);
          }}
        />
      ) : null}

      {error ? (
        <p className="dp-inline-error" role="alert">
          {error}
        </p>
      ) : null}

      {tasks === null ? (
        <p className="dp-empty2">{error ? '' : 'Loading tasks…'}</p>
      ) : shown.length ? (
        <ul className="dp-tasklist dp-cyan-scroll">
          {shown.map((t) => (
            <li key={t.id} className={`dp-task2 ${t.done ? 'is-done' : ''}`}>
              <button type="button" className="dp-taskcheck" role="checkbox" aria-checked={t.done} aria-label={`${t.done ? 'Reopen' : 'Complete'} ${t.title}`} onClick={() => void patch(t, { done: !t.done })}>
                {t.done ? <Check size={12} aria-hidden="true" /> : null}
              </button>
              <span className="dp-task2__main">
                <span className="dp-task2__title">{t.title}</span>
                {t.due ? <span className="dp-task2__due dp-num">{dueLabel(t.due)}</span> : null}
              </span>
              <span className={`dp-prio dp-prio--${t.done ? 'done' : t.priority}`}>{t.done ? 'Done' : PRIORITY_LABEL[t.priority]}</span>
              <button type="button" className="dp-icon-btn dp-icon-btn--sm dp-task2__del" aria-label={`Delete ${t.title}`} onClick={() => void remove(t)}>
                <Trash2 size={13} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="dp-empty2">{tasks.length ? 'Nothing here.' : 'No tasks yet — add one, or say “add task study at 7 pm”.'}</p>
      )}
    </Panel>
  );
}

export default memo(TasksPanel);

function AddTask({ onAdded }: { onAdded: (task: Task) => void }) {
  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => titleRef.current?.focus(), []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const text = title.trim();
    if (!text) return setError('Give the task a title.');
    // A time without a date means today; a date without a time means the end of that day.
    const day = date || (time ? localDate() : '');
    const due = day ? new Date(`${day}T${time || '23:59'}`).toISOString() : null;
    setBusy(true);
    setError(null);
    try {
      onAdded(await api.tasks.create({ title: text, due, priority }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="dp-addtask" onSubmit={(e) => void submit(e)}>
      <input ref={titleRef} className="dp-input" placeholder="Task title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} aria-label="Task title" />
      <input className="dp-input dp-num" type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Due date" />
      <input className="dp-input dp-num" type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Due time" />
      <select className="dp-input" value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)} aria-label="Priority">
        <option value="high">High</option>
        <option value="medium">Medium</option>
        <option value="low">Low</option>
      </select>
      <button type="submit" className="dp-btn dp-btn--primary" disabled={busy}>
        {busy ? <Loader2 size={14} className="dp-spin" aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />} Add
      </button>
      {error ? (
        <p className="dp-inline-error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
