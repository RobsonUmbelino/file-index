import { clipboard, dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import type { FileQuery, Requests, ScanMode, Settings } from '../shared/contracts'
import { requestChannel } from '../shared/contracts'
import { Catalog } from './database/catalog'
import { validateDirectory } from './filesystem/paths'
import { ScanCoordinator } from './indexing/coordinator'
import { DuplicatesReader } from './duplicates-reader'
import type { DuplicateQuery } from '../shared/duplicates'

function id(value: number) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('Identificador inválido.')
  return value
}

function fileQuery(query: FileQuery) {
  if (!query || typeof query.search !== 'string' || query.search.length > 1024 ||
      !['name', 'size', 'modifiedAt'].includes(query.sort) ||
      !['asc', 'desc'].includes(query.direction) ||
      (query.status !== undefined && !['available', 'missing', 'error'].includes(query.status)) ||
      (query.extension !== undefined && typeof query.extension !== 'string')) {
    throw new Error('Filtro inválido.')
  }
  id(query.page)
  if (query.directoryId !== undefined) id(query.directoryId)
  return query
}

function duplicateQuery(query: DuplicateQuery) {
  if (!query || typeof query.includeMissing !== 'boolean' ||
      !['surplusDesc', 'surplusAsc', 'sizeDesc', 'sizeAsc', 'copies', 'directories'].includes(query.sort) ||
      [query.name, query.path, query.extension, query.unit].some(value => value !== undefined &&
        (typeof value !== 'string' || value.length > 1024)) ||
      (query.hash !== undefined && (typeof query.hash !== 'string' || !/^[0-9a-f]{1,64}$/i.test(query.hash))) ||
      [query.minSize, query.maxSize, query.minSurplus].some(value => value !== undefined &&
        (!Number.isSafeInteger(value) || value < 0)) ||
      (query.minSize !== undefined && query.maxSize !== undefined && query.minSize > query.maxSize) ||
      (query.status !== undefined && !['available', 'offline', 'missing', 'error'].includes(query.status)) ||
      [query.folders, query.units].some(value => value !== undefined && value !== 'same' && value !== 'different')) {
    throw new Error('Filtros de duplicados inválidos.')
  }
  id(query.page)
  if (query.directoryId !== undefined) id(query.directoryId)
  if (query.minCopies !== undefined) id(query.minCopies)
  return query
}

export function registerIpc(getWindow: () => BrowserWindow | undefined, pageUrl: string, catalog: Catalog, scan: ScanCoordinator, duplicates: DuplicatesReader) {
  function handle<K extends keyof Requests>(name: K, action: (...args: Requests[K][0]) => Requests[K][1] | Promise<Requests[K][1]>) {
    ipcMain.handle(requestChannel(name), (event, ...args) => {
      const window = getWindow()
      if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
          event.senderFrame?.url !== pageUrl) throw new Error('Origem IPC inválida.')
      return action(...args as Requests[K][0])
    })
  }

  handle('dashboard', () => catalog.dashboard())
  handle('directories', () => catalog.directories())
  handle('addDirectories', async () => {
    const selection = await dialog.showOpenDialog(getWindow()!, {
      title: 'Adicionar diretórios ao FileIndex', buttonLabel: 'Adicionar',
      properties: ['openDirectory', 'multiSelections', 'dontAddToRecent'],
    })
    if (selection.canceled) return catalog.directories()
    return catalog.addDirectories(await Promise.all(selection.filePaths.map(validateDirectory)))
  })
  handle('removeDirectory', directoryId => {
    if (scan.busy) throw new Error('Aguarde o fim da indexação para remover um diretório.')
    catalog.removeDirectory(id(directoryId))
  })
  handle('files', query => catalog.files(fileQuery(query)))
  handle('duplicates', query => duplicates.request('duplicates', duplicateQuery(query)))
  handle('duplicateMembers', (key, includeMissing, page) => {
    if (!key || typeof key.hash !== 'string' || !/^[0-9a-f]{64}$/i.test(key.hash) ||
        !Number.isSafeInteger(key.size) || key.size < 0 || typeof includeMissing !== 'boolean') {
      throw new Error('Grupo de duplicados inválido.')
    }
    return duplicates.request('duplicateMembers', { hash: key.hash.toLowerCase(), size: key.size }, includeMissing, id(page))
  })
  handle('duplicateSummary', () => duplicates.request('duplicateSummary'))
  handle('extensions', directoryId => catalog.extensions(directoryId === undefined ? undefined : id(directoryId)))
  handle('openFile', async fileId => {
    const file = catalog.fileForAction(id(fileId))
    if (file.status !== 'available') throw new Error('O arquivo está indisponível.')
    const error = await shell.openPath(file.path)
    if (error) throw new Error(error)
  })
  handle('revealFile', fileId => {
    const { path } = catalog.fileForAction(id(fileId))
    shell.showItemInFolder(path)
  })
  handle('copyFile', (fileId, field) => {
    if (field !== 'path' && field !== 'hash') throw new Error('Campo inválido.')
    const file = catalog.fileForAction(id(fileId))
    const value = field === 'path' ? file.path : file.hash
    if (!value) throw new Error('O hash do arquivo não está disponível.')
    clipboard.writeText(value)
  })
  handle('history', page => catalog.history(id(page)))
  handle('scanErrors', (sessionId, page) => catalog.scanErrors(id(sessionId), id(page)))
  handle('settings', () => catalog.settings())
  handle('saveSettings', (settings: Pick<Settings, 'concurrency' | 'theme'>) => {
    if (!settings || !['light', 'dark', 'system'].includes(settings.theme) ||
        !Number.isInteger(settings.concurrency) || settings.concurrency < 1 || settings.concurrency > 16) {
      throw new Error('Escolha um tema e uma concorrência entre 1 e 16.')
    }
    return catalog.saveSettings(settings)
  })
  handle('startScan', (directoryId, mode: ScanMode) => {
    if (mode !== 'incremental' && mode !== 'full') throw new Error('Modo de indexação inválido.')
    scan.start(directoryId === null ? null : id(directoryId), mode)
  })
  handle('cancelScan', async () => { scan.cancel(); await scan.settled })
  handle('pauseScan', () => scan.pause())
  handle('resumeScan', () => scan.resume())
  handle('scanProgress', () => scan.progress)
}
