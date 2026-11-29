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

  -- A session being deleted as a whole: the only time its events may be deleted. Rows live only
  -- inside the deleting transaction.
  CREATE TABLE IF NOT EXISTS deleting_sessions (session TEXT PRIMARY KEY);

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

  -- The candidate's own notes. Outside the hash chain on purpose: they can be edited and deleted.
  CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    session TEXT NOT NULL REFERENCES sessions (id),
    seq INTEGER,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS notes_by_session ON notes (session, created_at);

  -- A session recorded in a live interview room: which room and service, the service's published
  -- witness keys as fetched when joining, and the certificate once it arrives.
  CREATE TABLE IF NOT EXISTS room_sessions (
    session TEXT PRIMARY KEY REFERENCES sessions (id),
    interview_id TEXT NOT NULL,
    service_origin TEXT NOT NULL,
    service_name TEXT NOT NULL,
    key_set TEXT,
    certificate TEXT,
    created_at TEXT NOT NULL
  );

  -- The witness's signed receipts, one per seq, stored exactly as received.
  CREATE TABLE IF NOT EXISTS room_receipts (
    session TEXT NOT NULL REFERENCES sessions (id),
    seq INTEGER NOT NULL,
    receipt TEXT NOT NULL,
    PRIMARY KEY (session, seq)
  ) WITHOUT ROWID;
`;

/** Columns added after the first release, for databases created before them. */
const ADDED_COLUMNS: ReadonlyArray<{ table: string; column: string; type: string }> = [
  { table: "sessions", column: "branch", type: "TEXT" },
];

export function openDatabase(file: string): DatabaseSync {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA foreign_keys = ON;");
  // Deleted rows are overwritten with zeros, not left in free pages; deletion must be real.
  db.exec("PRAGMA secure_delete = ON;");
  db.exec(SCHEMA);
  // Recreated on every open, so databases from before whole-session deletion get the new rule.
  db.exec(`
    DROP TRIGGER IF EXISTS events_reject_delete;
    CREATE TRIGGER events_reject_delete BEFORE DELETE ON events
    WHEN NOT EXISTS (SELECT 1 FROM deleting_sessions d WHERE d.session = OLD.session)
    BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
  `);
  // Sessions that ended before Fledge dropped file copies at the end lose them now.
  db.exec(`UPDATE snapshots SET content = NULL WHERE content IS NOT NULL
    AND session IN (SELECT id FROM sessions WHERE ended_at IS NOT NULL)`);
  for (const { table, column, type } of ADDED_COLUMNS) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!columns.some((entry) => entry.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  }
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
