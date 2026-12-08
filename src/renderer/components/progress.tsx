import { Pause, Play, ScanLine, Square } from 'lucide-react'
import type { ScanProgress } from '../../shared/contracts'
import { bytes, duration, number } from '@/lib/utils'
import { Button } from './ui/button'

const percentFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 })
const rateFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 })
const percent = (value: number) => percentFormat.format(value < 100 ? Math.floor(value * 10) / 10 : 100) + '%'

function Meter({ label, value, detail }: { label: string; value: number; detail: string }) {
  return <div className="scan-meter">
    <div><strong>{label}</strong><span>{detail} · {percent(value)}</span></div>
    <progress max={100} value={value} aria-label={label} />
  </div>
}

export function Progress({ progress, finished, pending, onCancel, onPause, onResume }: {
  progress: ScanProgress; finished: boolean; pending?: 'cancel' | 'pause' | 'resume'
  onCancel: () => void; onPause: () => void; onResume: () => void
}) {
  const surveying = progress.phase === 'inventory'
  const stage = surveying ? 'Levantando arquivos' : progress.finalizing ? 'Verificando arquivos ausentes' : 'Indexando arquivos'
  const paused = progress.pausedAt !== undefined
  const elapsed = duration((progress.pausedAt ?? Date.now()) - progress.startedAt)
  const title = pending === 'cancel' ? 'Cancelando indexação…' : pending === 'pause' ? 'Pausando e salvando…'
    : pending === 'resume' ? 'Retomando indexação…' : finished ? 'Indexação finalizada' : paused ? 'Indexação pausada' : stage
  const speed = progress.speed / 1024 ** 2
  return <section className="panel progress-panel" aria-label="Acompanhamento da indexação">
    <div className="progress-top">
      <div className="root-name"><div className="item-icon"><ScanLine size={18} /></div><div>
        <strong role="status">{title}</strong>
        <p title={progress.directoryPath}>{progress.directoryPath}{progress.directoryCount > 1 && ` · ${progress.directoryIndex} de ${progress.directoryCount} diretórios`}</p>
      </div></div>
      {!finished && <div className="actions">
        {paused
          ? <Button size="sm" disabled={!!pending} onClick={onResume}><Play size={15} /> Continuar</Button>
          : <Button variant="outline" size="sm" disabled={!!pending} onClick={onPause}><Pause size={15} /> Pausar</Button>}
        <Button variant="outline" size="sm" disabled={!!pending} onClick={onCancel}><Square size={13} /> Cancelar</Button>
      </div>}
    </div>
    {paused && <p className="scan-pause-note">Pausa salva. Você pode fechar o FileIndex e continuar depois.</p>}
    {surveying ? <>
      {!paused && <div className="progress-track" role="progressbar" aria-label={stage}><span /></div>}
      <div className="progress-counters">
        <span><strong>{number(progress.found)}</strong> arquivos encontrados</span>
        <span><strong>{bytes(progress.foundBytes)}</strong> encontrados</span>
        <span><strong>{number(progress.foundDirectories)}</strong> diretórios encontrados</span>
        <span><strong>{number(progress.errors)}</strong> erros</span>
        <span><strong>{elapsed}</strong> decorridos</span>
      </div>
    </> : <>
      <div className="scan-meters">
        <Meter label="Arquivos processados" value={progress.filePercent ?? 0} detail={`${number(progress.processed)} de ${number(progress.found)}`} />
        <Meter label="Volume processado" value={progress.bytePercent ?? 0} detail={`${bytes(progress.bytes)} de ${bytes(progress.foundBytes)}`} />
      </div>
      <div className="progress-counters">
        <span><strong>{number(progress.found - progress.processed)}</strong> restantes</span>
        <span><strong>{number(progress.succeeded)}</strong> indexados</span>
        <span><strong>{number(progress.added)}</strong> novos</span>
        <span><strong>{number(progress.changed)}</strong> modificados</span>
        <span><strong>{number(progress.unchanged)}</strong> inalterados</span>
        <span><strong>{number(progress.errors)}</strong> erros</span>
      </div>
      <div className="progress-counters">
        <span><strong>{bytes(progress.indexedBytes)}</strong> indexados de {bytes(progress.foundBytes)}</span>
        <span><strong>{bytes(progress.readBytes)}</strong> lidos para hashes</span>
        <span><strong>{speed > 0 && speed < 0.01 ? '<0,01' : rateFormat.format(speed)} MB/s</strong> de leitura</span>
        <span><strong>{elapsed}</strong> decorridos</span>
        <span>Tempo restante <strong>{progress.remainingSeconds === null ? '—' : duration(Math.max(1, Math.ceil(progress.remainingSeconds)) * 1000)}</strong></span>
      </div>
      <details className="scan-active" open>
        <summary>Arquivos em leitura ({number(progress.activeFiles.length)})</summary>
        {progress.activeFiles.length ? <ul>{progress.activeFiles.map(file => <li key={file.path}>
          <Meter label={file.name} value={file.size ? 100 * file.readBytes / file.size : 100} detail={`${bytes(file.readBytes)} de ${bytes(file.size)}`} />
          <p title={file.path}>{file.path}</p>
        </li>)}</ul> : <p>Nenhum arquivo em leitura neste momento.</p>}
      </details>
    </>}
  </section>
}
