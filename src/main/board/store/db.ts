import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const DB_FILE = 'board.db'

/**
 * Each entry runs once, in order, and is never edited after it ships: add a
 * new entry to change the schema. `migrations` remembers which ones ran.
 */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE events (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    kind TEXT NOT NULL,
    ts INTEGER NOT NULL,
    payload TEXT NOT NULL,
    keys TEXT NOT NULL
  );
  CREATE INDEX events_ts ON events (ts);
  CREATE TABLE event_keys (
    event_id TEXT NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    PRIMARY KEY (event_id, key)
  );
  CREATE INDEX event_keys_key ON event_keys (key);

  CREATE TABLE spans (
    id TEXT PRIMARY KEY,
    start_at INTEGER NOT NULL,
    end_at INTEGER,
    kind TEXT NOT NULL,
    context TEXT,
    label TEXT NOT NULL,
    card_id TEXT
  );
  CREATE INDEX spans_start ON spans (start_at);
  CREATE INDEX spans_open ON spans (end_at) WHERE end_at IS NULL;

  CREATE TABLE cards (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    col TEXT NOT NULL,
    lane TEXT,
    colour INTEGER NOT NULL,
    is_ask INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    done_at INTEGER,
    dismissed_at INTEGER,
    lock_place INTEGER NOT NULL DEFAULT 0,
    lock_title INTEGER NOT NULL DEFAULT 0,
    lock_links INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE card_links (
    card_id TEXT NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    PRIMARY KEY (card_id, key)
  );
  CREATE INDEX card_links_key ON card_links (key);

  CREATE TABLE trail (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    card_id TEXT NOT NULL,
    ts INTEGER NOT NULL,
    actor TEXT NOT NULL,
    text TEXT NOT NULL,
    event_ids TEXT NOT NULL
  );
  CREATE INDEX trail_card ON trail (card_id);

  CREATE TABLE kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  `
  CREATE INDEX events_source_kind_ts ON events (source, kind, ts);
  UPDATE cards SET lock_place = 0 WHERE lane = 'focused';
  `,
  `
  ALTER TABLE cards ADD COLUMN label TEXT;
  ALTER TABLE cards ADD COLUMN lock_label INTEGER NOT NULL DEFAULT 0;
  `,
  `
  CREATE TABLE claude_runs (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    model TEXT NOT NULL,
    duration_ms INTEGER,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL,
    cache_write_tokens INTEGER NOT NULL,
    cost_usd REAL,
    status TEXT NOT NULL
  );
  CREATE INDEX claude_runs_at ON claude_runs (at);
  `,
  `
  ALTER TABLE cards ADD COLUMN ongoing INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE cards ADD COLUMN sort_at INTEGER;
  `,
  `
  CREATE TABLE decisions (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    actor TEXT NOT NULL,
    op TEXT NOT NULL,
    card_id TEXT NOT NULL,
    links TEXT NOT NULL,
    reason TEXT,
    change TEXT NOT NULL
  );
  CREATE INDEX decisions_ts ON decisions (ts);
  `,
  `
  CREATE TABLE day_snapshots (
    day TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    data BLOB NOT NULL
  );
  `,
  `
  CREATE INDEX spans_card ON spans (card_id);
  `,
  `
  CREATE TABLE topics (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    colour INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    closed_at INTEGER,
    lock_name INTEGER NOT NULL DEFAULT 0,
    lock_closed INTEGER NOT NULL DEFAULT 0
  );
  ALTER TABLE cards ADD COLUMN topic_id TEXT;
  ALTER TABLE cards ADD COLUMN lock_topic INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX cards_topic ON cards (topic_id);
  `,
  `
  ALTER TABLE cards ADD COLUMN placed_at INTEGER;
  UPDATE cards SET placed_at = updated_at WHERE lock_place = 1;
  `,
  `
  ALTER TABLE decisions ADD COLUMN asked INTEGER NOT NULL DEFAULT 0;
  `,
  // Links stay open to change by anyone: a lock froze every link and blocked merges.
  `
  ALTER TABLE cards DROP COLUMN lock_links;
  `,
  // Time I took off a card stays off: no rule or Claude puts it back on one.
  `
  ALTER TABLE spans ADD COLUMN kept_off INTEGER NOT NULL DEFAULT 0;
  `
]

/** Opens (or makes) `<dataDir>/board.db` and brings its schema up to date. */
export function openDatabase(dataDir: string, now: () => number): DatabaseSync {
  mkdirSync(dataDir, { recursive: true })
  const db = new DatabaseSync(join(dataDir, DB_FILE))
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000;')
    migrate(db, now)
  } catch (error) {
    db.close()
    throw error
  }
  return db
}

/** A database that lives only in memory, for a replay that must never touch the real one. */
export function openMemoryDatabase(now: () => number): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON;')
  migrate(db, now)
  return db
}

export function migrate(db: DatabaseSync, now: () => number): void {
  db.exec(
    'CREATE TABLE IF NOT EXISTS migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)'
  )
  const row = db.prepare('SELECT MAX(version) AS version FROM migrations').get() as
    { version: number | null } | undefined
  const done = row?.version ?? 0
  if (done > MIGRATIONS.length) {
    throw new Error(
      `The Board database is from a newer Daybreak (schema ${done}, this one knows ${MIGRATIONS.length})`
    )
  }
  for (let version = done + 1; version <= MIGRATIONS.length; version++) {
    inTransaction(db, () => {
      db.exec(MIGRATIONS[version - 1])
      db.prepare('INSERT INTO migrations (version, applied_at) VALUES (?, ?)').run(version, now())
    })
  }
}

/** Runs `work` in one transaction, or joins the one already open. */
export function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  if (db.isTransaction) return work()
  db.exec('BEGIN')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
