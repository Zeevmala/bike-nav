/**
 * The rider: a small kinematic bicycle model in the scene plane (x east, z south), and a
 * sampler for riding along a planned route. No renderer, no DOM.
 *
 * `heading` is a compass bearing in radians: 0 = north (−z), π/2 = east (+x), clockwise.
 */
export interface BikeState {
  x: number
  z: number
  heading: number
  /** m/s; slightly negative when backing out of a dead end. */
  speed: number
  /** Smoothed handlebar position, −1 (full left) … 1 (full right). */
  steer: number
}

export interface BikeInput {
  /** 0 … 1 pedalling effort. */
  throttle: number
  /** 0 … 1. Held at a standstill it rolls the bike backwards. */
  brake: number
  /** −1 (left) … 1 (right). */
  steer: number
}

export const BIKE_LIMITS = {
  /** 34 km/h flat out: quick for a city bike, slow enough to read the street. */
  maxSpeed: 9.5,
  accel: 2.6,
  brake: 6,
  /** Rolling and air drag at speed, m/s². */
  drag: 0.5,
  reverseSpeed: 1.2,
  wheelbase: 1.05,
  /** Handlebar lock at walking pace and at top speed, radians. */
  steerSlow: (34 * Math.PI) / 180,
  steerFast: (5 * Math.PI) / 180,
  /** How fast the bars follow the input, per second. */
  steerRate: 6,
} as const

export const forwardOf = (heading: number): [number, number] => [Math.sin(heading), -Math.cos(heading)]

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** Advance the bike by `dt` seconds. Pure: returns a new state. */
export function stepBike(s: BikeState, input: BikeInput, dt: number): BikeState {
  const L = BIKE_LIMITS
  const throttle = clamp(input.throttle, 0, 1)
  const brake = clamp(input.brake, 0, 1)
  const target = clamp(input.steer, -1, 1)
  const steer = s.steer + (target - s.steer) * Math.min(1, L.steerRate * dt)

  let speed = s.speed
  if (brake > 0 && speed <= 0.05 && throttle === 0) {
    speed = -L.reverseSpeed * brake
  } else {
    if (speed < 0) speed = 0
    speed += throttle * L.accel * (1 - speed / L.maxSpeed) * dt
    speed -= brake * L.brake * dt
    speed -= L.drag * (0.25 + speed / L.maxSpeed) * dt * (throttle > 0 ? 0.4 : 1)
    speed = clamp(speed, 0, L.maxSpeed)
  }

  const lock = L.steerSlow + (L.steerFast - L.steerSlow) * clamp(Math.abs(speed) / L.maxSpeed, 0, 1) ** 0.6
  // A little turning authority at a standstill, so the rider can aim before pedalling.
  const turnSpeed = Math.abs(speed) > 0.05 ? speed : throttle > 0 || Math.abs(target) > 0.05 ? 0.5 : 0
  const heading = s.heading + ((turnSpeed * Math.tan(steer * lock)) / L.wheelbase) * dt
  const [fx, fz] = forwardOf(heading)
  return { x: s.x + fx * speed * dt, z: s.z + fz * speed * dt, heading: wrapAngle(heading), speed, steer }
}

/** Wrap to (−π, π]. */
export function wrapAngle(a: number): number {
  const t = ((a + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI
  return t === -Math.PI ? Math.PI : t
}

/** Compass bearing of the vector (dx, dz) in the scene plane. */
export const bearingOf = (dx: number, dz: number): number => Math.atan2(dx, -dz)

/** Position and bearing at a distance along a polyline given as x0, z0, x1, z1, … */
export class PathSampler {
  readonly length: number
  private readonly cum: number[] = [0]
  private readonly pts: ArrayLike<number>

  constructor(pts: ArrayLike<number>) {
    this.pts = pts
    for (let i = 2; i + 1 < pts.length; i += 2) {
      this.cum.push(this.cum[this.cum.length - 1] + Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]))
    }
    this.length = this.cum[this.cum.length - 1]
  }

  at(s: number): { x: number; z: number; heading: number } {
    const d = clamp(s, 0, this.length)
    // Binary search for the segment that holds distance d.
    let lo = 0
    let hi = this.cum.length - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (this.cum[mid] <= d) lo = mid
      else hi = mid
    }
    const p = this.pts
    const ax = p[lo * 2]
    const az = p[lo * 2 + 1]
    const bx = p[hi * 2] ?? ax
    const bz = p[hi * 2 + 1] ?? az
    const seg = this.cum[hi] - this.cum[lo]
    const t = seg > 0 ? (d - this.cum[lo]) / seg : 0
    return { x: ax + (bx - ax) * t, z: az + (bz - az) * t, heading: seg > 0 ? bearingOf(bx - ax, bz - az) : 0 }
  }
}

/** Turn `from` toward `to` by at most `maxStep` radians, the short way round. */
export function turnToward(from: number, to: number, maxStep: number): number {
  const d = wrapAngle(to - from)
  return wrapAngle(from + clamp(d, -maxStep, maxStep))
}
