import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, Copy, ExternalLink, FileText, FolderOpen, Search } from 'lucide-react'
import type { Directory, FilePage, FileQuery, IndexedFile } from '../../shared/contracts'
import type { DuplicateFile } from '../../shared/duplicates'
import { bytes, date, errorMessage, fileLabels, number } from '@/lib/utils'
import { Button } from './ui/button'
import { Dialog } from './ui/dialog'
import { Empty, InlineError, Pagination, Status } from './common'

const api = window.fileIndex
const initialQuery: FileQuery = { search: '', page: 1, sort: 'name', direction: 'asc' }

export function FilesView({ directories, revision, run }: {
  directories: Directory[]; revision: number; run: (action: () => Promise<unknown>, success?: string) => void
}) {
  const [query, setQuery] = useState(initialQuery)
  const [search, setSearch] = useState('')
  const [page, setPage] = useState<FilePage>()
  const [extensions, setExtensions] = useState<string[]>([])
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<IndexedFile>()

  useEffect(() => {
    const timer = setTimeout(() => setQuery(current => current.search === search ? current : { ...current, search, page: 1 }), 200)
    return () => clearTimeout(timer)
  }, [search])

  useEffect(() => {
    let live = true
    api.files(query).then(result => {
      if (live) { setPage(result); setError('') }
    }).catch(cause => { if (live) setError(errorMessage(cause)) })
    return () => { live = false }
  }, [query, revision])

  useEffect(() => {
    let live = true
    api.extensions(query.directoryId).then(result => { if (live) setExtensions(result) })
      .catch(cause => { if (live) setError(errorMessage(cause)) })
    return () => { live = false }
  }, [query.directoryId, revision])

  const filter = (change: Partial<FileQuery>) => setQuery(previous => ({ ...previous, ...change, page: 1 }))
  const sort = (column: FileQuery['sort']) => filter({
    sort: column, direction: query.sort === column && query.direction === 'asc' ? 'desc' : 'asc',
  })

  return <>
    <section className="panel">
      <div className="filters">
        <label className="search-input"><Search size={18} /><input aria-label="Pesquisar por nome ou caminho" placeholder="Pesquisar por nome ou caminho" value={search} maxLength={1024} onChange={event => setSearch(event.target.value)} /></label>
        <select aria-label="Diretório" value={query.directoryId ?? ''} onChange={event => filter({ directoryId: Number(event.target.value) || undefined, extension: undefined })}>
          <option value="">Todos os diretórios</option>
          {directories.map(directory => <option key={directory.id} value={directory.id}>{directory.path}</option>)}
        </select>
        <select aria-label="Extensão" value={query.extension === undefined ? 'all' : '.' + query.extension} onChange={event => filter({ extension: event.target.value === 'all' ? undefined : event.target.value.slice(1) })}>
          <option value="all">Todas as extensões</option>
          {extensions.map(extension => <option value={'.' + extension} key={extension}>{extension ? '.' + extension : 'Sem extensão'}</option>)}
        </select>
        <select aria-label="Situação" value={query.status ?? ''} onChange={event => filter({ status: (event.target.value || undefined) as FileQuery['status'] })}>
          <option value="">Todas as situações</option>
          {Object.entries(fileLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      {error ? <InlineError message={error} /> : page?.items.length ? <>
        <div className="table-scroll"><table>
          <thead><tr>
            {([{ key: 'name', label: 'Nome do arquivo' }, { key: 'size', label: 'Tamanho' }, { key: 'modifiedAt', label: 'Modificado em' }] as const).map(({ key, label }) =>
              <th key={key} aria-sort={query.sort === key ? (query.direction === 'asc' ? 'ascending' : 'descending') : 'none'}>
                <button className="sort-button" onClick={() => sort(key)}>{label}{query.sort === key && (query.direction === 'asc' ? <ArrowUp size={14} /> : <ArrowDown size={14} />)}</button>
              </th>)}
            <th>Situação</th><th><span className="sr-only">Ações</span></th>
          </tr></thead>
          <tbody>{page.items.map(file => <tr key={file.id}>
            <td><div className="root-name"><div className="item-icon"><FileText size={16} /></div><button className="file-entry" onClick={() => setSelected(file)}>
              <span title={file.name}>{file.name}</span><small title={file.absolutePath}>{file.absolutePath}</small>
            </button></div></td>
            <td>{bytes(file.size)}</td><td>{date(file.modifiedAt)}</td><td><Status value={file.status} /></td>
            <td><Button variant="ghost" size="icon" aria-label={`Abrir pasta de ${file.name}`} title="Abrir pasta" onClick={() => run(() => api.revealFile(file.id))}><FolderOpen size={17} /></Button></td>
          </tr>)}</tbody>
        </table></div>
        <Pagination data={page} onPage={value => setQuery(current => ({ ...current, page: value }))} />
      </> : page ? <Empty icon={FileText} title="Nenhum arquivo encontrado"
        description={query.search || query.directoryId || query.status || query.extension !== undefined
          ? 'Ajuste a pesquisa ou os filtros para ver outros resultados.' : 'Indexe um diretório para visualizar os arquivos aqui.'} /> : <p className="loading">Carregando arquivos…</p>}
    </section>
    {selected && <FileDetails file={selected} run={run} close={() => setSelected(undefined)} />}
  </>
}

export function FileDetails({ file, run, close }: {
  file: IndexedFile | DuplicateFile; run: (action: () => Promise<unknown>, success?: string) => void; close: () => void
}) {
  const fields = [
    ['Identificador', number(file.id)], ['Diretório de origem', file.directoryPath],
    ['Extensão', file.extension ? '.' + file.extension : 'Sem extensão'],
    ['Caminho absoluto', file.absolutePath], ['Caminho relativo', file.relativePath],
    ['Tamanho', file.size === null ? '—' : `${number(file.size)} bytes`],
    ['Criação', date(file.createdAt)], ['Modificação', date(file.modifiedAt)],
    ['SHA-256', file.hash ?? '—'], ['Primeira indexação', date(file.firstIndexedAt)],
    ['Última indexação', date(file.lastIndexedAt)], ['Último cálculo do hash', date(file.hashedAt)],
  ]
  if ('unit' in file) fields.splice(2, 0, ['Unidade', file.unit])
  return <Dialog title={file.name} description="Informações armazenadas no catálogo." onClose={close}>
    <Status value={file.status} />
    <dl className="details">{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd className={label === 'SHA-256' ? 'monospace' : ''}>{value}</dd></div>)}</dl>
    <div className="dialog-actions">
      <Button variant="outline" size="sm" onClick={() => run(() => api.copyFile(file.id, 'path'), 'Caminho copiado.')}><Copy size={15} /> Copiar caminho</Button>
      <Button variant="outline" size="sm" disabled={!file.hash} onClick={() => run(() => api.copyFile(file.id, 'hash'), 'Hash copiado.')}><Copy size={15} /> Copiar hash</Button>
      <Button variant="outline" size="sm" disabled={file.status === 'offline'} onClick={() => run(() => api.revealFile(file.id))}><FolderOpen size={16} /> Abrir pasta</Button>
      <Button size="sm" disabled={file.status !== 'available'} onClick={() => run(() => api.openFile(file.id))}><ExternalLink size={15} /> Abrir arquivo</Button>
    </div>
  </Dialog>
}
