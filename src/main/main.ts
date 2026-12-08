import { app, BrowserWindow, dialog, Menu, nativeTheme, session } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { progressChannel } from '../shared/contracts'
import { Catalog } from './database/catalog'
import { openDatabase } from './database/schema'
import { Scans } from './database/scans'
import { ScanCoordinator } from './indexing/coordinator'
import { registerIpc } from './ipc'
import { configureProfile } from './profile'
import { DuplicatesReader } from './duplicates-reader'

let window: BrowserWindow | undefined
let scan: ScanCoordinator | undefined
let duplicates: DuplicatesReader | undefined
let db: Awaited<ReturnType<typeof openDatabase>> | undefined
let quitting = false
const renderer = join(__dirname, '../renderer/index.html')
const profile = configureProfile(app)

function createWindow() {
  window = new BrowserWindow({
    title: 'FileIndex',
    width: 1350, height: 880, minWidth: 860, minHeight: 610,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#161a24' : '#f5f7fb',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true, nodeIntegration: false, contextIsolation: true,
      spellcheck: false,
    },
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.on('will-attach-webview', event => event.preventDefault())
  window.once('ready-to-show', () => window?.show())
  window.once('closed', () => { window = undefined })
  void window.loadFile(renderer)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null)
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_details, callback) => callback({ cancel: true }))
    const { databasePath, excludedDatabases } = profile
    const database = await openDatabase(databasePath)
    if (quitting) {
      database.close()
      return
    }
    db = database
    const catalog = new Catalog(db, databasePath)
    const scans = new Scans(db)
    scans.interrupt()
    scan = new ScanCoordinator(join(__dirname, 'scan-worker.cjs'), catalog, scans,
      progress => window?.webContents.send(progressChannel, progress),
      message => {
        if (!quitting) dialog.showErrorBox('Falha na indexação', message)
      }, excludedDatabases)
    duplicates = new DuplicatesReader(join(__dirname, 'duplicates-worker.cjs'), databasePath)
    registerIpc(() => window, pathToFileURL(renderer).href, catalog, scan, duplicates)
    createWindow()
    app.on('activate', () => { if (!window) createWindow() })
  }).catch(error => {
    dialog.showErrorBox('Falha ao iniciar o FileIndex', error.message)
    app.quit()
  })
}

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('before-quit', event => {
  quitting = true
  void duplicates?.close()
  if (scan?.running) {
    event.preventDefault()
    scan.cancel()
    void scan.settled.then(() => app.quit())
  } else {
    db?.close()
    db = undefined
  }
})
