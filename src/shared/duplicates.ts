import type { FileStatus, IndexedFile, Page } from './contracts'

export type DuplicateStatus = FileStatus | 'offline'
export type DuplicateSort = 'surplusDesc' | 'surplusAsc' | 'sizeDesc' | 'sizeAsc' | 'copies' | 'directories'
export type DuplicateRelation = 'same' | 'different'

export interface DuplicateKey { hash: string; size: number }

export interface DuplicateQuery {
  page: number
  sort: DuplicateSort
  includeMissing: boolean
  name?: string
  path?: string
  extension?: string
  hash?: string
  directoryId?: number
  unit?: string
  minSize?: number
  maxSize?: number
  minCopies?: number
  minSurplus?: number
  status?: DuplicateStatus
  folders?: DuplicateRelation
  units?: DuplicateRelation
}

export interface DuplicateSummary {
  groups: number
  files: number
  copies: number
  totalBytes: number
  surplusBytes: number
}

export interface DuplicateGroup extends DuplicateKey {
  files: number
  copies: number
  totalBytes: number
  surplusBytes: number
  directories: number
  units: number
}

export type DuplicateFile = Omit<IndexedFile, 'status'> & { status: DuplicateStatus; unit: string }

export interface DuplicatePage extends Page<DuplicateGroup> {
  summary: DuplicateSummary
}

export function storageUnit(path: string) {
  const normalized = path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '')
  const drive = /^[a-z]:[\\/]/i.exec(normalized)
  if (drive) return drive[0].slice(0, 2).toUpperCase()
  const share = /^[\\]{2}([^\\/]+)[\\/]([^\\/]+)/.exec(normalized)
  return share ? '\\\\' + share[1].toLowerCase() + '\\' + share[2].toLowerCase() : '/'
}
