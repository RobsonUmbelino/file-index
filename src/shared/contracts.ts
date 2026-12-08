import type { DuplicateFile, DuplicateKey, DuplicatePage, DuplicateQuery, DuplicateSummary } from './duplicates'

export type FileStatus = 'available' | 'missing' | 'error'
export type ScanStatus = 'running' | 'paused' | 'completed' | 'partial' | 'failed' | 'cancelled'
export type ScanMode = 'incremental' | 'full'
export type Theme = 'light' | 'dark' | 'system'

export interface Settings {
  concurrency: number
  theme: Theme
  databasePath: string
}

export interface Directory {
  id: number
  path: string
  addedAt: number
  fileCount: number
  totalBytes: number
  lastScanAt: number | null
  lastScanStatus: ScanStatus | null
}

export interface Dashboard {
  directories: number
  files: number
  bytes: number
  errors: number
  lastScanAt: number | null
}

export interface IndexedFile {
  id: number
  directoryId: number
  directoryPath: string
  name: string
  extension: string
  absolutePath: string
  relativePath: string
  size: number | null
  createdAt: number | null
  modifiedAt: number | null
  hash: string | null
  firstIndexedAt: number
  lastIndexedAt: number
  hashedAt: number | null
  status: FileStatus
}

export interface FileQuery {
  search: string
  directoryId?: number
  extension?: string
  status?: FileStatus
  sort: 'name' | 'size' | 'modifiedAt'
  direction: 'asc' | 'desc'
  page: number
}

export interface FilePage {
  items: IndexedFile[]
  total: number
  page: number
  pageSize: number
}

export interface ScanCounters {
  processed: number
  bytes: number
  added: number
  changed: number
  missing: number
  errors: number
}

export interface ScanSession extends ScanCounters {
  id: number
  directoryId: number | null
  directoryPath: string
  mode: ScanMode
  status: ScanStatus
  startedAt: number
  finishedAt: number | null
  phase: 'inventory' | 'indexing' | null
  found: number | null
  foundBytes: number | null
  foundDirectories: number | null
  succeeded: number | null
  unchanged: number | null
  indexedBytes: number | null
  readBytes: number | null
}

export interface ScanError {
  path: string
  code: string
  message: string
}

export interface ActiveFile {
  path: string
  name: string
  size: number
  readBytes: number
}

export interface ScanProgress extends ScanCounters {
  pausedAt?: number
  phase: 'inventory' | 'indexing'
  finalizing: boolean
  found: number
  foundBytes: number
  foundDirectories: number
  succeeded: number
  unchanged: number
  indexedBytes: number
  readBytes: number
  filePercent: number | null
  bytePercent: number | null
  speed: number
  remainingSeconds: number | null
  activeFiles: ActiveFile[]
  revision: number
  catalogRevision: number
  directoryPath: string
  directoryIndex: number
  directoryCount: number
  startedAt: number
}

export interface Page<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

export interface Requests {
  dashboard: [[], Dashboard]
  directories: [[], Directory[]]
  addDirectories: [[], Directory[]]
  removeDirectory: [[id: number], void]
  files: [[query: FileQuery], FilePage]
  duplicates: [[query: DuplicateQuery], DuplicatePage]
  duplicateMembers: [[key: DuplicateKey, includeMissing: boolean, page: number], Page<DuplicateFile>]
  duplicateSummary: [[], DuplicateSummary]
  extensions: [[directoryId?: number], string[]]
  openFile: [[id: number], void]
  revealFile: [[id: number], void]
  copyFile: [[id: number, field: 'path' | 'hash'], void]
  history: [[page: number], Page<ScanSession>]
  scanErrors: [[id: number, page: number], Page<ScanError>]
  settings: [[], Settings]
  saveSettings: [[settings: Pick<Settings, 'concurrency' | 'theme'>], Settings]
  startScan: [[directoryId: number | null, mode: ScanMode], void]
  cancelScan: [[], void]
  pauseScan: [[], void]
  resumeScan: [[], void]
  scanProgress: [[], ScanProgress | null]
}

export type FileIndexApi = {
  [K in keyof Requests]: (...args: Requests[K][0]) => Promise<Requests[K][1]>
} & {
  onScanProgress: (listener: (progress: ScanProgress | null) => void) => () => void
}

export const requestChannel = (name: keyof Requests) => `fileindex:${name}`
export const progressChannel = 'fileindex:scan-progress'
