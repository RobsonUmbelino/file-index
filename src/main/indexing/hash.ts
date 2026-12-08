import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open } from 'node:fs/promises'

const sameFile = (left: BigIntStats, right: BigIntStats) =>
  right.isFile() && left.dev === right.dev && left.ino === right.ino &&
  left.size === right.size && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs

class ChangedFile extends Error {
  readonly code = 'FILE_CHANGED'
  constructor() {
    super('O arquivo mudou durante a leitura.')
  }
}

export async function hashFile(path: string, expected: BigIntStats, signal: AbortSignal, onBytes?: (bytes: number) => void) {
  signal.throwIfAborted()
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    if (!sameFile(expected, await handle.stat({ bigint: true }))) throw new ChangedFile()
    if (!sameFile(expected, await lstat(path, { bigint: true }))) throw new ChangedFile()
    const hash = createHash('sha256')
    let read = 0n
    if (expected.size > 0n) {
      const stream = handle.createReadStream({
        autoClose: false, highWaterMark: 256 * 1024, signal, end: Number(expected.size - 1n),
      })
      for await (const chunk of stream) {
        hash.update(chunk)
        read += BigInt(chunk.length)
        onBytes?.(chunk.length)
      }
    }
    signal.throwIfAborted()
    if (read !== expected.size || !sameFile(expected, await handle.stat({ bigint: true })) ||
        !sameFile(expected, await lstat(path, { bigint: true }))) throw new ChangedFile()
    return hash.digest('hex')
  } finally {
    await handle.close()
  }
}
