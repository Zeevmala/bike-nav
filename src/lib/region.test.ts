import { describe, expect, it } from 'vitest'
import { LAUNCH_REGION, inBBox } from './region.ts'

describe('launch region', () => {
  it('contains its own center', () => {
    expect(inBBox(LAUNCH_REGION.center, LAUNCH_REGION.bbox)).toBe(true)
  })

  it('catches swapped axis order (lat, lng) — the classic bug', () => {
    const [lng, lat] = LAUNCH_REGION.center
    expect(inBBox([lat, lng], LAUNCH_REGION.bbox)).toBe(false)
  })

  it('rejects non-finite input', () => {
    expect(inBBox([Number.NaN, 32.08], LAUNCH_REGION.bbox)).toBe(false)
  })
})
