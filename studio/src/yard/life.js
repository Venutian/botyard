/**
 * What each bot does while it stands somewhere, as a pose for a moment: how high it is lifted, how it is
 * turned and tipped. A pose is added to where the bot was put, so with the clock stopped every bot is
 * exactly where the yard placed it.
 *
 * - building: a quick dip and lift, like a hammer coming down, tipped toward its work; a spark at each blow
 * - checking: turns its head slowly from side to side, scanning
 * - waiting: sways a little, weight from foot to foot
 * - free: breathes, and now and then looks round
 * - stopped: still, with a short twitch every few seconds
 * - paused: still
 *
 * And how a bot walks from one place to another: a steady pace with a small bob in its step, stepping
 * down off a bay's deck onto the asphalt and up again.
 *
 * Plain numbers only, so it is tested without a browser.
 */

/** A bot's own offset in time, so the crew does not move in step. */
export function phaseOf(id = '') {
  let h = 0
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return (h % 1000) / 1000 * Math.PI * 2
}

/** How fast a bot walks, in yard units a second. */
export const WALK_SPEED = 7

/**
 * The pose for one moment.
 * @param {string} state the bot's state (robots/look.js stateOf)
 * @param {number} t seconds on the yard's clock
 * @param {number} phase the bot's own offset (phaseOf)
 * @returns {{ y: number, turn: number, tip: number, roll: number, beat: number }} lift, turn about its upright, tip
 *   forward, roll sideways, and which hammer blow it is on (-1 for none): a blow lands as the count goes up, so a
 *   slow clock that skips the moment of the blow still sees it
 */
export function poseOf(state, t, phase = 0) {
  const s = t + phase
  if (state === 'building') {
    // One blow every 0.75 s: up slowly, down fast.
    const beat = (s / 0.75) % 1
    const up = beat < 0.8 ? Math.sin((beat / 0.8) * Math.PI / 2) : Math.cos(((beat - 0.8) / 0.2) * Math.PI / 2)
    return { y: up * 0.18, turn: 0, tip: 0.05 + up * 0.08, roll: 0, beat: Math.floor(s / 0.75) }
  }
  if (state === 'checking') return { y: Math.abs(Math.sin(s * 1.3)) * 0.03, turn: Math.sin(s * 0.7) * 0.45, tip: 0.04, roll: 0, beat: -1 }
  if (state === 'waiting') return { y: 0, turn: 0, tip: 0, roll: Math.sin(s * 1.1) * 0.05, beat: -1 }
  if (state === 'free') {
    // Every 9 s it looks over its shoulder for about two of them.
    const glance = (s % 9) / 9
    const look = glance > 0.78 ? Math.sin(((glance - 0.78) / 0.22) * Math.PI) * 0.6 : 0
    return { y: (Math.sin(s * 1.6) + 1) * 0.02, turn: look, tip: 0, roll: 0, beat: -1 }
  }
  if (state === 'stopped') {
    const at = s % 3.5
    return { y: 0, turn: at < 0.25 ? Math.sin(at * 80) * 0.08 : 0, tip: 0, roll: at < 0.25 ? Math.sin(at * 60) * 0.06 : 0, beat: -1 }
  }
  return { y: 0, turn: 0, tip: 0, roll: 0, beat: -1 }
}

/**
 * A walk from one place to another.
 * @param {{x: number, z: number}} from
 * @param {{x: number, z: number}} to
 * @returns {{ from: {x: number, z: number}, to: {x: number, z: number}, dur: number, facing: number }}
 */
export function walkOf(from, to) {
  const dx = to.x - from.x, dz = to.z - from.z
  const dist = Math.hypot(dx, dz)
  return { from: { x: from.x, z: from.z }, to: { x: to.x, z: to.z }, dur: Math.max(0.4, dist / WALK_SPEED), facing: Math.atan2(dx, dz) }
}

/**
 * Where a walking bot is, `at` seconds into its walk.
 * @param {ReturnType<typeof walkOf>} walk
 * @param {number} at
 * @param {(x: number, z: number) => number} floor how high the ground is at a point (a bay's deck or the asphalt)
 * @returns {{ x: number, z: number, y: number, done: boolean }}
 */
export function stepOf(walk, at, floor = () => 0) {
  const k = Math.min(1, Math.max(0, at / walk.dur))
  // Eased at both ends, so it sets off and arrives rather than sliding.
  const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2
  const x = walk.from.x + (walk.to.x - walk.from.x) * e
  const z = walk.from.z + (walk.to.z - walk.from.z) * e
  const bob = k < 1 ? Math.abs(Math.sin(at * 9)) * 0.12 : 0
  return { x, z, y: floor(x, z) + bob, done: k >= 1 }
}
