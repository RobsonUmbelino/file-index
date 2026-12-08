import type Database from 'better-sqlite3'
import type { ScanCounters, ScanError, ScanMode, ScanStatus } from '../../shared/contracts'
import type { ScanCheckpoint } from '../indexing/checkpoint'

export interface FileMetadata {
  size: number
  modifiedAt: number
  createdAt: number | null
}

export interface Observation {
  key: string
  path: string
  name: string
  extension: string
  relativePath: string
  metadata?: FileMetadata
  hash: string | null
  hashedAt: number | null
  plannedSize: number
  error?: ScanError
}

interface PreviousFile {
  size: number | null
  modifiedAt: number | null
  hash: string | null
  hashedAt: number | null
  readError: number
}

export interface SessionMetrics extends ScanCounters {
  succeeded: number
  unchanged: number
  indexedBytes: number
}

interface SessionSummary {
  phase: 'inventory' | 'indexing'
  found: number
  foundBytes: number
  foundDirectories: number
  readBytes: number
}

export const emptyCounters = (): SessionMetrics => ({
  processed: 0, bytes: 0, added: 0, changed: 0, missing: 0, errors: 0,
  succeeded: 0, unchanged: 0, indexedBytes: 0,
})

export class ScanCancelled extends Error {}

export class Scans {
  private readonly lookup
  private readonly upsert
  private readonly link
  private readonly insertError
  private readonly updateCounters
  private readonly removePending

  constructor(private readonly db: Database.Database) {
    this.lookup = db.prepare(`
      SELECT size, modified_at AS modifiedAt, hash, hashed_at AS hashedAt, read_error AS readError
      FROM indexed_files WHERE path_key = ?
    `)
    this.upsert = db.prepare(`
      INSERT INTO indexed_files(path_key, path, name, extension, size, created_at, modified_at, hash,
        first_indexed_at, last_indexed_at, hashed_at, read_error, status, hash_stale)
      VALUES (@key, @path, @name, @extension, @size, @createdAt, @modifiedAt, @hash,
        @now, @now, @hashedAt, @readError, @status, @hashStale)
      ON CONFLICT(path_key) DO UPDATE SET
        path = excluded.path, name = excluded.name, extension = excluded.extension,
        size = COALESCE(excluded.size, indexed_files.size), created_at = COALESCE(excluded.created_at, indexed_files.created_at),
        modified_at = COALESCE(excluded.modified_at, indexed_files.modified_at),
        hash = CASE
          WHEN excluded.read_error = 1 AND (excluded.size IS NULL OR (
            excluded.size = indexed_files.size AND excluded.modified_at = indexed_files.modified_at
          )) THEN indexed_files.hash
          ELSE excluded.hash
        END,
        hashed_at = COALESCE(excluded.hashed_at, indexed_files.hashed_at),
        hash_stale = CASE WHEN excluded.read_error = 0 THEN 0
          ELSE MAX(excluded.hash_stale, indexed_files.hash_stale) END,
        read_error = excluded.read_error,
        status = excluded.status, last_indexed_at = excluded.last_indexed_at
      RETURNING id
    `)
    this.link = db.prepare(`
      INSERT INTO directory_files(directory_id, file_id, relative_path, seen_scan_id, present)
      VALUES (?, ?, ?, ?, 1)
      ON CONFLICT(directory_id, file_id) DO UPDATE SET
        relative_path = excluded.relative_path, seen_scan_id = excluded.seen_scan_id, present = 1
    `)
    this.insertError = db.prepare('INSERT INTO scan_errors(scan_id, path, code, message) VALUES (?, ?, ?, ?)')
    this.removePending = db.prepare('DELETE FROM scan_inventory WHERE session_id = ? AND path = ?')
    this.updateCounters = db.prepare(`
      UPDATE scan_sessions SET processed = @processed, bytes = @bytes, added = @added,
        changed = @changed, errors = @errors, missing = @missing, phase = @phase,
        found = @found, found_bytes = @foundBytes, found_directories = @foundDirectories,
        succeeded = @succeeded, unchanged = @unchanged, indexed_bytes = @indexedBytes,
        read_bytes = @readBytes WHERE id = @id
    `)
  }

  previous(key: string) {
    return this.lookup.get(key) as PreviousFile | undefined
  }

  begin(root: { id: number; path: string }, mode: ScanMode) {
    return Number(this.db.prepare(`
      INSERT INTO scan_sessions(directory_id, directory_path, mode, status, started_at, phase)
      VALUES (?, ?, ?, 'running', ?, 'inventory')
    `).run(root.id, root.path, mode, Date.now()).lastInsertRowid)
  }

  classify(observation: Observation) {
    if (observation.error || !observation.metadata) return null
    const previous = this.previous(observation.key)
    if (!previous) return 'added'
    if (previous.size !== observation.metadata.size || previous.modifiedAt !== observation.metadata.modifiedAt ||
        (previous.hash && observation.hash && previous.hash !== observation.hash)) return 'changed'
    return 'unchanged'
  }

  writeBatch(id: number, rootId: number, observations: Observation[], errors: ScanError[],
    counters: SessionMetrics, summary: SessionSummary) {
    const { phase, found, foundBytes, foundDirectories, readBytes } = summary
    return this.db.transaction(() => {
      const next = { ...counters }
      const now = Date.now()
      for (const observation of observations) {
        const result = this.classify(observation)
        const { metadata, error } = observation
        const { id: fileId } = this.upsert.get({
          ...observation, now, size: metadata?.size ?? null, createdAt: metadata?.createdAt ?? null,
          modifiedAt: metadata?.modifiedAt ?? null, readError: error ? 1 : 0, status: error ? 'error' : 'available',
          hashStale: error?.code === 'FILE_CHANGED' || error?.code === 'ENTRY_CHANGED' ? 1 : 0,
        }) as { id: number }
        this.link.run(rootId, fileId, observation.relativePath, id)
        this.removePending.run(id, observation.path)
        if (result) {
          next[result]++
          next.succeeded++
          next.indexedBytes += metadata!.size
        }
        next.processed++
        next.bytes += observation.plannedSize
        if (error) {
          this.insertError.run(id, error.path, error.code, error.message)
          next.errors++
        }
      }
      for (const error of errors) this.insertError.run(id, error.path, error.code, error.message)
      next.errors += errors.length
      this.updateCounters.run({ ...next, phase, found, foundBytes, foundDirectories, readBytes, id })
      return next
    }).immediate()
  }

  unseen(rootId: number, sessionId: number, afterId: number) {
    return this.db.prepare(`
      SELECT f.id, f.path FROM directory_files df JOIN indexed_files f ON f.id = df.file_id
      WHERE df.directory_id = ? AND df.file_id > ? AND df.present = 1 AND df.seen_scan_id != ?
      ORDER BY df.file_id LIMIT 128
    `).all(rootId, afterId, sessionId) as { id: number; path: string }[]
  }

  confirmMissing(ids: number[]) {
    const insert = this.db.prepare('INSERT INTO confirmed_missing VALUES (?)')
    this.db.transaction(() => { for (const id of ids) insert.run(id) })()
  }

  finish(id: number, rootId: number, status: ScanStatus, counters: SessionMetrics, complete: () => boolean) {
    return this.db.transaction(() => {
      const next = { ...counters }
      if (!complete() && status !== 'cancelled') throw new ScanCancelled()
      if (status === 'completed') {
        const result = this.db.prepare(`
          UPDATE indexed_files SET status = 'missing'
          WHERE id IN (SELECT file_id FROM confirmed_missing) AND NOT EXISTS (
            SELECT 1 FROM directory_files WHERE file_id = indexed_files.id AND directory_id != ? AND present = 1
          )
        `).run(rootId)
        next.missing = result.changes
        this.db.prepare(`
          UPDATE directory_files SET present = 0 WHERE directory_id = ?
            AND file_id IN (SELECT file_id FROM confirmed_missing)
        `).run(rootId)
        if (!complete()) throw new ScanCancelled()
      }
      this.db.prepare('UPDATE scan_sessions SET status = ?, finished_at = ?, missing = ? WHERE id = ?')
        .run(status, Date.now(), next.missing, id)
      this.db.prepare('DELETE FROM scan_inventory WHERE session_id = ?').run(id)
      return next
    }).immediate()
  }

  paused() {
    const row = this.db.prepare('SELECT checkpoint FROM paused_scan WHERE id = 1').pluck().get() as string | undefined
    return row ? JSON.parse(row) as ScanCheckpoint : undefined
  }

  savePause(checkpoint: ScanCheckpoint) {
    this.db.pragma('synchronous = FULL')
    this.db.prepare('INSERT OR REPLACE INTO paused_scan(id, checkpoint) VALUES (1, ?)').run(JSON.stringify(checkpoint))
  }

  clearPause() {
    this.db.prepare('DELETE FROM paused_scan WHERE id = 1').run()
  }

  cancelPaused() {
    const checkpoint = this.paused()
    if (!checkpoint) return
    this.db.transaction(() => {
      for (const state of checkpoint.states) {
        if (!state.finished) this.finish(state.id, state.root.id, 'cancelled', state.counters, () => false)
      }
      this.clearPause()
    }).immediate()
  }

  resetSurvey(id: number) {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM scan_inventory WHERE session_id = ?').run(id)
      this.db.prepare('DELETE FROM scan_errors WHERE scan_id = ?').run(id)
      this.updateCounters.run({ ...emptyCounters(), id, phase: 'inventory', found: 0, foundBytes: 0, foundDirectories: 0, readBytes: 0 })
    }).immediate()
  }

  interrupt() {
    const running = this.db.prepare("SELECT id, directory_path AS path FROM scan_sessions WHERE status = 'running'")
    this.db.transaction(() => {
      const paused = new Set(this.paused()?.states.filter(state => !state.finished).map(state => state.id))
      const clearInventory = this.db.prepare('DELETE FROM scan_inventory WHERE session_id = ?')
      for (const { id, path } of running.all() as { id: number; path: string }[]) {
        if (paused.has(id)) continue
        clearInventory.run(id)
        this.insertError.run(id, path, 'INTERRUPTED', 'A indexação foi interrompida antes de concluir.')
        this.db.prepare("UPDATE scan_sessions SET status = 'failed', finished_at = ?, errors = errors + 1 WHERE id = ?")
          .run(Date.now(), id)
      }
    }).immediate()
  }
}
