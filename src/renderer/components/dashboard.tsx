import { ArrowRight, CalendarClock, CircleAlert, Copy, Files, Folder, FolderOpen, FolderPlus, HardDrive, ScanLine } from 'lucide-react'
import type { Dashboard, Directory } from '../../shared/contracts'
import type { DuplicateSummary } from '../../shared/duplicates'
import { bytes, date, number } from '@/lib/utils'
import { Button } from './ui/button'
import { Empty, Status } from './common'

export function DashboardView({ data, directories, onAdd, onScan, onDirectories, busy, picking, duplicates, onDuplicates }: {
  data: Dashboard; directories: Directory[]; onAdd: () => void; onScan: () => void;
  onDirectories: () => void; busy: boolean; picking: boolean
  duplicates?: DuplicateSummary; onDuplicates: () => void
}) {
  const stats = [
    { label: 'Diretórios', value: number(data.directories), icon: Folder, color: 'violet' },
    { label: 'Arquivos indexados', value: number(data.files), icon: Files, color: 'blue' },
    { label: 'Tamanho total', value: bytes(data.bytes), icon: HardDrive, color: 'mint' },
    { label: 'Arquivos com erro', value: number(data.errors), icon: CircleAlert, color: 'amber' },
  ]
  return <>
    <section className="hero">
      <div className="hero-content">
        <h2>Seu catálogo de arquivos</h2>
        <p>Adicione pastas ou unidades e pesquise seus arquivos em um só lugar.</p>
        <div className="actions">
          <Button className="hero-add" disabled={picking} onClick={onAdd}><FolderPlus size={17} /> Adicionar diretórios</Button>
          {data.directories > 0 && <Button className="hero-scan" variant="outline" disabled={busy} onClick={onScan}><ScanLine size={17} /> Indexar todos</Button>}
        </div>
      </div>
      <div className="hero-visual" aria-hidden="true">
        <div className="hero-orbit orbit-one" /><div className="hero-orbit orbit-two" /><div className="hero-orbit orbit-three" />
        <div className="visual-file visual-file-left"><Files size={30} strokeWidth={1.45} /></div>
        <div className="visual-file visual-file-right"><HardDrive size={27} strokeWidth={1.55} /></div>
        <div className="visual-folder"><FolderOpen size={57} strokeWidth={1.25} /></div>
        <span className="visual-point point-one" /><span className="visual-point point-two" /><span className="visual-point point-three" />
      </div>
    </section>
    <section className="stats" aria-label="Resumo do catálogo">
      {stats.map(({ icon: Icon, label, value, color }) => <article className="stat panel" key={label}>
        <div className={`stat-icon ${color}`}><Icon size={19} strokeWidth={1.8} /></div>
        <div><div className="stat-label">{label}</div><div className="stat-value">{value}</div></div>
      </article>)}
    </section>
    <div className="last-scan"><CalendarClock size={17} /><span>Última indexação</span><strong>{data.lastScanAt === null ? 'Ainda não realizada' : date(data.lastScanAt)}</strong></div>
    {duplicates && <section className="panel duplicate-dashboard">
      <div className="item-icon"><Copy size={17} /></div>
      <div><h2>Duplicados</h2><p>{number(duplicates.groups)} {duplicates.groups === 1 ? 'grupo' : 'grupos'} · {number(duplicates.copies)} {duplicates.copies === 1 ? 'cópia excedente' : 'cópias excedentes'} · {bytes(duplicates.surplusBytes)} recuperáveis (estimativa)</p></div>
      <Button variant="ghost" size="sm" onClick={onDuplicates}>Ver duplicados <ArrowRight size={16} /></Button>
    </section>}
    <section className="panel">
      <div className="panel-heading"><h2>Diretórios cadastrados</h2>
        {directories.length > 0 && <Button variant="ghost" size="sm" onClick={onDirectories}>Ver diretórios <ArrowRight size={16} /></Button>}
      </div>
      {directories.length === 0
        ? <Empty title="Nenhum diretório cadastrado" description="Adicione uma pasta ou a raiz de uma unidade para começar." />
        : <ul className="dashboard-roots">{directories.slice(0, 4).map(root => <li key={root.id}>
          <div className="root-name"><div className="item-icon"><Folder size={18} /></div><span title={root.path}>{root.path}</span></div>
          <span className="root-count">{number(root.fileCount)} arquivos</span><Status value={root.lastScanStatus} />
        </li>)}</ul>}
    </section>
  </>
}
