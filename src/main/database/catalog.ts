import type Database from 'better-sqlite3'
import type { Dashboard, Directory, FilePage, FileQuery, IndexedFile, Page, ScanError, ScanSession, Settings } from '../../shared/contracts'
import { pathKey } from '../filesystem/paths'

export const fileColumns = `
  f.id, df.directory_id AS directoryId, d.path AS directoryPath, f.name,
  f.extension, f.path AS absolutePath, df.relative_path AS relativePath,
  f.size, f.created_at AS createdAt, f.modified_at AS modifiedAt, f.hash,
  f.first_indexed_at AS firstIndexedAt, f.last_indexed_at AS lastIndexedAt,
  f.hashed_at AS hashedAt
`

const scanStatus = `CASE WHEN s.status = 'running' AND EXISTS (
  SELECT 1 FROM paused_scan p, json_each(p.checkpoint, '$.states') state
  WHERE state.value ->> 'id' = s.id AND state.value ->> 'finished' = 0
) THEN 'paused' ELSE s.status END`

const sessionColumns = `
  id, directory_id AS directoryId, directory_path AS directoryPath, mode, ${scanStatus} AS status,
  started_at AS startedAt, finished_at AS finishedAt, processed, bytes, added, changed, missing, errors,
  phase, found, found_bytes AS foundBytes, found_directories AS foundDirectories,
  succeeded, unchanged, indexed_bytes AS indexedBytes, read_bytes AS readBytes
`

export const primaryMembership = `(SELECT ref.directory_id FROM directory_files ref
  WHERE ref.file_id = f.id ORDER BY ref.present DESC, ref.directory_id LIMIT 1)`

export class Catalog {
  constructor(private readonly db: Database.Database, private readonly databasePath: string) {}

  dashboard() {
    return this.db.prepare(`
      SELECT (SELECT COUNT(*) FROM indexed_directories) AS directories,
        COUNT(*) AS files, COALESCE(SUM(size), 0) AS bytes,
        COUNT(CASE WHEN status = 'error' THEN 1 END) AS errors,
        (SELECT MAX(finished_at) FROM scan_sessions) AS lastScanAt
      FROM indexed_files WHERE status != 'missing'
    `).get() as Dashboard
  }

  directories() {
    return this.db.prepare(`
      SELECT d.id, d.path, d.added_at AS addedAt, COALESCE(t.fileCount, 0) AS fileCount,
        COALESCE(t.totalBytes, 0) AS totalBytes,
        COALESCE(s.finished_at, (SELECT MAX(finished_at) FROM scan_sessions WHERE directory_id = d.id)) AS lastScanAt,
        ${scanStatus} AS lastScanStatus
      FROM indexed_directories d
      LEFT JOIN (
        SELECT df.directory_id, COUNT(*) AS fileCount, SUM(f.size) AS totalBytes
        FROM directory_files df JOIN indexed_files f ON f.id = df.file_id
        WHERE df.present = 1 GROUP BY df.directory_id
      ) t ON t.directory_id = d.id
      LEFT JOIN scan_sessions s ON s.id = (
        SELECT id FROM scan_sessions WHERE directory_id = d.id
        ORDER BY id DESC LIMIT 1
      )
      ORDER BY d.id
    `).all() as Directory[]
  }

  scanRoots(id: number | null) {
    const query = id === null
      ? this.db.prepare('SELECT id, path FROM indexed_directories ORDER BY id').all()
      : this.db.prepare('SELECT id, path FROM indexed_directories WHERE id = ?').all(id)
    return query as { id: number; path: string }[]
  }

  addDirectories(paths: string[]) {
    const insert = this.db.prepare('INSERT OR IGNORE INTO indexed_directories(path, path_key, added_at) VALUES (?, ?, ?)')
    this.db.transaction(() => {
      for (const path of paths) insert.run(path, pathKey(path), Date.now())
    })()
    return this.directories()
  }

  removeDirectory(id: number) {
    this.db.transaction(() => {
      this.db.prepare(`
        UPDATE indexed_files SET status = 'missing'
        WHERE id IN (SELECT file_id FROM directory_files WHERE directory_id = ? AND present = 1)
          AND NOT EXISTS (
            SELECT 1 FROM directory_files WHERE file_id = indexed_files.id AND directory_id != ? AND present = 1
          )
      `).run(id, id)
      this.db.prepare(`
        DELETE FROM indexed_files
        WHERE id IN (SELECT file_id FROM directory_files WHERE directory_id = ?)
          AND NOT EXISTS (SELECT 1 FROM directory_files WHERE file_id = indexed_files.id AND directory_id != ?)
      `).run(id, id)
      this.db.prepare('DELETE FROM indexed_directories WHERE id = ?').run(id)
    }).immediate()
  }

  files(query: FileQuery): FilePage {
    const params: Record<string, string | number> = {}
    const filters: string[] = []
    if (query.search.trim()) {
      params.search = '%' + query.search.trim().replace(/[\\%_]/g, '\\$&') + '%'
      filters.push("(f.name LIKE @search ESCAPE '\\' OR f.path LIKE @search ESCAPE '\\')")
    }
    if (query.extension !== undefined) {
      params.extension = query.extension
      filters.push('f.extension = @extension')
    }
    const statusColumn = query.directoryId === undefined
      ? 'f.status'
      : "CASE WHEN df.present = 0 THEN 'missing' WHEN f.read_error THEN 'error' ELSE 'available' END"
    if (query.status !== undefined) {
      params.status = query.status
      filters.push(`${statusColumn} = @status`)
    }

    const where = filters.length ? 'WHERE ' + filters.join(' AND ') : ''
    const orderBy = { name: 'f.name COLLATE NOCASE', size: 'f.size', modifiedAt: 'f.modified_at' }[query.sort]
    const direction = query.direction === 'desc' ? 'DESC' : 'ASC'
    const countNeedsMembership = query.directoryId !== undefined
    const countFrom = countNeedsMembership
      ? 'FROM directory_files df JOIN indexed_files f ON f.id = df.file_id AND df.directory_id = @directoryId'
      : 'FROM indexed_files f'
    if (countNeedsMembership) params.directoryId = query.directoryId!
    const from = countNeedsMembership
      ? countFrom + ' JOIN indexed_directories d ON d.id = df.directory_id'
      : `FROM indexed_files f JOIN directory_files df ON df.file_id = f.id AND df.directory_id = ${primaryMembership}
         JOIN indexed_directories d ON d.id = df.directory_id`
    return this.paginate<IndexedFile>(
      `SELECT ${fileColumns}, ${statusColumn} AS status ${from} ${where} ORDER BY ${orderBy} ${direction}, f.id ${direction}`,
      `SELECT COUNT(*) AS total ${countFrom} ${where}`, query.page, params,
    )
  }

  extensions(directoryId?: number) {
    const where = directoryId === undefined ? '' : `WHERE EXISTS (
      SELECT 1 FROM directory_files WHERE directory_id = ? AND file_id = f.id
    )`
    const statement = this.db.prepare(`SELECT DISTINCT extension FROM indexed_files f ${where} ORDER BY extension`)
    return (directoryId === undefined ? statement.pluck().all() : statement.pluck().all(directoryId)) as string[]
  }

  fileForAction(id: number) {
    const file = this.db.prepare('SELECT path, status, hash FROM indexed_files WHERE id = ?').get(id) as
      { path: string; status: string; hash: string | null } | undefined
    if (!file) throw new Error('O arquivo não está mais no catálogo.')
    return file
  }

  history(page: number) {
    return this.paginate<ScanSession>(
      `SELECT ${sessionColumns} FROM scan_sessions s ORDER BY id DESC`,
      'SELECT COUNT(*) AS total FROM scan_sessions', page, {},
    )
  }

  scanErrors(id: number, page: number) {
    return this.paginate<ScanError>(
      'SELECT path, code, message FROM scan_errors WHERE scan_id = @id ORDER BY id',
      'SELECT COUNT(*) AS total FROM scan_errors WHERE scan_id = @id', page, { id },
    )
  }

  private paginate<T>(select: string, count: string, requested: number, params: Record<string, string | number>): Page<T> {
    return this.db.transaction(() => {
      const pageSize = 25
      const { total } = this.db.prepare(count).get(params) as { total: number }
      const page = Math.min(Math.max(1, requested), Math.max(1, Math.ceil(total / pageSize)))
      const items = this.db.prepare(`${select} LIMIT @limit OFFSET @offset`)
        .all({ ...params, limit: pageSize, offset: (page - 1) * pageSize }) as T[]
      return { items, total, page, pageSize }
    })()
  }

  settings(): Settings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[]
    const values = Object.fromEntries(rows.map(({ key, value }) => [key, value]))
    return { concurrency: Number(values.concurrency), theme: values.theme as Settings['theme'], databasePath: this.databasePath }
  }

  saveSettings(settings: Pick<Settings, 'theme' | 'concurrency'>) {
    const update = this.db.prepare('UPDATE settings SET value = ? WHERE key = ?')
    this.db.transaction(() => {
      update.run(String(settings.concurrency), 'concurrency')
      update.run(settings.theme, 'theme')
    })()
    return this.settings()
  }
}
