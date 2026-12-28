/**
 * Which ride tiles are being fetched, and what happens when a fetch is slow, fails, or
 * answers twice. Pure and clock-free: the caller passes `now` (ms), so the order of late,
 * repeated and missing answers can be tested with a manual clock (tileLoads.test.ts).
 *
 *   want ──► pending ──resolve──► loaded | empty
 *              │  ▲
 *      reject/timeout  due
 *              ▼  │
 *            waiting ──(attempts used up)──► failed ──(cooldown)──► pending, a fresh round
 *
 * An answer counts only for the request that is current for its tile: a late answer to a
 * request that already timed out, or a second answer to the same request, is dropped.
 */
export type LoadState = 'pending' | 'waiting' | 'loaded' | 'empty' | 'failed'

export interface LoadPolicy {
  /** Wait before each retry, ms; its length is the number of retries after the first try. */
  retryDelaysMs: readonly number[]
  /** A request with no answer for this long counts as failed, ms. */
  timeoutMs: number
  /** A tile that used up its retries starts a fresh round after this long, ms. */
  failedCooldownMs: number
}

export const LOAD_POLICY: LoadPolicy = { retryDelaysMs: [1000, 3000, 9000], timeoutMs: 20000, failedCooldownMs: 30000 }

interface Entry<T> {
  tile: T
  state: LoadState
  /** Tries started so far. */
  attempts: number
  /** Id of the current request while pending. */
  id: number
  /** When the current request was sent (pending), the next one is due (waiting), or it failed, ms. */
  at: number
}

export interface LoadRequest<T> {
  id: number
  key: string
  tile: T
}

export class TileLoads<T> {
  private readonly entries = new Map<string, Entry<T>>()
  private readonly byId = new Map<number, string>()
  private nextId = 0
  private readonly policy: LoadPolicy

  constructor(policy: LoadPolicy = LOAD_POLICY) {
    this.policy = policy
  }

  state(key: string): LoadState | undefined {
    return this.entries.get(key)?.state
  }

  keys(): string[] {
    return [...this.entries.keys()]
  }

  /** Tiles still on their way: being fetched or waiting for a retry. */
  inFlight(): number {
    let n = 0
    for (const e of this.entries.values()) if (e.state === 'pending' || e.state === 'waiting') n++
    return n
  }

  private send(key: string, e: Entry<T>, now: number): LoadRequest<T> {
    e.state = 'pending'
    e.attempts++
    e.id = ++this.nextId
    e.at = now
    this.byId.set(e.id, key)
    return { id: e.id, key, tile: e.tile }
  }

  /** Start loading a tile. Null when it is already known (in any state). */
  want(key: string, tile: T, now: number): LoadRequest<T> | null {
    if (this.entries.has(key)) return null
    const e: Entry<T> = { tile, state: 'pending', attempts: 0, id: 0, at: now }
    this.entries.set(key, e)
    return this.send(key, e, now)
  }

  /** The entry a request id is the current request of, or null for a stale or repeated answer. */
  private current(id: number): { key: string; e: Entry<T> } | null {
    const key = this.byId.get(id)
    if (key === undefined) return null
    this.byId.delete(id)
    const e = this.entries.get(key)
    return e && e.state === 'pending' && e.id === id ? { key, e } : null
  }

  /** An answer arrived. Returns the tile's key when the answer counts, else null. */
  resolve(id: number, outcome: 'loaded' | 'empty'): string | null {
    const c = this.current(id)
    if (!c) return null
    c.e.state = outcome
    return c.key
  }

  private retryOrFail(e: Entry<T>, now: number): void {
    const delay = this.policy.retryDelaysMs[e.attempts - 1]
    if (delay === undefined) {
      e.state = 'failed'
      e.at = now
    } else {
      e.state = 'waiting'
      e.at = now + delay
    }
  }

  /** A request failed. Returns the tile's key when the failure counts, else null. */
  reject(id: number, now: number): string | null {
    const c = this.current(id)
    if (!c) return null
    this.retryOrFail(c.e, now)
    return c.key
  }

  /** Time passes: requests that timed out fail, and retries that are due are returned to send. */
  tick(now: number): LoadRequest<T>[] {
    const out: LoadRequest<T>[] = []
    for (const [key, e] of this.entries) {
      if (e.state === 'pending' && now - e.at >= this.policy.timeoutMs) {
        this.byId.delete(e.id)
        this.retryOrFail(e, now)
      }
      if (e.state === 'failed' && now - e.at >= this.policy.failedCooldownMs) {
        e.attempts = 0
        out.push(this.send(key, e, now))
      } else if (e.state === 'waiting' && now >= e.at) out.push(this.send(key, e, now))
    }
    return out
  }

  /** Drop a tile (it left the kept ring). A later answer to its request is ignored. */
  forget(key: string): void {
    const e = this.entries.get(key)
    if (!e) return
    this.byId.delete(e.id)
    this.entries.delete(key)
  }

  clear(): void {
    this.entries.clear()
    this.byId.clear()
  }
}
