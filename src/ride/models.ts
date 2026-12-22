// Low-poly models for the ride, built from three.js primitives at start-up: street trees and
// furniture (instanced per tile) and the rider's cockpit. Nothing is loaded from a file.
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { InstanceKind } from '../lib/ride/tileScene.ts'

/** Give a geometry one flat vertex colour (sRGB hex in, linear floats stored). */
function tinted(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const out = g.index ? g.toNonIndexed() : g
  const c = new THREE.Color(hex)
  const n = out.attributes.position.count
  const arr = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3)
  out.setAttribute('color', new THREE.BufferAttribute(arr, 3))
  out.deleteAttribute('uv')
  return out
}

const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => tinted(new THREE.BoxGeometry(w, h, d).translate(x, y, z), hex)
const cyl = (rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 6) =>
  tinted(new THREE.CylinderGeometry(rt, rb, h, seg).translate(x, y + h / 2, z), hex)

function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(parts, false)
  if (!g) throw new Error('could not merge model parts')
  g.computeVertexNormals()
  return g
}

/**
 * A broad street tree (ficus-like): trunk and two canopy blobs, about 8 m at scale 1.
 * Kept to about 50 triangles: a tile can hold a thousand of them.
 */
function tree(): THREE.BufferGeometry {
  const blob = (r: number, x: number, y: number, z: number, hex: number) =>
    tinted(new THREE.IcosahedronGeometry(r, 0).scale(1, 0.8, 1).translate(x, y, z), hex)
  return merged([
    tinted(new THREE.CylinderGeometry(0.16, 0.26, 3.6, 5, 1, true).translate(0, 1.8, 0), 0x6b5843),
    blob(2.9, 0.2, 5.3, 0, 0x6fa552),
    blob(2.1, -0.9, 4.3, 0.7, 0x629647),
  ])
}

const MODELS: Readonly<Record<InstanceKind, () => THREE.BufferGeometry>> = {
  tree,
  treeDecor: tree,
  lamp: () =>
    merged([cyl(0.06, 0.09, 7.5, 0, 0, 0, 0x6f7479, 6), box(1.5, 0.08, 0.1, 0.7, 7.45, 0, 0x6f7479), box(0.5, 0.1, 0.22, 1.35, 7.38, 0, 0xe9e4cf)]),
  signal: () =>
    merged([
      cyl(0.07, 0.07, 3.3, 0, 0, 0, 0x2f3336, 6),
      box(0.3, 0.9, 0.26, 0, 3.55, 0, 0x1d1f21),
      box(0.16, 0.16, 0.04, 0, 3.84, 0.15, 0xd8473c),
      box(0.16, 0.16, 0.04, 0, 3.56, 0.15, 0x6b5a1e),
      box(0.16, 0.16, 0.04, 0, 3.28, 0.15, 0x2f6b3a),
    ]),
  bench: () => merged([box(1.6, 0.08, 0.45, 0, 0.45, 0, 0x8a6a48), box(1.6, 0.5, 0.06, 0, 0.75, -0.2, 0x8a6a48), box(0.08, 0.45, 0.4, -0.7, 0.22, 0, 0x3a3d40), box(0.08, 0.45, 0.4, 0.7, 0.22, 0, 0x3a3d40)]),
  busStop: () =>
    merged([
      box(3.2, 0.08, 1.3, 0, 2.5, 0, 0x4d5257),
      box(3.2, 1.9, 0.05, 0, 1.4, -0.6, 0x9db7c4),
      cyl(0.04, 0.04, 2.5, -1.55, 0, 0.6, 0x4d5257, 5),
      cyl(0.04, 0.04, 2.5, 1.55, 0, 0.6, 0x4d5257, 5),
      box(2.2, 0.06, 0.4, 0, 0.5, -0.35, 0x6b7076),
    ]),
  bikeRack: () => merged([0, 1, 2].flatMap((i) => [cyl(0.03, 0.03, 0.8, -0.3, 0, i * 0.7 - 0.7, 0x70767b, 5), cyl(0.03, 0.03, 0.8, 0.3, 0, i * 0.7 - 0.7, 0x70767b, 5), box(0.66, 0.06, 0.06, 0, 0.8, i * 0.7 - 0.7, 0x70767b)])),
  // A bike-share dock row, in the green of Tel Aviv's scheme.
  bikeShare: () =>
    merged([
      box(0.25, 0.12, 6, 0, 0.06, 0, 0x4f5559),
      ...[0, 1, 2, 3, 4, 5].flatMap((i) => [box(0.16, 0.85, 0.16, 0, 0.5, i * 1 - 2.5, 0x2f9e5b), box(0.08, 0.5, 1.1, 0.55, 0.55, i * 1 - 2.5, 0x2a8a50)]),
      box(0.35, 1.7, 0.2, 0, 0.85, -3.2, 0x2f9e5b),
    ]),
  fountain: () => merged([cyl(1.6, 1.7, 0.45, 0, 0, 0, 0xb7b2a6, 12), cyl(1.4, 1.4, 0.06, 0, 0.4, 0, 0x6aa9c9, 12), cyl(0.12, 0.2, 0.9, 0, 0.4, 0, 0xb7b2a6, 6)]),
}

let cache: Partial<Record<InstanceKind, THREE.BufferGeometry>> = {}
export function modelFor(kind: InstanceKind): THREE.BufferGeometry {
  return (cache[kind] ??= MODELS[kind]())
}
export function disposeModels(): void {
  for (const g of Object.values(cache)) g.dispose()
  cache = {}
}

/** Kinds that cast a shadow; small furniture does not earn the cost. */
export const CASTS_SHADOW: ReadonlySet<InstanceKind> = new Set<InstanceKind>(['tree', 'treeDecor', 'busStop'])

export interface Cockpit {
  group: THREE.Group
  /** The part that turns with the bars. */
  bars: THREE.Group
  dispose(): void
}

/**
 * Handlebars as the rider sees them: bar, grips, brake levers, stem, bell, the computer and
 * the top of the front wheel, with forearms and gloves. Sits in camera space.
 */
export function buildCockpit(display: THREE.Texture): Cockpit {
  const mat = (hex: number, rough = 0.6, metal = 0.1) => new THREE.MeshStandardMaterial({ color: hex, roughness: rough, metalness: metal })
  const metal = mat(0x9aa0a6, 0.35, 0.8)
  const rubber = mat(0x1c1d1f, 0.9, 0)
  const frame = mat(0xd9dde0, 0.5, 0.3)
  const glove = mat(0x3a3530, 0.95, 0)
  const sleeve = mat(0x23272b, 0.95, 0)
  const brass = mat(0xb8923a, 0.35, 0.7)
  const disposables: { dispose(): void }[] = [metal, rubber, frame, glove, sleeve, brass]
  const mesh = (g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
    const o = new THREE.Mesh(g, m)
    o.position.set(x, y, z)
    o.rotation.set(rx, ry, rz)
    disposables.push(g)
    return o
  }
  const group = new THREE.Group()
  const bars = new THREE.Group()
  group.add(bars)
  // Bar (along x), swept back slightly at the ends.
  bars.add(mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.5, 10), metal, 0, 0, 0, 0, 0, Math.PI / 2))
  for (const s of [-1, 1]) {
    bars.add(mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.13, 10), metal, s * 0.3, 0, 0.022, 0, s * -0.38, Math.PI / 2))
    bars.add(mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.13, 12), rubber, s * 0.41, 0, 0.06, 0, s * -0.38, Math.PI / 2))
    // Brake lever.
    bars.add(mesh(new THREE.BoxGeometry(0.11, 0.012, 0.014), metal, s * 0.36, -0.012, -0.005, 0, s * -0.5, 0))
    // Glove and forearm reaching in from below the frame.
    bars.add(mesh(new THREE.SphereGeometry(0.048, 12, 10).scale(1.25, 0.85, 1), glove, s * 0.41, 0.012, 0.06))
    const arm = mesh(new THREE.CylinderGeometry(0.04, 0.055, 0.5, 10), sleeve, s * 0.47, -0.12, 0.28)
    arm.rotation.set(1.05, 0, s * -0.22)
    bars.add(arm)
  }
  // Stem, computer, bell.
  bars.add(mesh(new THREE.BoxGeometry(0.04, 0.03, 0.1), rubber, 0, -0.005, 0.045))
  const screen = new THREE.MeshBasicMaterial({ map: display, toneMapped: false })
  disposables.push(screen)
  bars.add(mesh(new THREE.BoxGeometry(0.09, 0.012, 0.055), rubber, 0, 0.022, 0.005, 0.5))
  // Faces up and toward the rider.
  bars.add(mesh(new THREE.PlaneGeometry(0.08, 0.04), screen, 0, 0.0295, 0.0085, -Math.PI / 2 + 0.5))
  bars.add(mesh(new THREE.SphereGeometry(0.022, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), brass, -0.16, 0.012, 0.01))
  // Head tube, fork crown and the top of the front tyre (does not turn the same way in view,
  // but following the bars reads right from the saddle).
  bars.add(mesh(new THREE.CylinderGeometry(0.02, 0.024, 0.34, 10), frame, 0, -0.17, 0.05, 0.3))
  bars.add(mesh(new THREE.BoxGeometry(0.12, 0.03, 0.05), frame, 0, -0.32, -0.0, 0.3))
  const tyre = mesh(new THREE.TorusGeometry(0.33, 0.022, 8, 28), rubber, 0, -0.62, -0.1, 0, Math.PI / 2, 0)
  bars.add(tyre)
  // Front mudguard over the tyre.
  bars.add(mesh(new THREE.TorusGeometry(0.36, 0.035, 6, 20, Math.PI * 0.7), frame, 0, -0.62, -0.1, 0, Math.PI / 2, 0.35))
  return { group, bars, dispose: () => disposables.forEach((d) => d.dispose()) }
}
