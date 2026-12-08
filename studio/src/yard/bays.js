import * as THREE from 'three'
import { Kit, painted, lit } from '../robots/kit.js'
import { BAY_RADIUS, cornersOf } from './layout.js'
import { tintColours } from './shelf.js'

/**
 * A bay: a six-sided concrete pad with a broad stripe of its project's paint round the edge, a
 * short post at each corner, crates at two corners and a charging post in the middle where its
 * free bots would wait. The gate is drawn here too: two posts and a beam over a painted pad.
 */

/** Paints a project's bay may get, handed out in turn; the Depot is plain steel. */
export const BAY_PAINTS = ['#5a6fd6', '#d9534f', '#3aa676', '#e0902f', '#9b59b6', '#2aa6b8', '#d06a9b', '#8a9a3a', '#c7783f', '#4f86c6']
export const DEPOT_PAINT = '#69727e'

const DECK = 0.3
const INK = '#15181d'
const STEEL = '#4a515c'
const STEEL_DARK = '#23272e'
const CRATES = ['#2f6fb5', '#b5482f', '#3f8f5f', '#c9a227']

/** The bay's top face: what robots stand on. */
export const DECK_TOP = DECK

/** The watch beacon's light: sea-green while its check passes, red when it fails. */
export const BEACON = { ok: '#3fd1b0', red: '#ff4d3d' }

/**
 * A bay, drawn in its project's look (lib/standing.mjs):
 * - build: as it is, its lamp lit;
 * - watch: a touch dimmer, a beacon on its post and a light sweeping slowly round the pad (`userData.sweep`), red
 *   when its check fails;
 * - keep: lights low, lamp off, still;
 * - frozen: frosted over, a pale tarpaulin over the post, lamp off, still;
 * - parked (shelved, paused or finished): greyed, shuttered with a padlock, lamp off.
 * `shelved: true` is the old word for parked.
 * @param {{ name: string, paint: string, concrete: string, depot?: boolean, look?: string, red?: boolean, shelved?: boolean }} bay
 * @returns {THREE.Group} at the bay's middle, with `userData.dispose`
 */
export function buildBay({ paint, concrete, depot = false, shelved = false, look = shelved ? 'parked' : 'build', red = false }) {
  if (depot) look = 'build'
  const kit = new Kit()
  const glow = new Kit()
  glow.joint = kit.joint
  const flat = Math.PI / 6
  // The pad, and a slightly larger dark skirt under it so its edge reads against the asphalt.
  kit.rod(BAY_RADIUS + 0.25, BAY_RADIUS + 0.25, 0.06, INK, [0, 0.03, 0], [0, flat, 0], 6)
  kit.rod(BAY_RADIUS, BAY_RADIUS, DECK, concrete, [0, DECK / 2, 0], [0, flat, 0], 6)
  // The painted stripe: one bar along each side, just inside the edge.
  const corners = cornersOf({ x: 0, z: 0 }, BAY_RADIUS - 0.62)
  for (let k = 0; k < 6; k++) {
    const a = corners[k], b = corners[(k + 1) % 6]
    const len = Math.hypot(b.x - a.x, b.z - a.z)
    kit.box(len + 0.66, 0.02, 0.62, paint, [(a.x + b.x) / 2, DECK + 0.01, (a.z + b.z) / 2], [0, Math.atan2(b.x - a.x, b.z - a.z) + Math.PI / 2, 0])
  }
  // Posts at the corners, banded in the bay's paint.
  for (const c of cornersOf({ x: 0, z: 0 }, BAY_RADIUS - 0.35)) {
    kit.rod(0.2, 0.24, 0.1, STEEL_DARK, [c.x, DECK + 0.05, c.z], null, 8)
    kit.rod(0.13, 0.13, 0.9, STEEL_DARK, [c.x, DECK + 0.5, c.z], null, 8)
    kit.rod(0.15, 0.15, 0.2, paint, [c.x, DECK + 0.8, c.z], null, 8)
  }
  // Crates at two corners.
  const store = cornersOf({ x: 0, z: 0 }, BAY_RADIUS - 1.7)
  for (const [k, n] of [[1, 0], [4, 1]]) {
    const { x, z } = store[k]
    kit.box(0.9, 0.6, 0.7, CRATES[(k + n) % CRATES.length], [x, DECK + 0.3, z], [0, k, 0])
    kit.box(0.55, 0.42, 0.5, n ? paint : CRATES[(k + 2) % CRATES.length], [x + 0.05, DECK + 0.81, z], [0, k + 0.4, 0])
  }
  // The middle: a charging post, its cap in the bay's paint.
  kit.rod(0.7, 0.76, 0.12, STEEL_DARK, [0, DECK + 0.06, 0], null, 16)
  kit.rod(0.22, 0.28, 1.5, STEEL, [0, DECK + 0.87, 0], null, 10)
  kit.box(0.5, 0.24, 0.5, INK, [0, DECK + 1.7, 0])
  kit.box(0.6, 0.08, 0.6, paint, [0, DECK + 1.86, 0])
  const beacon = red ? BEACON.red : BEACON.ok
  if (look === 'watch') {
    // The beacon: a short mast on the post with a lamp at its top.
    kit.rod(0.07, 0.07, 0.9, STEEL_DARK, [0, DECK + 2.35, 0], null, 6)
    kit.rod(0.2, 0.2, 0.08, INK, [0, DECK + 2.82, 0], null, 10)
    glow.rod(0.16, 0.16, 0.3, beacon, [0, DECK + 3.0, 0], null, 10)
  }
  const lamp = look === 'build' || look === 'watch'
  glow.box(0.38, 0.06, 0.04, depot ? '#f2f4f6' : look === 'watch' ? beacon : paint, [0, DECK + 1.68, 0.26])
  const group = new THREE.Group()
  const mesh = new THREE.Mesh(tintColours(kit.weld(), look), painted())
  mesh.receiveShadow = mesh.castShadow = true
  group.add(mesh)
  if (lamp) group.add(new THREE.Mesh(glow.weld(), lit()))
  else glow.weld().dispose()
  if (look === 'frozen') group.add(cover({ tarp: '#a9c2d3', strap: '#eef5fa', lock: false }))
  if (look === 'parked') group.add(cover({ tarp: null, strap: null, lock: true }))
  if (look === 'watch') {
    const sweep = sweepMesh(beacon)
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
 * and its rim. Turned round the post by the yard, a little at a time.
 */
function sweepMesh(colour) {
  const reach = BAY_RADIUS - 0.9
  const geometry = new THREE.CircleGeometry(reach, 40, -Math.PI / 4, Math.PI / 2).rotateX(-Math.PI / 2)
  // Brightest at the leading edge and near the post, gone at the trailing edge: a sweep, not a slice.
  const p = geometry.attributes.position
  const alpha = new Float32Array(p.count * 3)
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i)
    const r = Math.hypot(x, z) / reach
    const turn = r ? (Math.atan2(-z, x) + Math.PI / 4) / (Math.PI / 2) : 0.5
    const a = Math.max(0, Math.min(1, turn)) ** 2.4 * (1 - r * 0.6)
    alpha[i * 3] = alpha[i * 3 + 1] = alpha[i * 3 + 2] = a
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(alpha, 3))
  const material = new THREE.MeshBasicMaterial({ color: colour, vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.position.y = DECK + 0.03
  mesh.renderOrder = 2
  mesh.userData.own = true
  return mesh
}

/**
 * What covers a quiet bay: a tarpaulin with straps over the post (a frozen bay's is pale with frost), and shutters at
 * the back with a padlock (a parked bay's). Not tinted: its own colours are already dull.
 */
function cover({ tarp, strap, lock }) {
  const kit = new Kit()
  const SLAT = '#2c3037'
  if (tarp) {
    const high = 2.5, foot = 5.5, top = 1.0, run = (foot - top) / 2
    kit.slab(foot, top, high, 5.5, tarp, [0, DECK, 0])
    const slope = Math.atan2(high, run)
    const len = Math.hypot(run, high)
    for (const z of [-1.8, 0, 1.8]) {
      for (const s of [-1, 1]) kit.box(len, 0.07, 0.36, strap, [s * ((foot + top) / 4 + 0.03), DECK + high / 2 + 0.04, z], [0, 0, -s * slope])
    }
  }
  if (lock) {
    const back = -6, mid = DECK + 1.1
    kit.box(4.4, 2.2, 0.4, '#3b4047', [0, mid, back])
    for (let k = 0; k < 7; k++) kit.box(4.3, 0.1, 0.5, SLAT, [0, DECK + 0.25 + k * 0.3, back + 0.02])
    kit.box(0.5, 0.42, 0.22, '#a89a6a', [0, mid, back + 0.32])
    kit.ring(0.17, 0.05, '#a89a6a', [0, mid + 0.3, back + 0.32], [Math.PI / 2, 0, 0])
  }
  const mesh = new THREE.Mesh(kit.weld(), painted())
  mesh.castShadow = mesh.receiveShadow = true
  return mesh
}

/** The gate the crew comes in by: two posts and a beam; the yard's name hangs from the beam (drawn on the page). */
export function buildGate(concrete) {
  const kit = new Kit()
  kit.rod(3, 3, 0.1, concrete, [0, 0.05, 0], [0, Math.PI / 6, 0], 6)
  kit.rod(2.3, 2.3, 0.02, STEEL, [0, 0.11, 0], [0, Math.PI / 6, 0], 6)
  for (const s of [-1, 1]) {
    kit.box(0.5, 0.16, 0.5, STEEL_DARK, [s * 3.2, 0.08, 0])
    kit.box(0.28, 3.8, 0.28, STEEL_DARK, [s * 3.2, 1.9, 0])
  }
  kit.box(6.9, 0.24, 0.24, STEEL_DARK, [0, 3.7, 0])
  const mesh = new THREE.Mesh(kit.weld(), painted())
  mesh.castShadow = mesh.receiveShadow = true
  const group = new THREE.Group()
  group.add(mesh)
  group.userData.plate = new THREE.Vector3(0, 3.2, 0)
  group.userData.dispose = () => mesh.geometry.dispose()
  return group
}
