import * as THREE from 'three'
import { Kit, painted, lit } from '../robots/kit.js'
import { shade } from '../robots/look.js'
import { BAY_RADIUS, cornersOf } from './layout.js'
import { tintColours } from './shelf.js'

/**
 * A bay: a six-sided pad a shade lighter than the ground, a thin line of its project's paint just
 * inside the edge, a slim post at each corner capped in that paint, and a charging plate in the
 * middle that its bots gather round. Nothing else stands on it: the bots are what is looked at.
 * By night the line, the caps and the plate's lamp are lit. The gate is drawn here too: two posts
 * and a beam over a small pad.
 */

/**
 * Paints a project's bay may get, handed out in turn; the Depot is plain steel. One family: the same
 * lightness and strength all round, so no bay shouts, they sit together by day and by night, and none
 * is the page's own green, blue, red or yellow, which mean a state there.
 */
export const BAY_PAINTS = ['#6a7fd7', '#dc7863', '#42a995', '#d89a44', '#9a6bc1', '#48abbe', '#d276a0', '#8a9f53', '#bf784f', '#528ec6']
export const DEPOT_PAINT = '#7e8792'

const DECK = 0.3
const INK = '#191c22'
const STEEL = '#59616c'
const STEEL_DARK = '#2b3038'
/** How far inside the pad's edge its painted line runs, and how wide the line is. */
const LINE_IN = 0.55
const LINE = 0.2

/** The bay's top face: what robots stand on. */
export const DECK_TOP = DECK

/** The watch beacon's light: sea-green while its check passes, red when it fails. */
export const BEACON = { ok: '#3fd1b0', red: '#ff5546' }

/** A line of paint along each side of a six-sided shape `r` from the middle to a corner. */
function outline(kit, r, wide, paint, y) {
  const corners = cornersOf({ x: 0, z: 0 }, r)
  for (let k = 0; k < 6; k++) {
    const a = corners[k], b = corners[(k + 1) % 6]
    const len = Math.hypot(b.x - a.x, b.z - a.z)
    kit.flat(len + wide * 0.58, wide, paint, [(a.x + b.x) / 2, y, (a.z + b.z) / 2], [0, Math.atan2(b.x - a.x, b.z - a.z) + Math.PI / 2, 0])
  }
}

/**
 * A bay, drawn in its project's look (lib/standing.mjs):
 * - build: as it is, its lamp lit;
 * - watch: a touch dimmer, a beacon on a mast in the middle and a light sweeping slowly round the pad
 *   (`userData.sweep`), red when its check fails;
 * - keep: lights low, lamp off, still;
 * - frozen: frosted over, a pale tarpaulin over the middle, lamp off, still;
 * - parked (shelved, paused or finished): greyed, shuttered with a padlock, lamp off.
 * `shelved: true` is the old word for parked.
 * @param {{ name: string, paint: string, concrete: string, depot?: boolean, look?: string, red?: boolean, shelved?: boolean, night?: boolean }} bay
 * @returns {THREE.Group} at the bay's middle, with `userData.dispose`
 */
export function buildBay({ paint, concrete, depot = false, shelved = false, look = shelved ? 'parked' : 'build', red = false, night = false }) {
  if (depot) look = 'build'
  const kit = new Kit()
  const glow = new Kit()
  glow.joint = kit.joint
  const lamp = look === 'build' || look === 'watch'
  const beacon = red ? BEACON.red : BEACON.ok
  // The lamp in the middle: the bay's paint, the beacon's colour on a watch bay, plain white at the Depot.
  const light = depot ? '#f2f4f6' : look === 'watch' ? beacon : paint
  // What is lit by night is drawn in light; by day, and on a bay whose lamp is off, it is only paint.
  const neon = lamp && night ? glow : kit
  const line = depot && night ? '#aeb8c8' : paint

  // The pad: a low step, then the deck with its top edge eased, so the edge catches the light as a crisp line.
  kit.hex(BAY_RADIUS + 0.22, BAY_RADIUS + 0.22, 0.1, shade(concrete, -0.2), [0, 0.05, 0])
  kit.hex(BAY_RADIUS, BAY_RADIUS - 0.07, DECK - 0.1, concrete, [0, 0.1 + (DECK - 0.1) / 2, 0])
  // The painted line (the Depot has a second, finer one), and a faint seam further in so the deck is not one blank plate.
  outline(neon, BAY_RADIUS - LINE_IN, LINE, line, DECK + 0.012)
  if (depot) outline(kit, BAY_RADIUS - LINE_IN - 0.48, 0.09, paint, DECK + 0.012)
  outline(kit, BAY_RADIUS * 0.56, 0.07, shade(concrete, -0.1), DECK + 0.008)

  // Posts at the corners, on the line, each capped in the bay's paint.
  for (const c of cornersOf({ x: 0, z: 0 }, BAY_RADIUS - LINE_IN)) {
    kit.rod(0.2, 0.17, 0.08, STEEL_DARK, [c.x, DECK + 0.04, c.z], null, 8)
    kit.rod(0.1, 0.085, 0.6, STEEL, [c.x, DECK + 0.38, c.z], null, 6)
    neon.rod(0.125, 0.125, 0.13, line, [c.x, DECK + 0.745, c.z], null, 8)
  }

  // The middle: a charging plate set into the deck, its lamp in the bay's paint.
  kit.rod(1.2, 1.2, 0.03, shade(concrete, -0.3), [0, DECK + 0.015, 0], null, 24)
  kit.rod(1.02, 1.02, 0.035, shade(concrete, -0.08), [0, DECK + 0.018, 0], null, 24)
  glow.rod(0.3, 0.3, 0.05, light, [0, DECK + 0.03, 0], null, 12)
  if (look === 'watch') {
    // The beacon: a slim mast with a lamp at its top.
    kit.rod(0.34, 0.4, 0.14, STEEL_DARK, [0, DECK + 0.1, 0], null, 10)
    kit.rod(0.07, 0.09, 2.5, STEEL, [0, DECK + 1.4, 0], null, 6)
    kit.rod(0.22, 0.22, 0.08, INK, [0, DECK + 2.68, 0], null, 10)
    glow.rod(0.17, 0.17, 0.34, beacon, [0, DECK + 2.89, 0], null, 10)
    kit.rod(0.22, 0.22, 0.05, INK, [0, DECK + 3.08, 0], null, 10)
  }

  const group = new THREE.Group()
  const mesh = new THREE.Mesh(tintColours(kit.weld(), look), painted())
  mesh.receiveShadow = mesh.castShadow = true
  group.add(mesh)
  if (lamp) group.add(new THREE.Mesh(glow.weld(), lit()))
  else glow.weld().dispose()
  if (look === 'frozen') group.add(cover({ frost: true }))
  if (look === 'parked') group.add(cover({ lock: true }))
  if (look === 'watch') {
    const sweep = sweepMesh(beacon, night)
    group.add(sweep)
    group.userData.sweep = sweep
  }
  group.userData.look = look
  group.userData.red = red
  group.userData.shelved = look === 'parked'
  group.userData.dispose = () => group.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); if (o.userData.own) o.material.dispose() } })
  return group
}

/**
 * The watch light: a soft wedge of the beacon's colour lying on the pad, a quarter turn wide, fading toward its edge
 * and its rim. Turned round the mast by the yard, a little at a time. By night it is light added to the pad; by day,
 * on a pale pad, it is a wash of the beacon's colour.
 */
function sweepMesh(colour, night) {
  const reach = BAY_RADIUS - 1.2
  const geometry = new THREE.CircleGeometry(reach, 40, -Math.PI / 4, Math.PI / 2).rotateX(-Math.PI / 2)
  // Strongest at the leading edge and near the mast, gone at the trailing edge: a sweep, not a slice.
  const p = geometry.attributes.position
  const fade = new Float32Array(p.count * 4)
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i)
    const r = Math.hypot(x, z) / reach
    const turn = r ? (Math.atan2(-z, x) + Math.PI / 4) / (Math.PI / 2) : 0.5
    fade[i * 4] = fade[i * 4 + 1] = fade[i * 4 + 2] = 1
    fade[i * 4 + 3] = Math.max(0, Math.min(1, turn)) ** 2.4 * (1 - r * 0.6)
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(fade, 4))
  const material = new THREE.MeshBasicMaterial({ color: colour, vertexColors: true, transparent: true, opacity: night ? 0.6 : 0.72, depthWrite: false, blending: night ? THREE.AdditiveBlending : THREE.NormalBlending, toneMapped: false })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.position.y = DECK + 0.03
  mesh.renderOrder = 2
  mesh.userData.own = true
  return mesh
}

/**
 * What covers a quiet bay: a tarpaulin strapped down over its middle, pale with frost, and frost lying in patches on
 * the deck (a frozen bay's), or a shutter along its far side with a padlock, facing the viewer (a parked bay's). Not
 * tinted: its own colours are already dull.
 */
function cover({ frost = false, lock = false }) {
  const kit = new Kit()
  if (frost) {
    const TARP = '#b4cfe0', STRAP = '#f2f8fc', ICE = '#e4f0f8'
    const high = 1.7, foot = 4.6, top = 1.4, deep = 4.2, run = (foot - top) / 2
    kit.slab(foot, top, high, deep, TARP, [0, DECK, 0])
    kit.box(foot + 0.3, 0.06, deep + 0.3, shade(TARP, -0.12), [0, DECK + 0.03, 0])
    const slope = Math.atan2(high, run)
    const len = Math.hypot(run, high)
    for (const z of [-1.3, 1.3]) {
      for (const s of [-1, 1]) kit.box(len, 0.06, 0.3, STRAP, [s * ((foot + top) / 4 + 0.03), DECK + high / 2 + 0.035, z], [0, 0, -s * slope])
      kit.box(top + 0.04, 0.06, 0.3, STRAP, [0, DECK + high + 0.03, z])
    }
    // Frost lying on the deck, toward its edges.
    for (const [x, z, w, d, turn] of [[4.6, 2.4, 2.6, 1.3, 0.5], [-4.2, 3.6, 2.2, 1.1, -0.6], [3.4, -4.6, 2.4, 1.0, -0.4], [-5.3, -0.4, 1.6, 1.0, 1.2], [0.6, 5.6, 2.0, 0.9, 0.1]]) kit.flat(w, d, ICE, [x, DECK + 0.016, z], [0, turn, 0])
  }
  if (lock) {
    // Along the far side, turned to face the viewer.
    const SLAT = '#3b4048', FRAME = '#2a2e35', BRASS = '#b9a66a'
    const away = BAY_RADIUS * 0.866 - 1.25
    kit.from([-0.5 * away, DECK, -0.866 * away], [0, Math.PI / 6, 0], () => {
      kit.box(5.6, 2.5, 0.36, FRAME, [0, 1.25, -0.06])
      for (let k = 0; k < 8; k++) kit.box(5.2, 0.2, 0.1, k % 2 ? SLAT : shade(SLAT, 0.08), [0, 0.3 + k * 0.27, 0.16])
      kit.box(5.7, 0.2, 0.52, FRAME, [0, 2.52, 0])
      kit.box(0.46, 0.38, 0.16, BRASS, [0, 0.42, 0.3])
      kit.ring(0.16, 0.045, BRASS, [0, 0.68, 0.3], [Math.PI / 2, 0, 0])
    })
  }
  const mesh = new THREE.Mesh(kit.weld(), painted())
  mesh.castShadow = mesh.receiveShadow = true
  return mesh
}

/** The gate the crew comes in by: two posts and a beam, a lamp under each end; the yard's name hangs from the beam (drawn on the page). */
export function buildGate(concrete) {
  const kit = new Kit()
  const glow = new Kit()
  kit.hex(3.3, 3.3, 0.08, shade(concrete, -0.2), [0, 0.04, 0])
  kit.hex(3.1, 3.05, 0.06, concrete, [0, 0.11, 0])
  for (const s of [-1, 1]) {
    kit.box(0.62, 0.18, 0.62, STEEL_DARK, [s * 3.2, 0.09, 0])
    kit.box(0.26, 3.9, 0.26, STEEL, [s * 3.2, 1.95, 0])
    kit.box(0.34, 0.5, 0.34, STEEL_DARK, [s * 3.2, 0.6, 0])
    kit.box(0.5, 0.12, 0.3, STEEL_DARK, [s * 2.7, 3.52, 0])
    glow.box(0.4, 0.04, 0.22, '#fff1cf', [s * 2.7, 3.44, 0])
  }
  kit.box(7.0, 0.26, 0.3, STEEL_DARK, [0, 3.78, 0])
  const mesh = new THREE.Mesh(kit.weld(), painted())
  mesh.castShadow = mesh.receiveShadow = true
  const lamps = new THREE.Mesh(glow.weld(), lit())
  const group = new THREE.Group()
  group.add(mesh, lamps)
  group.userData.plate = new THREE.Vector3(0, 3.2, 0)
  group.userData.dispose = () => { mesh.geometry.dispose(); lamps.geometry.dispose() }
  return group
}
