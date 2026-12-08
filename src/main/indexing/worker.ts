import { parentPort, workerData } from 'node:worker_threads'
import { openDatabase } from '../database/schema'
import { Scans } from '../database/scans'
import { runScans, type ScanJob } from './run'
import { Inventory } from './inventory'

async function main() {
  const port = parentPort!
  const job = workerData as ScanJob
  const controller = new AbortController()
  const cancel = () => controller.abort()
  port.on('message', cancel)
  try {
    const db = await openDatabase(job.databasePath, false)
    try {
      await runScans(new Scans(db), new Inventory(db), job, controller.signal, progress => port.postMessage({ progress }))
    } finally {
      db.close()
    }
  } catch (error) {
    port.postMessage({ error: error instanceof Error ? error.message : String(error) })
  } finally {
    port.off('message', cancel)
    port.close()
  }
}

void main()
