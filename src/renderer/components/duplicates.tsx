import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, CircleAlert, Copy, Files, HardDrive, Layers3, RefreshCw } from 'lucide-react'
import type { Directory, Page } from '../../shared/contracts'
import type { DuplicateFile, DuplicateGroup, DuplicatePage, DuplicateQuery, DuplicateSort } from '../../shared/duplicates'
import { bytes, date, errorMessage, number } from '@/lib/utils'
import { DuplicateFilters } from './duplicate-filters'
import { Empty, InlineError, Pagination, Status } from './common'
import { FileDetails } from './files'
import { Button } from './ui/button'

const api = window.fileIndex
const groupKey = (group: DuplicateGroup) => group.size + ':' + group.hash

const orders: Record<DuplicateSort, string> = {
  surplusDesc: 'Maior espaço excedente', surplusAsc: 'Menor espaço excedente',
  sizeDesc: 'Maior tamanho individual', sizeAsc: 'Menor tamanho individual',
  copies: 'Mais cópias', directories: 'Mais pastas distintas',
}

export function DuplicatesView({ directories, query, onQuery, revision, scanning, run }: {
  directories: Directory[]; query: DuplicateQuery; onQuery: (query: DuplicateQuery) => void
  revision: number; scanning: boolean; run: (action: () => Promise<unknown>, success?: string) => void
}) {
  const [data, setData] = useState<DuplicatePage>()
  const [refresh, setRefresh] = useState(0)
  const [error, setError] = useState('')
  const [resolved, setResolved] = useState<{ query: DuplicateQuery; revision: number; refresh: number }>()
  const [expanded, setExpanded] = useState<string>()
  const [selected, setSelected] = useState<DuplicateFile>()
  const busy = !resolved || resolved.query !== query || resolved.revision !== revision || resolved.refresh !== refresh

  useEffect(() => {
    let live = true
    api.duplicates(query).then(result => {
      if (!live) return
      setData(result)
      setError('')
      setExpanded(current => result.items.some(group => groupKey(group) === current) ? current : undefined)
    }).catch(cause => {
      if (live) setError(errorMessage(cause))
    }).finally(() => {
      if (live) setResolved({ query, revision, refresh })
    })
    return () => { live = false }
  }, [query, revision, refresh])

  const summary = data?.summary
  const stats = [
    { label: 'Grupos', value: summary && number(summary.groups), icon: Layers3, color: 'violet' },
    { label: 'Arquivos nos grupos', value: summary && number(summary.files), icon: Files, color: 'blue' },
    { label: 'Cópias excedentes', value: summary && number(summary.copies), icon: Copy, color: 'violet' },
    { label: 'Tamanho total', value: summary && bytes(summary.totalBytes), icon: HardDrive, color: 'blue' },
    { label: 'Espaço recuperável estimado', value: summary && bytes(summary.surplusBytes), icon: HardDrive, color: 'mint' },
  ]
  const includeMissing = query.includeMissing || query.status === 'missing'

  return <>
    <section className="stats duplicate-stats" aria-label="Resumo de duplicados">
      {stats.map(({ label, value, icon: Icon, color }) => <div className="stat panel" key={label}>
        <div className={`stat-icon ${color}`}><Icon size={18} /></div>
        <div><div className="stat-label">{label}</div><div className="stat-value">{value ?? '—'}</div></div>
      </div>)}
    </section>
    <div className="duplicate-notes">
      <p>Os resultados refletem a última indexação. A disponibilidade física pode ter mudado.</p>
      <p>O espaço recuperável é uma estimativa lógica. Hard links e compactação podem alterar o espaço físico liberado.</p>
      {scanning && <div className="duplicate-warning" role="status"><CircleAlert size={16} /> Indexação em andamento. Os resultados podem estar incompletos.</div>}
    </div>
    <DuplicateFilters directories={directories} query={query} onChange={onQuery} busy={busy} />
    <section className="panel" aria-busy={busy}>
      <div className="panel-heading duplicate-heading">
        <h2>Grupos de duplicados</h2>
        <div className="actions">
          <select aria-label="Ordenar grupos" value={query.sort} disabled={busy} onChange={event =>
            onQuery({ ...query, page: 1, sort: event.target.value as DuplicateSort })}>
            {Object.entries(orders).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={15} /> Atualizar</Button>
        </div>
      </div>
      {busy ? <p className="loading" role="status">Consultando duplicados…</p> : error ? <InlineError message={error} /> : data?.items.length ? <>
        <ul className="duplicate-groups">
          {data.items.map(group => {
            const key = groupKey(group)
            const open = expanded === key
            return <li key={key}>
              <button className="duplicate-group-button" aria-expanded={open} onClick={() => setExpanded(open ? undefined : key)}>
                {open ? <ChevronDown size={17} /> : <ChevronRight size={17} />}
                <span className="duplicate-group-title"><strong>{number(group.files)} arquivos idênticos</strong><code title={group.hash}>{group.hash}</code></span>
                <span className="duplicate-group-detail"><strong>{bytes(group.size)}</strong><small>por arquivo</small></span>
                <span className="duplicate-group-detail"><strong>{bytes(group.totalBytes)}</strong><small>no grupo</small></span>
                <span className="duplicate-group-detail"><strong>{number(group.copies)} excedentes</strong><small>{bytes(group.surplusBytes)} recuperáveis</small></span>
                <span className="duplicate-group-detail"><strong>{number(group.directories)} {group.directories === 1 ? 'pasta' : 'pastas'}</strong><small>{number(group.units)} {group.units === 1 ? 'unidade' : 'unidades'}</small></span>
              </button>
              {open && <DuplicateMembers group={group} includeMissing={includeMissing} onDetails={setSelected} />}
            </li>
          })}
        </ul>
        <Pagination data={data} onPage={page => onQuery({ ...query, page })} />
      </> : <Empty icon={Copy} title="Nenhum grupo encontrado" description="Confira os filtros e os arquivos já indexados." />}
    </section>
    {selected && <FileDetails file={selected} run={run} close={() => setSelected(undefined)} />}
  </>
}

function DuplicateMembers({ group, includeMissing, onDetails }: {
  group: DuplicateGroup; includeMissing: boolean; onDetails: (file: DuplicateFile) => void
}) {
  const [page, setPage] = useState(1)
  const [data, setData] = useState<Page<DuplicateFile>>()
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    api.duplicateMembers({ size: group.size, hash: group.hash }, includeMissing, page).then(result => {
      if (live) { setData(result); setError('') }
    }).catch(cause => { if (live) setError(errorMessage(cause)) })
    return () => { live = false }
  }, [group.size, group.hash, includeMissing, page])
  if (error) return <InlineError message={error} />
  if (!data) return <p className="loading">Carregando arquivos do grupo…</p>
  if (!data.items.length) return <p className="loading">O grupo mudou. Atualize a consulta.</p>
  return <div className="duplicate-members">
    <ul>{data.items.map(file => <li key={file.id}>
      <div className="duplicate-member-heading">
        <button className="file-entry" onClick={() => onDetails(file)}><span>{file.name}</span><small title={file.absolutePath}>{file.absolutePath}</small></button>
        <Status value={file.status} />
        <Button variant="outline" size="sm" onClick={() => onDetails(file)}>Detalhes e ações</Button>
      </div>
      <dl className="duplicate-file-data">
        <div><dt>Origem</dt><dd title={file.directoryPath}>{file.directoryPath}</dd></div>
        <div><dt>Unidade</dt><dd>{file.unit}</dd></div>
        <div><dt>Extensão</dt><dd>{file.extension ? '.' + file.extension : 'Sem extensão'}</dd></div>
        <div><dt>Tamanho</dt><dd>{bytes(file.size)}</dd></div>
        <div><dt>Criação</dt><dd>{date(file.createdAt)}</dd></div>
        <div><dt>Modificação</dt><dd>{date(file.modifiedAt)}</dd></div>
        <div><dt>Última indexação</dt><dd>{date(file.lastIndexedAt)}</dd></div>
      </dl>
    </li>)}</ul>
    {data.total > data.pageSize && <Pagination data={data} onPage={setPage} />}
  </div>
}
