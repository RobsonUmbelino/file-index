import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Check, Copy, Files, FolderPlus, Folders, History, LayoutGrid, ScanLine, Settings2, ShieldCheck, X } from 'lucide-react'
import '@fontsource-variable/inter'
import './styles.css'
import type { Dashboard, Directory, ScanMode, ScanProgress, Settings } from '../shared/contracts'
import type { DuplicateSummary } from '../shared/duplicates'
import { errorMessage } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { DashboardView } from '@/components/dashboard'
import { DirectoriesView } from '@/components/directories'
import { FilesView } from '@/components/files'
import { initialDuplicates } from '@/components/duplicate-filters'
import { DuplicatesView } from '@/components/duplicates'
import { HistoryView } from '@/components/history'
import { SettingsView } from '@/components/settings'
import { Progress } from '@/components/progress'
import { InlineError } from '@/components/common'

const pages = [
  { key: 'dashboard', label: 'Dashboard', subtitle: 'Acompanhe o catálogo e suas indexações.', icon: LayoutGrid },
  { key: 'directories', label: 'Diretórios', subtitle: 'Gerencie as pastas e unidades do catálogo.', icon: Folders },
  { key: 'files', label: 'Arquivos', subtitle: 'Pesquise e consulte os arquivos indexados.', icon: Files },
  { key: 'duplicates', label: 'Duplicados', subtitle: 'Encontre cópias com o mesmo conteúdo em todo o catálogo.', icon: Copy },
  { key: 'history', label: 'Histórico', subtitle: 'Consulte os resultados de cada indexação.', icon: History },
  { key: 'settings', label: 'Configurações', subtitle: 'Personalize o FileIndex e ajuste a indexação.', icon: Settings2 },
] as const

const api = window.fileIndex

function App() {
  const [view, setView] = useState<(typeof pages)[number]['key']>('dashboard')
  const [dashboard, setDashboard] = useState<Dashboard>()
  const [duplicateSummary, setDuplicateSummary] = useState<DuplicateSummary>()
  const [duplicateQuery, setDuplicateQuery] = useState(initialDuplicates)
  const [directories, setDirectories] = useState<Directory[]>([])
  const [settings, setSettings] = useState<Settings>()
  const [progress, setProgress] = useState<ScanProgress | null>(null)
  const [finishedProgress, setFinishedProgress] = useState<ScanProgress>()
  const [scanAction, setScanAction] = useState<'pause' | 'resume' | 'cancel'>()
  const [revision, setRevision] = useState(0)
  const [liveRevision, setLiveRevision] = useState(0)
  const [liveCatalogRevision, setLiveCatalogRevision] = useState(0)
  const [notice, setNotice] = useState<{ message: string; error?: boolean }>()
  const [removing, setRemoving] = useState<Directory>()
  const [removalPending, setRemovalPending] = useState(false)
  const [picking, setPicking] = useState(false)
  const [starting, setStarting] = useState(false)
  const catalogRevision = view === 'dashboard' || view === 'directories' ? liveCatalogRevision : 0

  useEffect(() => {
    let live = true
    Promise.all([api.dashboard(), api.directories()]).then(([data, roots]) => {
      if (live) { setDashboard(data); setDirectories(roots) }
    }).catch(cause => { if (live) setNotice({ message: errorMessage(cause), error: true }) })
    return () => { live = false }
  }, [revision, catalogRevision])

  useEffect(() => {
    let received = false
    let lastProgress: ScanProgress | null = null
    let refreshedSession = 0
    let refreshedCatalog = 0
    let finishTimer: ReturnType<typeof setTimeout> | undefined
    const timer = setInterval(() => {
      if (lastProgress && lastProgress.revision !== refreshedSession) {
        refreshedSession = lastProgress.revision
        setLiveRevision(current => current + 1)
      }
      if (lastProgress && lastProgress.catalogRevision !== refreshedCatalog) {
        refreshedCatalog = lastProgress.catalogRevision
        setLiveCatalogRevision(current => current + 1)
      }
    }, 500)
    const unsubscribe = api.onScanProgress(value => {
      received = true
      setProgress(value)
      if (value) {
        if (Boolean(value.pausedAt) !== Boolean(lastProgress?.pausedAt)) setRevision(current => current + 1)
        if (!lastProgress) {
          clearTimeout(finishTimer)
          setFinishedProgress(undefined)
        }
      } else {
        if (lastProgress?.phase === 'indexing' && !lastProgress.pausedAt && lastProgress.filePercent === 100) {
          setFinishedProgress(lastProgress)
          finishTimer = setTimeout(() => setFinishedProgress(undefined), 1000)
        }
        refreshedSession = refreshedCatalog = 0
        setRevision(current => current + 1)
      }
      lastProgress = value
    })
    void api.scanProgress().then(value => {
      if (!received) {
        setProgress(value)
        lastProgress = value
      }
    })
      .catch(cause => setNotice({ message: errorMessage(cause), error: true }))
    void api.settings().then(setSettings).catch(cause => setNotice({ message: errorMessage(cause), error: true }))
    return () => { clearInterval(timer); clearTimeout(finishTimer); unsubscribe() }
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = settings?.theme ?? 'system'
  }, [settings?.theme])

  useEffect(() => {
    if (!notice || notice.error) return
    const timer = setTimeout(() => setNotice(undefined), 3500)
    return () => clearTimeout(timer)
  }, [notice])

  async function run(action: () => Promise<unknown>, success?: string) {
    try {
      await action()
      if (success) setNotice({ message: success })
    } catch (cause) {
      setNotice({ message: errorMessage(cause), error: true })
    }
  }

  const add = () => {
    setPicking(true)
    void run(async () => {
      await api.addDirectories()
      setRevision(current => current + 1)
    }).finally(() => setPicking(false))
  }
  const start = (id: number | null, mode: ScanMode) => {
    setStarting(true)
    void run(() => api.startScan(id, mode)).finally(() => setStarting(false))
  }
  const controlScan = (action: 'pause' | 'resume' | 'cancel') => {
    const requests = { pause: api.pauseScan, resume: api.resumeScan, cancel: api.cancelScan }
    setScanAction(action)
    void run(requests[action]).finally(() => setScanAction(undefined))
  }
  const navigate = (page: typeof view) => {
    setView(page)
    if (page === 'history' || page === 'files') setRevision(current => current + 1)
    document.querySelector('main')?.scrollTo(0, 0)
  }
  const active = pages.find(page => page.key === view)!
  const busy = starting || progress !== null
  const visibleProgress = progress ?? finishedProgress
  const hasFiles = Boolean(dashboard?.files)

  useEffect(() => {
    if (view !== 'dashboard' || busy || !hasFiles) return
    let live = true
    const timer = setTimeout(() => {
      void api.duplicateSummary().then(data => { if (live) setDuplicateSummary(data) }).catch(() => {})
    }, 200)
    return () => { live = false; clearTimeout(timer) }
  }, [view, busy, revision, hasFiles])

  return <div className="app">
    <aside className="sidebar">
      <div className="brand"><div className="brand-icon"><ScanLine size={24} strokeWidth={1.8} /></div><span>FileIndex</span></div>
      <nav aria-label="Navegação principal">{pages.map(({ key, label, icon: Icon }) =>
        <button key={key} aria-current={view === key ? 'page' : undefined} className={view === key ? 'nav-item active' : 'nav-item'} onClick={() => navigate(key)}>
          <Icon size={19} strokeWidth={1.8} />{label}
        </button>)}</nav>
      <div className="sidebar-footer"><ShieldCheck size={17} /><span>Catálogo local</span></div>
    </aside>
    <main>
      <div className="workspace">
        <header className="page-header">
          <div><h1>{active.label}</h1><p>{active.subtitle}</p></div>
          {view === 'directories' && <Button disabled={picking} onClick={add}><FolderPlus size={18} /> Adicionar diretórios</Button>}
        </header>
        {visibleProgress && <Progress progress={visibleProgress} finished={!progress} pending={scanAction}
          onPause={() => controlScan('pause')} onResume={() => controlScan('resume')} onCancel={() => controlScan('cancel')} />}
        {view === 'dashboard' && (dashboard
          ? <DashboardView data={dashboard} directories={directories} duplicates={hasFiles ? duplicateSummary : undefined} onDuplicates={() => navigate('duplicates')} onAdd={add} onScan={() => start(null, 'incremental')} onDirectories={() => navigate('directories')} busy={busy} picking={picking} />
          : <p className="loading">Carregando catálogo…</p>)}
        {view === 'directories' && <DirectoriesView directories={directories} busy={busy} onAdd={add} onScan={start} onRemove={setRemoving} picking={picking} />}
        {view === 'files' && <FilesView directories={directories} revision={revision} run={run} />}
        {view === 'duplicates' && <DuplicatesView directories={directories} query={duplicateQuery} onQuery={setDuplicateQuery} revision={revision} scanning={busy && !progress?.pausedAt} run={run} />}
        {view === 'history' && <HistoryView revision={revision + liveRevision} />}
        {view === 'settings' && (settings
          ? <SettingsView settings={settings} onSave={values => void run(async () => setSettings(await api.saveSettings(values)), 'Configurações salvas.')} />
          : <p className="loading">Carregando configurações…</p>)}
      </div>
    </main>
    {removing && <Dialog title="Remover diretório?" description={removing.path} onClose={() => { if (!removalPending) setRemoving(undefined) }}>
      <p className="dialog-copy">O diretório e os registros vinculados somente a ele serão removidos do catálogo. Os arquivos físicos serão preservados.</p>
      <div className="dialog-actions">
        <Button variant="outline" disabled={removalPending} onClick={() => setRemoving(undefined)}>Cancelar</Button>
        <Button variant="destructive" disabled={removalPending} onClick={() => {
          setRemovalPending(true)
          void run(async () => {
            await api.removeDirectory(removing.id)
            setRemoving(undefined)
            setRevision(current => current + 1)
          }, 'Diretório removido.').finally(() => setRemovalPending(false))
        }}>Remover diretório</Button>
      </div>
    </Dialog>}
    {notice && <div className="toast">
      {notice.error ? <InlineError message={notice.message} /> : <div className="notice" role="status"><Check size={18} />{notice.message}</div>}
      <Button variant="ghost" size="icon" aria-label="Dispensar mensagem" onClick={() => setNotice(undefined)}><X size={17} /></Button>
    </div>}
  </div>
}

createRoot(document.getElementById('root')!).render(<App />)
