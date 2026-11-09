import { useCallback, useEffect, useMemo, useState } from 'react';
import { mockTasks } from '../data/mock.js';

const STORAGE_KEY = 'jarvis-cyan-tasks-v1';

const formatTime = () =>
  new Date().toLocaleTimeString('en-GB', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  });

function seedTasks() {
  return mockTasks.map((task, index) => ({
    id: task.id,
    text: task.text,
    done: task.done,
    status: task.done ? 'completed' : index % 3 === 1 ? 'in-progress' : 'pending',
    time: ['09:12', '09:04', '08:48', '08:30', '08:11', '07:55'][index] ?? formatTime(),
  }));
}

function loadTasks() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return seedTasks();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return seedTasks();
    return parsed
      .filter((task) => task && typeof task.text === 'string')
      .map((task) => ({
        id: task.id ?? `cyan-task-${Math.random().toString(36).slice(2)}`,
        text: task.text,
        done: Boolean(task.done),
        status: task.done ? 'completed' : task.status === 'in-progress' ? 'in-progress' : 'pending',
        time: task.time ?? formatTime(),
      }));
  } catch {
    return seedTasks();
  }
}

export default function usePersistentTasks() {
  const [tasks, setTasks] = useState(loadTasks);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
    } catch {
      // The dashboard still works when storage is unavailable.
    }
  }, [tasks]);

  const addTask = useCallback((text) => {
    const value = String(text ?? '').trim();
    if (!value) return;
    setTasks((current) => [
      {
        id: `cyan-task-${Date.now()}`,
        text: value,
        done: false,
        status: 'pending',
        time: formatTime(),
      },
      ...current,
    ]);
  }, []);

  const toggleTask = useCallback((id) => {
    setTasks((current) =>
      current.map((task) =>
        task.id === id
          ? {
              ...task,
              done: !task.done,
              status: task.done ? 'pending' : 'completed',
            }
          : task
      )
    );
  }, []);

  const deleteTask = useCallback((id) => {
    setTasks((current) => current.filter((task) => task.id !== id));
  }, []);

  const openCount = useMemo(() => tasks.filter((task) => !task.done).length, [tasks]);

  return { tasks, openCount, addTask, toggleTask, deleteTask };
}
