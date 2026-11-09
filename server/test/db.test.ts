import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import { openDb } from '../src/db.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-db-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('database migration', () => {
  it('upgrades a first-release database without losing rows', () => {
    const file = path.join(dir, 'old.db');
    const old = new Database(file);
    old.exec(`
      CREATE TABLE tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z');
      CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z');
      INSERT INTO tasks (title, done) VALUES ('old open', 0), ('old done', 1);
      INSERT INTO notes (text) VALUES ('old note');
    `);
    old.close();

    const db = openDb(file);
    const tasks = db.tasks.list();
    expect(tasks.find((t) => t.title === 'old done')).toMatchObject({ status: 'completed', done: true, estimate: null });
    expect(tasks.find((t) => t.title === 'old open')).toMatchObject({ status: 'pending', done: false });
    expect(db.notes.list()[0]).toMatchObject({ title: '', text: 'old note', updatedAt: '2026-01-01T00:00:00.000Z' });
    db.close();
    // Opening again must be a no-op.
    openDb(file).close();
  });
});
