import { describe, expect, it } from 'vitest'
import { LOAD_POLICY, TileLoads, type LoadPolicy } from './tileLoads.ts'

const policy: LoadPolicy = { retryDelaysMs: [1000, 3000], timeoutMs: 20000, failedCooldownMs: 30000 }

// Manual clock throughout: `now` is passed in, nothing sleeps.
describe('TileLoads', () => {
  it('loads a tile once and ignores a second ask for it', () => {
    const l = new TileLoads<string>(policy)
    const req = l.want('a', 'A', 0)
    expect(req).toEqual({ id: 1, key: 'a', tile: 'A' })
    expect(l.want('a', 'A', 5)).toBeNull()
    expect(l.state('a')).toBe('pending')
    expect(l.inFlight()).toBe(1)
    expect(l.resolve(req!.id, 'loaded')).toBe('a')
    expect(l.state('a')).toBe('loaded')
    expect(l.inFlight()).toBe(0)
  })

  it('drops an answer that arrives twice', () => {
    const l = new TileLoads<string>(policy)
    const req = l.want('a', 'A', 0)!
    expect(l.resolve(req.id, 'empty')).toBe('a')
    expect(l.resolve(req.id, 'loaded')).toBeNull()
    expect(l.reject(req.id, 10)).toBeNull()
    expect(l.state('a')).toBe('empty')
  })

  it('retries a failed request after the delay, with a new id', () => {
    const l = new TileLoads<string>(policy)
    const first = l.want('a', 'A', 0)!
    expect(l.reject(first.id, 100)).toBe('a')
    expect(l.state('a')).toBe('waiting')
    expect(l.inFlight()).toBe(1)
    expect(l.tick(1099)).toEqual([])
    const [second] = l.tick(1100)
    expect(second).toMatchObject({ key: 'a', tile: 'A' })
    expect(second.id).not.toBe(first.id)
    expect(l.state('a')).toBe('pending')
    expect(l.resolve(second.id, 'loaded')).toBe('a')
  })

  it('treats a request that never answers as failed, and ignores its late answer', () => {
    const l = new TileLoads<string>(policy)
    const first = l.want('a', 'A', 0)!
    expect(l.tick(19999)).toEqual([])
    expect(l.tick(20000)).toEqual([])
    expect(l.state('a')).toBe('waiting')
    const [second] = l.tick(21000)
    // The first request answers after all: it is no longer the current one.
    expect(l.resolve(first.id, 'loaded')).toBeNull()
    expect(l.state('a')).toBe('pending')
    expect(l.resolve(second.id, 'loaded')).toBe('a')
  })

  it('gives up after the retries, then starts a fresh round after the cooldown', () => {
    const l = new TileLoads<string>(policy)
    let req = l.want('a', 'A', 0)!
    let now = 0
    for (const delay of policy.retryDelaysMs) {
      l.reject(req.id, now)
      now += delay
      ;[req] = l.tick(now)
    }
    l.reject(req.id, now)
    expect(l.state('a')).toBe('failed')
    expect(l.inFlight()).toBe(0)
    expect(l.tick(now + 29999)).toEqual([])
    const [again] = l.tick(now + 30000)
    expect(again.key).toBe('a')
    expect(l.state('a')).toBe('pending')
    // The fresh round has its full set of retries again.
    l.reject(again.id, now + 30001)
    expect(l.state('a')).toBe('waiting')
  })

  it('forgets a tile: its answer is ignored and it can be wanted again', () => {
    const l = new TileLoads<string>(policy)
    const req = l.want('a', 'A', 0)!
    l.forget('a')
    expect(l.state('a')).toBeUndefined()
    expect(l.resolve(req.id, 'loaded')).toBeNull()
    expect(l.keys()).toEqual([])
    expect(l.want('a', 'A', 50)).not.toBeNull()
  })

  it('ships a policy with spaced, bounded retries', () => {
    expect(LOAD_POLICY.retryDelaysMs.length).toBeGreaterThan(0)
    expect(LOAD_POLICY.retryDelaysMs.length).toBeLessThanOrEqual(5)
    for (let i = 1; i < LOAD_POLICY.retryDelaysMs.length; i++) {
      expect(LOAD_POLICY.retryDelaysMs[i]).toBeGreaterThan(LOAD_POLICY.retryDelaysMs[i - 1])
    }
  })
})
