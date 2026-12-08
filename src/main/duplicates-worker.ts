import Database from 'better-sqlite3'
import { parentPort, workerData } from 'node:worker_threads'
import type { Requests } from '../shared/contracts'
import type { DuplicateRequest } from './duplicates-reader'
import { Duplicates } from './database/duplicates'

type Message = { [K in DuplicateRequest]: { id: number; method: K; args: Requests[K][0] } }[DuplicateRequest]

const db = new Database(workerData as string, { readonly: true, fileMustExist: true })
db.pragma('busy_timeout = 5000')
db.pragma('temp_store = FILE')
db.pragma('temp.cache_size = -4096')
const catalog = new Duplicates(db)
const port = parentPort!
port.on('message', (message: Message) => {
  try {
    let value
    switch (message.method) {
      case 'duplicates': value = catalog.list(...message.args); break
      case 'duplicateMembers': value = catalog.members(...message.args); break
      case 'duplicateSummary': value = catalog.summary(); break
    }
    port.postMessage({ id: message.id, value })
  } catch (error) {
    port.postMessage({ id: message.id, error: error instanceof Error ? error.message : String(error) })
  }
})
