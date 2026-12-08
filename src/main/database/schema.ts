import Database from 'better-sqlite3'
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const migrations = [
  `
  CREATE TABLE indexed_directories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL,
    path_key TEXT NOT NULL UNIQUE,
    added_at INTEGER NOT NULL
  );

  CREATE TABLE indexed_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL,
    path_key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    extension TEXT NOT NULL,
    size INTEGER,
    created_at INTEGER,
    modified_at INTEGER,
    hash TEXT,
    first_indexed_at INTEGER NOT NULL,
    last_indexed_at INTEGER NOT NULL,
    hashed_at INTEGER,
    read_error INTEGER NOT NULL DEFAULT 0 CHECK (read_error IN (0, 1)),
    status TEXT NOT NULL CHECK (status IN ('available', 'missing', 'error'))
  );

  CREATE TABLE scan_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    directory_id INTEGER REFERENCES indexed_directories(id) ON DELETE SET NULL,
    directory_path TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('incremental', 'full')),
    status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'partial', 'failed', 'cancelled')),
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    processed INTEGER NOT NULL DEFAULT 0,
    bytes INTEGER NOT NULL DEFAULT 0,
    added INTEGER NOT NULL DEFAULT 0,
    changed INTEGER NOT NULL DEFAULT 0,
    missing INTEGER NOT NULL DEFAULT 0,
    errors INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE directory_files (
    directory_id INTEGER NOT NULL REFERENCES indexed_directories(id) ON DELETE CASCADE,
    file_id INTEGER NOT NULL REFERENCES indexed_files(id) ON DELETE CASCADE,
    relative_path TEXT NOT NULL,
    seen_scan_id INTEGER NOT NULL,
    present INTEGER NOT NULL DEFAULT 1 CHECK (present IN (0, 1)),
    PRIMARY KEY (directory_id, file_id)
  ) WITHOUT ROWID;

  CREATE TABLE scan_errors (
    id INTEGER PRIMARY KEY,
    scan_id INTEGER NOT NULL REFERENCES scan_sessions(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    code TEXT NOT NULL,
    message TEXT NOT NULL
  );

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) WITHOUT ROWID;
  INSERT INTO settings VALUES ('concurrency', '4'), ('theme', 'system');

  CREATE INDEX files_name ON indexed_files(name COLLATE NOCASE, id);
  CREATE INDEX files_extension ON indexed_files(extension);
  CREATE INDEX files_size ON indexed_files(size, id);
  CREATE INDEX files_modified ON indexed_files(modified_at, id);
  CREATE INDEX files_hash ON indexed_files(hash);
  CREATE INDEX files_size_hash ON indexed_files(size, hash);
  CREATE INDEX files_status ON indexed_files(status);
  CREATE INDEX membership_file ON directory_files(file_id, present);
  CREATE INDEX membership_scan ON directory_files(directory_id, present, seen_scan_id);
  CREATE INDEX scans_directory ON scan_sessions(directory_id, id DESC);
  CREATE INDEX scan_error_session ON scan_errors(scan_id, id);
  `,
  `
  ALTER TABLE scan_sessions ADD COLUMN phase TEXT;
  ALTER TABLE scan_sessions ADD COLUMN found INTEGER;
  ALTER TABLE scan_sessions ADD COLUMN found_bytes INTEGER;
  ALTER TABLE scan_sessions ADD COLUMN found_directories INTEGER;
  ALTER TABLE scan_sessions ADD COLUMN succeeded INTEGER;
  ALTER TABLE scan_sessions ADD COLUMN unchanged INTEGER;
  ALTER TABLE scan_sessions ADD COLUMN indexed_bytes INTEGER;
  ALTER TABLE scan_sessions ADD COLUMN read_bytes INTEGER;
  `,
  `
  ALTER TABLE indexed_files ADD COLUMN hash_stale INTEGER NOT NULL DEFAULT 0 CHECK (hash_stale IN (0, 1));
  CREATE INDEX scan_errors_path ON scan_errors(path, scan_id, code);
  UPDATE indexed_files AS f SET hash_stale = 1
  WHERE f.read_error = 1 AND f.hash IS NOT NULL AND EXISTS (
    SELECT 1 FROM scan_errors e JOIN scan_sessions s ON s.id = e.scan_id
    WHERE e.path = f.path AND COALESCE(s.finished_at, s.started_at) >= f.hashed_at
      AND (e.code IN ('FILE_CHANGED', 'ENTRY_CHANGED') OR e.message = 'O arquivo mudou de tipo ou passou a usar um link.')
  );
  CREATE INDEX files_duplicate_key ON indexed_files(size, lower(hash), status)
  WHERE hash_stale = 0 AND size >= 0 AND length(hash) = 64 AND hash NOT GLOB '*[^0-9a-fA-F]*';
  `,
  `
  CREATE TABLE scan_inventory (
    session_id INTEGER NOT NULL REFERENCES scan_sessions(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    size INTEGER NOT NULL,
    needsHash INTEGER NOT NULL,
    PRIMARY KEY (session_id, path)
  ) WITHOUT ROWID;
  CREATE TABLE paused_scan (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    checkpoint TEXT NOT NULL
  );
  `,
] as const

export async function openDatabase(path: string, migrate = true) {
  const db = new Database(path)
  try {
    const version = db.pragma('user_version', { simple: true }) as number
    if (version > migrations.length) throw new Error('O banco requer uma versão mais recente do FileIndex.')
    if (version < migrations.length && !migrate) throw new Error('O banco ainda não foi atualizado.')
    if (version < migrations.length && (version > 0 || db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' LIMIT 1").get())) {
      const backups = join(dirname(path), 'backups')
      await mkdir(backups, { recursive: true })
      const snapshot = await mkdtemp(join(backups, `v${version}-`))
      const partial = join(snapshot, 'fileindex.partial')
      try {
        await db.backup(partial)
        await rename(partial, join(snapshot, 'fileindex.sqlite3'))
      } catch (error) {
        await rm(partial, { force: true }).catch(() => {})
        throw error
      }
    }
    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = NORMAL')
    db.pragma('foreign_keys = ON')
    db.pragma('busy_timeout = 5000')
    const upgrade = db.transaction(() => {
      for (let index = version; index < migrations.length; index++) {
        db.exec(migrations[index])
        db.pragma(`user_version = ${index + 1}`)
      }
    })
    if (version < migrations.length) upgrade.immediate()
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
