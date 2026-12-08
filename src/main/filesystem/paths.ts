import { lstat, realpath } from 'node:fs/promises'
import { resolve } from 'node:path'

export function pathKey(path: string) {
  // Paths come from native realpath for roots and the actual directory entries for files.
  // Preserve case where the filesystem exposes two distinct entries.
  return resolve(path)
}

export async function validateDirectory(path: string) {
  const absolute = resolve(path)
  const info = await lstat(absolute)
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error('Selecione um diretório físico ou a raiz de uma unidade.')
  }
  const canonical = await realpath(absolute)
  const compare = process.platform === 'win32' ? (value: string) => value.toLowerCase() : (value: string) => value
  if (compare(pathKey(canonical)) !== compare(pathKey(absolute))) {
    throw new Error('Diretórios acessados por links ou junções não são indexados.')
  }
  return canonical
}
