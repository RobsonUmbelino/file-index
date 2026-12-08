import { performance } from 'node:perf_hooks'

export class WorkEstimate {
  private startedAt = performance.now()
  private lastAt = this.startedAt
  private lastRead = 0
  private lastReadAt = this.startedAt
  private readingMs = 0
  private readSamples = 0
  private rate = 0
  private reused = 0
  private reuseSeconds = 0
  private emptyHashAttempts = 0
  private emptyHashSeconds = 0

  attempt(elapsedSeconds: number, reused: boolean, bytesRead: number) {
    if (reused) {
      this.reused++
      this.reuseSeconds += elapsedSeconds
    } else if (bytesRead === 0) {
      this.emptyHashAttempts++
      this.emptyHashSeconds += elapsedSeconds
    }
  }

  sample(read: number, reading: boolean, hashBytes: number, hashFiles: number, reuseFiles: number, concurrency: number) {
    const now = performance.now()
    const elapsed = now - this.lastAt
    if (elapsed >= 200) {
      const delta = read - this.lastRead
      if (delta > 0 || reading) {
        if (delta > 0) {
          this.readingMs += elapsed
          this.readSamples++
          this.lastReadAt = now
        }
        const observed = delta * 1000 / elapsed
        this.rate = this.rate ? this.rate * 0.7 + observed * 0.3 : observed
      } else {
        this.rate *= 0.7
      }
      this.lastAt = now
      this.lastRead = read
    }
    const speed = reading && this.readSamples > 0 && now - this.lastReadAt < 3000 ? this.rate : 0
    const ready = now - this.startedAt >= 900 &&
      (!hashBytes || (this.readingMs >= 600 && this.readSamples >= 2 && speed > 0)) &&
      (!reuseFiles || this.reused >= 3) && (!hashFiles || hashBytes > 0 || this.emptyHashAttempts >= 3)
    const seconds = ready ? (hashBytes ? hashBytes / speed : 0) +
      (reuseFiles ? reuseFiles * this.reuseSeconds / this.reused / concurrency : 0) +
      (hashFiles && !hashBytes ? hashFiles * this.emptyHashSeconds / this.emptyHashAttempts / concurrency : 0) : null
    return { speed, remainingSeconds: seconds }
  }
}
