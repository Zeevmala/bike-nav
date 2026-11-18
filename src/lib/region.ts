/**
 * Launch region. All coordinates are EPSG:4326, GeoJSON axis order [lng, lat].
 * Bbox covers Tel Aviv-Yafo plus a ride-in margin (Ramat Gan, Givatayim, Bat Yam, Holon).
 */
export type LngLat = readonly [lng: number, lat: number]
export type BBox = readonly [west: number, south: number, east: number, north: number]

export const LAUNCH_REGION = {
  name: 'Tel Aviv-Yafo',
  center: [34.7818, 32.0853] as LngLat,
  bbox: [34.73, 32.0, 34.86, 32.15] as BBox,
  defaultZoom: 13,
} as const

export function inBBox([lng, lat]: LngLat, [w, s, e, n]: BBox): boolean {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return false
  return lng >= w && lng <= e && lat >= s && lat <= n
}
