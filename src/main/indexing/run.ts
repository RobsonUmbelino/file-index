import type { BigIntStats } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, extname, relative, sep } from 'node:path'
import { performance } from 'node:perf_hooks'
import type { ActiveFile, ScanError, ScanMode, ScanProgress, ScanStatus } from '../../shared/contracts'
import { emptyCounters, ScanCancelled, Scans, type Observation, type SessionMetrics } from '../database/scans'
import { pathKey, validateDirectory } from '../filesystem/paths'
import { walk } from '../filesystem/walk'
import { WorkEstimate } from './estimate'
import { hashFile } from './hash'
import { Inventory, type Entry } from './inventory'
import { Stop, type RootBookmark, type RootIdentity, type ScanCheckpoint, type ScanRoot } from './checkpoint'

export interface ScanJob {
  databasePath: string
  excludedDatabases: string[]
  roots: ScanRoot[]
  mode: ScanMode
  concurrency: number
  startedAt: number
  cancel: SharedArrayBuffer
  resume?: ScanCheckpoint
}

interface RootScan extends RootBookmark {
  entries: Entry[]
  errors: ScanError[]
  observations: Observation[]
  dirty: boolean
}

export function initialProgress(job: ScanJob): ScanProgress {
  return {
    ...emptyCounters(),
    phase: 'inventory', finalizing: false, found: 0, foundBytes: 0, foundDirectories: 0,
    readBytes: 0, filePercent: null, bytePercent: null, speed: 0, remainingSeconds: null,
    activeFiles: [], revision: 0, catalogRevision: 0, directoryPath: job.roots[0].path, directoryIndex: 1,
    directoryCount: job.roots.length, startedAt: job.startedAt,
  }
}

function readError(path: string, error: unknown): ScanError {
  const cause = error as NodeJS.ErrnoException
  const code = cause.code ?? 'READ_ERROR'
  const messages: Record<string, string> = {
    EACCES: 'Acesso negado.',
    EPERM: 'A operação não foi permitida pelo sistema.',
    ENOENT: 'O caminho deixou de estar acessível.',
    EIO: 'Falha de leitura da unidade.',
    EBUSY: 'O arquivo está em uso.',
    ENOTDIR: 'O caminho deixou de ser um diretório.',
  }
  return { path, code, message: messages[code] ?? cause.message ?? String(error) }
}

function reusable(mode: ScanMode, previous: ReturnType<Scans['previous']>, info: BigIntStats) {
  return Boolean(mode === 'incremental' && previous?.hash && !previous.readError &&
    previous.size === Number(info.size) && previous.modifiedAt === Number(info.mtimeNs) / 1e6)
}

async function checkRoot(path: string, expected?: RootIdentity) {
  await validateDirectory(path)
  const current = await lstat(path, { bigint: true })
  const identity = { dev: String(current.dev), ino: String(current.ino) }
  if (!current.isDirectory() || (expected && (identity.dev !== expected.dev || identity.ino !== expected.ino))) {
    throw new Error('A unidade ou o diretório foi substituído durante a indexação.')
  }
  return identity
}

export async function runScans(scans: Scans, inventory: Inventory, job: ScanJob, signal: AbortSignal, publish: (progress: ScanProgress) => void) {
  const cancel = new Int32Array(job.cancel)
  const active = () => Atomics.load(cancel, 0) === 0 && !signal.aborted
  const pausing = () => Atomics.load(cancel, 0) === Stop.pause
  const states: RootScan[] = (job.resume?.states ?? []).map(state => ({
    ...state, entries: [], errors: [], observations: [], dirty: false,
  }))
  const hashing = new Map<string, ActiveFile & { plannedSize: number }>()
  let estimator = new WorkEstimate()
  let current: RootScan | undefined
  let phase: ScanProgress['phase'] = job.resume?.progress.phase ?? 'inventory'
  let finalizing = false
  let revision = 0
  let catalogRevision = 0
  let plannedHashBytes = 0
  let plannedHashFiles = 0
  let plannedReuseFiles = 0
  const databaseKey = (path: string) => process.platform === 'win32' ? pathKey(path).toLowerCase() : pathKey(path)
  const databases = new Set(job.excludedDatabases.flatMap(path => ['', '-wal', '-shm', '-journal'].map(suffix => databaseKey(path + suffix))))
  const backups = job.excludedDatabases.map(path => databaseKey(dirname(path)) + sep + 'backups' + sep)
  const excluded = (path: string) => {
    const key = databaseKey(path)
    return databases.has(key) || backups.some(prefix => key.startsWith(prefix))
  }

  if (job.resume) {
    for (const state of states) {
      if (!active()) return
      if (!state.finished && state.surveyed && state.status !== 'failed') {
        try {
          await checkRoot(state.root.path, state.identity)
        } catch {
          throw new Error(`Não foi possível retomar. Reconecte ou libere o acesso ao diretório: ${state.root.path}`)
        }
      }
    }
    if (!active()) return
    scans.clearPause()
    for (const state of states) {
      if (!state.surveyed || state.finished) continue
      const plan = inventory.pending(state.id)
      state.plannedHashBytes = plan.hashBytes
      state.plannedHashFiles = plan.hashFiles
      plannedHashBytes += plan.hashBytes
      plannedHashFiles += plan.hashFiles
      plannedReuseFiles += plan.reuseFiles
    }
  }

  const flush = (state: RootScan) => {
    if (!state.dirty) return
    if (state.entries.length) inventory.add(state.id, state.entries)
    state.counters = scans.writeBatch(state.id, state.root.id, state.observations, state.errors, state.counters, state)
    if (state.observations.length) catalogRevision++
    state.entries = []
    state.observations = []
    state.errors = []
    state.dirty = false
    revision++
  }

  const record = (state: RootScan, path: string, error: unknown, status: ScanStatus = 'partial') => {
    state.status = status
    state.errors.push(readError(path, error))
    state.dirty = true
    if (state.errors.length >= 128) flush(state)
  }

  const readProgress = () => {
    const progress = initialProgress(job)
    progress.phase = phase
    progress.finalizing = finalizing
    progress.revision = revision
    progress.catalogRevision = catalogRevision
    if (current) {
      progress.directoryPath = current.root.path
      progress.directoryIndex = states.indexOf(current) + 1
    }
    for (const state of states) {
      for (const key of Object.keys(state.counters) as (keyof SessionMetrics)[]) progress[key] += state.counters[key]
      progress.found += state.found
      progress.foundBytes += state.foundBytes
      progress.foundDirectories += state.foundDirectories
      progress.readBytes += state.readBytes
      progress.errors += state.errors.length
      for (const observation of state.observations) {
        progress.processed++
        progress.bytes += observation.plannedSize
        if (observation.error) progress.errors++
      }
    }
    if (phase === 'indexing') {
      let inFlightBytes = 0
      for (const { plannedSize, ...file } of hashing.values()) {
        progress.bytes += Math.min(plannedSize, file.readBytes)
        inFlightBytes += file.size - file.readBytes
        progress.activeFiles.push(file)
      }
      // Zero-byte plans complete when all their entries have been attempted.
      progress.filePercent = progress.found ? Math.min(100, 100 * progress.processed / progress.found) : 100
      progress.bytePercent = progress.foundBytes ? Math.min(100, 100 * progress.bytes / progress.foundBytes) : progress.filePercent
      Object.assign(progress, estimator.sample(progress.readBytes, hashing.size > 0,
        plannedHashBytes + inFlightBytes, plannedHashFiles + hashing.size, plannedReuseFiles, job.concurrency))
      if (finalizing || progress.processed === progress.found) progress.remainingSeconds = null
    }
    return progress
  }
  const snapshot = () => publish(readProgress())

  const timer = setInterval(() => {
    if (current && !current.finished) flush(current)
    snapshot()
  }, 350)

  const survey = async (state: RootScan) => {
    const path = state.root.path
    try {
      state.identity = await checkRoot(path)
      for await (const file of walk(path, signal, (file, error) => record(state, file, error), () => {
        state.foundDirectories++
        state.dirty = true
      })) {
        if (!active()) break
        if (excluded(file)) continue
        try {
          const info = await lstat(file, { bigint: true })
          if (!info.isFile()) throw new Error('O arquivo mudou de tipo durante o levantamento.')
          const size = Number(info.size)
          const needsHash = reusable(job.mode, scans.previous(pathKey(file)), info) ? 0 : 1
          state.entries.push({ path: file, size, needsHash })
          state.found++
          state.foundBytes += size
          state.dirty = true
          plannedHashBytes += needsHash * size
          plannedHashFiles += needsHash
          plannedReuseFiles += 1 - needsHash
          state.plannedHashBytes += needsHash * size
          state.plannedHashFiles += needsHash
        } catch (error) {
          if (active()) record(state, file, error)
        }
        if (state.entries.length >= 128) flush(state)
      }
      if (active()) await checkRoot(path, state.identity)
    } catch (error) {
      if (active()) record(state, path, error, 'failed')
    }
  }

  const inspect = async (state: RootScan, entry: Entry) => {
    const path = entry.path
    const key = pathKey(path)
    const name = basename(path)
    const started = performance.now()
    const observation: Observation = {
      path, key, name, extension: extname(name).slice(1).toLowerCase(),
      relativePath: relative(state.root.path, path), hash: null, hashedAt: null, plannedSize: entry.size,
    }
    const releasePlan = () => {
      plannedHashBytes -= entry.needsHash * entry.size
      plannedHashFiles -= entry.needsHash
      plannedReuseFiles -= 1 - entry.needsHash
    }
    let planReleased = false
    let reused = false
    let file: (ActiveFile & { plannedSize: number }) | undefined
    try {
      const info = await lstat(path, { bigint: true })
      if (!info.isFile() || databaseKey(await realpath(path)) !== databaseKey(path)) {
        throw Object.assign(new Error('O arquivo mudou de tipo ou passou a usar um link.'), { code: 'ENTRY_CHANGED' })
      }
      observation.metadata = {
        size: Number(info.size), modifiedAt: Number(info.mtimeNs) / 1e6,
        createdAt: info.birthtimeNs > 0n ? Number(info.birthtimeMs) : null,
      }
      const previous = scans.previous(key)
      releasePlan()
      planReleased = true
      reused = reusable(job.mode, previous, info)
      if (reused) {
        observation.hash = previous!.hash
        observation.hashedAt = previous!.hashedAt
      } else {
        file = { path, name, plannedSize: entry.size, size: observation.metadata.size, readBytes: 0 }
        hashing.set(path, file)
        const inFlight = file
        observation.hash = await hashFile(path, info, signal, count => {
          inFlight.readBytes += count
          state.readBytes += count
          state.dirty = true
        })
        observation.hashedAt = Date.now()
      }
    } catch (error) {
      if (!active()) return
      observation.error = readError(path, error)
      if (state.status === 'completed') state.status = 'partial'
    } finally {
      if (!planReleased) releasePlan()
      hashing.delete(path)
    }
    if (!active() && !observation.hash) return
    estimator.attempt((performance.now() - started) / 1000, reused, file?.readBytes ?? 0)
    state.observations.push(observation)
    state.dirty = true
    if (state.observations.length >= 128) flush(state)
  }

  const reconcile = async (state: RootScan) => {
    inventory.resetMissing()
    let cursor = 0
    while (active() && state.status === 'completed') {
      const entries = scans.unseen(state.root.id, state.id, cursor)
      if (!entries.length) break
      const missing: number[] = []
      for (const entry of entries) {
        if (!active()) break
        if (excluded(entry.path)) continue
        try {
          await lstat(entry.path)
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code === 'ENOENT' || code === 'ENOTDIR') missing.push(entry.id)
          else record(state, entry.path, error)
        }
      }
      scans.confirmMissing(missing)
      cursor = entries[entries.length - 1].id
    }
  }

  const finish = (state: RootScan, status: ScanStatus) => {
    if (pausing()) return
    flush(state)
    try {
      state.counters = scans.finish(state.id, state.root.id, status, state.counters, active)
    } catch (error) {
      if (!(error instanceof ScanCancelled)) throw error
      if (pausing()) return
      state.counters = scans.finish(state.id, state.root.id, 'cancelled', state.counters, active)
    }
    state.finished = true
    revision++
    catalogRevision++
  }

  try {
    for (const [index, root] of job.roots.entries()) {
      if (!active() && states.length) break
      const saved = states[index]
      if (saved?.surveyed) continue
      if (saved) scans.resetSurvey(saved.id)
      current = {
        root, id: saved?.id ?? scans.begin(root, job.mode), phase: 'inventory', status: 'completed', counters: emptyCounters(),
        entries: [], errors: [], observations: [], dirty: true, finished: false,
        surveyed: false, found: 0, foundBytes: 0, foundDirectories: 0, readBytes: 0, plannedHashBytes: 0, plannedHashFiles: 0,
      }
      states[index] = current
      catalogRevision++
      if (active()) await survey(current)
      current.surveyed = active()
      flush(current)
    }
    if (!active()) return
    phase = 'indexing'
    estimator = new WorkEstimate()
    current = states.find(state => !state.finished) ?? states[0]
    snapshot()
    for (const state of states) {
      if (!active()) break
      if (state.finished) continue
      current = state
      state.phase = 'indexing'
      state.dirty = true
      flush(state)
      if (state.status !== 'failed') {
        try {
          await checkRoot(state.root.path, state.identity)
        } catch (error) {
          if (active()) record(state, state.root.path, error, 'failed')
        }
      }
      if (state.status === 'failed') {
        plannedHashBytes -= state.plannedHashBytes
        plannedHashFiles -= state.plannedHashFiles
        plannedReuseFiles -= state.found - state.counters.processed - state.plannedHashFiles
        finish(state, 'failed')
        continue
      }
      const entries = inventory.entries(state.id)
      const workers = Array.from({ length: job.concurrency }, async () => {
        while (active()) {
          const next = entries.next()
          if (next.done) return
          await inspect(state, next.value)
        }
      })
      const results = await Promise.allSettled(workers)
      for (const result of results) if (result.status === 'rejected') throw result.reason
      flush(state)
      if (active()) {
        finalizing = true
        try {
          if (state.identity && state.status === 'completed') {
            await checkRoot(state.root.path, state.identity)
            await reconcile(state)
            if (active()) await checkRoot(state.root.path, state.identity)
          }
        } catch (error) {
          if (active()) record(state, state.root.path, error, 'failed')
        } finally {
          finalizing = false
        }
      }
      finish(state, active() ? state.status : 'cancelled')
    }
  } finally {
    clearInterval(timer)
    if (pausing() && (states.some(state => !state.finished) || states.length < job.roots.length)) {
      for (const state of states) flush(state)
      const progress = { ...readProgress(), pausedAt: Date.now(), speed: 0, remainingSeconds: null, finalizing: false }
      scans.savePause({
        roots: job.roots, mode: job.mode, progress,
        states: states.map(({ entries, errors, observations, dirty, ...state }) => state),
      })
    } else {
      if (!active()) for (const state of states) if (!state.finished) finish(state, 'cancelled')
      snapshot()
    }
  }
}
