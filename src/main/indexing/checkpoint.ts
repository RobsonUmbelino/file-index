import type { ScanMode, ScanProgress, ScanStatus } from '../../shared/contracts'
import type { SessionMetrics } from '../database/scans'

export const Stop = { cancel: 1, pause: 2 } as const

export interface ScanRoot { id: number; path: string }
export interface RootIdentity { dev: string; ino: string }

export interface RootBookmark {
  root: ScanRoot
  id: number
  identity?: RootIdentity
  status: ScanStatus
  phase: ScanProgress['phase']
  found: number
  foundBytes: number
  foundDirectories: number
  plannedHashBytes: number
  plannedHashFiles: number
  readBytes: number
  counters: SessionMetrics
  surveyed: boolean
  finished: boolean
}

export interface ScanCheckpoint {
  roots: ScanRoot[]
  states: RootBookmark[]
  mode: ScanMode
  progress: ScanProgress & { pausedAt: number }
}
