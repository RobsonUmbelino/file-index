import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { progressChannel, requestChannel, type FileIndexApi, type Requests, type ScanProgress } from '../shared/contracts'

const request = <K extends keyof Requests>(name: K) =>
  (...args: Requests[K][0]): Promise<Requests[K][1]> => ipcRenderer.invoke(requestChannel(name), ...args)

const api: FileIndexApi = {
  dashboard: request('dashboard'),
  directories: request('directories'),
  addDirectories: request('addDirectories'),
  removeDirectory: request('removeDirectory'),
  files: request('files'),
  duplicates: request('duplicates'),
  duplicateMembers: request('duplicateMembers'),
  duplicateSummary: request('duplicateSummary'),
  extensions: request('extensions'),
  openFile: request('openFile'),
  revealFile: request('revealFile'),
  copyFile: request('copyFile'),
  history: request('history'),
  scanErrors: request('scanErrors'),
  settings: request('settings'),
  saveSettings: request('saveSettings'),
  startScan: request('startScan'),
  cancelScan: request('cancelScan'),
  pauseScan: request('pauseScan'),
  resumeScan: request('resumeScan'),
  scanProgress: request('scanProgress'),
  onScanProgress(listener) {
    const forward = (_event: IpcRendererEvent, progress: ScanProgress | null) => listener(progress)
    ipcRenderer.on(progressChannel, forward)
    return () => ipcRenderer.removeListener(progressChannel, forward)
  },
}
contextBridge.exposeInMainWorld('fileIndex', api)
