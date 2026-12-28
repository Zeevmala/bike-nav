/// <reference lib="webworker" />
// Ride tile worker: fetches a tile from the ride PMTiles (HTTP range requests), decodes it
// and builds its scene off the main thread, then transfers the typed arrays back.
// All geometry logic lives in src/lib/ride/** (unit-tested); this file is only plumbing.
import { PMTiles } from 'pmtiles'
import { decodeTile } from '../lib/ride/decode.ts'
import { makeFrame, type Frame, type TileId } from '../lib/ride/frame.ts'
import { buildTileScene, transferables, type TileScene } from '../lib/ride/tileScene.ts'
import type { LngLat } from '../lib/region.ts'

export type WorkerRequest =
  | { type: 'init'; url: string; origin: LngLat }
  | { type: 'load'; id: number; tile: TileId }

export type WorkerResponse =
  | { type: 'ready'; bounds: [number, number, number, number]; zoom: number; schema: string }
  | { type: 'tile'; id: number; tile: TileId; scene: TileScene | null; ms: number }
  | { type: 'error'; id: number | null; message: string }

let archive: PMTiles | null = null
let archiveUrl = ''
let frame: Frame | null = null
const scope = self as unknown as DedicatedWorkerGlobalScope
const post = (msg: WorkerResponse, transfer: Transferable[] = []) => scope.postMessage(msg, transfer)

scope.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data
  try {
    if (msg.type === 'init') {
      archiveUrl = msg.url
      archive = new PMTiles(msg.url)
      frame = makeFrame(msg.origin)
      const h = await archive.getHeader()
      const meta = (await archive.getMetadata()) as { name?: unknown } | null
      post({ type: 'ready', bounds: [h.minLon, h.minLat, h.maxLon, h.maxLat], zoom: h.maxZoom, schema: String(meta?.name ?? '') })
      return
    }
    if (!archive || !frame) throw new Error('ride worker used before init')
    const t0 = performance.now()
    const resp = await archive.getZxy(msg.tile.z, msg.tile.x, msg.tile.y)
    if (!resp) {
      post({ type: 'tile', id: msg.id, tile: msg.tile, scene: null, ms: 0 })
      return
    }
    const scene = buildTileScene(decodeTile(resp.data), msg.tile, frame)
    post({ type: 'tile', id: msg.id, tile: msg.tile, scene, ms: performance.now() - t0 }, transferables(scene))
  } catch (err) {
    // The archive object keeps a failed directory read; a fresh one lets the retry start clean.
    if (msg.type === 'load' && archiveUrl) archive = new PMTiles(archiveUrl)
    post({ type: 'error', id: msg.type === 'load' ? msg.id : null, message: err instanceof Error ? err.message : String(err) })
  }
}
