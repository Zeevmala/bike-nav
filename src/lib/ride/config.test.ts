import { describe, expect, it } from 'vitest'
import { inBBox, LAUNCH_REGION } from '../region.ts'
import { DEFAULT_RIDE_START, formatRideHash, parseRideHash, resolveRide } from './config.ts'

describe('ride tileset URL', () => {
  it('is ride.pmtiles under the app base when the tiles were built', () => {
    expect(resolveRide({}, '/', true)).toBe('/ride.pmtiles')
    expect(resolveRide({}, '/bike-nav/', true)).toBe('/bike-nav/ride.pmtiles')
    expect(resolveRide({}, '/bike-nav', true)).toBe('/bike-nav/ride.pmtiles')
  })
  it('a build without ride tiles has no ride', () => {
    expect(resolveRide({})).toBeNull()
    expect(resolveRide({}, '/bike-nav/', false)).toBeNull()
  })
  it('takes an override and can be switched off', () => {
    expect(resolveRide({ VITE_RIDE_URL: 'https://cdn.example/ride.pmtiles' })).toBe('https://cdn.example/ride.pmtiles')
    expect(resolveRide({ VITE_RIDE_URL: 'off' }, '/', true)).toBeNull()
  })
})

describe('ride links', () => {
  it('the default start is inside the launch region', () => {
    expect(inBBox(DEFAULT_RIDE_START, LAUNCH_REGION.bbox)).toBe(true)
  })
  it('reads [lng, lat] and an optional bearing', () => {
    expect(parseRideHash('#ride=34.7745,32.0700')).toEqual({ start: [34.7745, 32.07], bearing: null })
    expect(parseRideHash('#ride=34.7745,32.0700,-90')).toEqual({ start: [34.7745, 32.07], bearing: 270 })
    expect(parseRideHash('#ride')).toEqual({ start: DEFAULT_RIDE_START, bearing: null })
  })
  it('never starts a ride outside the region or from a broken link', () => {
    expect(parseRideHash('#ride=35.2,31.78')?.start).toEqual(DEFAULT_RIDE_START) // Jerusalem
    expect(parseRideHash('#ride=32.07,34.77')?.start).toEqual(DEFAULT_RIDE_START) // swapped axes
    expect(parseRideHash('#ride=abc')?.start).toEqual(DEFAULT_RIDE_START)
  })
  it('ignores other hashes', () => {
    expect(parseRideHash('')).toBeNull()
    expect(parseRideHash('#map=13/32/34')).toBeNull()
    expect(parseRideHash('#rider=1,2')).toBeNull()
  })
  it('round-trips through formatRideHash', () => {
    expect(parseRideHash(formatRideHash([34.78123, 32.08456], 45))).toEqual({ start: [34.78123, 32.08456], bearing: 45 })
  })
})
