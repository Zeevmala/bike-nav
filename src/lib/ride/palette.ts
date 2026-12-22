/**
 * Colours of the ride scene. Stored as sRGB hex for people, handed to the renderer as linear
 * RGB floats (vertex colours are not colour-managed by three.js).
 */
import { INFRA_COLOR } from '../explain.ts'
import type { HeightSource } from './schema.ts'

export type RGB = readonly [number, number, number]

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)

/** `#rrggbb` or `#rgb` → linear RGB floats. Anything else → null. */
export function hexToLinear(hex: string): RGB | null {
  let h = hex.trim().toLowerCase()
  if (/^#[0-9a-f]{3}$/.test(h)) h = `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}`
  if (!/^#[0-9a-f]{6}$/.test(h)) return null
  const n = parseInt(h.slice(1), 16)
  return [toLinear(((n >> 16) & 255) / 255), toLinear(((n >> 8) & 255) / 255), toLinear((n & 255) / 255)]
}

const lin = (hex: string): RGB => hexToLinear(hex) ?? [1, 0, 1]

export const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
export const scale = (a: RGB, k: number): RGB => [a[0] * k, a[1] * k, a[2] * k]

/** A few colour names OSM mappers use in `building:colour`. */
const NAMED: Readonly<Record<string, string>> = {
  white: '#f4f1ea', black: '#2b2b2b', grey: '#9a9a9a', gray: '#9a9a9a', red: '#b5483a', brown: '#8a6748', beige: '#dccfb4',
  yellow: '#e3cf7a', orange: '#d98f4e', blue: '#6d8fb5', green: '#7d9a6b', pink: '#e0b3ad', silver: '#c5c9cc', cream: '#efe6cf',
}

/** `building:colour` value → linear RGB, or null when it is not a colour we can read. */
export function tagColour(v: string | undefined): RGB | null {
  if (!v) return null
  const s = v.trim().toLowerCase()
  return hexToLinear(NAMED[s] ?? s)
}

/** Tel Aviv plaster: whites, creams and pale sand, a little weathered. */
export const PLASTER: readonly RGB[] = ['#f1ede4', '#e9e3d6', '#f5f2ec', '#e2d9c6', '#ddd6c8', '#eee6d4', '#d9cfbc', '#f0e8dc', '#e6ded0', '#cfc7b8'].map(lin)
export const GLASS: readonly RGB[] = ['#8fa9bd', '#7f97ab', '#9db4c4', '#6f8799', '#a9bcc8'].map(lin)
export const PLAIN: readonly RGB[] = ['#b9b4aa', '#a9a59c', '#c4beb2', '#9d9a94'].map(lin)

export const GROUND = lin('#cbc5b9')
export const FLAT = {
  sea: lin('#3f8fb3'),
  water: lin('#5a9fc0'),
  park: lin('#8fb56f'),
  grass: lin('#9cbd78'),
  wood: lin('#6f9a5c'),
  sand: lin('#e6d5a4'),
  pitch: lin('#7fae74'),
  parking: lin('#6a6d70'),
  plaza: lin('#d6cebf'),
  construction: lin('#b9a88c'),
  pier: lin('#b8a98f'),
  cemetery: lin('#a9b592'),
  pool: lin('#62b6d6'),
  railway: lin('#8d8a84'),
  kerb: lin('#a7a49c'),
  asphalt: lin('#4b4e53'),
  asphaltMinor: lin('#55585c'),
  foot: lin('#d9d3c7'),
  steps: lin('#bfb9ad'),
  track: lin('#b3a184'),
  marking: lin('#e9e6dc'),
  zebra: lin('#eeece4'),
  railBed: lin('#7a766f'),
  rail: lin('#3c3d40'),
} as const

/** Bike surfaces take the app's own class colours, laid over asphalt, so the ride and the map agree. */
export const BIKE = {
  dedicated: mix(lin(INFRA_COLOR.dedicated), FLAT.asphalt, 0.25),
  lane: mix(lin(INFRA_COLOR.lane), FLAT.asphalt, 0.3),
  shared_path: mix(lin(INFRA_COLOR.shared_path), FLAT.foot, 0.35),
} as const

/** Data-source view: what each building's height rests on. */
export const SOURCE_COLOUR: Readonly<Record<HeightSource, RGB>> = {
  height: lin('#1f9d55'),
  levels: lin('#d9a514'),
  assumed: lin('#9aa1a9'),
}
export const SOURCE_HEX: Readonly<Record<HeightSource, string>> = { height: '#1f9d55', levels: '#d9a514', assumed: '#9aa1a9' }
