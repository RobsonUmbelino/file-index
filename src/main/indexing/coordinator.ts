import { Worker } from 'node:worker_threads'
import type { ScanMode, ScanProgress } from '../../shared/contracts'
import { Catalog } from '../database/catalog'
import { Scans } from '../database/scans'
import { initialProgress, type ScanJob } from './run'
import { Stop, type ScanCheckpoint, type ScanRoot } from './checkpoint'

export class ScanCoordinator {
  private worker?: Worker
  private cancelFlag?: Int32Array
  progress: ScanProgress | null = null
  settled: Promise<void> = Promise.resolve()

  constructor(
    private readonly workerPath: string,
    private readonly catalog: Catalog,
    private readonly scans: Scans,
    private readonly publish: (progress: ScanProgress | null) => void,
    private readonly report: (message: string) => void,
    private readonly excludedDatabases: string[] = [],
  ) {
    this.progress = scans.paused()?.progress ?? null
  }

  get running() { return Boolean(this.worker) }
  get busy() { return this.running || Boolean(this.progress?.pausedAt) }

  start(id: number | null, mode: ScanMode) {
    if (this.busy) throw new Error('Já existe uma indexação em andamento ou pausada.')
    const roots = this.catalog.scanRoots(id)
    if (!roots.length) throw new Error('Cadastre um diretório para iniciar.')
    this.launch(roots, mode)
  }

  resume() {
    if (this.running) throw new Error('Já existe uma indexação em andamento.')
    const saved = this.scans.paused()
    if (!saved) throw new Error('Não há indexação pausada para continuar.')
    this.launch(saved.roots, saved.mode, saved)
  }

  async pause() {
    if (!this.worker) return
    this.stop(Stop.pause)
    await this.settled
  }

  private launch(roots: ScanRoot[], mode: ScanMode, resume?: ScanCheckpoint) {
    const { databasePath, concurrency } = this.catalog.settings()
    const cancel = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)
    const startedAt = resume
      ? Date.now() - Math.max(0, resume.progress.pausedAt - resume.progress.startedAt)
      : Date.now()
    const job: ScanJob = { databasePath, roots, concurrency, mode, cancel, startedAt, resume,
      excludedDatabases: [databasePath, ...this.excludedDatabases] }
    const worker = new Worker(this.workerPath, { workerData: job })
    this.worker = worker
    this.cancelFlag = new Int32Array(cancel)
    worker.on('message', (result: { progress?: ScanProgress; error?: string }) => {
      if (result.progress) this.update(result.progress)
      if (result.error) this.report(result.error)
    })
    worker.on('error', error => this.report(error.message))
    this.settled = new Promise(resolve => worker.once('exit', () => {
      let progress: ScanProgress | null = null
      try {
        this.scans.interrupt()
        progress = this.scans.paused()?.progress ?? null
      } catch (error) {
        this.report(error instanceof Error ? error.message : String(error))
      } finally {
        this.worker = undefined
        this.cancelFlag = undefined
        this.update(progress)
        resolve()
      }
    }))
    this.update(resume ? { ...resume.progress, startedAt, pausedAt: undefined } : initialProgress(job))
  }

  cancel() {
    if (this.worker) this.stop(Stop.cancel)
    else if (this.progress?.pausedAt) {
      this.scans.cancelPaused()
      this.update(null)
    }
  }

  private stop(mode: number) {
    if (this.worker && this.cancelFlag && Atomics.compareExchange(this.cancelFlag, 0, 0, mode) === 0) {
      this.worker.postMessage('stop')
    }
  }

  private update(progress: ScanProgress | null) {
    this.progress = progress
    this.publish(progress)
  }
}
