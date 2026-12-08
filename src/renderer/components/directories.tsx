import { Folder, FolderPlus, RefreshCcw, ScanLine, Trash2 } from 'lucide-react'
import type { Directory, ScanMode } from '../../shared/contracts'
import { bytes, date, number } from '@/lib/utils'
import { Button } from './ui/button'
import { Empty, Status } from './common'

export function DirectoriesView({ directories, busy, onAdd, onScan, onRemove, picking }: {
  directories: Directory[]; busy: boolean; onAdd: () => void; picking: boolean;
  onScan: (id: number | null, mode: ScanMode) => void; onRemove: (directory: Directory) => void
}) {
  return <section className="panel">
    <div className="panel-heading">
      <h2>{number(directories.length)} {directories.length === 1 ? 'diretório' : 'diretórios'}</h2>
      {directories.length > 0 && <div className="actions">
        <Button variant="outline" size="sm" disabled={busy} onClick={() => onScan(null, 'full')}><RefreshCcw size={15} /> Recalcular todos os hashes</Button>
        <Button size="sm" disabled={busy} onClick={() => onScan(null, 'incremental')}><ScanLine size={16} /> Indexar todos</Button>
      </div>}
    </div>
    {!directories.length ? <Empty title="Nenhum diretório cadastrado" description="Selecione uma pasta ou a raiz de uma unidade para cadastrar."
      action={<Button variant="outline" disabled={picking} onClick={onAdd}><FolderPlus size={17} /> Adicionar diretórios</Button>} /> :
      <div className="table-scroll"><table>
        <thead><tr><th>Diretório</th><th>Situação</th><th>Arquivos</th><th>Tamanho</th><th>Última indexação</th><th className="align-right">Ações</th></tr></thead>
        <tbody>{directories.map(directory => <tr key={directory.id}>
          <td><div className="root-name"><div className="item-icon"><Folder size={17} /></div><span title={directory.path}>{directory.path}</span></div></td>
          <td><Status value={directory.lastScanStatus} /></td>
          <td>{number(directory.fileCount)}</td><td>{bytes(directory.totalBytes)}</td><td>{date(directory.lastScanAt)}</td>
          <td><div className="row-actions">
            <Button variant="ghost" size="icon" disabled={busy} title="Indexar diretório" aria-label="Indexar diretório" onClick={() => onScan(directory.id, 'incremental')}><ScanLine size={17} /></Button>
            <Button variant="ghost" size="icon" disabled={busy} title="Recalcular hashes" aria-label="Recalcular hashes" onClick={() => onScan(directory.id, 'full')}><RefreshCcw size={16} /></Button>
            <Button variant="ghost" size="icon" disabled={busy} title="Remover diretório" aria-label="Remover diretório" onClick={() => onRemove(directory)}><Trash2 size={16} /></Button>
          </div></td>
        </tr>)}</tbody>
      </table></div>}
  </section>
}
