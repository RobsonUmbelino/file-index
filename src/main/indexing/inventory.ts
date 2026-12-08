import type Database from 'better-sqlite3'

export interface Entry {
  path: string
  size: number
  needsHash: number
}

const batchSize = 128

export class Inventory {
  private readonly insert
  private readonly page

  constructor(private readonly db: Database.Database) {
    db.pragma('temp_store = FILE')
    db.pragma('temp.cache_size = -4096')
    db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS confirmed_missing (file_id INTEGER PRIMARY KEY);
    `)
    this.insert = db.prepare('INSERT INTO scan_inventory(session_id, path, size, needsHash) VALUES (?, ?, ?, ?)')
    this.page = db.prepare(`
      SELECT path, size, needsHash FROM scan_inventory
      WHERE session_id = ? AND path > ? ORDER BY path LIMIT ?
    `)
  }

  add(id: number, entries: Entry[]) {
    this.db.transaction(() => {
      for (const entry of entries) this.insert.run(id, entry.path, entry.size, entry.needsHash)
    })()
  }

  resetMissing() {
    this.db.exec('DELETE FROM confirmed_missing')
  }

  pending(id: number) {
    return this.db.prepare(`
      SELECT COALESCE(SUM(size * needsHash), 0) AS hashBytes,
        COALESCE(SUM(needsHash), 0) AS hashFiles, COUNT(*) - COALESCE(SUM(needsHash), 0) AS reuseFiles
      FROM scan_inventory WHERE session_id = ?
    `).get(id) as { hashBytes: number; hashFiles: number; reuseFiles: number }
  }

  *entries(id: number): Generator<Entry> {
    let cursor = ''
    for (;;) {
      const entries = this.page.all(id, cursor, batchSize) as Entry[]
      if (!entries.length) return
      yield* entries
      cursor = entries[entries.length - 1].path
    }
  }
}
