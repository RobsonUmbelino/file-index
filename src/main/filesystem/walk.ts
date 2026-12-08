import { lstat, opendir } from 'node:fs/promises'
import { join } from 'node:path'

export async function* walk(
  directory: string,
  signal: AbortSignal,
  onError: (path: string, error: unknown) => void,
  onDirectory?: () => void,
): AsyncGenerator<string> {
  try {
    signal.throwIfAborted()
    const info = await lstat(directory)
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error('O diretório mudou durante a indexação.')
    }
    const entries = await opendir(directory, { bufferSize: 64 })
    onDirectory?.()
    for await (const entry of entries) {
      signal.throwIfAborted()
      const path = join(directory, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) yield* walk(path, signal, onError, onDirectory)
      else if (entry.isFile()) yield path
    }
  } catch (error) {
    if (signal.aborted) throw signal.reason
    onError(directory, error)
  }
}
