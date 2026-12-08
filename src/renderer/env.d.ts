import type { FileIndexApi } from '../shared/contracts'
declare global {
  interface Window {
    fileIndex: FileIndexApi
  }
}
