// Procedural textures for the ride, painted on a canvas at start-up: no image files, no
// third-party art. Facades are light so the per-building vertex tint shows through.
import * as THREE from 'three'

function canvasTexture(size: number, paint: (ctx: CanvasRenderingContext2D, s: number) => void, repeat: number): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = size
  const ctx = c.getContext('2d')
  if (!ctx) throw new Error('2D canvas is not available')
  paint(ctx, size)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  // The canvas holds 2 x 2 window bays, so one UV unit (one bay, one storey) is half of it.
  t.repeat.set(repeat, repeat)
  t.anisotropy = 8
  return t
}

/** Small deterministic PRNG so the textures are the same on every load. */
function mulberry(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** White-City plaster: a window per bay, some with a balcony slab, shutters or an air conditioner. */
export function plasterTexture(): THREE.CanvasTexture {
  return canvasTexture(
    512,
    (ctx, s) => {
      const rnd = mulberry(7)
      ctx.fillStyle = '#f3f0ea'
      ctx.fillRect(0, 0, s, s)
      // Plaster mottling.
      for (let i = 0; i < 2600; i++) {
        const v = 225 + Math.floor(rnd() * 26)
        ctx.fillStyle = `rgba(${v},${v - 3},${v - 9},0.35)`
        ctx.fillRect(rnd() * s, rnd() * s, 2 + rnd() * 5, 1 + rnd() * 3)
      }
      const h = s / 2
      for (let by = 0; by < 2; by++) {
        for (let bx = 0; bx < 2; bx++) {
          const x = bx * h
          const y = by * h
          // Floor line.
          ctx.fillStyle = 'rgba(120,112,100,0.28)'
          ctx.fillRect(x, y + h - 5, h, 5)
          const balcony = (bx + by) % 2 === 0
          const wx = x + h * 0.2
          const ww = h * 0.6
          const wy = y + h * (balcony ? 0.16 : 0.24)
          const wh = h * (balcony ? 0.62 : 0.44)
          ctx.fillStyle = '#d9d4c9'
          ctx.fillRect(wx - 5, wy - 5, ww + 10, wh + 10)
          const g = ctx.createLinearGradient(0, wy, 0, wy + wh)
          g.addColorStop(0, '#3d4f5e')
          g.addColorStop(1, '#58707f')
          ctx.fillStyle = g
          ctx.fillRect(wx, wy, ww, wh)
          // Mullions.
          ctx.fillStyle = '#e8e4da'
          ctx.fillRect(wx + ww / 2 - 2, wy, 4, wh)
          if (!balcony) ctx.fillRect(wx, wy + wh * 0.45, ww, 3)
          // A closed shutter on one bay.
          if (bx === 1 && by === 0) {
            ctx.fillStyle = '#c9c2b2'
            ctx.fillRect(wx, wy, ww / 2 - 2, wh)
            ctx.fillStyle = 'rgba(90,84,74,0.35)'
            for (let k = 0; k < 9; k++) ctx.fillRect(wx, wy + (k * wh) / 9, ww / 2 - 2, 2)
          }
          if (balcony) {
            // Balcony slab and a solid parapet, the Tel Aviv signature.
            ctx.fillStyle = '#ece8df'
            ctx.fillRect(x + h * 0.08, y + h * 0.58, h * 0.84, h * 0.24)
            ctx.fillStyle = 'rgba(70,64,56,0.4)'
            ctx.fillRect(x + h * 0.08, y + h * 0.82, h * 0.84, 6)
            ctx.fillStyle = 'rgba(255,255,255,0.5)'
            ctx.fillRect(x + h * 0.08, y + h * 0.58, h * 0.84, 4)
          } else {
            // Air-conditioner box under the sill.
            ctx.fillStyle = '#cfcac0'
            ctx.fillRect(x + h * 0.62, y + h * 0.74, h * 0.2, h * 0.12)
            ctx.fillStyle = 'rgba(60,60,60,0.35)'
            ctx.fillRect(x + h * 0.64, y + h * 0.77, h * 0.16, 3)
          }
        }
      }
    },
    0.5,
  )
}

/** Curtain wall: glass panes between mullions, with a few lit or shaded panes. */
export function glassTexture(): THREE.CanvasTexture {
  return canvasTexture(
    512,
    (ctx, s) => {
      const rnd = mulberry(11)
      ctx.fillStyle = '#e9eef2'
      ctx.fillRect(0, 0, s, s)
      const n = 4
      const p = s / n
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          const v = rnd()
          const g = ctx.createLinearGradient(0, j * p, 0, (j + 1) * p)
          g.addColorStop(0, v > 0.8 ? '#cfe0ec' : '#9fb6c7')
          g.addColorStop(1, v < 0.2 ? '#7f97aa' : '#b9ccd9')
          ctx.fillStyle = g
          ctx.fillRect(i * p + 3, j * p + 3, p - 6, p - 6)
        }
      }
      // Spandrel band at each storey (every second pane row).
      ctx.fillStyle = 'rgba(70,86,98,0.55)'
      for (let j = 0; j < n; j += 2) ctx.fillRect(0, (j + 2) * p - 14, s, 14)
    },
    0.5,
  )
}

/** The bike computer: speed in km/h, redrawn when the rounded value changes. */
export class SpeedDisplay {
  readonly texture: THREE.CanvasTexture
  private readonly ctx: CanvasRenderingContext2D
  private shown = -1

  constructor() {
    const c = document.createElement('canvas')
    c.width = 128
    c.height = 64
    const ctx = c.getContext('2d')
    if (!ctx) throw new Error('2D canvas is not available')
    this.ctx = ctx
    this.texture = new THREE.CanvasTexture(c)
    this.texture.colorSpace = THREE.SRGBColorSpace
    this.set(0)
  }

  set(kmh: number): void {
    const v = Math.max(0, Math.round(kmh))
    if (v === this.shown) return
    this.shown = v
    const { ctx } = this
    ctx.fillStyle = '#16191c'
    ctx.fillRect(0, 0, 128, 64)
    ctx.fillStyle = '#dfe9e2'
    ctx.font = 'bold 44px system-ui, sans-serif'
    ctx.textAlign = 'right'
    ctx.textBaseline = 'middle'
    ctx.fillText(String(v), 86, 34)
    ctx.font = '13px system-ui, sans-serif'
    ctx.textAlign = 'left'
    ctx.fillText('km/h', 90, 44)
    this.texture.needsUpdate = true
  }
}
