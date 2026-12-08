import { Worker } from 'node:worker_threads'
import type { Requests } from '../shared/contracts'

export type DuplicateRequest = 'duplicates' | 'duplicateMembers' | 'duplicateSummary'
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }

export class DuplicatesReader {
  private worker?: Worker
  private sequence = 0
  private pending = new Map<number, Pending>()

  constructor(private readonly workerPath: string, private readonly databasePath: string) {}

  request<K extends DuplicateRequest>(method: K, ...args: Requests[K][0]): Promise<Requests[K][1]> {
    const worker = this.worker ?? this.start()
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: value => resolve(value as Requests[K][1]), reject })
      try {
        worker.postMessage({ id, method, args })
      } catch (error) {
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  async close() {
    const worker = this.worker
    if (worker) {
      this.disconnect(worker, new Error('A consulta de duplicados foi encerrada.'))
      await worker.terminate()
    }
  }

  private start() {
    const worker = new Worker(this.workerPath, { workerData: this.databasePath })
    worker.on('message', ({ id, value, error }: { id: number; value?: unknown; error?: string }) => {
      const pending = this.pending.get(id)
      this.pending.delete(id)
      if (error) pending?.reject(new Error(error))
      else pending?.resolve(value)
    })
    worker.on('error', error => this.disconnect(worker, error))
    worker.on('exit', () => this.disconnect(worker, new Error('A consulta de duplicados foi interrompida.')))
    this.worker = worker
    return worker
  }

  private disconnect(worker: Worker, error: Error) {
    if (this.worker !== worker) return
    this.worker = undefined
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
  }
}
