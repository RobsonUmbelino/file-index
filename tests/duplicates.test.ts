import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import test, { type TestContext } from 'node:test'
import Database from 'better-sqlite3'
import { Catalog } from '../src/main/database/catalog'
import { Duplicates } from '../src/main/database/duplicates'
import { migrations, openDatabase } from '../src/main/database/schema'
import { Scans } from '../src/main/database/scans'
import { DuplicatesReader } from '../src/main/duplicates-reader'
import { ScanCoordinator } from '../src/main/indexing/coordinator'
import { storageUnit, type DuplicateQuery } from '../src/shared/duplicates'

const query: DuplicateQuery = { page: 1, includeMissing: false, sort: 'surplusDesc' }
const sha = (value: string) => createHash('sha256').update(value).digest('hex')

async function fixture(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), 'fileindex-duplicates-'))
  const databasePath = join(base, 'test.sqlite3')
  const db = await openDatabase(databasePath)
  t.after(async () => {
    db.close()
    await rm(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 75 })
  })
  const catalog = new Catalog(db, databasePath)
  const duplicates = new Duplicates(db)
  const addRoot = db.prepare('INSERT INTO indexed_directories(path, path_key, added_at) VALUES (?, ?, 1)')
  const insert = db.prepare(`
    INSERT INTO indexed_files(path, path_key, name, extension, size, hash, first_indexed_at, last_indexed_at,
      hashed_at, status, read_error, hash_stale)
    VALUES (@path, @path, @name, @extension, @size, @hash, 1, 2, 2, @status, @error, @stale)
  `)
  const link = db.prepare('INSERT INTO directory_files VALUES (?, ?, ?, 1, ?)')
  const root = (path: string) => Number(addRoot.run(path, path).lastInsertRowid)
  const file = (directory: number, path: string, contents: string, options: {
    hash?: string | null; size?: number; status?: 'available' | 'missing' | 'error'; stale?: boolean
  } = {}) => {
    const name = win32.basename(path)
    const status = options.status ?? 'available'
    const id = Number(insert.run({ path, name, extension: win32.extname(name).slice(1).toLowerCase(),
      size: options.size ?? Buffer.byteLength(contents), hash: options.hash === undefined ? sha(contents) : options.hash,
      status, error: status === 'error' ? 1 : 0, stale: options.stale ? 1 : 0 }).lastInsertRowid)
    link.run(directory, id, name, status === 'missing' ? 0 : 1)
    return id
  }
  const inaccessible = (id: number, path: string) => {
    const session = Number(db.prepare(`
      INSERT INTO scan_sessions(directory_id,directory_path,mode,status,started_at,finished_at)
      VALUES (?,?,'incremental','failed',3,4)
    `).run(id, path).lastInsertRowid)
    db.prepare("INSERT INTO scan_errors(scan_id,path,code,message) VALUES (?,?,'ENOENT','Gone')").run(session, path)
  }
  return { base, db, databasePath, catalog, duplicates, root, file, link, inaccessible }
}

test('groups the same SHA-256 and size across names, extensions, folders, and units without counting overlapping roots twice', async t => {
  const { duplicates, root, file, link } = await fixture(t)
  const main = root('C:\\Docs')
  const nested = root('C:\\Docs\\photos')
  const other = root('D:\\Backup')
  const id = file(main, 'C:\\Docs\\photos\\image.jpg', 'same')
  link.run(nested, id, 'image.jpg', 1)
  file(nested, 'C:\\Docs\\photos\\copy.bin', 'same', { hash: sha('same').toUpperCase() })
  file(other, 'D:\\Backup\\image.jpg', 'same')
  file(main, 'C:\\Docs\\image.jpg', 'else')
  file(other, 'D:\\Backup\\unique.jpg', 'more')
  file(other, 'D:\\Backup\\wrong-length.jpg', 'same', { size: 25 })
  const page = duplicates.list(query)
  assert.deepEqual(page.summary, { groups: 1, files: 3, copies: 2, totalBytes: 12, surplusBytes: 8 })
  assert.deepEqual(duplicates.summary(), page.summary)
  const [group] = page.items
  assert.deepEqual(group, { hash: sha('same'), size: 4, files: 3, copies: 2, totalBytes: 12, surplusBytes: 8, directories: 2, units: 2 })
  const members = duplicates.members(group, false, 1)
  assert.equal(members.total, 3)
  assert.deepEqual(members.items.map(item => item.unit), ['C:', 'C:', 'D:'])
  assert.equal(members.items[0].absolutePath, 'C:\\Docs\\photos\\image.jpg')
  assert.equal(duplicates.list({ ...query, directoryId: nested }).items[0].files, 3)
  assert.equal(duplicates.list({ ...query, unit: 'd:' }).items[0].files, 3)
  assert.equal(duplicates.list({ ...query, extension: '.BIN', name: 'copy', path: 'photos', minSize: 4, maxSize: 4,
    minCopies: 2, minSurplus: 8, hash: sha('same').slice(0, 15) }).total, 1)
  assert.equal(duplicates.list({ ...query, extension: 'bin', unit: 'D:' }).total, 0)
  for (const relation of ['same', 'different'] as const) {
    assert.equal(duplicates.list({ ...query, folders: relation, units: relation }).total, 1)
  }
  assert.equal(duplicates.list({ ...query, sort: 'directories' }).items[0].directories, 2)
})

test('counts empty files, excludes absent or invalid hashes by default, and distinguishes cached availability', async t => {
  const { db, duplicates, root, file, link, inaccessible } = await fixture(t)
  const c = root('C:\\Docs')
  const d = root('D:\\Backup')
  const e = root('E:\\Other')
  const explicitMissing = file(c, 'C:\\Docs\\removed.txt', '', { status: 'missing' })
  const offline = file(d, 'D:\\Backup\\offline.txt', '')
  const reachable = file(c, 'C:\\Docs\\reachable.txt', '')
  const fileError = file(c, 'C:\\Docs\\unreadable.txt', '', { status: 'error' })
  file(c, 'C:\\Docs\\stale.txt', '', { status: 'error', stale: true })
  file(d, 'D:\\Backup\\bad.txt', '', { hash: 'bad' })
  file(d, 'D:\\Backup\\bad64.txt', '', { hash: 'G'.repeat(64) })
  file(d, 'D:\\Backup\\nohash.txt', '', { hash: null })
  link.run(e, reachable, 'reachable.txt', 1)
  inaccessible(d, 'D:\\Backup')
  inaccessible(e, 'E:\\Other')
  db.prepare(`
    INSERT INTO scan_sessions(directory_id,directory_path,mode,status,started_at)
    VALUES (?,?,'incremental','running',5)
  `).run(d, 'D:\\Backup')
  const [group] = duplicates.list(query).items
  assert.equal(group.size, 0)
  assert.equal(group.files, 3)
  assert.equal(group.surplusBytes, 0)
  const members = duplicates.members(group, false, 1)
  assert.deepEqual(members.items.map(item => [item.id, item.status]), [
    [offline, 'offline'], [reachable, 'available'], [fileError, 'error'],
  ])
  assert.equal(duplicates.list({ ...query, status: 'offline' }).items[0].files, 3)
  assert.equal(duplicates.list({ ...query, status: 'missing' }).items[0].files, 4)
  assert.equal(duplicates.members(group, true, 1).items.find(item => item.id === explicitMissing)?.status, 'missing')
  assert.equal(storageUnit('\\\\HOST\\Share\\file'), '\\\\host\\share')
  assert.equal(storageUnit('\\\\?\\f:\\Folder'), 'F:')
  assert.equal(storageUnit('\\\\?\\UNC\\HOST\\Share\\file'), '\\\\host\\share')
  assert.equal(storageUnit('/var/file'), '/')
})

test('uses indexed group keys and paginates a 200,000-file catalog in SQLite', async t => {
  const { db, duplicates, root, file } = await fixture(t)
  db.exec(`
    WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i + 1 FROM ids WHERE i < 200000)
    INSERT INTO indexed_files(path,path_key,name,extension,size,hash,first_indexed_at,last_indexed_at,hashed_at,status)
    SELECT '/test/' || i, '/test/' || i, 'item-' || i, '', 64,
      printf('%064x', CASE WHEN i <= 400 THEN (i-1)/2 ELSE i END),1,2,2,'available' FROM ids;
  `)
  const directory = root('C:\\Many')
  for (let i = 0; i < 31; i++) file(directory, `C:\\Many\\${i}.txt`, 'multi-file')
  const first = duplicates.list(query)
  assert.equal(first.total, 201)
  assert.equal(first.items.length, 20)
  assert.equal(first.summary.files, 431)
  assert.equal(first.summary.copies, 230)
  assert.equal(first.items[0].files, 31)
  const last = duplicates.list({ ...query, page: 999, sort: 'sizeAsc' })
  assert.equal(last.page, 11)
  assert.equal(last.items.length, 1)
  assert.equal(duplicates.members(first.items[0], false, 2).items.length, 6)
  const defaultPlan = duplicates.explain(query).map(row => row.detail).join('\n')
  assert.match(defaultPlan, /(?:SCAN|SEARCH) f USING (?:COVERING )?INDEX files_duplicate_key/)
  assert.match(defaultPlan, /SEARCH f USING (?:COVERING )?INDEX files_duplicate_key \(size=\? AND <expr>=\?\)/)
  assert.match(duplicates.explain({ ...query, unit: 'C:', sort: 'directories' }).map(row => row.detail).join('\n'),
    /SEARCH f USING (?:COVERING )?INDEX files_duplicate_key/)
})

test('migration preserves legacy file hashes while flagging known stale ones', async t => {
  const base = await mkdtemp(join(tmpdir(), 'fileindex-duplicate-migration-'))
  const path = join(base, 'legacy.sqlite3')
  t.after(() => rm(base, { recursive: true, force: true }))
  const old = new Database(path)
  old.exec(migrations.slice(0, 2).join('\n'))
  old.pragma('user_version = 2')
  const insert = old.prepare(`
    INSERT INTO indexed_files(path,path_key,name,extension,size,hash,first_indexed_at,last_indexed_at,hashed_at,status,read_error)
    VALUES (?,?,'old','',1,?,1,2,2,?,?)
  `)
  insert.run('/bad', '/bad', sha('a'), 'error', 1)
  insert.run('/good-1', '/good-1', sha('a'), 'available', 0)
  insert.run('/good-2', '/good-2', sha('a'), 'available', 0)
  old.exec(`
    INSERT INTO scan_sessions(directory_path,mode,status,started_at,finished_at) VALUES ('/','full','partial',3,4);
    INSERT INTO scan_errors(scan_id,path,code,message) VALUES (1,'/bad','FILE_CHANGED','Changed');
  `)
  old.close()
  const db = await openDatabase(path)
  try {
    assert.equal(new Duplicates(db).summary().files, 2)
    assert.deepEqual(db.prepare("SELECT hash, hash_stale AS stale FROM indexed_files WHERE path = '/bad'").get(),
      { hash: sha('a'), stale: 1 })
  } finally { db.close() }
})

test('queries committed duplicate groups from a read worker during indexing', async t => {
  const { db, base, databasePath, catalog } = await fixture(t)
  const path = join(base, 'files')
  await mkdir(path)
  await writeFile(join(path, 'first.txt'), 'same contents')
  await writeFile(join(path, 'renamed.bin'), 'same contents')
  const [directory] = catalog.addDirectories([path])
  const errors: string[] = []
  const coordinator = new ScanCoordinator(join(__dirname, '../desktop/scan-worker.cjs'), catalog, new Scans(db),
    () => {}, error => errors.push(error))
  const reader = new DuplicatesReader(join(__dirname, '../desktop/duplicates-worker.cjs'), databasePath)
  try {
    coordinator.start(directory.id, 'incremental')
    await coordinator.settled
    const [group] = (await reader.request('duplicates', query)).items
    assert.equal(group.files, 2)
    const big = join(path, 'large.bin')
    await writeFile(big, '')
    await truncate(big, 1024 ** 3)
    coordinator.start(directory.id, 'incremental')
    const report = await reader.request('duplicates', query)
    assert.ok(coordinator.busy)
    assert.equal(report.summary.files, 2)
    const members = await reader.request('duplicateMembers', { size: group.size, hash: group.hash }, false, 1)
    assert.equal(members.total, 2)
    assert.deepEqual(errors, [])
  } finally {
    coordinator.cancel()
    await coordinator.settled
    await reader.close()
  }
})
