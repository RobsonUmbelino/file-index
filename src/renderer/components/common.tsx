import { ChevronLeft, ChevronRight, CircleAlert, FolderOpen, type LucideIcon } from 'lucide-react'
import type { Page, ScanStatus } from '../../shared/contracts'
import type { DuplicateStatus } from '../../shared/duplicates'
import { duplicateStatusLabels, number, scanLabels } from '@/lib/utils'
import { Button } from './ui/button'

export function Empty({ icon: Icon = FolderOpen, title, description, action }: {
  icon?: LucideIcon; title: string; description: string; action?: React.ReactNode
}) {
  return <div className="empty-state">
    <div className="empty-icon"><Icon size={23} strokeWidth={1.7} /></div>
    <div><h3>{title}</h3><p>{description}</p></div>
    {action}
  </div>
}

export function Status({ value }: { value: DuplicateStatus | ScanStatus | null }) {
  if (!value) return <span className="status status-neutral"><i />Nunca indexado</span>
  const labels = { ...scanLabels, ...duplicateStatusLabels }
  return <span className={`status status-${value}`}><i />{labels[value]}</span>
}

export function Pagination({ data, onPage }: { data: Page<unknown>; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize))
  const start = data.total ? (data.page - 1) * data.pageSize + 1 : 0
  return <div className="pagination">
    <span>{number(start)}–{number(Math.min(data.page * data.pageSize, data.total))} de {number(data.total)}</span>
    <div>
      <Button variant="outline" size="icon" aria-label="Página anterior" disabled={data.page === 1} onClick={() => onPage(data.page - 1)}><ChevronLeft size={16} /></Button>
      <span>Página {number(data.page)} de {number(pages)}</span>
      <Button variant="outline" size="icon" aria-label="Próxima página" disabled={data.page === pages} onClick={() => onPage(data.page + 1)}><ChevronRight size={16} /></Button>
    </div>
  </div>
}

export function InlineError({ message }: { message: string }) {
  return <div className="notice error-notice" role="alert"><CircleAlert size={18} />{message}</div>
}
