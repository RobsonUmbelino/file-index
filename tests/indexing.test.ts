import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createWriteStream, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readdir, rename, rm, stat, symlink, truncate, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import test, { type TestContext } from 'node:test'
import Database from 'better-sqlite3'
import { Catalog } from '../src/main/database/catalog'
import { migrations, openDatabase } from '../src/main/database/schema'
import { Scans } from '../src/main/database/scans'
import { validateDirectory } from '../src/main/filesystem/paths'
import { ScanCoordinator } from '../src/main/indexing/coordinator'
import { hashFile } from '../src/main/indexing/hash'
import { Inventory } from '../src/main/indexing/inventory'
import { runScans } from '../src/main/indexing/run'
import type { FileQuery, ScanMode, ScanProgress } from '../src/shared/contracts'

const query: FileQuery = { page: 1, search: '', sort: 'name', direction: 'asc' }
const sha = (contents: string) => createHash('sha256').update(contents).digest('hex')

async function fixture(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), 'fileindex-'))
  const root = join(base, 'root')
  await mkdir(root)
  const database = join(base, 'test.sqlite3')
  const db = await openDatabase(database)
  const catalog = new Catalog(db, database)
  const errors: string[] = []
  let listener: ((progress: ScanProgress) => void) | undefined
  const scans = new Scans(db)
  const coordinator = new ScanCoordinator(join(__dirname, '../desktop/scan-worker.cjs'), catalog, scans, progress => {
    if (progress) listener?.(progress)
  }, error => errors.push(error))
  t.after(async () => {
    coordinator.cancel()
    await coordinator.settled
    db.close()
    await rm(base, { recursive: true, force: true })
  })
  const [directory] = catalog.addDirectories([await validateDirectory(root)])
  const scan = async (mode: ScanMode = 'incremental', id: number | null = directory.id, notify?: (progress: ScanProgress) => void) => {
    listener = notify
    coordinator.start(id, mode)
    try {
      await coordinator.settled
      assert.deepEqual(errors, [])
      return catalog.history(1).items[0]
    } finally {
      listener = undefined
    }
  }
  return { base, root, database, db, catalog, directory, scan, scans, coordinator }
}

test('recurses, indexes SHA-256 from content and ignores symlinks or junctions', async t => {
  const { root, catalog, scan } = await fixture(t)
  const sub = join(root, 'sub')
  await mkdir(sub)
  await writeFile(join(root, 'other.bin'), 'hello')
  await writeFile(join(sub, 'name.TXT'), 'hello')
  await symlink(root, join(sub, 'cycle'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(validateDirectory(join(sub, 'cycle')))
  const session = await scan()
  assert.equal(session.status, 'completed')
  assert.equal(session.added, 2)
  const page = catalog.files(query)
  assert.equal(page.total, 2)
  assert.equal(page.items[0].relativePath, join('sub', 'name.TXT'))
  assert.equal(page.items[0].extension, 'txt')
  assert.deepEqual(page.items.map(file => file.hash), [sha('hello'), sha('hello')])
  assert.equal(catalog.dashboard().bytes, 10)
})

test('reuses unchanged hashes, recalculates modified files and forces full hashing', async t => {
  const { root, catalog, scan } = await fixture(t)
  const stable = join(root, 'stable.txt')
  const changing = join(root, 'changing.txt')
  await writeFile(stable, 'stable')
  await writeFile(changing, 'initial')
  await scan()
  const previous = catalog.files(query).items
  await writeFile(changing, 'updated contents')
  await writeFile(join(root, 'new.txt'), 'new')
  const incremental = await scan()
  assert.equal(incremental.added, 1)
  assert.equal(incremental.changed, 1)
  const unchanged = catalog.files({ ...query, search: 'stable.txt' }).items[0]
  assert.equal(unchanged.hashedAt, previous[1].hashedAt)
  assert.equal(unchanged.firstIndexedAt, previous[1].firstIndexedAt)
  assert.equal(catalog.files(query).items[0].hash, sha('updated contents'))
  await writeFile(changing, 'another contents')
  const timestamp = new Date(Date.now() - 60_000)
  await utimes(changing, timestamp, timestamp)
  assert.equal((await scan()).changed, 1)
  assert.equal(catalog.files(query).items[0].hash, sha('another contents'))
  await scan('full')
  const refreshed = catalog.files({ ...query, search: 'stable.txt' }).items[0]
  assert.ok(refreshed.hashedAt! > unchanged.hashedAt!)
  assert.equal(refreshed.hash, sha('stable'))
})

test('marks missing only after complete enumeration and restores reappearing files', async t => {
  const { root, base, catalog, scan } = await fixture(t)
  const path = join(root, 'removed.txt')
  await writeFile(path, 'remember')
  await scan()
  const original = catalog.files(query).items[0]
  const offline = join(base, 'offline')
  await rename(root, offline)
  const failed = await scan()
  assert.equal(failed.status, 'failed')
  assert.equal(failed.missing, 0)
  assert.equal(catalog.scanErrors(failed.id, 1).total, 1)
  assert.equal(catalog.files(query).items[0].status, 'available')
  await rename(offline, root)
  await rm(path)
  assert.equal((await scan()).missing, 1)
  const missing = catalog.files({ ...query, status: 'missing' }).items[0]
  assert.equal(missing.id, original.id)
  assert.equal(missing.hash, original.hash)
  assert.equal((await scan()).missing, 0)
  await writeFile(path, 'back online')
  await scan()
  assert.equal(catalog.files(query).items[0].id, original.id)
  assert.equal(catalog.files(query).items[0].status, 'available')
})

test('cancels a streamed scan without treating unvisited files as removed', async t => {
  const { root, catalog, scan, coordinator } = await fixture(t)
  const disappearing = join(root, 'removed.txt')
  const big = join(root, 'large.bin')
  await writeFile(disappearing, 'keep in catalog')
  await writeFile(big, 'small')
  await scan()
  await rm(disappearing)
  await truncate(big, 1024 ** 3)
  let requested = false
  const cancelled = await scan('full', null, progress => {
    if (!requested && progress.bytes > 0) {
      requested = true
      coordinator.cancel()
    }
  })
  assert.ok(requested)
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.missing, 0)
  assert.equal(catalog.files({ ...query, search: 'removed.txt' }).items[0].status, 'available')
})

test('overlapping roots share a record and preserve other memberships on removal', async t => {
  const { directory, root, catalog, scan } = await fixture(t)
  const nested = join(root, 'nested')
  await mkdir(nested)
  const path = join(nested, 'file.txt')
  await writeFile(path, 'contents')
  const [, child] = catalog.addDirectories([await validateDirectory(nested)])
  await scan('incremental', null)
  const parentRecord = catalog.files({ ...query, directoryId: directory.id }).items[0]
  const childRecord = catalog.files({ ...query, directoryId: child.id }).items[0]
  assert.equal(catalog.files(query).total, 1)
  assert.equal(parentRecord.id, childRecord.id)
  assert.equal(parentRecord.relativePath, join('nested', 'file.txt'))
  assert.equal(childRecord.relativePath, 'file.txt')
  catalog.removeDirectory(directory.id)
  assert.equal(catalog.files(query).total, 1)
  assert.ok((await lstat(path)).isFile())
  catalog.removeDirectory(child.id)
  assert.equal(catalog.files(query).total, 0)
  assert.equal(catalog.history(1).total, 2)
  assert.ok((await lstat(path)).isFile())
})

test('records cancellation before enumeration starts', async t => {
  const { root, catalog, scan, coordinator } = await fixture(t)
  await writeFile(join(root, 'file.txt'), 'pending')
  const session = await scan('incremental', null, () => coordinator.cancel())
  assert.equal(session.status, 'cancelled')
  assert.equal(session.processed, 0)
  assert.equal(catalog.files(query).total, 0)
})

test('pauses the inventory and can cancel the saved session without classifying files as missing', async t => {
  const { root, catalog, scan, coordinator, db, scans } = await fixture(t)
  const target = join(root, 'old.txt')
  await writeFile(target, 'old')
  await scan()
  await rm(target)
  let requested = false
  const paused = await scan('incremental', null, progress => {
    if (requested || progress.phase !== 'inventory') return
    requested = true
    void coordinator.pause()
  })
  assert.equal(paused.status, 'paused')
  assert.equal(catalog.directories()[0].lastScanStatus, 'paused')
  assert.ok(scans.paused())
  assert.throws(() => coordinator.start(null, 'incremental'), /pausada/)
  coordinator.cancel()
  assert.equal(scans.paused(), undefined)
  assert.equal(catalog.history(1).items[0].status, 'cancelled')
  assert.equal(catalog.files(query).items[0].status, 'available')
  assert.equal(db.prepare('SELECT COUNT(*) FROM scan_inventory').pluck().get(), 0)
})

test('resumes the same full scan after reopening SQLite without hashing committed files again', async t => {
  const base = await mkdtemp(join(tmpdir(), 'fileindex-pause-'))
  const root = join(base, 'files')
  const databasePath = join(base, 'resume.sqlite3')
  await mkdir(root)
  await writeFile(join(root, 'small.txt'), 'committed')
  const large = join(root, 'large.bin')
  await writeFile(large, '')
  await truncate(large, 1024 ** 3)
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 75 }))
  const workerPath = join(__dirname, '../desktop/scan-worker.cjs')
  let pausedSessionId = 0
  let smallHashedAt: number | null = null
  const db = await openDatabase(databasePath)
  try {
    const catalog = new Catalog(db, databasePath)
    catalog.addDirectories([await validateDirectory(root)])
    let requested = false
    const failures: string[] = []
    const worker = new ScanCoordinator(workerPath, catalog, new Scans(db), progress => {
      if (!requested && progress?.succeeded === 1 && progress.activeFiles.some(file => file.readBytes > 0)) {
        requested = true
        void worker.pause()
      }
    }, error => failures.push(error))
    worker.start(null, 'full')
    await worker.settled
    assert.deepEqual(failures, [])
    assert.ok(worker.progress?.pausedAt)
    assert.equal(worker.progress.processed, 1)
    pausedSessionId = catalog.history(1).items[0].id
    smallHashedAt = catalog.files({ ...query, search: 'small.txt' }).items[0].hashedAt
    assert.ok(smallHashedAt)
    assert.equal(db.prepare('SELECT COUNT(*) FROM scan_inventory').pluck().get(), 1)
  } finally { db.close() }

  const reopened = await openDatabase(databasePath)
  try {
    const catalog = new Catalog(reopened, databasePath)
    const scans = new Scans(reopened)
    scans.interrupt()
    const failures: string[] = []
    const resumed = new ScanCoordinator(workerPath, catalog, scans, () => {}, error => failures.push(error))
    assert.ok(resumed.progress?.pausedAt)
    assert.equal(catalog.history(1).items[0].status, 'paused')
    const offline = join(base, 'offline')
    await rename(root, offline)
    resumed.resume()
    await resumed.settled
    assert.ok(resumed.progress?.pausedAt)
    assert.match(failures.pop() ?? '', /Não foi possível retomar/)
    await rename(offline, root)
    resumed.resume()
    await resumed.settled
    assert.deepEqual(failures, [])
    assert.equal(catalog.history(1).total, 1)
    const session = catalog.history(1).items[0]
    assert.deepEqual([session.id, session.status, session.processed], [pausedSessionId, 'completed', 2])
    assert.equal(catalog.files({ ...query, search: 'small.txt' }).items[0].hashedAt, smallHashedAt)
    assert.equal(scans.paused(), undefined)
    assert.equal(reopened.prepare('SELECT COUNT(*) FROM scan_inventory').pluck().get(), 0)
  } finally { reopened.close() }
})

test('paginates and filters in SQLite, escaping LIKE wildcards in paths and names', async t => {
  const { root, catalog, scan } = await fixture(t)
  const sub = join(root, '100%_local')
  await mkdir(sub)
  await Promise.all(Array.from({ length: 30 }, (_, i) => writeFile(join(sub, `file-${i}.txt`), 'x'.repeat(i))))
  await writeFile(join(root, 'extensionless'), '')
  await scan()
  const filtered = catalog.files({ ...query, search: sub, extension: 'txt', sort: 'size', direction: 'desc', page: 2 })
  assert.equal(filtered.total, 30)
  assert.deepEqual(filtered.items.map(file => file.size), [4, 3, 2, 1, 0])
  assert.equal(catalog.files({ ...query, extension: '' }).total, 1)
  assert.equal(catalog.files({ ...query, search: '%' }).total, 30)
  assert.equal(catalog.files({ ...query, search: '_something' }).total, 0)
})

test('checks the open file and its path again after streaming', async t => {
  const { root } = await fixture(t)
  const target = join(root, 'changing.bin')
  await pipeline(Readable.from([Buffer.alloc(512 * 1024)]), createWriteStream(target))
  const expected = await lstat(target, { bigint: true })
  let change: Promise<void> | undefined
  await assert.rejects(hashFile(target, expected, new AbortController().signal, () => {
    change ??= truncate(target, 0)
  }), { code: 'FILE_CHANGED' })
  await change
})

test('repairs interrupted history and preserves schema and settings on reopen', async t => {
  const { directory, database, scans, catalog } = await fixture(t)
  const id = scans.begin(directory, 'incremental')
  catalog.saveSettings({ concurrency: 6, theme: 'dark' })
  const reopened = await openDatabase(database)
  try {
    assert.equal(reopened.pragma('user_version', { simple: true }), 4)
    assert.equal(reopened.pragma('journal_mode', { simple: true }), 'wal')
    new Scans(reopened).interrupt()
    const retrieved = new Catalog(reopened, database)
    assert.equal(retrieved.settings().theme, 'dark')
    assert.equal(retrieved.settings().concurrency, 6)
    assert.equal(retrieved.history(1).items[0].status, 'failed')
    assert.equal(retrieved.scanErrors(id, 1).items[0].code, 'INTERRUPTED')
  } finally {
    reopened.close()
  }
})

test('backs up and migrates a version 1 database including committed data still in WAL', async t => {
  const base = await mkdtemp(join(tmpdir(), 'fileindex-migration-'))
  const path = join(base, 'fileindex.sqlite3')
  t.after(() => rm(base, { recursive: true, force: true }))
  const legacy = new Database(path)
  try {
    legacy.pragma('journal_mode = WAL')
    legacy.pragma('wal_autocheckpoint = 0')
    legacy.exec(migrations[0])
    legacy.pragma('user_version = 1')
    legacy.pragma('wal_checkpoint(TRUNCATE)')
    legacy.exec(`
      INSERT INTO indexed_directories VALUES (1, 'old-root', 'old-root', 1);
      INSERT INTO indexed_files(id, path, path_key, name, extension, size, hash,
        first_indexed_at, last_indexed_at, hashed_at, status)
        VALUES (3, 'old-file', 'old-file', 'cat.txt', 'txt', 12, 'old-hash', 1, 2, 2, 'available');
      INSERT INTO directory_files VALUES (1, 3, 'cat.txt', 1, 1);
      INSERT INTO scan_sessions(id, directory_id, directory_path, mode, status, started_at, finished_at, processed)
        VALUES (1, 1, 'old-root', 'full', 'completed', 1, 2, 1);
      UPDATE settings SET value = 'dark' WHERE key = 'theme';
    `)
    assert.ok((await stat(path + '-wal')).size > 0)
    const upgraded = await openDatabase(path)
    try {
      const catalog = new Catalog(upgraded, path)
      assert.equal(upgraded.pragma('user_version', { simple: true }), 4)
      assert.equal(catalog.directories()[0].fileCount, 1)
      assert.equal(catalog.files(query).items[0].id, 3)
      assert.equal(catalog.files(query).items[0].hash, 'old-hash')
      assert.equal(catalog.history(1).items[0].found, null)
      assert.equal(catalog.settings().theme, 'dark')
      const [name] = await readdir(join(base, 'backups'))
      const backup = new Database(join(base, 'backups', name, 'fileindex.sqlite3'), { readonly: true })
      try {
        assert.equal(backup.pragma('user_version', { simple: true }), 1)
        assert.equal(backup.prepare('SELECT hash FROM indexed_files WHERE id = 3').pluck().get(), 'old-hash')
        assert.equal(backup.prepare('SELECT processed FROM scan_sessions').pluck().get(), 1)
        assert.equal(backup.pragma('integrity_check', { simple: true }), 'ok')
      } finally {
        backup.close()
      }
    } finally {
      upgraded.close()
    }
  } finally {
    legacy.close()
  }
})

test('reports inventory, hashed and reused bytes independently', async t => {
  const { root, scan } = await fixture(t)
  await mkdir(join(root, 'sub'))
  await writeFile(join(root, 'sub', 'one.txt'), '1234')
  await writeFile(join(root, 'zero.txt'), '')
  const samples: ScanProgress[] = []
  const first = await scan('incremental', null, progress => samples.push(progress))
  assert.deepEqual([first.found, first.foundBytes, first.foundDirectories, first.succeeded, first.indexedBytes, first.readBytes], [2, 4, 2, 2, 4, 4])
  const indexing = samples.filter(sample => sample.phase === 'indexing')
  assert.equal(samples[0].phase, 'inventory')
  assert.deepEqual([indexing[0].found, indexing[0].processed, indexing[0].readBytes], [2, 0, 0])
  assert.deepEqual([indexing.at(-1)?.filePercent, indexing.at(-1)?.bytePercent], [100, 100])
  const second = await scan()
  assert.deepEqual([second.processed, second.unchanged, second.bytes, second.indexedBytes, second.readBytes], [2, 2, 4, 4, 0])
})

test('handles changes after inventory and reaches 100% with file errors', async t => {
  const { root, database, db, directory, catalog, scans, scan } = await fixture(t)
  const reappearing = join(root, 'known.txt')
  const disappearing = join(root, 'vanishes.txt')
  const late = join(root, 'late.txt')
  await writeFile(reappearing, 'known')
  await writeFile(disappearing, 'missing')
  await scan()
  await rm(reappearing)
  const snapshots: ScanProgress[] = []
  let changed = false
  await runScans(scans, new Inventory(db), {
    databasePath: database, excludedDatabases: [database], roots: [directory],
    mode: 'incremental', concurrency: 1, startedAt: Date.now(), cancel: new SharedArrayBuffer(4),
  }, new AbortController().signal, progress => {
    snapshots.push(progress)
    if (progress.phase !== 'indexing' || changed) return
    changed = true
    rmSync(disappearing)
    writeFileSync(reappearing, 'reappeared')
    writeFileSync(late, 'late')
  })
  const session = catalog.history(1).items[0]
  assert.deepEqual([session.status, session.found, session.processed, session.succeeded, session.bytes, session.readBytes], ['partial', 1, 1, 0, 7, 0])
  assert.equal(catalog.scanErrors(session.id, 1).items[0].code, 'ENOENT')
  assert.equal(catalog.files({ ...query, search: 'vanishes.txt' }).items[0].hash, sha('missing'))
  assert.equal(catalog.files({ ...query, search: 'known.txt' }).items[0].status, 'available')
  assert.equal(catalog.files({ ...query, search: 'late.txt' }).total, 0)
  assert.deepEqual([snapshots.at(-1)?.filePercent, snapshots.at(-1)?.bytePercent], [100, 100])
})

test('preserves the catalog if the root is replaced after inventory', async t => {
  const { root, base, database, db, directory, catalog, scans, scan } = await fixture(t)
  const target = join(root, 'known.txt')
  await writeFile(target, 'indexed')
  await scan()
  let replaced = false
  await runScans(scans, new Inventory(db), {
    databasePath: database, excludedDatabases: [database], roots: [directory],
    mode: 'incremental', concurrency: 1, startedAt: Date.now(), cancel: new SharedArrayBuffer(4),
  }, new AbortController().signal, progress => {
    if (progress.phase === 'indexing' && progress.processed === 0 && !replaced) {
      renameSync(root, join(base, 'offline'))
      mkdirSync(root)
      writeFileSync(target, 'unrelated')
      replaced = true
    }
  })
  const session = catalog.history(1).items[0]
  assert.deepEqual([session.status, session.found, session.processed], ['failed', 1, 0])
  assert.equal(catalog.files(query).items[0].hash, sha('indexed'))
})

test('rechecks missing candidates that appear after inventory', async t => {
  const { root, database, db, directory, catalog, scans, scan } = await fixture(t)
  const target = join(root, 'known.txt')
  await writeFile(target, 'known')
  await scan()
  await rm(target)
  let restored = false
  await runScans(scans, new Inventory(db), {
    databasePath: database, excludedDatabases: [database], roots: [directory],
    mode: 'incremental', concurrency: 1, startedAt: Date.now(), cancel: new SharedArrayBuffer(4),
  }, new AbortController().signal, progress => {
    if (progress.phase === 'indexing' && !restored) {
      writeFileSync(target, 'restored')
      restored = true
    }
  })
  assert.equal(catalog.history(1).items[0].missing, 0)
  assert.equal(catalog.files(query).items[0].status, 'available')
})
