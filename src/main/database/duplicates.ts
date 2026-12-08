import type Database from 'better-sqlite3'
import { posix, win32 } from 'node:path'
import { storageUnit, type DuplicateFile, type DuplicateGroup, type DuplicateKey, type DuplicatePage, type DuplicateQuery, type DuplicateSummary } from '../../shared/duplicates'
import type { Page } from '../../shared/contracts'
import { fileColumns, primaryMembership } from './catalog'

const pageSize = 20
const memberPageSize = 25

// Keep this predicate identical to the partial index in the v3 migration.
const validHash = `f.hash_stale = 0 AND f.size >= 0 AND length(f.hash) = 64
  AND f.hash NOT GLOB '*[^0-9a-fA-F]*'`
const eligible = (includeMissing: boolean) => validHash + (includeMissing ? '' : " AND f.status != 'missing'")
const groupKey = (group: string) => `f.size = ${group}.size AND lower(f.hash) = ${group}.hash`

const offlineRoots = `offline_roots AS MATERIALIZED (
  SELECT d.id FROM indexed_directories d JOIN scan_sessions s ON s.id = (
    SELECT ls.id FROM scan_sessions ls
    WHERE ls.directory_id = d.id AND ls.status IN ('completed','partial','failed')
      AND NOT EXISTS (
        SELECT 1 FROM scan_errors i WHERE i.scan_id = ls.id AND i.path = ls.directory_path AND i.code = 'INTERRUPTED'
      )
    ORDER BY ls.id DESC LIMIT 1
  )
  WHERE s.status IN ('partial','failed')
    AND EXISTS (
      SELECT 1 FROM scan_errors e WHERE e.scan_id = s.id AND e.path = s.directory_path
        AND e.code IN ('EACCES','EPERM','ENOENT','ENOTDIR','ENODEV','ENXIO','EIO','EBUSY','EHOSTUNREACH',
          'ENETUNREACH','ENOTCONN','ETIMEDOUT','UNKNOWN','READ_ERROR')
    )
)`

const status = `CASE
  WHEN f.status = 'missing' THEN 'missing'
  WHEN EXISTS (
    SELECT 1 FROM directory_files offline_ref JOIN offline_roots o ON o.id = offline_ref.directory_id
    WHERE offline_ref.file_id = f.id AND offline_ref.present = 1
  ) AND NOT EXISTS (
    SELECT 1 FROM directory_files active_ref
    WHERE active_ref.file_id = f.id AND active_ref.present = 1
      AND active_ref.directory_id NOT IN (SELECT id FROM offline_roots)
  ) THEN 'offline'
  ELSE f.status END`

const totals = `COUNT(*) AS groups, COALESCE(SUM(files), 0) AS files, COALESCE(SUM(files - 1), 0) AS copies,
  COALESCE(SUM(size * files), 0) AS totalBytes, COALESCE(SUM(size * (files - 1)), 0) AS surplusBytes`

const sorting = {
  surplusDesc: 'surplusBytes DESC', surplusAsc: 'surplusBytes ASC',
  sizeDesc: 'size DESC', sizeAsc: 'size ASC', copies: 'files DESC', directories: 'directories DESC',
} as const

const contains = (value: string) => '%' + value.replace(/[\\%_]/g, '\\$&') + '%'

function parentDirectory(path: string) {
  return storageUnit(path) === '/' ? posix.dirname(path) : win32.dirname(path).toLowerCase()
}

type Bindings = Record<string, string | number>

export class Duplicates {
  constructor(private readonly db: Database.Database) {
    db.function('storage_unit', { deterministic: true }, storageUnit)
    db.function('parent_directory', { deterministic: true }, parentDirectory)
  }

  summary(): DuplicateSummary {
    return this.db.prepare(`
      SELECT ${totals} FROM (
        SELECT f.size, COUNT(*) AS files FROM indexed_files f WHERE ${eligible(false)}
        GROUP BY f.size, lower(f.hash) HAVING COUNT(*) > 1
      )
    `).get() as DuplicateSummary
  }

  list(query: DuplicateQuery): DuplicatePage {
    const { sql, params } = this.listSql(query)
    type Row = DuplicateSummary & { page: number; itemHash: string | null; itemSize: number; itemFiles: number;
      itemCopies: number; itemTotal: number; itemSurplus: number; itemDirs: number; itemUnits: number }
    const rows = this.db.prepare(sql).all(params) as Row[]
    const { groups, files, copies, totalBytes, surplusBytes, page } = rows[0]
    const items: DuplicateGroup[] = rows.flatMap(row => row.itemHash === null ? [] : [{
      hash: row.itemHash, size: row.itemSize, files: row.itemFiles, copies: row.itemCopies,
      totalBytes: row.itemTotal, surplusBytes: row.itemSurplus, directories: row.itemDirs, units: row.itemUnits,
    }])
    return { items, total: groups, page, pageSize, summary: { groups, files, copies, totalBytes, surplusBytes } }
  }

  explain(query: DuplicateQuery) {
    const { sql, params } = this.listSql(query)
    return this.db.prepare('EXPLAIN QUERY PLAN ' + sql).all(params) as { detail: string }[]
  }

  private listSql(query: DuplicateQuery) {
    const includeMissing = query.includeMissing || query.status === 'missing'
    const f = eligible(includeMissing)
    const params: Bindings = { requested: query.page, limit: pageSize, minFiles: (query.minCopies ?? 1) + 1, minSurplus: query.minSurplus ?? 0 }
    const keyFilters: string[] = []
    const memberFilters: string[] = []
    const relationFilters: string[] = []
    if (query.hash) {
      params.hash = query.hash.toLowerCase() + '%'
      keyFilters.push('lower(f.hash) LIKE @hash')
    }
    if (query.minSize !== undefined) { params.minSize = query.minSize; keyFilters.push('f.size >= @minSize') }
    if (query.maxSize !== undefined) { params.maxSize = query.maxSize; keyFilters.push('f.size <= @maxSize') }
    if (query.name) { params.name = contains(query.name); memberFilters.push("f.name LIKE @name ESCAPE '\\'") }
    if (query.path) { params.path = contains(query.path); memberFilters.push("f.path LIKE @path ESCAPE '\\'") }
    if (query.extension !== undefined) {
      params.extension = query.extension.toLowerCase().replace(/^\./, '')
      memberFilters.push('f.extension = @extension')
    }
    if (query.unit) { params.unit = query.unit; memberFilters.push('storage_unit(f.path) = @unit COLLATE NOCASE') }
    if (query.status) { params.status = query.status; memberFilters.push(`(${status}) = @status`) }
    if (query.directoryId !== undefined) {
      params.directoryId = query.directoryId
      memberFilters.push(`EXISTS (
        SELECT 1 FROM directory_files ref WHERE ref.file_id = f.id AND ref.directory_id = @directoryId
          AND (ref.present = 1 OR f.status = 'missing')
      )`)
    }
    if (query.folders) relationFilters.push(query.folders === 'same' ? 'k.files > directories' : 'directories > 1')
    if (query.units) relationFilters.push(query.units === 'same' ? 'k.files > units' : 'units > 1')
    const needLocations = relationFilters.length > 0 || query.sort === 'directories'
    const locations = 'COUNT(DISTINCT parent_directory(f.path)) AS directories, COUNT(DISTINCT storage_unit(f.path)) AS units'
    const order = `${sorting[query.sort]}, size DESC, hash ASC`
    // Drive the lookup from grouped keys (or the selected page) instead of scanning eligible files again.
    const sql = `WITH
      ${query.status ? offlineRoots + ',' : ''}
      key_groups AS (
        SELECT f.size, lower(f.hash) AS hash, COUNT(*) AS files, (f.size * (COUNT(*) - 1)) AS surplusBytes
        FROM indexed_files f WHERE ${f} ${keyFilters.map(filter => ' AND ' + filter).join('')}
        GROUP BY f.size, lower(f.hash)
        HAVING COUNT(*) >= @minFiles AND (f.size * (COUNT(*) - 1)) >= @minSurplus
      ),
      matches AS MATERIALIZED (
        SELECT k.* ${needLocations ? ', ' + locations : ''}
        FROM key_groups k
        ${needLocations ? `CROSS JOIN indexed_files f ON ${groupKey('k')} AND ${f}` : ''}
        ${memberFilters.length ? `WHERE EXISTS (
          SELECT 1 FROM indexed_files f WHERE ${groupKey('k')} AND ${f} AND ${memberFilters.join(' AND ')}
        )` : ''}
        ${needLocations ? 'GROUP BY k.size, k.hash' : ''}
        ${relationFilters.length ? 'HAVING ' + relationFilters.join(' AND ') : ''}
      ),
      totals AS MATERIALIZED (SELECT ${totals} FROM matches),
      pagination AS (SELECT MAX(1, MIN(@requested, (groups + CAST(@limit AS INTEGER) - 1) / CAST(@limit AS INTEGER))) AS page FROM totals),
      selected AS MATERIALIZED (
        SELECT * FROM matches ORDER BY ${order} LIMIT @limit OFFSET (SELECT (page - 1) * @limit FROM pagination)
      ),
      details AS (
        ${needLocations ? 'SELECT * FROM selected' : `SELECT p.*, ${locations}
        FROM selected p CROSS JOIN indexed_files f ON ${groupKey('p')} AND ${f}
        GROUP BY p.size, p.hash`}
      )
      SELECT totals.*, pagination.page, g.hash AS itemHash, g.size AS itemSize, g.files AS itemFiles,
        g.files - 1 AS itemCopies, g.size * g.files AS itemTotal, g.surplusBytes AS itemSurplus,
        g.directories AS itemDirs, g.units AS itemUnits
      FROM totals CROSS JOIN pagination LEFT JOIN details g ON 1
      ORDER BY ${order.split(', ').map(part => 'g.' + part).join(', ')}
    `
    return { sql, params }
  }

  members(key: DuplicateKey, includeMissing: boolean, requested: number): Page<DuplicateFile> {
    return this.db.transaction(() => {
      const conditions = `f.size = @size AND lower(f.hash) = @hash AND ${eligible(includeMissing)}`
      const total = this.db.prepare(`SELECT COUNT(*) FROM indexed_files f WHERE ${conditions}`).pluck().get(key) as number
      const page = Math.max(1, Math.min(requested, Math.ceil(total / memberPageSize)))
      const items = this.db.prepare(`
        WITH ${offlineRoots}
        SELECT ${fileColumns}, ${status} AS status, storage_unit(f.path) AS unit
        FROM (
          SELECT f.* FROM indexed_files f WHERE ${conditions} ORDER BY f.id LIMIT @limit OFFSET @offset
        ) f JOIN directory_files df ON df.file_id = f.id AND df.directory_id = ${primaryMembership}
          JOIN indexed_directories d ON d.id = df.directory_id ORDER BY f.id
      `).all({ ...key, limit: memberPageSize, offset: (page - 1) * memberPageSize }) as DuplicateFile[]
      return { total, items, page, pageSize: memberPageSize }
    })()
  }
}
