/**
 * Local SQLite database (Node's built-in `node:sqlite`, no native build step).
 * The file lives in the user's AppData folder, so reinstalling or updating the
 * app never touches the data.
 */
import { DatabaseSync } from 'node:sqlite';

export type DB = DatabaseSync;

const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin','employee')),
    is_active INTEGER NOT NULL DEFAULT 1,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    last_used TEXT NOT NULL
  );
  CREATE TABLE shifts (
    id TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL REFERENCES users(id),
    start_time TEXT NOT NULL,
    start_day TEXT NOT NULL,
    end_time TEXT,
    male_count INTEGER NOT NULL DEFAULT 0,
    female_count INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('active','completed')),
    end_reason TEXT
  );
  CREATE INDEX shifts_status ON shifts(status);
  CREATE INDEX shifts_start_day ON shifts(start_day);
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL UNIQUE,
    shift_id TEXT REFERENCES shifts(id),
    device_id TEXT NOT NULL,
    gender TEXT NOT NULL CHECK (gender IN ('male','female')),
    occurred_at TEXT NOT NULL,
    day TEXT NOT NULL,
    hour INTEGER NOT NULL,
    source TEXT NOT NULL,
    attribution TEXT NOT NULL
  );
  CREATE INDEX events_day ON events(day);
  CREATE INDEX events_shift ON events(shift_id);
  CREATE TABLE devices (
    id TEXT PRIMARY KEY,
    device_name TEXT NOT NULL,
    device_type TEXT NOT NULL,
    restroom_type TEXT NOT NULL CHECK (restroom_type IN ('male','female')),
    channel INTEGER NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'active',
    last_seen TEXT,
    last_event_at TEXT,
    firmware_version TEXT
  );
  CREATE TABLE device_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT,
    event_id TEXT,
    event_type TEXT NOT NULL,
    result TEXT NOT NULL,
    source TEXT,
    detail TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE TABLE activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT,
    action TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE tg_users (
    id INTEGER PRIMARY KEY,
    first_name TEXT,
    username TEXT,
    last_seen TEXT NOT NULL
  );
  CREATE TABLE outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_try TEXT NOT NULL,
    sent_at TEXT,
    error TEXT
  );
  CREATE INDEX outbox_pending ON outbox(sent_at, next_try);
  `,
  // v2: card that let the visitor through (LAN controllers), for the per-card (per-employee) counts
  `
  ALTER TABLE events ADD COLUMN card_no TEXT;
  CREATE INDEX events_card ON events(day, card_no);
  UPDATE events SET card_no = (
    SELECT upper(json_extract(l.detail, '$.card')) FROM device_logs l
    WHERE l.event_id = events.event_id AND l.event_type = 'passage_confirmed' AND json_extract(l.detail, '$.card') != '' LIMIT 1
  );
  `,
];

export function openDatabase(file: string): DB {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  for (let v = version; v < MIGRATIONS.length; v++) {
    tx(db, () => {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
  return db;
}

/** Runs fn inside one transaction; rolls back on any error. */
export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
