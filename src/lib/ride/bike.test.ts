import { describe, expect, it } from 'vitest'
import { bearingOf, BIKE_LIMITS, forwardOf, PathSampler, stepBike, turnToward, wrapAngle, type BikeInput, type BikeState } from './bike.ts'

const rest: BikeState = { x: 0, z: 0, heading: 0, speed: 0, steer: 0 }
const run = (s: BikeState, input: BikeInput, seconds: number, dt = 1 / 60) => {
  for (let t = 0; t < seconds; t += dt) s = stepBike(s, input, dt)
  return s
}

describe('bike model', () => {
  it('heading is a compass bearing: north is −z, east is +x', () => {
    expect(forwardOf(0)).toEqual([0, -1])
    expect(forwardOf(Math.PI / 2)[0]).toBeCloseTo(1)
    expect(bearingOf(1, 0)).toBeCloseTo(Math.PI / 2)
    expect(bearingOf(0, -1)).toBeCloseTo(0)
  })

  it('pedalling north moves north and tops out at the speed limit', () => {
    const s = run(rest, { throttle: 1, brake: 0, steer: 0 }, 30)
    expect(s.x).toBeCloseTo(0, 6)
    expect(s.z).toBeLessThan(-150)
    expect(s.speed).toBeGreaterThan(BIKE_LIMITS.maxSpeed * 0.85)
    expect(s.speed).toBeLessThanOrEqual(BIKE_LIMITS.maxSpeed)
  })

  it('covers real metres: one minute at a held 5 m/s is 300 m', () => {
    let s: BikeState = { ...rest, speed: 5 }
    // Hold speed by resetting it each step; the integrator itself must not stretch distance.
    for (let i = 0; i < 3600; i++) s = { ...stepBike({ ...s, speed: 5 }, { throttle: 0, brake: 0, steer: 0 }, 1 / 60) }
    expect(Math.abs(Math.hypot(s.x, s.z) - 300)).toBeLessThan(1.5)
  })

  it('steering right increases the bearing, left decreases it', () => {
    const moving: BikeState = { ...rest, speed: 4 }
    expect(run(moving, { throttle: 0.5, brake: 0, steer: 1 }, 0.5).heading).toBeGreaterThan(0)
    expect(run(moving, { throttle: 0.5, brake: 0, steer: -1 }, 0.5).heading).toBeLessThan(0)
  })

  it('turns tighter at walking pace than at speed', () => {
    const yaw = (speed: number) => Math.abs(run({ ...rest, speed }, { throttle: 0.6, brake: 0, steer: 1 }, 0.3).heading) / speed
    expect(yaw(1.5)).toBeGreaterThan(yaw(8))
  })

  it('brakes to a stop, then rolls back slowly while the brake is held', () => {
    const stopped = run({ ...rest, speed: 8 }, { throttle: 0, brake: 1, steer: 0 }, 2)
    expect(stopped.speed).toBeLessThanOrEqual(0)
    const back = run(stopped, { throttle: 0, brake: 1, steer: 0 }, 1)
    expect(back.speed).toBeCloseTo(-BIKE_LIMITS.reverseSpeed)
    expect(back.z).toBeGreaterThan(stopped.z)
  })

  it('coasts down without input and never goes negative by itself', () => {
    const s = run({ ...rest, speed: 6 }, { throttle: 0, brake: 0, steer: 0 }, 60)
    expect(s.speed).toBe(0)
  })

  it('clamps wild input', () => {
    const s = stepBike(rest, { throttle: 9, brake: -3, steer: 40 }, 1 / 60)
    expect(s.steer).toBeLessThanOrEqual(1)
    expect(Number.isFinite(s.x + s.z + s.heading + s.speed)).toBe(true)
  })
})

describe('angles and paths', () => {
  it('wraps angles and turns the short way', () => {
    expect(wrapAngle(3 * Math.PI)).toBeCloseTo(Math.PI)
    expect(wrapAngle(-Math.PI / 2)).toBeCloseTo(-Math.PI / 2)
    expect(turnToward(3, -3, 0.1)).toBeCloseTo(3.1)
    expect(turnToward(0, 1, 5)).toBeCloseTo(1)
  })

  it('samples a path by distance with the bearing of each leg', () => {
    const path = new PathSampler([0, 0, 100, 0, 100, 50])
    expect(path.length).toBe(150)
    expect(path.at(50)).toEqual({ x: 50, z: 0, heading: Math.PI / 2 })
    const p = path.at(125)
    expect(p.x).toBe(100)
    expect(p.z).toBe(25)
    expect(p.heading).toBeCloseTo(Math.PI) // +z is south
    expect(path.at(-5).x).toBe(0)
    expect(path.at(999).z).toBe(50)
  })
})
