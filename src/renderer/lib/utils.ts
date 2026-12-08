import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import type { FileStatus, ScanStatus } from '../../shared/contracts'
import type { DuplicateStatus } from '../../shared/duplicates'

export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs))
export const number = (value: number) => new Intl.NumberFormat('pt-BR').format(value)
const dateFormatter = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
export const date = (value: number | null) => value === null ? '—' : dateFormatter.format(new Date(value))

export function bytes(value: number | null) {
  if (value === null) return '—'
  if (value < 1024) return `${number(value)} B`
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1)
  return `${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(value / 1024 ** index)} ${units[index]}`
}

export function duration(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  const minutes = Math.floor(seconds / 60)
  if (minutes >= 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`
  return minutes ? `${minutes} min ${seconds % 60} s` : `${seconds} s`
}

export const scanLabels: Record<ScanStatus, string> = {
  running: 'Em andamento', paused: 'Pausada', completed: 'Concluída', partial: 'Com erros', failed: 'Falhou', cancelled: 'Cancelada',
}
export const fileLabels: Record<FileStatus, string> = {
  available: 'Disponível', missing: 'Ausente', error: 'Com erro',
}
export const duplicateStatusLabels: Record<DuplicateStatus, string> = {
  ...fileLabels, offline: 'Unidade ou origem inacessível',
}
export const errorMessage = (cause: unknown) =>
  String(cause instanceof Error ? cause.message : cause).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
