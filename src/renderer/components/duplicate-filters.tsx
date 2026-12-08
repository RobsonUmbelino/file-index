import { Filter } from 'lucide-react'
import type { Directory } from '../../shared/contracts'
import { storageUnit, type DuplicateQuery, type DuplicateRelation, type DuplicateStatus } from '../../shared/duplicates'
import { duplicateStatusLabels } from '@/lib/utils'
import { Button } from './ui/button'

const megabyte = 1024 ** 2

export const initialDuplicates: DuplicateQuery = { page: 1, sort: 'surplusDesc', includeMissing: false }

export function DuplicateFilters({ directories, query, onChange, busy }: {
  directories: Directory[]; query: DuplicateQuery; onChange: (query: DuplicateQuery) => void; busy: boolean
}) {
  const units = [...new Set(directories.map(root => storageUnit(root.path)))].sort()
  const { page, sort, ...filters } = query
  const count = Object.values(filters).filter(value => value !== undefined && value !== false).length
  return <details className="panel duplicate-filters">
    <summary><Filter size={17} /> Pesquisar e filtrar{count > 0 && <span> · {count} ativos</span>}</summary>
    <form key={JSON.stringify(filters)} onSubmit={event => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      const text = (key: string) => String(form.get(key) ?? '').trim()
      const integer = (key: string) => text(key) ? Number(text(key)) : undefined
      const size = (key: string) => text(key) ? Math.round(Number(text(key)) * megabyte) : undefined
      const extension = text('extension')
      onChange({
        page: 1, sort, includeMissing: form.has('includeMissing'),
        name: text('name') || undefined, path: text('path') || undefined, hash: text('hash') || undefined,
        extension: extension === '.' ? '' : extension || undefined,
        directoryId: integer('directory'), unit: text('unit') || undefined,
        minSize: size('minSize'), maxSize: size('maxSize'), minSurplus: size('minSurplus'),
        minCopies: integer('minCopies'), status: (text('status') || undefined) as DuplicateStatus | undefined,
        folders: (text('folders') || undefined) as DuplicateRelation | undefined,
        units: (text('units') || undefined) as DuplicateRelation | undefined,
      })
    }}>
      <div className="duplicate-filter-grid">
        <label>Nome do arquivo<input name="name" maxLength={1024} defaultValue={query.name} /></label>
        <label>Caminho<input name="path" maxLength={1024} defaultValue={query.path} /></label>
        <label>Extensão<input name="extension" maxLength={1024} placeholder=".pdf ou apenas . para sem extensão" defaultValue={query.extension === '' ? '.' : query.extension} /></label>
        <label>Hash SHA-256<input name="hash" maxLength={64} pattern="[0-9A-Fa-f]{1,64}" placeholder="Hash completo ou início" defaultValue={query.hash} /></label>
        <label>Diretório de origem<select name="directory" defaultValue={query.directoryId ?? ''}>
          <option value="">Todos</option>
          {directories.map(root => <option key={root.id} value={root.id}>{root.path}</option>)}
        </select></label>
        <label>Unidade<select name="unit" defaultValue={query.unit ?? ''}>
          <option value="">Todas</option>
          {units.map(unit => <option key={unit} value={unit}>{unit}</option>)}
        </select></label>
        <label>Tamanho mínimo (MB)<input type="number" name="minSize" min={0} step="any" defaultValue={query.minSize === undefined ? '' : query.minSize / megabyte} /></label>
        <label>Tamanho máximo (MB)<input type="number" name="maxSize" min={0} step="any" defaultValue={query.maxSize === undefined ? '' : query.maxSize / megabyte} /></label>
        <label>Mínimo de cópias excedentes<input type="number" name="minCopies" min={1} step={1} defaultValue={query.minCopies} /></label>
        <label>Espaço excedente mínimo (MB)<input type="number" name="minSurplus" min={0} step="any" defaultValue={query.minSurplus === undefined ? '' : query.minSurplus / megabyte} /></label>
        <label>Situação<select name="status" defaultValue={query.status ?? ''}>
          <option value="">Todas</option>
          {Object.entries(duplicateStatusLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Pastas<select name="folders" defaultValue={query.folders ?? ''}>
          <option value="">Todas</option><option value="same">Duas ou mais na mesma pasta</option><option value="different">Em pastas diferentes</option>
        </select></label>
        <label>Unidades no grupo<select name="units" defaultValue={query.units ?? ''}>
          <option value="">Todas</option><option value="same">Duas ou mais na mesma unidade</option><option value="different">Em unidades diferentes</option>
        </select></label>
      </div>
      <div className="duplicate-filter-footer">
        <label><input type="checkbox" name="includeMissing" defaultChecked={query.includeMissing} /> Incluir arquivos confirmados como ausentes</label>
        <div className="actions">
          <Button variant="ghost" onClick={event => {
            event.currentTarget.form?.reset()
            onChange({ ...initialDuplicates, sort })
          }}>Limpar filtros</Button>
          <Button type="submit" disabled={busy}>Aplicar filtros</Button>
        </div>
      </div>
    </form>
  </details>
}
