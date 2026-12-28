// The 3D ride: a three.js scene streamed from the ride tileset around a first-person bike.
//
// This file is the only place that knows about three.js objects. What to draw comes from
// src/lib/ride/** (tile → scene builder, bike model, street lookup), which is renderer-free
// and unit-tested; the engine uploads those arrays, moves the camera and reports to the HUD.
import * as THREE from 'three'
import { INFRA_COLOR, type InfraClass } from '../lib/explain.ts'
import { LAUNCH_REGION, type LngLat } from '../lib/region.ts'
import { BIKE_LIMITS, PathSampler, stepBike, turnToward, wrapAngle, type BikeInput, type BikeState } from '../lib/ride/bike.ts'
import { makeFrame, tileKey, tilesAround, type TileId } from '../lib/ride/frame.ts'
import { GROUND } from '../lib/ride/palette.ts'
import { HEIGHT_SOURCES, RIDE_SCHEMA, RIDE_ZOOM, type HeightSource } from '../lib/ride/schema.ts'
import { INSTANCE_KINDS, INSTANCE_STRIDE, offsetLine, type MeshData, type TileScene } from '../lib/ride/tileScene.ts'
import { TileLoads } from '../lib/ride/tileLoads.ts'
import { RideWorld, type StreetFix } from '../lib/ride/world.ts'
import { buildCockpit, CASTS_SHADOW, disposeModels, modelFor, type Cockpit } from './models.ts'
import { glassTexture, plasterTexture, SpeedDisplay } from './textures.ts'
import type { WorkerRequest, WorkerResponse } from './tiles.worker.ts'

export interface RouteLeg {
  /** EPSG:4326 `[lng, lat]`. */
  coordinates: readonly LngLat[]
  infra: InfraClass | null
}

export interface RideOptions {
  /** URL of the ride PMTiles. */
  url: string
  start: LngLat
  /** Compass bearing in degrees; default: along the nearest street. */
  bearing?: number | null
  /** A planned route to draw on the street and ride along. */
  route?: readonly RouteLeg[]
  onHud?: (hud: RideHud) => void
  /** Mini-map canvas, drawn north-up a few times a second. */
  minimap?: HTMLCanvasElement | null
  /** Start without sun shadows and with half the rule-placed trees. Default: on touch devices. */
  lite?: boolean
}

export type RidePhase = 'loading' | 'intro' | 'riding' | 'error'

export interface RideHud {
  phase: RidePhase
  error: string | null
  speedKmh: number
  street: StreetFix | null
  place: string | null
  /** Tiles still to arrive. */
  pending: number
  /** Buildings drawn in the loaded tiles. */
  buildings: number
  /** The same buildings by where their height came from; the three add up to `buildings`. */
  heights: Record<HeightSource, number>
  treesMapped: number
  treesDecor: number
  hasRoute: boolean
  autopilot: boolean
  /** 0…1 along the route while the autopilot rides it. */
  routeProgress: number
  sourceView: boolean
  position: LngLat
  bearing: number
}

interface TileObjects {
  group: THREE.Group
  walls: { mesh: THREE.Mesh; style: 'plaster' | 'glass' | 'plain'; color: THREE.BufferAttribute; color2: THREE.BufferAttribute }[]
  roof: { mesh: THREE.Mesh; color: THREE.BufferAttribute; color2: THREE.BufferAttribute } | null
  decor: THREE.Object3D[]
  stats: TileScene['stats']
}

const EYE = 1.52
const RIDER_RADIUS = 0.45
const LOAD_RING = 1
const KEEP_RING = 2
/** Sun from the south-west, mid-afternoon: long readable shadows down east-west streets. */
const SUN = new THREE.Vector3(-0.52, 0.62, 0.59).normalize()
const SKY_HORIZON = new THREE.Color(0xcfe2ee)
const SKY_ZENITH = new THREE.Color(0x4f8fd0)

const lin = (c: readonly [number, number, number]) => new THREE.Color().setRGB(c[0], c[1], c[2], THREE.LinearSRGBColorSpace)

export class RideEngine {
  readonly world = new RideWorld()
  private readonly opts: RideOptions
  private readonly frame = makeFrame(LAUNCH_REGION.center)
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.PerspectiveCamera(72, 1, 0.07, 9000)
  private readonly sun = new THREE.DirectionalLight(0xfff6e6, 2.5)
  private readonly fog = new THREE.Fog(SKY_HORIZON.getHex(), 140, 1000)
  private readonly ground: THREE.Mesh
  private readonly sky: THREE.Mesh
  private readonly cockpit: Cockpit
  private readonly display = new SpeedDisplay()
  private readonly materials: {
    plaster: THREE.MeshLambertMaterial
    glass: THREE.MeshPhongMaterial
    plain: THREE.MeshLambertMaterial
    roof: THREE.MeshLambertMaterial
    source: THREE.MeshLambertMaterial
    flat: THREE.MeshLambertMaterial
    prop: THREE.MeshLambertMaterial
  }
  private readonly textures: THREE.Texture[]
  private readonly worker: Worker
  /** Drawn tiles by key; `loads` knows the ones on their way, empty or failed. */
  private readonly tiles = new Map<string, TileObjects>()
  private readonly loads = new TileLoads<TileId>()
  private readonly container: HTMLElement
  private readonly resizeObserver: ResizeObserver
  private readonly listeners: (() => void)[] = []
  private readonly keys = new Set<string>()
  private routeMesh: THREE.Object3D | null = null
  private routePath: PathSampler | null = null
  private routeS = 0
  private raf = 0
  private last = 0
  private disposed = false
  private phase: RidePhase = 'loading'
  private error: string | null = null
  private introT = 0
  private centreWait = 0
  private overviewT = 0
  private introFrom = new THREE.Vector3()
  private bike: BikeState
  private placed = false
  private pointer: { id: number; x0: number; x: number } | null = null
  private brakeHeld = false
  private autopilot = false
  private sourceView = false
  private hudClock = 0
  private bob = 0
  private lean = 0
  private frames = 0
  private slowFrames = 0
  private shadows = true
  /** Share of the rule-placed trees that is drawn (1, 0.5 or 0.25); mapped trees always are. */
  private decorShare = 1
  private archiveBounds: [number, number, number, number] | null = null

  constructor(container: HTMLElement, opts: RideOptions) {
    this.container = container
    this.opts = opts
    const [e, n] = this.frame.toLocal(opts.start)
    this.bike = { x: e, z: -n, heading: ((opts.bearing ?? 0) * Math.PI) / 180, speed: 0, steer: 0 }

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.05
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFShadowMap
    this.renderer.domElement.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;outline:none'
    this.renderer.domElement.tabIndex = 0
    this.renderer.domElement.setAttribute('aria-label', 'תצוגת רכיבה בתלת־ממד')
    container.appendChild(this.renderer.domElement)

    this.scene.fog = this.fog
    this.scene.add(new THREE.HemisphereLight(0xe3edff, 0xd8d2c6, 1.45))
    this.sun.castShadow = true
    this.sun.shadow.mapSize.set(2048, 2048)
    const sc = this.sun.shadow.camera
    sc.left = sc.bottom = -110
    sc.right = sc.top = 110
    sc.near = 1
    sc.far = 700
    this.sun.shadow.bias = -0.0006
    this.sun.shadow.normalBias = 0.05
    this.scene.add(this.sun, this.sun.target)
    // Phones and tablets start without sun shadows and with half the rule-placed trees: no
    // phone GPU has been measured yet (docs/designs/ride-3d.md), so they start light and the
    // frame-time watchdog below only ever takes more away.
    if (opts.lite ?? window.matchMedia?.('(pointer: coarse)').matches ?? false) {
      this.setShadows(false)
      this.decorShare = 0.5
    }

    this.sky = new THREE.Mesh(
      new THREE.SphereGeometry(8000, 24, 12),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: { horizon: { value: SKY_HORIZON }, zenith: { value: SKY_ZENITH }, sun: { value: SUN } },
        vertexShader: 'varying vec3 d; void main(){ d = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `uniform vec3 horizon; uniform vec3 zenith; uniform vec3 sun; varying vec3 d;
          void main(){ vec3 n = normalize(d); float h = clamp(n.y, 0.0, 1.0);
            vec3 c = mix(horizon, zenith, pow(h, 0.55));
            float s = max(dot(n, sun), 0.0);
            c += vec3(1.0, 0.93, 0.78) * (pow(s, 600.0) * 3.0 + pow(s, 12.0) * 0.18);
            gl_FragColor = vec4(c, 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      }),
    )
    this.sky.renderOrder = -30
    this.sky.frustumCulled = false
    this.scene.add(this.sky)

    const plaster = plasterTexture()
    const glass = glassTexture()
    this.textures = [plaster, glass, this.display.texture]
    this.materials = {
      plaster: new THREE.MeshLambertMaterial({ map: plaster, vertexColors: true }),
      glass: new THREE.MeshPhongMaterial({ map: glass, vertexColors: true, shininess: 70, specular: 0x8899aa }),
      plain: new THREE.MeshLambertMaterial({ vertexColors: true }),
      roof: new THREE.MeshLambertMaterial({ vertexColors: true }),
      source: new THREE.MeshLambertMaterial({ vertexColors: true }),
      // Ground layers are coplanar and painted in order, bottom up, before anything with depth.
      flat: new THREE.MeshLambertMaterial({ vertexColors: true, depthTest: false, depthWrite: false }),
      prop: new THREE.MeshLambertMaterial({ vertexColors: true }),
    }
    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(40000, 40000).rotateX(-Math.PI / 2),
      new THREE.MeshLambertMaterial({ color: lin(GROUND), depthTest: false, depthWrite: false }),
    )
    this.ground.renderOrder = -20
    this.ground.receiveShadow = true
    this.ground.frustumCulled = false
    this.scene.add(this.ground)

    this.cockpit = buildCockpit(this.display.texture)
    this.cockpit.group.position.set(0, -0.27, -0.6)
    this.cockpit.group.rotation.x = 0.1
    this.cockpit.group.visible = false
    this.camera.add(this.cockpit.group)
    // The cockpit gets its own light so it reads the same in shade and sun.
    const fill = new THREE.PointLight(0xffffff, 0.6, 3)
    fill.position.set(0, 0.2, 0.2)
    this.camera.add(fill)
    this.scene.add(this.camera)

    this.worker = new Worker(new URL('./tiles.worker.ts', import.meta.url), { type: 'module' })
    this.worker.onmessage = (e: MessageEvent<WorkerResponse>) => this.onWorker(e.data)
    this.worker.onerror = (e) => this.fail(`worker: ${e.message}`)
    this.send({ type: 'init', url: new URL(opts.url, window.location.href).href, origin: LAUNCH_REGION.center })

    this.buildRoute()
    this.bindInput()
    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(container)
    this.resize()
    this.introFrom.set(this.bike.x - 260, 520, this.bike.z + 420)
    this.raf = requestAnimationFrame(this.tick)
  }

  // --- public API ----------------------------------------------------------------------------

  setBrake(on: boolean): void {
    this.brakeHeld = on
  }

  setAutopilot(on: boolean): void {
    this.autopilot = on && this.routePath !== null
    if (this.autopilot && this.routePath && this.routeS >= this.routePath.length - 1) this.routeS = 0
  }

  /** Data-source view: buildings tinted by where their height came from; rule-placed trees hidden. */
  setSourceView(on: boolean): void {
    this.sourceView = on
    for (const t of this.tiles.values()) this.applySourceView(t)
  }

  /** Sun shadows on or off (they are also dropped automatically when frames run long). */
  setShadows(on: boolean): void {
    this.shadows = on
    this.sun.castShadow = on
  }

  /** Draw this share of the rule-placed trees (they are most of the scene's triangles). */
  setDecorShare(share: number): void {
    this.decorShare = Math.max(0, Math.min(1, share))
    for (const t of this.tiles.values()) {
      for (const d of t.decor) d.count = Math.ceil((d.userData.full as number) * this.decorShare)
    }
  }

  /** Current state for the HUD and for QA. */
  hud(): RideHud {
    const heights = Object.fromEntries(HEIGHT_SOURCES.map((s) => [s, 0])) as Record<HeightSource, number>
    let treesMapped = 0
    let treesDecor = 0
    let buildings = 0
    for (const t of this.tiles.values()) {
      buildings += t.stats.buildings
      for (const s of HEIGHT_SOURCES) heights[s] += t.stats.heights[s]
      treesMapped += t.stats.treesMapped
      treesDecor += t.stats.treesDecor
    }
    const [lng, lat] = this.frame.toLngLat([this.bike.x, -this.bike.z])
    return {
      phase: this.phase,
      error: this.error,
      speedKmh: Math.abs(this.bike.speed) * 3.6,
      street: this.phase === 'riding' || this.phase === 'intro' ? this.world.locate(this.bike.x, this.bike.z) : null,
      place: this.world.nearestPlace(this.bike.x, this.bike.z),
      pending: this.loads.inFlight(),
      buildings,
      heights,
      treesMapped,
      treesDecor,
      hasRoute: this.routePath !== null,
      autopilot: this.autopilot,
      routeProgress: this.routePath ? this.routeS / Math.max(1, this.routePath.length) : 0,
      sourceView: this.sourceView,
      position: [lng, lat],
      bearing: ((this.bike.heading * 180) / Math.PI + 360) % 360,
    }
  }

  /** QA only: renderer counters and what is loaded. */
  debug() {
    const info = this.renderer.info
    return {
      tilesLoaded: this.tiles.size,
      tilesKnown: this.loads.keys().length,
      tilesFailed: this.loads.keys().filter((k) => this.loads.state(k) === 'failed').length,
      drawCalls: info.render.calls,
      triangles: info.render.triangles,
      shadows: this.shadows,
      decorShare: this.decorShare,
      pixelRatio: this.renderer.getPixelRatio(),
      bike: { ...this.bike },
      bounds: this.archiveBounds,
    }
  }

  /** QA only: put the rider somewhere and point them. Scene metres are derived from EPSG:4326. */
  teleport(p: LngLat, bearingDeg: number): void {
    const [e, n] = this.frame.toLocal(p)
    const free = this.world.collide(e, -n, RIDER_RADIUS)
    this.bike = { x: free.x, z: free.z, heading: (bearingDeg * Math.PI) / 180, speed: 0, steer: 0 }
    this.placed = true
  }

  /** QA only: advance the simulation without waiting for frames. */
  simulate(seconds: number, input: BikeInput, dt = 1 / 60): void {
    for (let t = 0; t < seconds; t += dt) this.advance(dt, input)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    cancelAnimationFrame(this.raf)
    this.worker.terminate()
    this.resizeObserver.disconnect()
    for (const off of this.listeners) off()
    for (const [key, t] of this.tiles) this.dropTile(key, t)
    this.tiles.clear()
    this.loads.clear()
    this.routeMesh?.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose()
        ;(o.material as THREE.Material).dispose()
      }
    })
    for (const m of Object.values(this.materials)) m.dispose()
    for (const t of this.textures) t.dispose()
    this.cockpit.dispose()
    disposeModels()
    this.ground.geometry.dispose()
    ;(this.ground.material as THREE.Material).dispose()
    this.sky.geometry.dispose()
    ;(this.sky.material as THREE.Material).dispose()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }

  // --- tiles ---------------------------------------------------------------------------------

  private send(msg: WorkerRequest): void {
    this.worker.postMessage(msg)
  }

  private fail(message: string): void {
    this.phase = 'error'
    this.error = message
    this.pushHud()
  }

  private onWorker(msg: WorkerResponse): void {
    if (this.disposed) return
    if (msg.type === 'ready') {
      // A cached copy of the app must not read tiles written for another version of the schema.
      if (msg.schema !== RIDE_SCHEMA) return this.fail(`ride tiles are "${msg.schema}", this app reads "${RIDE_SCHEMA}"; reload the page`)
      this.archiveBounds = msg.bounds
      if (msg.zoom !== RIDE_ZOOM) return this.fail(`ride tiles are z${msg.zoom}, expected z${RIDE_ZOOM}`)
      this.updateTiles()
      return
    }
    if (msg.type === 'error') {
      // A failed header read means there is no tileset; a failed tile is retried (tileLoads.ts).
      if (msg.id === null) this.fail(msg.message)
      else if (this.loads.reject(msg.id, performance.now()) !== null) console.warn('ride tile failed, will retry:', msg.message)
      return
    }
    // A late or repeated answer (its request timed out, or its tile was dropped) is ignored.
    const key = this.loads.resolve(msg.id, msg.scene ? 'loaded' : 'empty')
    if (key === null || !msg.scene) return
    this.tiles.set(key, this.addTile(msg.scene))
    this.world.addTile(msg.scene)
  }

  private wanted(ring: number): TileId[] {
    return tilesAround(this.frame.toLngLat([this.bike.x, -this.bike.z]) as [number, number], RIDE_ZOOM, ring)
  }

  private updateTiles(): void {
    if (!this.archiveBounds) return
    const now = performance.now()
    for (const t of this.wanted(LOAD_RING)) {
      const req = this.loads.want(tileKey(t), t, now)
      if (req) this.send({ type: 'load', id: req.id, tile: req.tile })
    }
    // Timed-out requests fail, and retries that are due go out again.
    for (const req of this.loads.tick(now)) this.send({ type: 'load', id: req.id, tile: req.tile })
    const keep = new Set(this.wanted(KEEP_RING).map(tileKey))
    for (const key of this.loads.keys()) {
      if (keep.has(key)) continue
      const t = this.tiles.get(key)
      if (t) this.dropTile(key, t)
      this.tiles.delete(key)
      this.loads.forget(key)
    }
  }

  private geometry(m: MeshData, flat = false): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(m.position, 3))
    if (m.normal) g.setAttribute('normal', new THREE.BufferAttribute(m.normal, 3))
    else if (flat) {
      const n = new Float32Array(m.position.length)
      for (let i = 1; i < n.length; i += 3) n[i] = 1
      g.setAttribute('normal', new THREE.BufferAttribute(n, 3))
    }
    if (m.uv) g.setAttribute('uv', new THREE.BufferAttribute(m.uv, 2))
    g.setAttribute('color', new THREE.BufferAttribute(m.color, 3))
    g.setIndex(new THREE.BufferAttribute(m.index, 1))
    return g
  }

  private addTile(s: TileScene): TileObjects {
    const group = new THREE.Group()
    group.position.set(s.center[0], 0, s.center[1])
    const out: TileObjects = { group, walls: [], roof: null, decor: [], stats: s.stats }

    if (s.flat.index.length) {
      const flat = new THREE.Mesh(this.geometry(s.flat, true), this.materials.flat)
      flat.renderOrder = -10
      flat.receiveShadow = true
      group.add(flat)
    }
    for (const style of ['plaster', 'glass', 'plain'] as const) {
      const m = s.walls[style]
      if (!m.index.length || !m.color2) continue
      const mesh = new THREE.Mesh(this.geometry(m), this.materials[style])
      mesh.castShadow = true
      mesh.receiveShadow = true
      group.add(mesh)
      out.walls.push({ mesh, style, color: mesh.geometry.getAttribute('color') as THREE.BufferAttribute, color2: new THREE.BufferAttribute(m.color2, 3) })
    }
    if (s.roofs.index.length && s.roofs.color2) {
      const mesh = new THREE.Mesh(this.geometry(s.roofs), this.materials.roof)
      mesh.castShadow = true
      mesh.receiveShadow = true
      group.add(mesh)
      out.roof = { mesh, color: mesh.geometry.getAttribute('color') as THREE.BufferAttribute, color2: new THREE.BufferAttribute(s.roofs.color2, 3) }
    }
    const m4 = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const up = new THREE.Vector3(0, 1, 0)
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3()
    const tint = new THREE.Color()
    for (const kind of INSTANCE_KINDS) {
      const arr = s.instances[kind]
      const count = arr.length / INSTANCE_STRIDE
      if (!count) continue
      const mesh = new THREE.InstancedMesh(modelFor(kind), this.materials.prop, count)
      // Rule-placed trees are stored shuffled, so drawing only the first part of them
      // (setDecorShare) thins every street evenly instead of emptying some.
      const step = kind === 'treeDecor' ? (count % 7919 === 0 ? 7907 : 7919) : 1
      for (let i = 0; i < count; i++) {
        const o = ((i * step) % count) * INSTANCE_STRIDE
        pos.set(arr[o], 0, arr[o + 1])
        const sc = arr[o + 2]
        scl.set(sc, sc * (kind === 'tree' || kind === 'treeDecor' ? 0.9 + arr[o + 4] * 0.25 : 1), sc)
        m4.compose(pos, q.setFromAxisAngle(up, arr[o + 3]), scl)
        mesh.setMatrixAt(i, m4)
        if (kind === 'tree' || kind === 'treeDecor') {
          // Vary the greens a little from tree to tree.
          const v = arr[o + 4]
          mesh.setColorAt(i, tint.setRGB(0.82 + v * 0.3, 0.9 + v * 0.2, 0.75 + v * 0.3))
        }
      }
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.castShadow = CASTS_SHADOW.has(kind)
      mesh.receiveShadow = false
      // Instances spread over the whole tile: cull by their combined sphere, not the model's.
      mesh.computeBoundingSphere()
      group.add(mesh)
      if (kind === 'treeDecor') {
        mesh.userData.full = count
        mesh.count = Math.ceil(count * this.decorShare)
        out.decor.push(mesh)
      }
    }
    this.applySourceView(out)
    this.scene.add(group)
    return out
  }

  private applySourceView(t: TileObjects): void {
    for (const w of t.walls) {
      w.mesh.geometry.setAttribute('color', this.sourceView ? w.color2 : w.color)
      w.mesh.material = this.sourceView ? this.materials.source : this.materials[w.style]
    }
    if (t.roof) t.roof.mesh.geometry.setAttribute('color', this.sourceView ? t.roof.color2 : t.roof.color)
    for (const d of t.decor) d.visible = !this.sourceView
  }

  private dropTile(key: string, t: TileObjects): void {
    this.scene.remove(t.group)
    t.group.traverse((o) => {
      if (o instanceof THREE.InstancedMesh) o.dispose()
      else if (o instanceof THREE.Mesh) o.geometry.dispose()
    })
    this.world.removeTile(key)
  }

  // --- route ---------------------------------------------------------------------------------

  /** Replace the route drawn on the street (and ridden by the autopilot). Empty clears it. */
  setRoute(route: readonly RouteLeg[]): void {
    if (this.routeMesh) {
      this.scene.remove(this.routeMesh)
      this.routeMesh.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose()
          ;(o.material as THREE.Material).dispose()
        }
      })
    }
    this.routeMesh = null
    this.routePath = null
    this.routeS = 0
    this.autopilot = false
    this.buildRoute(route)
  }

  private buildRoute(route: readonly RouteLeg[] | undefined = this.opts.route): void {
    const legs = route?.filter((l) => l.coordinates.length >= 2) ?? []
    if (!legs.length) return
    const group = new THREE.Group()
    const all: number[] = []
    for (const leg of legs) {
      const pts = leg.coordinates.map((c) => {
        const [e, n] = this.frame.toLocal(c)
        return [e, -n] as const
      })
      for (const p of pts) {
        if (all.length < 2 || all[all.length - 2] !== p[0] || all[all.length - 1] !== p[1]) all.push(p[0], p[1])
      }
      const L = offsetLine(pts, 0.3)
      const R = offsetLine(pts, -0.3)
      const position: number[] = []
      const index: number[] = []
      pts.forEach((_, i) => {
        position.push(L[i][0], 0.03, L[i][1], R[i][0], 0.03, R[i][1])
        if (i + 1 < pts.length) index.push(i * 2, i * 2 + 1, i * 2 + 3, i * 2, i * 2 + 3, i * 2 + 2)
      })
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
      g.setIndex(index)
      const mesh = new THREE.Mesh(
        g,
        // Depth-tested so buildings and the handlebars cover it; the ground layers write no depth, so it never fights them.
        new THREE.MeshBasicMaterial({ color: INFRA_COLOR[leg.infra ?? 'quiet'], transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide }),
      )
      mesh.renderOrder = 1
      mesh.frustumCulled = false
      group.add(mesh)
    }
    // Destination beacon.
    const end = [all[all.length - 2], all[all.length - 1]]
    const beacon = new THREE.Mesh(
      new THREE.CylinderGeometry(0.5, 0.5, 60, 12).translate(0, 30, 0),
      new THREE.MeshBasicMaterial({ color: 0xcf222e, transparent: true, opacity: 0.45, depthWrite: false }),
    )
    beacon.position.set(end[0], 0, end[1])
    group.add(beacon)
    this.scene.add(group)
    this.routeMesh = group
    this.routePath = new PathSampler(all)
    if (this.opts.bearing === undefined || this.opts.bearing === null) this.bike.heading = this.routePath.at(1).heading
  }

  // --- input ---------------------------------------------------------------------------------

  private bindInput(): void {
    const el = this.renderer.domElement
    const on = <K extends keyof HTMLElementEventMap>(target: HTMLElement | Window, type: K | string, fn: (e: never) => void, opts?: AddEventListenerOptions) => {
      target.addEventListener(type, fn as EventListener, opts)
      this.listeners.push(() => target.removeEventListener(type, fn as EventListener, opts))
    }
    const KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space'])
    on(window, 'keydown', (e: KeyboardEvent) => {
      if (!KEYS.has(e.code) || e.metaKey || e.ctrlKey || e.altKey) return
      this.keys.add(e.code)
      e.preventDefault()
    })
    on(window, 'keyup', (e: KeyboardEvent) => this.keys.delete(e.code))
    on(window, 'blur', () => {
      this.keys.clear()
      this.pointer = null
    })
    on(el, 'pointerdown', (e: PointerEvent) => {
      if (this.pointer) return
      this.pointer = { id: e.pointerId, x0: e.clientX, x: e.clientX }
      el.setPointerCapture(e.pointerId)
      el.focus({ preventScroll: true })
    })
    on(el, 'pointermove', (e: PointerEvent) => {
      if (this.pointer?.id === e.pointerId) this.pointer.x = e.clientX
    })
    const up = (e: PointerEvent) => {
      if (this.pointer?.id === e.pointerId) this.pointer = null
    }
    on(el, 'pointerup', up)
    on(el, 'pointercancel', up)
    on(el, 'contextmenu', (e: Event) => e.preventDefault())
  }

  private input(): BikeInput {
    const k = this.keys
    let throttle = k.has('ArrowUp') || k.has('KeyW') ? 1 : 0
    const brake = k.has('ArrowDown') || k.has('KeyS') || k.has('Space') || this.brakeHeld ? 1 : 0
    let steer = (k.has('ArrowRight') || k.has('KeyD') ? 1 : 0) - (k.has('ArrowLeft') || k.has('KeyA') ? 1 : 0)
    if (this.pointer) {
      // One thumb: hold to pedal, drag sideways to steer.
      const w = Math.max(200, this.container.clientWidth)
      steer = Math.max(-1, Math.min(1, (this.pointer.x - this.pointer.x0) / (w * 0.22)))
      if (!brake) throttle = 1
    }
    if (brake) throttle = 0
    return { throttle, brake, steer }
  }

  // --- simulation ----------------------------------------------------------------------------

  private advance(dt: number, input: BikeInput): void {
    if (this.autopilot && this.routePath) {
      const cruise = 5.5
      this.bike.speed += (cruise - this.bike.speed) * Math.min(1, dt * 1.2)
      this.routeS = Math.min(this.routePath.length, this.routeS + this.bike.speed * dt)
      const p = this.routePath.at(this.routeS)
      const ahead = this.routePath.at(this.routeS + 6)
      const before = this.bike.heading
      this.bike.x = p.x
      this.bike.z = p.z
      this.bike.heading = turnToward(this.bike.heading, ahead.heading, dt * 1.6)
      this.bike.steer += (Math.max(-1, Math.min(1, wrapAngle(this.bike.heading - before) / Math.max(dt, 1e-3) / 0.9)) - this.bike.steer) * Math.min(1, dt * 5)
      if (this.routeS >= this.routePath.length) {
        this.autopilot = false
        this.bike.speed = 0
      }
      // Any touch of the controls hands the bike back.
      if (input.throttle || input.brake || Math.abs(input.steer) > 0.2) this.autopilot = false
      return
    }
    const next = stepBike(this.bike, input, dt)
    const hit = this.world.collide(next.x, next.z, RIDER_RADIUS)
    if (hit.hit) {
      // Slide along the wall and scrub speed, harder the more head-on the contact.
      const moved = Math.hypot(hit.x - this.bike.x, hit.z - this.bike.z)
      const wanted = Math.hypot(next.x - this.bike.x, next.z - this.bike.z) || 1
      next.speed *= Math.max(0.2, Math.min(1, moved / wanted))
      next.x = hit.x
      next.z = hit.z
    }
    // Stay inside the tileset.
    const b = this.archiveBounds
    if (b) {
      const [lng, lat] = this.frame.toLngLat([next.x, -next.z])
      if (lng < b[0] || lng > b[2] || lat < b[1] || lat > b[3]) {
        next.x = this.bike.x
        next.z = this.bike.z
        next.speed = 0
      }
    }
    this.bike = next
  }

  private centreTileReady(): boolean {
    const s = this.loads.state(tileKey(this.wanted(0)[0]))
    return s === 'loaded' || s === 'empty'
  }

  private readonly tick = (now: number): void => {
    if (this.disposed) return
    this.raf = requestAnimationFrame(this.tick)
    const elapsed = this.last ? (now - this.last) / 1000 : 1 / 60
    // Physics never takes a step longer than 50 ms; the fly-in keeps wall-clock time.
    const dt = Math.min(0.05, elapsed)
    this.last = now

    // Leave the overview once the surroundings are in (or the centre tile has waited 4 s for them).
    if (this.phase === 'loading' && this.centreTileReady()) this.centreWait += elapsed
    if (this.phase === 'loading' && this.loads.state(tileKey(this.wanted(0)[0])) === 'failed') {
      this.fail('the ride tile under the start could not be loaded; check the connection and open the ride again')
    }
    const settled = this.loads.inFlight() === 0 || this.centreWait > 4
    if (this.phase === 'loading' && this.centreTileReady() && settled && this.overviewT > 1.2) {
      // Start on a street, facing along it, unless the link or the route says otherwise.
      if (!this.placed && !this.routePath) {
        const snap = this.world.snapToRoad(this.bike.x, this.bike.z)
        if (snap) {
          this.bike.x = snap.x
          this.bike.z = snap.z
          if (this.opts.bearing === undefined || this.opts.bearing === null) this.bike.heading = snap.heading
        }
      }
      const free = this.world.collide(this.bike.x, this.bike.z, RIDER_RADIUS)
      this.bike.x = free.x
      this.bike.z = free.z
      this.placed = true
      this.phase = 'intro'
      this.introT = 0
    }
    if (this.phase === 'riding') {
      this.advance(dt, this.input())
      this.adaptQuality(dt)
    }
    if (this.phase !== 'error') this.updateTiles()
    this.updateCamera(dt, Math.min(0.5, elapsed))
    this.updateVisibility()
    this.renderer.render(this.scene, this.camera)

    this.hudClock += dt
    if (this.hudClock > 0.16) {
      this.hudClock = 0
      this.pushHud()
    }
  }

  /**
   * Software or weak GPUs: when frames run long, give up one thing at a time, cheapest loss
   * first: sun shadows, half the rule-placed trees, resolution, then half the trees again.
   */
  private adaptQuality(dt: number): void {
    this.frames++
    if (dt > 1 / 28) this.slowFrames++
    if (this.frames < 150) return
    if (this.slowFrames > 90) {
      if (this.shadows) this.setShadows(false)
      else if (this.decorShare > 0.5) this.setDecorShare(0.5)
      else if (this.renderer.getPixelRatio() > 1) this.renderer.setPixelRatio(Math.max(1, this.renderer.getPixelRatio() - 0.5))
      else if (this.decorShare > 0.25) this.setDecorShare(0.25)
    }
    this.frames = 0
    this.slowFrames = 0
  }

  private updateCamera(dt: number, elapsed: number): void {
    const b = this.bike
    const fx = Math.sin(b.heading)
    const fz = -Math.cos(b.heading)
    const eye = new THREE.Vector3(b.x, EYE, b.z)
    if (this.phase === 'loading' || this.phase === 'error') {
      // Overview while the first tiles arrive: a slow turn high above the start.
      this.overviewT += elapsed
      const a = this.overviewT / 9 + 0.6
      this.camera.position.set(b.x + Math.sin(a) * 520, 560, b.z + Math.cos(a) * 520)
      this.camera.up.set(0, 1, 0)
      this.camera.lookAt(b.x, 0, b.z)
      this.introFrom.copy(this.camera.position)
      this.fog.near = 2500
      this.fog.far = 9000
    } else if (this.phase === 'intro') {
      this.introT = Math.min(1, this.introT + elapsed / 2.6)
      const t = this.introT * this.introT * (3 - 2 * this.introT)
      this.camera.position.lerpVectors(this.introFrom, eye, t)
      this.camera.up.set(0, 1, 0)
      // Look at the start, then swing up to the street ahead.
      const look = new THREE.Vector3(b.x + fx * 40 * t, EYE * t * 0.9, b.z + fz * 40 * t)
      this.camera.lookAt(look)
      this.fog.near = 2500 + (140 - 2500) * t
      this.fog.far = 9000 + (1000 - 9000) * t
      this.cockpit.group.visible = t > 0.85
      if (this.introT >= 1) this.phase = 'riding'
    } else {
      this.bob += Math.abs(b.speed) * dt
      const bobY = Math.sin(this.bob * 1.9) * 0.012 * Math.min(1, Math.abs(b.speed) / 4)
      this.lean += (-b.steer * Math.min(1, Math.abs(b.speed) / BIKE_LIMITS.maxSpeed + 0.25) * 0.16 - this.lean) * Math.min(1, dt * 5)
      this.camera.position.set(b.x, EYE + bobY, b.z)
      this.camera.rotation.set(-0.11, -b.heading, this.lean, 'YXZ')
      this.cockpit.group.visible = true
      this.cockpit.bars.rotation.y = -b.steer * 0.42
      this.fog.near = 140
      this.fog.far = 1000
      this.display.set(Math.abs(b.speed) * 3.6)
    }
    // Sky, ground and the shadow frustum travel with the rider.
    this.sky.position.copy(this.camera.position)
    this.ground.position.set(Math.round(b.x / 100) * 100, 0, Math.round(b.z / 100) * 100)
    const sx = Math.round(b.x / 8) * 8
    const sz = Math.round(b.z / 8) * 8
    this.sun.target.position.set(sx, 0, sz)
    this.sun.position.set(sx + SUN.x * 320, SUN.y * 320, sz + SUN.z * 320)
  }

  /** Tiles wholly behind the haze are not drawn. */
  private updateVisibility(): void {
    const reach = this.fog.far + 760 // half a tile's diagonal
    const c = this.camera.position
    for (const t of this.tiles.values()) {
      t.group.visible = Math.hypot(t.group.position.x - c.x, t.group.position.z - c.z) < reach
    }
  }

  private resize(): void {
    const w = Math.max(1, this.container.clientWidth)
    const h = Math.max(1, this.container.clientHeight)
    this.renderer.setSize(w, h, false)
    this.camera.aspect = w / h
    // Keep a wide horizontal view on a phone held upright.
    this.camera.fov = w >= h ? 68 : Math.min(92, (2 * Math.atan(Math.tan((78 * Math.PI) / 360) / (w / h)) * 180) / Math.PI)
    this.camera.updateProjectionMatrix()
    // On an upright phone the bars are pulled in so both grips stay in view.
    this.cockpit.group.scale.setScalar(w >= h ? 1 : 0.7)
  }

  // --- HUD -----------------------------------------------------------------------------------

  private pushHud(): void {
    this.opts.onHud?.(this.hud())
    if (this.opts.minimap) this.drawMinimap(this.opts.minimap)
  }

  private drawMinimap(canvas: HTMLCanvasElement): void {
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const size = canvas.width
    const range = 130 // metres from the rider to the rim
    const k = size / 2 / range
    const { x, z, heading } = this.bike
    ctx.save()
    ctx.clearRect(0, 0, size, size)
    ctx.beginPath()
    ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2)
    ctx.clip()
    ctx.fillStyle = 'rgba(38,48,52,0.82)'
    ctx.fillRect(0, 0, size, size)
    ctx.translate(size / 2, size / 2)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    const roads = this.world.roadsNear(x, z, range * 1.2)
    const draw = (bikeOnly: boolean) => {
      for (const r of roads) {
        if (bikeOnly !== (r.bike !== null)) continue
        if (!bikeOnly && r.surface !== 'car') continue
        ctx.strokeStyle = r.bike ? INFRA_COLOR[r.bike] : 'rgba(205,212,214,0.85)'
        ctx.lineWidth = r.bike ? 2.5 : Math.max(1.5, r.halfWidth * 2 * k)
        ctx.beginPath()
        for (let i = 0; i + 1 < r.pts.length; i += 2) {
          const px = (r.pts[i] - x) * k
          const py = (r.pts[i + 1] - z) * k
          if (i === 0) ctx.moveTo(px, py)
          else ctx.lineTo(px, py)
        }
        ctx.stroke()
      }
    }
    draw(false)
    draw(true)
    // Rider arrow (the map is north-up; the arrow turns).
    ctx.rotate(heading)
    ctx.fillStyle = '#ffffff'
    ctx.strokeStyle = 'rgba(0,0,0,0.45)'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(0, -size * 0.11)
    ctx.lineTo(size * 0.075, size * 0.08)
    ctx.lineTo(0, size * 0.04)
    ctx.lineTo(-size * 0.075, size * 0.08)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
    ctx.restore()
    ctx.fillStyle = 'rgba(255,255,255,0.9)'
    ctx.font = `bold ${Math.round(size * 0.12)}px system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.fillText('N', size / 2, size * 0.15)
  }
}
