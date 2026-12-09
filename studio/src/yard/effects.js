import * as THREE from 'three'
import { BAY_RADIUS } from './layout.js'

/**
 * The yard's small lights and weather, each one draw call:
 * - sparks: a pool of points thrown up where a bot's hammer lands, falling and fading;
 * - rings: a soft band of light on the ground round each bay where a bot is at work, breathing slowly;
 * - clouds: soft shadows drifting over the yard by day;
 * - fireflies: a few warm points wandering over the yard by night.
 * Nothing here casts a shadow or is picked. With the clock stopped they are hidden (`rest`).
 */

const SPARKS = 160
const FLIES = 90

/** A round soft dot, drawn once, for the points. */
function dotTexture() {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32)
  r.addColorStop(0, 'rgba(255,255,255,1)')
  r.addColorStop(0.35, 'rgba(255,255,255,0.55)')
  r.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = r
  g.fillRect(0, 0, 64, 64)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

/** Soft cloud shadows: a few dark blurred blobs on a clear tile that wraps. */
function cloudTexture() {
  const c = document.createElement('canvas')
  c.width = c.height = 256
  const g = c.getContext('2d')
  let seed = 11
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  for (let n = 0; n < 9; n++) {
    const x = rand() * 256, y = rand() * 256, rad = 30 + rand() * 50
    for (const [dx, dy] of [[0, 0], [256, 0], [-256, 0], [0, 256], [0, -256]]) {
      const r = g.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, rad)
      r.addColorStop(0, 'rgba(0,0,0,0.9)')
      r.addColorStop(1, 'rgba(0,0,0,0)')
      g.fillStyle = r
      g.fillRect(x + dx - rad, y + dy - rad, rad * 2, rad * 2)
    }
  }
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  return tex
}

export class Effects {
  /** @param {THREE.Scene} scene */
  constructor(scene) {
    this.scene = scene
    this.dot = dotTexture()
    // ── sparks ──
    this.spark = { pos: new Float32Array(SPARKS * 3), col: new Float32Array(SPARKS * 3), vel: new Float32Array(SPARKS * 3), life: new Float32Array(SPARKS), next: 0 }
    const sg = new THREE.BufferGeometry()
    sg.setAttribute('position', new THREE.BufferAttribute(this.spark.pos, 3).setUsage(THREE.DynamicDrawUsage))
    sg.setAttribute('color', new THREE.BufferAttribute(this.spark.col, 3).setUsage(THREE.DynamicDrawUsage))
    this.sparks = new THREE.Points(sg, new THREE.PointsMaterial({ size: 0.32, map: this.dot, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }))
    this.sparks.frustumCulled = false
    scene.add(this.sparks)
    // ── rings, by bay ──
    this.rings = new Map()
    this.ringShape = new THREE.RingGeometry(BAY_RADIUS + 0.4, BAY_RADIUS + 0.95, 6, 1, 0)
    this.ringShape.rotateX(-Math.PI / 2)
    // ── clouds ──
    const cloudTex = cloudTexture()
    this.clouds = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#1d2430', alphaMap: cloudTex, transparent: true, opacity: 0.2, depthWrite: false }))
    this.clouds.position.y = 0.36
    this.clouds.renderOrder = 2
    scene.add(this.clouds)
    // ── fireflies ──
    this.fly = { pos: new Float32Array(FLIES * 3), col: new Float32Array(FLIES * 3), home: new Float32Array(FLIES * 3), phase: new Float32Array(FLIES) }
    const fg = new THREE.BufferGeometry()
    fg.setAttribute('position', new THREE.BufferAttribute(this.fly.pos, 3).setUsage(THREE.DynamicDrawUsage))
    fg.setAttribute('color', new THREE.BufferAttribute(this.fly.col, 3).setUsage(THREE.DynamicDrawUsage))
    this.flies = new THREE.Points(fg, new THREE.PointsMaterial({ size: 0.45, map: this.dot, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }))
    this.flies.frustumCulled = false
    scene.add(this.flies)
    this.span = { x: 0, z: 0, r: 40 }
    this.rest()
  }

  /** How far the yard reaches: clouds cover it and fireflies wander in it. */
  reach(points) {
    if (!points.length) return
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (const p of points) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z) }
    const r = Math.max(x1 - x0, z1 - z0) / 2 + 12
    this.span = { x: (x0 + x1) / 2, z: (z0 + z1) / 2, r }
    this.clouds.position.set(this.span.x, this.clouds.position.y, this.span.z)
    this.clouds.scale.set(r * 2.4, 1, r * 2.4)
    this.clouds.material.alphaMap.repeat.set(r / 40, r / 40)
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
        ring = new THREE.Mesh(this.ringShape, new THREE.MeshBasicMaterial({ color: b.paint, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }))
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
    const night = hour === 'night'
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
      s.col[i * 3] = 1.0 * k; s.col[i * 3 + 1] = 0.62 * k * k; s.col[i * 3 + 2] = 0.18 * k * k * k
    }
    this.sparks.visible = true
    this.sparks.geometry.attributes.position.needsUpdate = true
    this.sparks.geometry.attributes.color.needsUpdate = true
    // Rings breathe, a little brighter at night.
    for (const ring of this.rings.values()) {
      ring.visible = true
      ring.material.opacity = (night ? 0.32 : 0.2) + Math.sin(t * 1.6 + ring.userData.phase) * (night ? 0.16 : 0.1)
    }
    // Clouds pass slowly by day.
    this.clouds.visible = !night
    if (!night) {
      const m = this.clouds.material.alphaMap
      m.offset.x = (t * 0.006) % 1
      m.offset.y = (t * 0.0025) % 1
    }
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

  /** The clock stopped: nothing hangs in the air, no ring is lit, the sky is clear. */
  rest() {
    this.spark.life.fill(0)
    this.sparks.visible = false
    this.flies.visible = false
    this.clouds.visible = false
    for (const ring of this.rings.values()) ring.visible = false
  }
}
