import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    workspace_root TEXT NOT NULL,
    provider TEXT,
    model TEXT,
    created_at TEXT NOT NULL,
    ended_at TEXT,
    has_gap INTEGER NOT NULL DEFAULT 0,
    start_head TEXT,
    head_sha TEXT,
    task_json TEXT,
    hook_token TEXT NOT NULL UNIQUE
  );

  CREATE TABLE IF NOT EXISTS events (
    session TEXT NOT NULL REFERENCES sessions (id),
    seq INTEGER NOT NULL,
    v INTEGER NOT NULL,
    ts TEXT NOT NULL,
    source TEXT NOT NULL,
    type TEXT NOT NULL,
    provider TEXT,
    data TEXT NOT NULL CHECK (json_valid(data)),
    prev TEXT,
    hash TEXT NOT NULL,
    PRIMARY KEY (session, seq)
  ) WITHOUT ROWID;

  CREATE TRIGGER IF NOT EXISTS events_reject_update BEFORE UPDATE ON events
  BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;

  CREATE TRIGGER IF NOT EXISTS events_reject_delete BEFORE DELETE ON events
  BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;

  -- Idempotency keys: a hook replay or a commit already logged writes nothing twice.
  CREATE TABLE IF NOT EXISTS recorded_items (
    key TEXT PRIMARY KEY,
    session TEXT NOT NULL REFERENCES sessions (id),
    recorded_at TEXT NOT NULL
  );

  -- Workspace contents the recorder last accounted for ('last') and at session start ('start').
  CREATE TABLE IF NOT EXISTS snapshots (
    session TEXT NOT NULL REFERENCES sessions (id),
    kind TEXT NOT NULL CHECK (kind IN ('start', 'last')),
    path TEXT NOT NULL,
    hash TEXT NOT NULL,
    size INTEGER NOT NULL,
    content BLOB,
    PRIMARY KEY (session, kind, path)
  ) WITHOUT ROWID;
`;

export function openDatabase(file: string): DatabaseSync {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  return db;
}

/** Runs `work` in one write transaction. node:sqlite is synchronous, so nothing interleaves. */
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
