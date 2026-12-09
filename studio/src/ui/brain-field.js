import { DESCRIBE } from './describe.js'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js'
import { RADIUS, SHAPE, brainDust, fieldLayout } from './brain-layout.js'

/**
 * Engram's field: the notes as neurons in a brain of dust. A note is a disc in its area's colour; a decision is
 * larger than a preference; the newest decisions wear a halo; a superseded note is grey with a dashed fibre to
 * what replaced it; a link is a fibre bent through the brain. By day it is ink on the sheet, by night light on
 * the dark, and the ground, the grey and the dust are the page's own tokens, read from the stage it stands in.
 *
 * Its budget. While it is open and nothing is being read it turns slowly, its neurons breathe and signals run
 * along the fibres (the owner's choice, 18 Nov 2026), at half the screen's frames; a hand on it gets every
 * frame. Hidden, in a background tab, with reduced motion asked for, or while a note is open beside it, it
 * draws one frame when something changes and nothing otherwise.
 */

/** Light inks on the dark field, one per area, in the order the areas come. */
export const INKS = ['#6ea8ff', '#46f0cc', '#b98cff', '#ff9a5c', '#ff6fcf', '#9be564', '#ffd166', '#ff7a7a', '#6fd8ff', '#e7c99a']
/** Ink on the day sheet: the same hues, each mark at least 3:1 on the sheet and on a well in it. */
export const DAY_INKS = ['#2563d9', '#0a8572', '#7a45e0', '#c4570a', '#c2278f', '#4c8a10', '#9a6c00', '#d23b2e', '#0b80ab', '#7d5c38']
/** What the field falls back on when the page's tokens cannot be read (a test, a stage not yet on the page). */
const FALLBACK = { day: { ground: '#f6f7f9', grey: '#667180' }, night: { ground: '#10141a', grey: '#808b9a' } }
const WHITE = new THREE.Color('#ffffff')
/** How close the camera is: 0 far off, 1 right inside the brain. */
export function zoomFactor(dist) { return Math.max(0, Math.min(1, (ZOOM_START - dist) / (ZOOM_START - ZOOM_FULL))) }

/** The nearest note to the camera, skipping notes dimmed by search or area; when `seen` is given, the nearest one it
 * says is on the stage, and the nearest of all only when none is. */
export function nearestNote(at, order, cam, light, seen) {
  if (seen) { const on = nearestNote(at, order.filter(seen), cam, light); if (on) return on }
  let best = ''
  let bestD = Infinity
  for (const id of order) {
    if ((light?.get(id) ?? 1) <= 0.5) continue
    const p = at.get(id)
    if (!p) continue
    const d = p.distanceTo(cam)
    if (d < bestD) { bestD = d; best = id }
  }
  return best
}

/** Where a title plate's anchor goes when its neuron is off the stage: on the stage's edge, `m` in from it, along
 * the line from the middle of the stage towards the neuron (dx, dy in pixels from the middle). */
export function edgePoint(dx, dy, w, h, m = 8) {
  const hw = Math.max(1, w / 2 - m)
  const hh = Math.max(1, h / 2 - m)
  if (!dx && !dy) return { x: w / 2, y: h - m }
  const t = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity)
  return { x: w / 2 + dx * t, y: h / 2 + dy * t }
}

/** A box of size bw x bh centred on (x, y), moved the least it takes to sit fully inside w x h with `pad` to spare. */
export function clampBox(x, y, bw, bh, w, h, pad = 6) {
  const left = Math.min(Math.max(pad, x - bw / 2), Math.max(pad, w - pad - bw))
  const top = Math.min(Math.max(pad, y - bh / 2), Math.max(pad, h - pad - bh))
  return { left, top, right: left + bw, bottom: top + bh }
}

const hits = (a, b, gap = 0) => a.left < b.right + gap && a.right + gap > b.left && a.top < b.bottom + gap && a.bottom + gap > b.top

/**
 * Which neuron titles to draw and where, all inside the w x h stage and none over another or over `avoid`.
 * `cands` are { id, x, y, d, inFrame, w, h }: the plate's anchor in stage pixels (already on the edge for a neuron
 * off the stage), its distance from the camera and its plate size. Neurons in frame come first, nearest first, up
 * to `max`; neurons off the stage, nearest first, only make up the count to `least`, pinned to the edge.
 * A plate that would cover another steps down, then up, a row at a time; one with no room left is skipped.
 */
export function layoutTitles(cands, { w, h, max = 12, least = 6, pad = 6, avoid = [] }) {
  const inFrame = cands.filter((c) => c.inFrame).sort((a, b) => a.d - b.d)
  const off = cands.filter((c) => !c.inFrame).sort((a, b) => a.d - b.d)
  const taken = [...avoid]
  const shown = []
  const put = (c) => {
    // Rows down and up first, as far as the stage goes; then the same rows half a plate to either side.
    const rows = 2 * Math.ceil(h / (c.h + 4)) + 1
    for (const dx of [0, -0.6 * c.w, 0.6 * c.w]) for (let k = 0; k < rows; k += 1) {
      const step = Math.ceil(k / 2) * (k % 2 ? 1 : -1) * (c.h + 4)
      const box = clampBox(c.x + dx, c.y + step, c.w, c.h, w, h, pad)
      if (!taken.some((t) => hits(t, box, 2))) { taken.push(box); shown.push({ ...c, box }); return }
    }
  }
  for (const c of inFrame) { if (shown.length >= max) break; put(c) }
  for (const c of off) { if (shown.length >= Math.min(max, least)) break; put(c) }
  return shown
}

/**
 * Which neuron titles are drawn with the camera `dist` from the orbit target: none until the zoom begins (zoomFactor),
 * then layoutTitles over the neurons still lit (`light` above half: search and area dimming drop the rest), so the
 * nearest ones, at most `max`, none overlapping. The live frame calls this; the tests call it with plain numbers.
 */
export function titlesAt(dist, cands, opts) {
  if (zoomFactor(dist) <= 0) return []
  return layoutTitles(cands.filter((c) => (c.light ?? 1) > 0.5), opts)
}

/**
 * The excerpt plate beside its neuron: below right, flipped left or up where the stage runs out, then kept inside.
 * With `avoid` (the area names' boxes), a side where it covers none of them is taken instead when there is one.
 */
export function placeExcerpt(x, y, bw, bh, w, h, pad = 6, avoid = []) {
  const put = (left, top) => {
    left = Math.min(Math.max(pad, left), Math.max(pad, w - pad - bw))
    top = Math.min(Math.max(pad, top), Math.max(pad, h - pad - bh))
    return { left, top, right: left + bw, bottom: top + bh }
  }
  const right = x + 16
  const below = y + 14
  const first = put(right + bw > w - pad ? x - 16 - bw : right, below + bh > h - pad ? y - 14 - bh : below)
  if (!avoid.some((box) => hits(box, first, 2))) return first
  for (const [left, top] of [[x - 16 - bw, below], [right, y - 14 - bh], [x - 16 - bw, y - 14 - bh]]) {
    const box = put(left, top)
    const onNeuron = x > box.left && x < box.right && y > box.top && y < box.bottom
    if (!onNeuron && !avoid.some((a) => hits(a, box, 2))) return box
  }
  return first
}


/**
 * Where each area's name stands on a w x h stage. `areas` are { id, x, top, bottom, left, right, hw, hh, depth }:
 * the middle of the area's lit neurons across the stage, the box they fill, half the name's own size, and how far
 * off they are. `dots` are all the lit neurons, { x, y, r }. A name goes over its neurons, under them, beside
 * them, or higher over them: the first of those places that is off the other names and covers no neuron, and
 * when none is clear, the one that covers least. Always inside the stage, `foot` clear of its bottom (the key
 * lies there). `last` (id -> spot) is where each name stood before: that place is tried first, so a name does
 * not hop about as the brain turns. The nearest area chooses first. Gives id -> { x, y, spot, box }.
 */
export function placeNames(areas, dots, { w, h, lift = 22, pad = 8, foot = 40, last = new Map() } = {}) {
  const placed = []
  const out = new Map()
  const within = (value, low, high) => Math.min(Math.max(low, value), Math.max(low, high))
  for (const a of [...areas].sort((p, q) => p.depth - q.depth)) {
    const mid = (a.top + a.bottom) / 2
    const spots = [[a.x, a.top - lift], [a.x, a.bottom + lift], [a.right + a.hw + lift * 0.5, mid], [a.left - a.hw - lift * 0.5, mid], [a.x, a.top - lift - 2 * a.hh - 6]]
    let best = null
    for (const k of new Set([last.get(a.id) ?? 0, 0, 1, 2, 3, 4])) {
      if (!spots[k]) continue
      const x = within(spots[k][0], a.hw + pad, w - a.hw - pad)
      const y = within(spots[k][1], a.hh + pad, h - a.hh - foot)
      const box = { left: x - a.hw, right: x + a.hw, top: y - a.hh, bottom: y + a.hh }
      const cost = (placed.some((p) => hits(p, box, 5)) ? 1000 : 0) + dots.filter((d) => d.x > box.left - d.r && d.x < box.right + d.r && d.y > box.top - d.r && d.y < box.bottom + d.r).length
      if (!best || cost < best.cost) best = { x, y, spot: k, box, cost }
      if (!cost) break
    }
    placed.push(best.box)
    out.set(a.id, best)
  }
  return out
}

/**
 * How far back the camera stands so the whole brain fits a w x h stage, whichever way it is turned, with room
 * over it for the area names. The brain is taken as a ball of its own height (for the stage's height) and of
 * its own length (for the stage's width), seen in perspective.
 */
export function fitDistance(w, h, fov = FOV) {
  const t = Math.tan((fov * Math.PI) / 360)
  const aspect = Math.max(0.2, w / Math.max(1, h))
  const back = (radius, fill) => radius * Math.sqrt(1 + 1 / (t * fill) ** 2)
  // A stage taller than it is wide is short of width, not height: there the brain may run a little past its sides.
  const wide = 0.92 + 0.2 * Math.max(0, Math.min(1, 1.2 - aspect))
  return Math.max(back(RADIUS * SHAPE.y, 0.8), back(RADIUS * SHAPE.z, wide * aspect))
}

const FOV = 42
/** The way the camera looks at the brain when nothing has moved it: from the side, a little above. */
const HOME = new THREE.Vector3(560, 130, 170).normalize()
/** Under this camera distance the brain turns immersive: labels, depth and eased aim. */
const ZOOM_IN = 300
/** Labels begin to fade in at this distance, full at ZOOM_FULL. */
const ZOOM_START = 360
const ZOOM_FULL = 140
/** At most this many neuron labels are drawn at once, nearest first. */
const LABEL_MAX = 12
/** At least this many titles while zoomed in: neurons off the stage make up the count, pinned to its edge. */
const LABEL_LEAST = 6
/** A title plate's size: its text, plus the dot, the gap, padding and border (brain-map.css), and the arrow on the edge. */
const PLATE_EXTRA = 30
const PLATE_EDGE = 16
const PLATE_H = 24
const PLATE_MAX = 230
/** How much faster the nearest note's signals run, and how much brighter its links. */
const NEAR_SPEED = 2.2
const NEAR_BRIGHT = 1.5
/** A stage narrower than this lines the area names up along its top instead of standing them among the neurons. */
const ROW_UNDER = 520
/** Straight pieces in one fibre. */
const STEPS = 18
/** The brain's own slow turning is drawn at about 30 frames a second; a hand on it gets every frame. */
const AMBIENT_MS = 30

const NODE_VERT = `
attribute float size;
attribute float glow;
attribute float ring;
attribute float phase;
attribute vec3 color;
varying vec3 vColor;
varying float vGlow;
varying float vRing;
uniform float scale;
uniform float time;
uniform float day;
uniform float nodeZoom;
uniform float least;
uniform float most;
void main() {
  float breath = 1.0 + (0.12 - 0.07 * day) * sin(time * 1.3 + phase * 6.2831);
  vColor = color; vGlow = glow * (0.9 + 0.1 * breath); vRing = ring;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float px = size * breath * (1.35 + 0.5 * day) * (1.0 + (1.5 - day) * nodeZoom) * scale / -mv.z;
  // In a small stage a neuron keeps a size that can still be seen and pressed.
  gl_PointSize = min(max(px, least * size), most * size);
  gl_Position = projectionMatrix * mv;
}`
const NODE_FRAG = `
varying vec3 vColor;
varying float vGlow;
varying float vRing;
uniform float day;
uniform vec3 ground;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  if (d > 1.0) discard;
  if (day > 0.5) {
    // By day a neuron is a disc of ink with a ring of the sheet round it, so it stands clear of the fibres
    // and the dust, and a soft halo of its own colour: wider on a new note and on the one that is open.
    float seen = clamp(vGlow, 0.0, 1.0);
    float hot = smoothstep(1.15, 1.4, vGlow);
    float disc = smoothstep(0.40, 0.36, d);
    float rim = smoothstep(0.52, 0.48, d);
    float halo = exp(-d * d * (5.0 - 2.6 * hot)) * (0.18 + 0.34 * hot) * (1.0 - smoothstep(0.85, 1.0, d));
    float ring = vRing * smoothstep(0.06, 0.0, abs(d - 0.80));
    vec3 col = mix(vColor, ground, rim * (1.0 - disc));
    float a = max(max(halo * (1.0 - rim), rim), ring);
    gl_FragColor = vec4(mix(col, vColor, ring), a * seen);
  } else {
    float core = smoothstep(0.30, 0.0, d);
    float halo = exp(-d * d * 5.0) * 0.55;
    float ring = vRing * smoothstep(0.08, 0.0, abs(d - 0.78)) * 0.7;
    vec3 c = mix(vColor, vec3(1.0), core * 0.55);
    gl_FragColor = vec4(c * (core + halo + ring) * vGlow, 1.0);
  }
}`
const DUST_VERT = `
attribute vec3 tint;
attribute vec3 lobe;
attribute float near;
varying vec3 vTint;
varying vec3 vLobe;
varying float vNear;
varying float vFront;
uniform float scale;
uniform float day;
uniform float mid;
uniform float most;
void main() {
  vTint = tint; vLobe = lobe; vNear = near;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  // The far side of the brain is fainter than the near side, so the dust reads as a round thing and not a flat cloud.
  vFront = 1.0 - 0.6 * smoothstep(mid - 60.0, mid + 240.0, -mv.z);
  gl_PointSize = min((1.7 + day * 0.5) * scale / -mv.z, most);
  gl_Position = projectionMatrix * mv;
}`
const DUST_FRAG = `
varying vec3 vTint;
varying vec3 vLobe;
varying float vNear;
varying float vFront;
uniform float strength;
uniform float day;
uniform vec3 ink;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  if (d > 1.0) discard;
  // The dust near an area's neurons takes that area's colour: each lobe is a patch of the brain.
  if (day > 0.5) gl_FragColor = vec4(mix(ink, vLobe, vNear), (1.0 - d * d) * (0.62 + 0.34 * vNear) * vFront);
  else gl_FragColor = vec4(mix(vTint, vLobe, vNear * 0.75) * (1.0 - d) * strength * (1.0 + 0.5 * vNear) * vFront, 1.0);
}`

/**
 * A fibre is a ribbon a few pixels wide, whatever the distance: each straight piece is two triangles, pushed
 * out sideways on the screen from the line between its two ends. A plain GL line is one pixel and no more.
 */
const FIBRE_VERT = `
attribute vec3 other;
attribute vec2 corner;
attribute vec3 color;
attribute float power;
attribute float along;
attribute float lane;
attribute float speed;
attribute float len;
uniform vec2 res;
uniform float width;
varying vec3 vColor;
varying float vPower;
varying float vAlong;
varying float vLane;
varying float vSpeed;
varying float vLen;
varying float vSide;
void main() {
  vColor = color; vPower = power; vAlong = along; vLane = lane; vSpeed = speed; vLen = len; vSide = 0.0;
  vec4 me = modelViewMatrix * vec4(position, 1.0);
  vec4 ot = modelViewMatrix * vec4(other, 1.0);
  // A piece that runs behind the camera is cut at the camera, or it would be drawn inside out across the stage.
  float front = -2.0;
  if (me.z > front && ot.z > front) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  if (me.z > front) me = mix(ot, me, (front - ot.z) / (me.z - ot.z));
  else if (ot.z > front) ot = mix(me, ot, (front - me.z) / (ot.z - me.z));
  vec4 a = projectionMatrix * me;
  vec4 b = projectionMatrix * ot;
  vec2 dir = (b.xy / b.w - a.xy / a.w) * res;
  float l = length(dir);
  dir = l > 0.0001 ? dir / l : vec2(1.0, 0.0);
  if (corner.x > 0.5) dir = -dir;
  float reach = width * 0.5 + 1.0;
  a.xy += vec2(-dir.y, dir.x) * corner.y * reach * 2.0 / res * a.w;
  vSide = corner.y * reach;
  gl_Position = a;
}`
const FIBRE_FRAG = `
varying vec3 vColor;
varying float vPower;
varying float vAlong;
varying float vLane;
varying float vSpeed;
varying float vLen;
varying float vSide;
uniform float time;
uniform float signals;
uniform float day;
uniform float width;
uniform float dashed;
void main() {
  if (dashed > 0.5 && fract(vAlong * vLen / 13.0) > 0.55) discard;
  float edge = 1.0 - smoothstep(width * 0.5 - 0.5, width * 0.5 + 0.5, abs(vSide));
  // A signal: a short bright pulse that travels the fibre, each fibre at its own time.
  float head = fract(time * 0.22 * vSpeed + vLane);
  float pulse = smoothstep(0.09, 0.0, abs(vAlong - head)) * signals;
  if (day > 0.5) gl_FragColor = vec4(vColor, clamp(vPower * 1.15 + pulse * 0.6, 0.0, 1.0) * edge);
  else gl_FragColor = vec4(vColor * vPower * (1.0 + pulse * 3.2) * edge, 1.0);
}`

/** A fibre between two neurons: bent towards the brain's middle, as nerve tracts are. */
function fibre(a, b, steps = STEPS) {
  const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5)
  const pull = Math.min(1, a.distanceTo(b) / (RADIUS * 1.2))
  const ctrl = mid.clone().multiplyScalar(1 - 0.55 * pull)
  const curve = new THREE.QuadraticBezierCurve3(a, ctrl, b)
  return curve.getPoints(steps)
}

export class BrainField {
  /**
   * @param {HTMLElement} host the stage the canvas fills
   * @param {{ pick: (id: string) => void, hover: (id: string, x: number, y: number) => void }} acts
   */
  constructor(host, acts) {
    this.host = host
    this.acts = acts
    // The stage knows its field, so a headless check can read the camera and the labels it placed.
    host.brainField = this
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'low-power' })
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    this.renderer.domElement.className = 'bf-canvas'
    this.renderer.domElement.setAttribute('aria-hidden', 'true')
    host.prepend(this.renderer.domElement)
    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(FALLBACK.night.ground)
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 1, 6000)
    this.camera.position.copy(HOME).multiplyScalar(600)
    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.09
    this.controls.minDistance = 140
    this.controls.maxDistance = 1300
    this.controls.rotateSpeed = 0.6
    this.controls.addEventListener('change', () => this.request())
    this.composer = new EffectComposer(this.renderer)
    this.composer.addPass(new RenderPass(this.scene, this.camera))
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.95, 0.32, 0.42)
    this.composer.addPass(this.bloom)
    // Depth of field: focus on the orbit target, mild and night-only while zoomed in.
    this.bokeh = new BokehPass(this.scene, this.camera, { focus: 300, aperture: 0.02, maxblur: 0.008, width: 1, height: 1 })
    this.bokeh.enabled = false
    this.composer.addPass(this.bokeh)
    this.composer.addPass(new OutputPass())
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    this.resting = false
    this.time = { value: 0 }
    this.day = { value: 0 }
    this.res = { value: new THREE.Vector2(1, 1) }
    // The largest a neuron (per unit of its size) and a grain of dust are drawn, close up: set with the theme.
    this.nodeMost = { value: 8 }
    this.dustMost = { value: 8 }
    this.ground = { value: new THREE.Color(FALLBACK.night.ground) }
    this.ink = { value: new THREE.Color(FALLBACK.night.grey) }
    this.grey = new THREE.Color(FALLBACK.night.grey)
    this.inks = INKS
    this.signals = { value: this.reduced ? 0 : 1 }
    this.zoom = 0
    this.nearNote = ''
    this.hoverNote = ''
    this._easeT = 0
    this.labels = document.createElement('div')
    this.labels.className = 'bf-labels'
    host.append(this.labels)
    this.overlays = document.createElement('div')
    this.overlays.className = 'bf-overlays'
    host.append(this.overlays)
    this.labelPool = []
    for (let i = 0; i < LABEL_MAX; i += 1) {
      const el = document.createElement('div')
      el.className = 'bf-node-label'
      el.append(document.createElement('span'))
      el.hidden = true
      this.overlays.append(el)
      this.labelPool.push(el)
    }
    this.excerptPlate = document.createElement('div')
    this.excerptPlate.className = 'bf-excerpt'
    this.excerptPlate.hidden = true
    this.overlays.append(this.excerptPlate)
    this.controls.autoRotate = !this.reduced
    this.controls.autoRotateSpeed = 0.45
    // A hand on the brain stops the turning for a while; it starts again on its own.
    this.controls.addEventListener('start', () => { this._hand = true; this.controls.autoRotate = false; clearTimeout(this._resume) })
    this.controls.addEventListener('end', () => {
      this._hand = false
      this._handUntil = performance.now() + 900
      clearTimeout(this._resume)
      this._resume = setTimeout(() => { this.controls.autoRotate = this._turns(); this.request() }, 6000)
    })
    document.addEventListener('visibilitychange', () => this.request())
    this._dust()
    this.group = new THREE.Group()
    this.scene.add(this.group)
    this.ray = new THREE.Raycaster()
    this.mouse = new THREE.Vector2()
    this._v = new THREE.Vector3()
    this.state = { dim: () => false, chosen: '', near: null }
    const el = this.renderer.domElement
    let down = null
    el.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY] })
    el.addEventListener('pointerup', (e) => {
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) { const id = this._hit(e); if (id) this.acts.pick(id) }
      down = null
    })
    el.addEventListener('pointermove', (e) => {
      if (e.buttons) return
      const id = this._hit(e)
      el.style.cursor = id ? 'pointer' : 'grab'
      this._hover(id)
      { const r = el.getBoundingClientRect(); this.acts.hover(id, e.clientX - r.left, e.clientY - r.top) }
    })
    el.addEventListener('pointerleave', () => { this._hover(''); this.acts.hover('', 0, 0) })
    new ResizeObserver(() => this.resize()).observe(host)
    this.on = false
  }

  _dust() {
    const geo = new THREE.BufferGeometry()
    const dust = brainDust(10000)
    const count = dust.length / 3
    geo.setAttribute('position', new THREE.BufferAttribute(dust, 3))
    // Blue at the front of the brain, violet at the back.
    const tint = new Float32Array(dust.length)
    const front = new THREE.Color('#4f8dff')
    const back = new THREE.Color('#9a6bff')
    const c = new THREE.Color()
    for (let i = 0; i < dust.length; i += 3) {
      c.lerpColors(back, front, Math.min(1, Math.max(0, dust[i + 2] / (RADIUS * 2.2) + 0.5)))
      tint.set([c.r, c.g, c.b], i)
    }
    geo.setAttribute('tint', new THREE.BufferAttribute(tint, 3))
    geo.setAttribute('lobe', new THREE.BufferAttribute(new Float32Array(dust.length), 3))
    geo.setAttribute('near', new THREE.BufferAttribute(new Float32Array(count), 1))
    const mat = new THREE.ShaderMaterial({
      uniforms: { strength: { value: 0.5 }, scale: { value: 300 }, day: this.day, ink: this.ink, mid: { value: 600 }, most: this.dustMost },
      vertexShader: DUST_VERT, fragmentShader: DUST_FRAG, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, transparent: true,
    })
    this.dust = new THREE.Points(geo, mat)
    this.dust.renderOrder = 0
    this.scene.add(this.dust)
  }

  /** Each grain of dust takes the colour of the lobe it lies in, strongest at the lobe's middle. */
  _tintDust() {
    if (!this.middles) return
    const pos = this.dust.geometry.attributes.position
    const lobe = this.dust.geometry.attributes.lobe
    const near = this.dust.geometry.attributes.near
    const middles = [...this.middles].map(([area, p]) => ({ p, ink: new THREE.Color(this.inks[this.slot.get(area) ?? 0]) }))
    const reach = RADIUS * 0.9
    // The cortex only (the first four fifths of the dust, brain-layout.js): the cerebellum and the stem stay plain.
    const cortex = Math.round(pos.count * 0.8)
    for (let i = 0; i < pos.count; i += 1) {
      let best = null
      let bestD = Infinity
      if (i < cortex) for (const m of middles) {
        const d = Math.hypot(pos.getX(i) - m.p.x, pos.getY(i) - m.p.y, pos.getZ(i) - m.p.z)
        if (d < bestD) { bestD = d; best = m }
      }
      const k = best ? Math.max(0, 1 - bestD / reach) : 0
      near.setX(i, k * k * (3 - 2 * k))
      if (best) lobe.setXYZ(i, best.ink.r, best.ink.g, best.ink.b)
    }
    lobe.needsUpdate = near.needsUpdate = true
  }

  /** Does the brain turn by itself now? Not with less motion asked for, and not while a note is read beside it. */
  _turns() {
    return !this.reduced && !this.resting
  }

  /**
   * Hold still while a note is open beside the brain: nothing turns or pulses next to what is being read or
   * written, and not one frame is drawn until a hand moves it. Let go, it turns again.
   */
  rest(on) {
    if (this.resting === Boolean(on)) return
    this.resting = Boolean(on)
    clearTimeout(this._resume)
    this.controls.autoRotate = this._turns()
    this.signals.value = this._turns() ? 1 : 0
    // The note is shut and no hand moved the camera off it: the whole brain comes back into view.
    if (!on) { if (this._atFocus()) this.home(); this._focusEnd = null }
    this.request()
  }

  /**
   * Day or night, from the page's plates. Night: light on the dark, added up, with bloom. Day: ink on the sheet,
   * laid over, no bloom. The ground and the grey are the page's own tokens, read from the stage.
   */
  setTheme(night) {
    const day = !night
    this.day.value = day ? 1 : 0
    this.inks = day ? DAY_INKS : INKS
    const tone = FALLBACK[day ? 'day' : 'night']
    const colour = (value, spare) => {
      const text = String(value || '').trim()
      if (!text || /^rgba\(0, 0, 0, 0\)$/.test(text) || text === 'transparent') return new THREE.Color(spare)
      try { return new THREE.Color(text) } catch { return new THREE.Color(spare) }
    }
    const style = this.host.isConnected ? getComputedStyle(this.host) : null
    const ground = colour(style?.backgroundColor, tone.ground)
    this.grey = colour(style?.getPropertyValue('--dim'), tone.grey)
    this.scene.background = ground
    this.ground.value.copy(ground)
    this.ink.value.copy(this.grey)
    this.bloom.enabled = !day
    this._caps()
    const blend = day ? THREE.NormalBlending : THREE.AdditiveBlending
    for (const m of [this.dust.material, this.nodes?.material, this.linkLines?.material, this.replacedLines?.material]) if (m) { m.blending = blend; m.needsUpdate = true }
    for (const el of this.labels.children) el.style.setProperty('--ink', this.inks[this.slot?.get(el.dataset.area) ?? 0])
    this._tintDust()
    this.paint()
  }

  /**
   * The largest a neuron and a grain of dust are drawn when the camera is close. Ink stays a mark; light may grow
   * into a glow; and a small stage gets smaller ones, or three neurons would fill a phone.
   */
  _caps() {
    const ratio = this.renderer.getPixelRatio()
    const room = Math.max(0.5, Math.min(1, Math.min(this.host.clientWidth || 640, this.host.clientHeight || 640) / 640))
    this.nodeMost.value = (this.day.value ? 3.4 : 7) * ratio * room
    this.dustMost.value = (this.day.value ? 3.6 : 8) * ratio * room
  }

  show(on) {
    this.on = on
    if (on) { this.resize(); this.request() }
  }

  /** Where the camera stands when nothing has moved it: far enough back for the whole brain to fit the stage. */
  _fit() {
    return fitDistance(this.host.clientWidth || 1200, this.host.clientHeight || 600)
  }

  resize() {
    const w = this.host.clientWidth
    const h = this.host.clientHeight
    if (!w || !h) return
    const ratio = this.renderer.getPixelRatio()
    this.renderer.setSize(w, h, false)
    this.composer.setSize(w, h)
    this.bloom.resolution.set(w / 2, h / 2)
    this.res.value.set(w * ratio, h * ratio)
    this._caps()
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    // A stage that changes shape keeps the whole brain in it, as long as no hand has moved the camera off its place.
    const fit = this._fit()
    this.controls.maxDistance = Math.max(1300, fit * 1.5)
    const home = !this._moving && this.controls.target.lengthSq() < 4 && this._fitted && Math.abs(this.camera.position.length() - this._fitted) < 2
    if (this._gliding) { this._gliding.setLength(fit); this._fitted = fit } else if (home) { this.camera.position.setLength(fit); this._fitted = fit }
    const scale = h * ratio * 0.9
    if (this.nodes) {
      this.nodes.material.uniforms.scale.value = scale
      this.nodes.material.uniforms.least.value = 0.62 * ratio
    }
    this.dust.material.uniforms.scale.value = scale
    this.bokeh && this.bokeh.setSize(w, h)
    // Drawn at once: a canvas that is resized is cleared, and waiting a frame shows as a flicker while a panel opens.
    if (this.on && this.brain) this._draw()
    this.request()
  }

  /** Build the neurons and fibres for a vault. Called only when the notes change. */
  setBrain(brain) {
    this.brain = brain
    for (const child of [...this.group.children]) { this.group.remove(child); child.geometry?.dispose(); child.material?.dispose() }
    const { at, centres } = fieldLayout(brain)
    this.at = new Map([...at].map(([id, p]) => [id, new THREE.Vector3(p.x, p.y, p.z)]))
    this.slot = new Map(brain.areas.map((a, i) => [a.id, i % INKS.length]))
    const notes = brain.notes
    this.order = notes.map((n) => n.id)
    this.index = new Map(this.order.map((id, i) => [id, i]))
    this.byId = new Map(notes.map((n) => [n.id, n]))
    // Each area's neurons, and their middle: where its name stands and where its dust is coloured.
    this.areaNotes = new Map(brain.areas.map((a) => [a.id, []]))
    for (const n of notes) this.areaNotes.get(n.area)?.push(n.id)
    this.middles = new Map()
    for (const [area, ids] of this.areaNotes) {
      const m = new THREE.Vector3()
      for (const id of ids) m.add(this.at.get(id))
      if (ids.length) this.middles.set(area, m.multiplyScalar(1 / ids.length))
    }
    const pos = new Float32Array(notes.length * 3)
    notes.forEach((n, i) => { const p = this.at.get(n.id); pos[i * 3] = p.x; pos[i * 3 + 1] = p.y; pos[i * 3 + 2] = p.z })
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(notes.length * 3), 3))
    geo.setAttribute('size', new THREE.BufferAttribute(new Float32Array(notes.length), 1))
    geo.setAttribute('glow', new THREE.BufferAttribute(new Float32Array(notes.length), 1))
    geo.setAttribute('ring', new THREE.BufferAttribute(new Float32Array(notes.length), 1))
    geo.setAttribute('phase', new THREE.BufferAttribute(Float32Array.from(notes, (n) => (n.id.length * 0.137 + n.date.charCodeAt(9) * 0.071) % 1), 1))
    const ratio = this.renderer.getPixelRatio()
    this.nodes = new THREE.Points(geo, new THREE.ShaderMaterial({
      uniforms: { scale: { value: (this.host.clientHeight || 600) * ratio * 0.9 }, time: this.time, day: this.day, nodeZoom: { value: 0 }, least: { value: 0.62 * ratio }, most: this.nodeMost, ground: this.ground },
      vertexShader: NODE_VERT, fragmentShader: NODE_FRAG,
      blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, transparent: true,
    }))
    this.nodes.renderOrder = 3
    this.nodes.frustumCulled = false
    this.group.add(this.nodes)
    // Fibres: one mesh for links, one for "replaced by".
    this.links = []
    this.replaced = []
    for (const n of notes) {
      for (const t of n.links) if (this.at.has(t)) this.links.push([n.id, t])
      for (const t of n.supersededBy) if (this.at.has(t)) this.replaced.push([n.id, t])
    }
    this.linkLines = this._lines(this.links, { width: 1.7 })
    this.replacedLines = this._lines(this.replaced, { width: 1.7, dashed: true })
    this.linkLines.renderOrder = 1
    this.replacedLines.renderOrder = 2
    this.group.add(this.linkLines, this.replacedLines)
    this.centres = centres
    this.labels.innerHTML = brain.areas.map((a) => `<button type="button" class="bf-label" data-area="${a.id}" aria-pressed="false" title="${DESCRIBE.brain.area}" style="--ink:${this.inks[this.slot.get(a.id)]}">${a.name.replace(/[<>&]/g, '')}<span>${a.count}</span></button>`).join('')
    this.setTheme(!this.day.value)
    if (!this._glided) this._glide()
  }

  /** The fibres between pairs of neurons, as ribbons (see FIBRE_VERT). */
  _lines(pairs, { width = 1.7, dashed = false } = {}) {
    const verts = pairs.length * STEPS * 4
    const pos = new Float32Array(verts * 3)
    const other = new Float32Array(verts * 3)
    const corner = new Float32Array(verts * 2)
    const along = new Float32Array(verts)
    const lane = new Float32Array(verts)
    const len = new Float32Array(verts)
    const index = new Uint32Array(pairs.length * STEPS * 6)
    let v = 0
    let t = 0
    pairs.forEach(([a, b], k) => {
      const curve = fibre(this.at.get(a), this.at.get(b), STEPS)
      let length = 0
      for (let i = 0; i < STEPS; i += 1) length += curve[i].distanceTo(curve[i + 1])
      const offset = (k * 0.618034) % 1
      for (let i = 0; i < STEPS; i += 1) {
        for (let c = 0; c < 4; c += 1) {
          const me = curve[c < 2 ? i : i + 1]
          const ot = curve[c < 2 ? i + 1 : i]
          pos.set([me.x, me.y, me.z], v * 3)
          other.set([ot.x, ot.y, ot.z], v * 3)
          corner.set([c < 2 ? 0 : 1, c % 2 ? 1 : -1], v * 2)
          along[v] = (i + (c < 2 ? 0 : 1)) / STEPS
          lane[v] = offset
          len[v] = length
          v += 1
        }
        index.set([v - 4, v - 3, v - 2, v - 2, v - 3, v - 1], t)
        t += 6
      }
    })
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('other', new THREE.BufferAttribute(other, 3))
    geo.setAttribute('corner', new THREE.BufferAttribute(corner, 2))
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(verts * 3), 3))
    geo.setAttribute('power', new THREE.BufferAttribute(new Float32Array(verts), 1))
    geo.setAttribute('along', new THREE.BufferAttribute(along, 1))
    geo.setAttribute('lane', new THREE.BufferAttribute(lane, 1))
    geo.setAttribute('speed', new THREE.BufferAttribute(new Float32Array(verts).fill(1), 1))
    geo.setAttribute('len', new THREE.BufferAttribute(len, 1))
    geo.setIndex(new THREE.BufferAttribute(index, 1))
    const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      uniforms: { time: this.time, signals: dashed ? { value: 0 } : this.signals, day: this.day, res: this.res, width: { value: width * this.renderer.getPixelRatio() }, dashed: { value: dashed ? 1 : 0 } },
      vertexShader: FIBRE_VERT, fragmentShader: FIBRE_FRAG,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, side: THREE.DoubleSide,
    }))
    mesh.frustumCulled = false
    return mesh
  }

  /**
   * Colour, size and brightness from the state: `dim(id)` says a note is out of the search, the scrub or the
   * chosen area; `chosen` and `near` light one note and its neighbours. Asks for one frame.
   */
  paint(state = this.state) {
    this.state = { ...this.state, ...state }
    if (!this.brain) return
    this._repaint()
    this._asked = true
    this.request()
  }

  /** The note under the pointer stands out a little. */
  _hover(id) {
    if (id === this.hoverNote) return
    this.hoverNote = id
    if (this.brain) { this._repaint(); this._asked = true; this.request() }
  }

  /** Write the neurons' and fibres' colours for the state as it stands. Draws nothing by itself. */
  _repaint() {
    const notes = this.brain.notes
    const col = this.nodes.geometry.attributes.color
    const size = this.nodes.geometry.attributes.size
    const glow = this.nodes.geometry.attributes.glow
    const ring = this.nodes.geometry.attributes.ring
    const newest = Date.parse(`${this.brain.to}T12:00:00Z`) - 3 * 86400000
    const c = new THREE.Color()
    this.light = new Map()
    const lit = new Map()
    notes.forEach((n, i) => {
      const old = n.status === 'superseded'
      const fresh = n.kind === 'decision' && !old && Date.parse(`${n.date}T12:00:00Z`) >= newest
      const chosen = n.id === this.state.chosen
      c.set(this.inks[this.slot.get(n.area) ?? 0])
      if (old) c.copy(this.grey)
      // By night a new decision is white-hot; by day it keeps its ink and wears a wider halo.
      if (fresh && !this.day.value) c.lerp(WHITE, 0.3)
      const base = (n.kind === 'decision' ? 21 : n.kind === 'preference' ? 16 : 12) + (n.pinned ? 5 : 0) + Math.min(6, n.links.length * 1.5) + (fresh ? 5 : 0)
      let g = old ? (this.day.value ? 0.85 : 0.5) : n.kind === 'decision' ? 1.1 : 0.9
      if (fresh) g = 1.45
      // Out of the search, the day or the area: dimmed. With a note open, the notes it is not tied to step back too.
      const gone = this.state.dim(n.id)
      const out = gone || (this.state.near && !this.state.near.has(n.id))
      if (out) g *= gone ? 0.1 : 0.3
      if (chosen) g = Math.max(g, 1.8)
      else if (n.id === this.hoverNote && !out) g = Math.max(g, 1.3)
      this.light.set(n.id, out ? 0.12 : 1)
      if (!gone) lit.set(n.area, (lit.get(n.area) || 0) + 1)
      col.setXYZ(i, c.r, c.g, c.b)
      size.setX(i, base * (chosen ? 1.5 : n.id === this.hoverNote && !out ? 1.2 : 1) * (old ? 0.8 : 1))
      glow.setX(i, g)
      ring.setX(i, n.imported ? 1 : 0)
    })
    col.needsUpdate = size.needsUpdate = glow.needsUpdate = ring.needsUpdate = true
    this._paintLines(this.linkLines, this.links, 0.72)
    this._paintLines(this.replacedLines, this.replaced, 0.8, true)
    // An area's name says how many of its notes are lit; an area with none steps out.
    this.lit = lit
    for (const el of this.labels.children) {
      const count = lit.get(el.dataset.area) || 0
      el.classList.toggle('dim', Boolean(this.state.area) && el.dataset.area !== this.state.area)
      el.setAttribute('aria-pressed', String(this.state.area === el.dataset.area))
      if (el.lastChild.textContent !== String(count)) el.lastChild.textContent = String(count)
      el.hidden = !count
    }
  }

  _paintLines(line, pairs, strength, ash = false) {
    const col = line.geometry.attributes.color
    const power = line.geometry.attributes.power
    const speed = line.geometry.attributes.speed
    const per = STEPS * 4
    const a = new THREE.Color()
    const b = new THREE.Color()
    const near = this.state.nearNote
    const isLinks = line === this.linkLines
    pairs.forEach(([from, to], k) => {
      a.set(this.inks[this.slot.get(this.byId.get(from)?.area) ?? 0])
      b.set(this.inks[this.slot.get(this.byId.get(to)?.area) ?? 0])
      // What was replaced is grey at its own end and takes the newer note's colour where it arrives.
      if (ash) a.copy(this.grey)
      const touched = this.state.chosen && (from === this.state.chosen || to === this.state.chosen)
      const nearTouch = isLinks && near && (from === near || to === near)
      const s = strength * Math.min(this.light.get(from), this.light.get(to)) * (this.state.chosen ? (touched ? 1.5 : 0.3) : 1) * (nearTouch ? NEAR_BRIGHT : 1)
      for (let i = 0; i < per; i += 1) {
        const t = (Math.floor(i / 4) + (i % 4 > 1 ? 1 : 0)) / STEPS
        col.setXYZ(k * per + i, a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t)
        // Strongest in the middle of the fibre: it reads as light travelling, not a wire.
        power.setX(k * per + i, s * (0.62 + Math.sin(t * Math.PI) * 0.5))
        if (isLinks) speed.setX(k * per + i, nearTouch ? NEAR_SPEED : 1)
      }
    })
    col.needsUpdate = power.needsUpdate = true
    if (isLinks) speed.needsUpdate = true
  }

  /** Turn to a note: the camera moves round so it is in front, then everything stands still. */
  focus(id) {
    const p = this.at?.get(id)
    if (!p) return
    const dir = this.camera.position.clone().sub(this.controls.target).normalize()
    const now = this.camera.position.distanceTo(this.controls.target)
    // From where the whole brain is seen, it steps a little closer (or back, when the stage has just been made
    // narrower by the note opening); a camera the hand has brought closer stays as close.
    const want = Math.max(420, this._fit() * 0.9)
    const untouched = (this._fitted && Math.abs(now - this._fitted) < 2) || this._atFocus()
    const dist = untouched ? want : Math.min(now, want)
    // The aim moves part of the way to the note: it comes towards the middle and the rest of the brain stays in view.
    const aim = p.clone().multiplyScalar(0.3)
    const end = aim.clone().add(dir.multiplyScalar(dist))
    this._focusEnd = { target: aim, position: end }
    this._tween(aim, end)
  }

  /** Is the camera still where turning to a note left it? */
  _atFocus() {
    const f = this._focusEnd
    return Boolean(f) && this.controls.target.distanceTo(f.target) < 2 && this.camera.position.distanceTo(f.position) < 2
  }

  /** Back to where the whole brain is seen, turned the way it is now. */
  home() {
    const fit = this._fit()
    const end = this.camera.position.clone().sub(this.controls.target).setLength(fit)
    this._fitted = fit
    this._tween(new THREE.Vector3(), end, 600)
    this._gliding = this.reduced ? null : end
  }

  /** The one entrance: from far off, gliding in. Skipped when the owner asks for less motion. */
  _glide() {
    this._glided = true
    const fit = this._fit()
    const end = HOME.clone().multiplyScalar(fit)
    this._fitted = fit
    if (this.reduced) { this.camera.position.copy(end); this.controls.update(); return this.request() }
    this.camera.position.set(1500, 520, -300).setLength(fit * 2.6)
    this._gliding = end
    this._tween(new THREE.Vector3(), end, 1600)
  }

  _tween(target, position, ms = 700) {
    if (this._gliding && this._gliding !== position) this._gliding = null
    if (this.reduced) { this.controls.target.copy(target); this.camera.position.copy(position); this.controls.update(); return this.request() }
    const t0 = performance.now()
    const fromT = this.controls.target.clone()
    const fromP = this.camera.position.clone()
    this._moving = (now) => {
      const k = Math.min(1, (now - t0) / ms)
      const e = 1 - Math.pow(1 - k, 3)
      this.controls.target.lerpVectors(fromT, target, e)
      this.camera.position.lerpVectors(fromP, position, e)
      if (k >= 1) { this._moving = null; if (this._gliding === position) this._gliding = null }
      return k < 1
    }
    this.request()
  }

  /** Alive: open, in a visible tab, with motion allowed and nothing being read beside it. Asleep otherwise. */
  alive() {
    return this.on && !document.hidden && !this.reduced && !this.resting
  }

  _zoom(dist) { return zoomFactor(dist) }

  /** The nearest note, preferring one in view: its excerpt is shown and its links brighten. */
  _nearestNote() {
    if (!this.at || !this.order) return ''
    this.camera.updateMatrixWorld()
    this._frustum ||= new THREE.Frustum()
    this._frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse))
    return nearestNote(this.at, this.order, this.camera.position, this.light, (id) => this._frustum.containsPoint(this.at.get(id)))
  }

  /** While the camera is close and idle, ease the orbit target into the nearest lobe with an exponential ease-out. */
  _easeTarget(now) {
    if (!this._easeT) this._easeT = now
    const dt = Math.min(0.05, (now - this._easeT) / 1000)
    this._easeT = now
    let nearest = null
    let bestD = Infinity
    const target = this.controls.target
    for (const c of this.centres.values()) {
      const d = target.distanceTo(c)
      if (d < bestD) { bestD = d; nearest = c }
    }
    if (!nearest) return
    const k = 1 - Math.exp(-3 * dt)
    target.lerpVectors(target, nearest, k)
  }

  /**
   * One frame now, and more while the camera moves or the brain is alive. A brain that only turns by itself is
   * drawn at about half the screen's frames; a hand on it, a glide, or a change to show gets the next one.
   */
  request() {
    if (this._frame || !this.on) return
    this._frame = requestAnimationFrame((now) => {
      this._frame = 0
      const busy = Boolean(this._moving) || this._hand || now < (this._handUntil || 0)
      const live = this.alive()
      if (live && !busy && !this._asked && now - (this._drawn || 0) < AMBIENT_MS) return this.request()
      this._asked = false
      const tweening = this._moving ? this._moving(now) : false
      if (live) this.time.value = now / 1000
      const step = this._drawn ? Math.min(0.1, (now - this._drawn) / 1000) : 1 / 60
      const damping = this.controls.update(step)
      this._drawn = now
      this.dist = this.camera.position.distanceTo(this.controls.target)
      this.zoom = this._zoom(this.dist)
      // Which note is nearest matters only close up, where its first line is shown and its links brighten.
      const nearNote = this.zoom > 0 ? this._nearestNote() : ''
      if (nearNote !== this.nearNote) { this.nearNote = nearNote; this.state.nearNote = nearNote; if (this.brain) this._repaint() }
      if (live && this.dist < ZOOM_IN && this.controls.state === -1 && this.centres) this._easeTarget(now)
      this._draw()
      if (tweening || damping || live) this.request()
    })
  }

  /** Draw the picture as it stands, and stand the names and titles on it. */
  _draw() {
    this.dist = this.camera.position.distanceTo(this.controls.target)
    this.zoom = this._zoom(this.dist)
    if (this.bokeh) {
      this.bokeh.enabled = !this.day.value && this.zoom > 0.25
      this.bokeh.uniforms.focus.value = this.dist
    }
    if (this.nodes) this.nodes.material.uniforms.nodeZoom.value = this.zoom
    this.dust.material.uniforms.mid.value = this.camera.position.length()
    this.composer.render()
    this._place()
    this._placeNodes()
  }

  /**
   * Each area's name stands by its own neurons (placeNames): over them where there is room, kept inside the
   * stage, off the other names and off every neuron.
   */
  _place() {
    if (!this.areaNotes || !this.at || !this.nodes) return
    const w = this.host.clientWidth
    const h = this.host.clientHeight
    const v = this._v
    this._areaBoxes = []
    // In a small stage the names stand in a row along its top (brain-map.css); nothing is placed by hand.
    const inRow = w < ROW_UNDER
    if (inRow !== this._inRow) {
      this._inRow = inRow
      this.labels.classList.toggle('lined', inRow)
      for (const el of this.labels.children) { el.style.transform = ''; el.style.opacity = ''; el.style.pointerEvents = '' }
    }
    if (inRow) {
      if (this.labels.offsetHeight) this._areaBoxes.push({ left: 0, right: w, top: 0, bottom: this.labels.offsetTop + this.labels.offsetHeight })
      return
    }
    this.camera.updateMatrixWorld()
    // Every lit neuron as a dot on the stage, and for each area the box its own dots fill.
    const sizes = this.nodes.geometry.attributes.size
    const grow = (1.35 + 0.5 * this.day.value) * this.nodes.material.uniforms.scale.value / this.renderer.getPixelRatio()
    const dots = []
    const areas = []
    const most = this.nodeMost.value / this.renderer.getPixelRatio()
    for (const el of this.labels.children) {
      if (el.hidden) continue
      const a = { id: el.dataset.area, el, x: 0, top: Infinity, bottom: -Infinity, left: Infinity, right: -Infinity, depth: 0, hw: (el.offsetWidth || 80) / 2, hh: (el.offsetHeight || 26) / 2 }
      let n = 0
      for (const id of this.areaNotes.get(a.id) || []) {
        if (this.state.dim(id)) continue
        const p = this.at.get(id)
        v.copy(p).project(this.camera)
        if (v.z > 1) continue
        const x = ((v.x + 1) / 2) * w
        const y = ((1 - v.y) / 2) * h
        const size = sizes.getX(this.index.get(id))
        const r = Math.max(5, Math.min(0.2 * size * grow / p.distanceTo(this.camera.position), 0.2 * size * most))
        dots.push({ x, y, r: r + 3 })
        a.x += x
        a.top = Math.min(a.top, y - r)
        a.bottom = Math.max(a.bottom, y + r)
        a.left = Math.min(a.left, x - r)
        a.right = Math.max(a.right, x + r)
        a.depth += v.z
        n += 1
      }
      if (!n) { el.style.opacity = '0'; el.style.pointerEvents = 'none'; continue }
      a.x /= n
      a.depth /= n
      areas.push(a)
    }
    this._spots ||= new Map()
    const at = placeNames(areas, dots, { w, h, lift: Math.max(16, Math.min(24, h * 0.035)), last: this._spots })
    for (const a of areas) {
      const s = at.get(a.id)
      this._spots.set(a.id, s.spot)
      // The neuron titles keep clear of the area names.
      this._areaBoxes.push(s.box)
      a.el.style.transform = `translate(${Math.round(s.box.left)}px, ${Math.round(s.box.top)}px)`
      a.el.style.opacity = '1'
      a.el.style.pointerEvents = ''
    }
  }

  /** Hide the pooled node labels and the excerpt plate. */
  _dropLabels() {
    for (const el of this.labelPool) el.hidden = true
    this.excerptPlate.hidden = true
  }

  /** Where a neuron is on the stage: its pixel, whether that is on the stage, and if not, its place on the edge. */
  _onStage(p, w, h) {
    const cam = this.camera
    const v = this._v.copy(p).applyMatrix4(cam.matrixWorldInverse)
    const P = cam.projectionMatrix.elements
    if (v.z < -cam.near) {
      const x = ((P[0] * v.x) / -v.z + 1) / 2 * w
      const y = (1 - (P[5] * v.y) / -v.z) / 2 * h
      if (x >= 0 && x <= w && y >= 0 && y <= h) return { x, y, inFrame: true, turn: 0 }
    }
    // Off the stage, or behind the camera: the way to it from the middle of the stage.
    const dx = P[0] * v.x * w / 2
    const dy = -P[5] * v.y * h / 2
    const e = edgePoint(dx, dy, w, h, 12)
    return { x: e.x, y: e.y, inFrame: false, turn: Math.round(Math.atan2(dy, dx) * 180 / Math.PI) }
  }

  /** How wide a title's text is, in the plate's own font. */
  _textWidth(text) {
    this._widths ||= new Map()
    let wd = this._widths.get(text)
    if (wd === undefined) {
      this._ctx ||= document.createElement('canvas').getContext('2d')
      const cs = getComputedStyle(this.labelPool[0])
      this._ctx.font = cs.font || '500 12px sans-serif'
      this._ctx.letterSpacing = cs.letterSpacing || '0px'
      // A little to spare: the open note's title is drawn bolder than it is measured.
      wd = Math.ceil(this._ctx.measureText(text).width * 1.04) + 1
      this._widths.set(text, wd)
    }
    return wd
  }

  /** The nearest neuron's excerpt in a small plate beside it, kept inside the stage and off the area names. Gives the plate's box. */
  _placeExcerpt(w, h, avoid = []) {
    const e = this.excerptPlate
    const near = this.nearNote
    const n = near && this.byId.get(near)
    const p = near && this.at?.get(near)
    if (!n || !p) { e.hidden = true; return null }
    if (e.dataset.note !== near) { e.textContent = n.excerpt || n.title; e.dataset.note = near }
    e.style.setProperty('--ink', this.inks[(this.slot?.get(n.area) ?? 0) % this.inks.length])
    e.hidden = false
    const at = this._onStage(p, w, h)
    const box = placeExcerpt(at.x, at.y, e.offsetWidth, e.offsetHeight, w, h, 6, avoid)
    e.style.transform = `translate(${Math.round(box.left)}px, ${Math.round(box.top)}px)`
    return box
  }

  /** One pooled plate, put where the layout says. */
  _plate(el, s) {
    const n = this.byId.get(s.id)
    if (el.dataset.note !== s.id) { el.firstChild.textContent = n.title; el.dataset.note = s.id }
    el.classList.toggle('edge', !s.inFrame)
    el.classList.toggle('chosen', s.id === this.state.chosen)
    el.style.setProperty('--ink', n.status === 'superseded' ? 'var(--dim)' : this.inks[(this.slot?.get(n.area) ?? 0) % this.inks.length])
    el.style.setProperty('--turn', `${s.turn}deg`)
    el.style.width = `${s.w}px`
    el.style.transform = `translate(${Math.round(s.box.left)}px, ${Math.round(s.box.top)}px)`
    el.hidden = false
  }

  /**
   * Pooled title plates for the nearest neurons on the stage, nearest first, at most LABEL_MAX, none overlapping and
   * all inside the stage; when fewer than LABEL_LEAST neurons are in view, the nearest ones out of it make up the
   * count on the stage's edge, with an arrow the way they lie. Far off, only the note that is open keeps its title.
   */
  _placeNodes() {
    const w = this.host.clientWidth
    const h = this.host.clientHeight
    if (!w || !h || !this.order) { this._dropLabels(); return }
    this.camera.updateMatrixWorld()
    const chosen = this.state.chosen
    const cand = (id) => {
      const p = this.at.get(id)
      const n = this.byId.get(id)
      if (!p || !n) return null
      const at = this._onStage(p, w, h)
      const pw = Math.min(PLATE_MAX, w - 12, this._textWidth(n.title) + PLATE_EXTRA + (at.inFrame ? 0 : PLATE_EDGE))
      // A title stands over its neuron, not on it: the neuron is the thing that is pressed.
      return { id, ...at, y: at.inFrame ? at.y - 26 : at.y, light: 1, d: id === chosen ? -1 : p.distanceTo(this.camera.position), w: pw, h: PLATE_H }
    }
    // The titles keep clear of the area names, and of the key and the hint along the stage's foot.
    const avoid = [...(this._areaBoxes || [])]
    this._foot ||= this.host.querySelector('.bm-foot')
    if (this._foot?.offsetHeight) avoid.push({ left: 0, right: w, top: this._foot.offsetTop - 2, bottom: h })
    if (this.zoom <= 0) {
      this._dropLabels()
      const one = chosen && cand(chosen)
      if (!one || !one.inFrame) return
      const [s] = layoutTitles([one], { w, h, max: 1, least: 1, avoid })
      if (s) this._plate(this.labelPool[0], s)
      return
    }
    const excerpt = this._placeExcerpt(w, h, [...avoid])
    if (excerpt) avoid.push(excerpt)
    const cands = []
    for (const id of this.order) {
      if ((this.light?.get(id) ?? 1) <= 0.5 && id !== chosen) continue
      const c = cand(id)
      if (c) cands.push(c)
    }
    const shown = titlesAt(this.dist ?? Infinity, cands, { w, h, max: LABEL_MAX, least: LABEL_LEAST, avoid })
    if (!shown.length) { this._dropLabels(); return }
    for (let i = 0; i < LABEL_MAX; i += 1) {
      const el = this.labelPool[i]
      const s = shown[i]
      if (!s) { el.hidden = true; continue }
      this._plate(el, s)
    }
  }

  /** Which note is under the pointer, if any. */
  _hit(e) {
    if (!this.nodes) return ''
    const r = this.renderer.domElement.getBoundingClientRect()
    this.mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1)
    this.ray.setFromCamera(this.mouse, this.camera)
    this.ray.params.Points.threshold = 9 * Math.max(0.5, this.camera.position.distanceTo(this.controls.target) / 520)
    const hits = this.ray.intersectObject(this.nodes).filter((h) => (this.light?.get(this.order[h.index]) ?? 1) > 0.5)
    // The nearest to the pointer's own line, not the first along it: two neurons close together stay apart.
    hits.sort((a, b) => a.distanceToRay - b.distanceToRay)
    return hits.length ? this.order[hits[0].index] : ''
  }

  /** Where a note is on the screen, for the label beside the pointer. */
  screenOf(id) {
    const p = this.at?.get(id)
    if (!p) return null
    const v = p.clone().project(this.camera)
    return { x: ((v.x + 1) / 2) * this.host.clientWidth, y: ((1 - v.y) / 2) * this.host.clientHeight }
  }
}
