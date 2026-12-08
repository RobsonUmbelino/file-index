import { useEffect, useState } from 'react'
import { ChevronRight, History } from 'lucide-react'
import type { Page, ScanError, ScanSession } from '../../shared/contracts'
import { bytes, date, duration, errorMessage, number } from '@/lib/utils'
import { Button } from './ui/button'
import { Dialog } from './ui/dialog'
import { Empty, InlineError, Pagination, Status } from './common'

export function HistoryView({ revision }: { revision: number }) {
  const [requested, setRequested] = useState(1)
  const [data, setData] = useState<Page<ScanSession>>()
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<ScanSession>()

  useEffect(() => {
    let live = true
    window.fileIndex.history(requested).then(result => { if (live) { setData(result); setError('') } })
      .catch(cause => { if (live) setError(errorMessage(cause)) })
    return () => { live = false }
  }, [requested, revision])

  return <>
    <section className="panel">
      <div className="panel-heading"><h2>Execuções</h2></div>
      {error ? <InlineError message={error} /> : data?.items.length ? <>
        <div className="table-scroll"><table>
          <thead><tr><th>Diretório</th><th>Início</th><th>Duração</th><th>Processados</th><th>Erros</th><th>Situação</th><th><span className="sr-only">Detalhes</span></th></tr></thead>
          <tbody>{data.items.map(scan => <tr key={scan.id}>
            <td><button className="file-entry" onClick={() => setSelected(scan)}><span title={scan.directoryPath}>{scan.directoryPath}</span><small>{scan.mode === 'full' ? 'Completa' : 'Incremental'}</small></button></td>
            <td>{date(scan.startedAt)}</td><td>{scan.finishedAt === null ? '—' : duration(scan.finishedAt - scan.startedAt)}</td>
            <td>{number(scan.processed)}</td><td>{number(scan.errors)}</td><td><Status value={scan.status} /></td>
            <td><Button variant="ghost" size="icon" aria-label="Ver detalhes da indexação" onClick={() => setSelected(scan)}><ChevronRight size={18} /></Button></td>
          </tr>)}</tbody>
        </table></div>
        <Pagination data={data} onPage={setRequested} />
      </> : data ? <Empty icon={History} title="Nenhuma indexação registrada" description="As execuções aparecerão aqui depois que você iniciar uma indexação." /> : <p className="loading">Carregando histórico…</p>}
    </section>
    {selected && <ScanDetails scan={data?.items.find(scan => scan.id === selected.id) ?? selected} close={() => setSelected(undefined)} />}
  </>
}

function ScanDetails({ scan, close }: { scan: ScanSession; close: () => void }) {
  const [requested, setRequested] = useState(1)
  const [data, setData] = useState<Page<ScanError>>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!scan.errors) return
    let live = true
    window.fileIndex.scanErrors(scan.id, requested).then(result => { if (live) { setData(result); setError('') } })
      .catch(cause => { if (live) setError(errorMessage(cause)) })
    return () => { live = false }
  }, [scan.id, scan.errors, requested])
  const fields = [
    ['Modo', scan.mode === 'full' ? 'Completa' : 'Incremental'], ['Início', date(scan.startedAt)],
    ['Término', date(scan.finishedAt)], ['Duração', scan.finishedAt === null ? '—' : duration(scan.finishedAt - scan.startedAt)],
    ['Processados', number(scan.processed)], ['Novos', number(scan.added)], ['Alterados', number(scan.changed)],
    ['Ausentes', number(scan.missing)], ['Erros', number(scan.errors)],
  ]
  if (scan.found !== null) fields.push(
    ['Etapa', scan.phase === 'inventory' ? 'Levantamento' : 'Indexação'],
    ['Arquivos encontrados', number(scan.found)], ['Diretórios encontrados', number(scan.foundDirectories ?? 0)],
    ['Indexados com sucesso', number(scan.succeeded ?? 0)], ['Inalterados', number(scan.unchanged ?? 0)],
    ['Tamanho encontrado', bytes(scan.foundBytes)], ['Tamanho indexado', bytes(scan.indexedBytes)],
    ['Volume processado', bytes(scan.bytes)], ['Lido para hashes', bytes(scan.readBytes)],
  )
  return <Dialog title="Detalhes da indexação" description={scan.directoryPath} onClose={close}>
    <Status value={scan.status} />
    <dl className="details">{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {error && <InlineError message={error} />}
    {data && <><h3 className="errors-heading">Erros encontrados</h3><ul className="scan-errors">
      {data.items.map((item, index) => <li key={index}><strong>{item.path}</strong><span>{item.message} ({item.code})</span></li>)}
    </ul><Pagination data={data} onPage={setRequested} /></>}
  </Dialog>
}
