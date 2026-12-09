import * as THREE from 'three'
import { PAINT } from '../robots/kit.js'
import { BAY_RADIUS } from './layout.js'

/**
 * The yard's small lights and weather, each one draw call or none:
 * - sparks: a pool of points thrown up where a bot's hammer lands, falling and fading;
 * - rings: a band of the bay's paint on the ground round each bay where a bot is at work, breathing slowly;
 * - halos: a soft glow round each bot's lamp, so its state reads from across the yard, most of all by night;
 * - clouds: soft shadows drifting over the yard by day (worked out by the paint itself, so they cost no drawing);
 * - fireflies: a few warm points wandering over the yard by night.
 * Nothing here casts a shadow or is picked. With the clock stopped nothing hangs in the air (`rest`); the rings
 * and halos stay, held still, because they say what is going on.
 */

const SPARKS = 160
const FLIES = 90
const HALOS = 64

/** A round soft dot, drawn once, for the points. */
function dotTexture() {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32)
  r.addColorStop(0, 'rgba(255,255,255,1)')
  r.addColorStop(0.3, 'rgba(255,255,255,0.5)')
  r.addColorStop(0.65, 'rgba(255,255,255,0.12)')
  r.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = r
  g.fillRect(0, 0, 64, 64)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

/**
 * The ring round a worked bay: a six-sided band hugging the pad, solid for a little way and then fading out, so it
 * reads as light thrown on the ground and not as a second kerb.
 */
function ringShape() {
  const rings = [[BAY_RADIUS + 0.24, 0], [BAY_RADIUS + 0.3, 1], [BAY_RADIUS + 0.62, 0.8], [BAY_RADIUS + 1.9, 0]]
  const position = [], colour = [], index = []
  for (const [r, a] of rings) {
    for (let k = 0; k < 6; k++) {
      position.push(r * Math.sin((k * Math.PI) / 3), 0, r * Math.cos((k * Math.PI) / 3))
      colour.push(1, 1, 1, a)
    }
  }
  for (let ring = 0; ring < rings.length - 1; ring++) {
    for (let k = 0; k < 6; k++) {
      const a = ring * 6 + k, b = ring * 6 + ((k + 1) % 6), c = a + 6, d = b + 6
      index.push(a, c, b, b, c, d)
    }
  }
  const shape = new THREE.BufferGeometry()
  shape.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
  shape.setAttribute('color', new THREE.Float32BufferAttribute(colour, 4))
  shape.setIndex(index)
  return shape
}

const points = (count, size, map) => {
  const pos = new Float32Array(count * 3), col = new Float32Array(count * 3)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage))
  g.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage))
  const mesh = new THREE.Points(g, new THREE.PointsMaterial({ size, map, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }))
  mesh.frustumCulled = false
  return { mesh, pos, col }
}

export class Effects {
  /** @param {THREE.Scene} scene */
  constructor(scene) {
    this.scene = scene
    this.dot = dotTexture()
    this.night = false
    // ── sparks ──
    const sparks = points(SPARKS, 0.36, this.dot)
    this.spark = { pos: sparks.pos, col: sparks.col, vel: new Float32Array(SPARKS * 3), life: new Float32Array(SPARKS), next: 0 }
    this.sparks = sparks.mesh
    scene.add(this.sparks)
    // ── rings, by bay ──
    this.rings = new Map()
    this.ringShape = ringShape()
    // ── halos, one for each bot's lamp ──
    const halos = points(HALOS, 3.4, this.dot)
    this.halo = { pos: halos.pos, col: halos.col, count: 0 }
    this.halos = halos.mesh
    this.halos.geometry.setDrawRange(0, 0)
    scene.add(this.halos)
    // ── fireflies ──
    const flies = points(FLIES, 0.45, this.dot)
    this.fly = { pos: flies.pos, col: flies.col, home: new Float32Array(FLIES * 3), phase: new Float32Array(FLIES) }
    this.flies = flies.mesh
    scene.add(this.flies)
    this.span = { x: 0, z: 0, r: 40 }
    this.rest()
  }

  /** How far the yard reaches: fireflies wander in it. */
  reach(points) {
    if (!points.length) return
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (const p of points) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z) }
    const r = Math.max(x1 - x0, z1 - z0) / 2 + 12
    this.span = { x: (x0 + x1) / 2, z: (z0 + z1) / 2, r }
    let seed = 7
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    for (let i = 0; i < FLIES; i++) {
      const a = rand() * Math.PI * 2, d = Math.sqrt(rand()) * r
      this.fly.home[i * 3] = this.span.x + Math.cos(a) * d
      this.fly.home[i * 3 + 1] = 0.6 + rand() * 3.4
      this.fly.home[i * 3 + 2] = this.span.z + Math.sin(a) * d
      this.fly.phase[i] = rand() * Math.PI * 2
    }
  }

  /** The bays that glow now: `{ key, x, z, paint }` each; the rest lose their ring. */
  glowAt(bays) {
    const keep = new Set()
    for (const b of bays) {
      keep.add(b.key)
      let ring = this.rings.get(b.key)
      if (!ring) {
        ring = new THREE.Mesh(this.ringShape, new THREE.MeshBasicMaterial({ color: b.paint, vertexColors: true, transparent: true, opacity: 0, depthWrite: false, toneMapped: false }))
        ring.renderOrder = 1
        this.scene.add(ring)
        this.rings.set(b.key, ring)
      }
      ring.material.color.set(b.paint)
      ring.position.set(b.x, 0.05, b.z)
      ring.userData.phase = (b.x * 0.13 + b.z * 0.07) % (Math.PI * 2)
    }
    for (const [key, ring] of this.rings) {
      if (keep.has(key)) continue
      this.scene.remove(ring)
      ring.material.dispose()
      this.rings.delete(key)
    }
    this._rings(null)
  }

  /** The rings as the hour draws them: paint on the ground by day, light by night; breathing when `t` is given. */
  _rings(t) {
    for (const ring of this.rings.values()) {
      const m = ring.material
      const blending = this.night ? THREE.AdditiveBlending : THREE.NormalBlending
      if (m.blending !== blending) m.blending = blending
      const swing = t === null ? 0 : Math.sin(t * 1.6 + ring.userData.phase)
      m.opacity = (this.night ? 0.44 : 0.54) + swing * 0.18
      ring.visible = true
    }
  }

  /**
   * Where each bot's lamp is and what it shows: `{ x, y, z, colour }` each (colour a THREE.Color). The glow is light
   * added to the picture, so by day it is kept faint.
   */
  lamps(list, hour = this.night ? 'night' : 'day') {
    this.night = hour === 'night'
    const h = this.halo
    const k = this.night ? 0.95 : 0.32
    const n = Math.min(list.length, HALOS)
    for (let i = 0; i < n; i++) {
      const it = list[i]
      h.pos[i * 3] = it.x; h.pos[i * 3 + 1] = it.y; h.pos[i * 3 + 2] = it.z
      h.col[i * 3] = it.colour.r * k; h.col[i * 3 + 1] = it.colour.g * k; h.col[i * 3 + 2] = it.colour.b * k
    }
    this.halos.geometry.setDrawRange(0, n)
    this.halos.geometry.attributes.position.needsUpdate = true
    this.halos.geometry.attributes.color.needsUpdate = true
  }

  /** Throw a few sparks up from a point. */
  burst(x, y, z, n = 7) {
    const s = this.spark
    for (let k = 0; k < n; k++) {
      const i = s.next
      s.next = (s.next + 1) % SPARKS
      s.pos[i * 3] = x; s.pos[i * 3 + 1] = y; s.pos[i * 3 + 2] = z
      const a = Math.random() * Math.PI * 2, up = 2.5 + Math.random() * 3, out = 1 + Math.random() * 2.2
      s.vel[i * 3] = Math.cos(a) * out; s.vel[i * 3 + 1] = up; s.vel[i * 3 + 2] = Math.sin(a) * out
      s.life[i] = 0.45 + Math.random() * 0.35
    }
  }

  /**
   * One tick.
   * @param {number} t seconds on the clock
   * @param {number} dt seconds since the last tick
   * @param {'day'|'night'} hour
   */
  step(t, dt, hour) {
    const night = this.night = hour === 'night'
    // Sparks fall and fade; a dead one is black, which adds nothing to the picture.
    const s = this.spark
    for (let i = 0; i < SPARKS; i++) {
      if (s.life[i] <= 0) { s.col[i * 3] = s.col[i * 3 + 1] = s.col[i * 3 + 2] = 0; continue }
      s.life[i] -= dt
      s.vel[i * 3 + 1] -= 14 * dt
      s.pos[i * 3] += s.vel[i * 3] * dt
      s.pos[i * 3 + 1] = Math.max(0.32, s.pos[i * 3 + 1] + s.vel[i * 3 + 1] * dt)
      s.pos[i * 3 + 2] += s.vel[i * 3 + 2] * dt
      const k = Math.max(0, s.life[i] / 0.8)
      s.col[i * 3] = 1.0 * k; s.col[i * 3 + 1] = 0.66 * k * k; s.col[i * 3 + 2] = 0.2 * k * k * k
    }
    this.sparks.visible = true
    this.sparks.geometry.attributes.position.needsUpdate = true
    this.sparks.geometry.attributes.color.needsUpdate = true
    this._rings(t)
    // Clouds pass slowly by day: their shadows are laid on by the paint and the ground themselves.
    PAINT.uCloud.value.set((t * 0.0042) % 1, (t * 0.0019) % 1, night ? 0 : 0.17)
    // Fireflies wander round their homes and glow on and off.
    this.flies.visible = night
    if (night) {
      const f = this.fly
      for (let i = 0; i < FLIES; i++) {
        const p = f.phase[i]
        f.pos[i * 3] = f.home[i * 3] + Math.sin(t * 0.31 + p) * 2.2 + Math.sin(t * 0.73 + p * 2) * 0.6
        f.pos[i * 3 + 1] = f.home[i * 3 + 1] + Math.sin(t * 0.5 + p * 3) * 0.5
        f.pos[i * 3 + 2] = f.home[i * 3 + 2] + Math.cos(t * 0.27 + p) * 2.2
        const on = Math.max(0, Math.sin(t * 0.9 + p * 5)) ** 3
        f.col[i * 3] = 0.95 * on; f.col[i * 3 + 1] = 0.9 * on; f.col[i * 3 + 2] = 0.45 * on
      }
      this.flies.geometry.attributes.position.needsUpdate = true
      this.flies.geometry.attributes.color.needsUpdate = true
    }
  }

  /** The clock stopped: nothing hangs in the air and the sky is clear; the rings round worked bays stay, held still. */
  rest(hour = this.night ? 'night' : 'day') {
    this.night = hour === 'night'
    this.spark.life.fill(0)
    this.sparks.visible = false
    this.flies.visible = false
    PAINT.uCloud.value.z = 0
    this._rings(null)
  }
}
