/**
 * How far back the eye must be for a set of points to fit: plain numbers, no browser.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { distanceToFit, frameOf } from '../src/yard/view.js'
import { BAY_RADIUS, centreOf, cornersOf, lotCentreOf, places } from '../src/yard/layout.js'

const aim = { x: 0, z: 0 }
const how = { side: Math.PI / 4, lean: (38 * Math.PI) / 180, fov: 40, w: 1200, h: 800 }
const NEAR = 14
// Far enough back for the largest yard (five rings and a full quiet lot); it was 260, which cut a yard of twelve projects and a lot.
const FAR = 640
const ring = (r) => [{ x: r, z: 0 }, { x: -r, z: 0 }, { x: 0, z: r }, { x: 0, z: -r }]

test('a single point at the aim gives the near limit', () => {
  assert.equal(distanceToFit([{ x: 0, z: 0 }], aim, how), NEAR)
  assert.equal(distanceToFit([], aim, how), NEAR)
})

test('points farther apart need more distance', () => {
  const small = distanceToFit(ring(20), aim, how)
  const big = distanceToFit(ring(60), aim, how)
  const bigger = distanceToFit(ring(120), aim, how)
  assert.ok(big > small, `${big} vs ${small}`)
  assert.ok(bigger > big, `${bigger} vs ${big}`)
})

test('covered edges need more distance', () => {
  const points = ring(60)
  const free = distanceToFit(points, aim, how)
  for (const edge of ['left', 'right', 'top', 'bottom']) {
    assert.ok(distanceToFit(points, aim, { ...how, [edge]: 200 }) > free, `${edge} covered`)
  }
})

test('the answer stays between the near and far limits', () => {
  const answers = [ring(1), ring(30), ring(500), ring(1e6)].map((p) => distanceToFit(p, aim, how))
  for (const a of answers) assert.ok(a >= NEAR && a <= FAR, `${a}`)
  assert.equal(answers[0], NEAR)
  assert.equal(answers[3], FAR)
  assert.equal(distanceToFit(ring(60), aim, { ...how, left: 1000, right: 100 }), FAR, 'almost everything covered')
})

/** Where the points fall in the picture from a framing, in pixels: the box round them. */
function seen(points, fit, h) {
  const { side, lean, fov, w, h: high, left = 0, right = 0, top = 0, bottom = 0 } = h
  const tan = Math.tan((fov * Math.PI) / 360)
  const away = { x: -Math.sin(side), z: -Math.cos(side) }
  const across = { x: Math.cos(side), z: -Math.sin(side) }
  // The aim is drawn at the middle of the free part.
  const cx = (left + (w - right)) / 2, cy = (top + (high - bottom)) / 2
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (const p of points) {
    const dx = p.x - fit.aim.x, dy = p.y || 0, dz = p.z - fit.aim.z
    const d = fit.back + (dx * away.x + dz * away.z) * Math.sin(lean) - dy * Math.cos(lean)
    const x = cx + ((dx * across.x + dz * across.z) / (d * tan * (w / high))) * (w / 2)
    const y = cy - (((dx * away.x + dz * away.z) * Math.cos(lean) + dy * Math.sin(lean)) / (d * tan)) * (high / 2)
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
  }
  return { x0, x1, y0, y1 }
}

test('the whole yard is framed in the middle of the free part, as large as it fits', () => {
  // A yard with its quiet lot far off to one side: the middle of its ground is not the middle of what is seen.
  const yard = [...ring(40), { x: -130, z: -10 }, { x: -95, z: 25 }, { x: 0, y: 3.2, z: -45 }]
  for (const covered of [{}, { left: 212, right: 52, top: 52, bottom: 70 }, { left: 652, right: 52, top: 52 }, { left: 212, right: 420, top: 52, bottom: 70 }]) {
    const h = { ...how, w: 1440, h: 900, ...covered }
    const fit = frameOf(yard, h)
    const box = seen(yard, fit, h)
    const free = { x0: h.left || 0, x1: 1440 - (h.right || 0), y0: h.top || 0, y1: 900 - (h.bottom || 0) }
    assert.ok(box.x0 >= free.x0 - 1 && box.x1 <= free.x1 + 1 && box.y0 >= free.y0 - 1 && box.y1 <= free.y1 + 1, `everything is in the free part: ${JSON.stringify(box)}`)
    assert.ok(Math.abs((box.x0 + box.x1) / 2 - (free.x0 + free.x1) / 2) < 3, 'centred across')
    assert.ok(Math.abs((box.y0 + box.y1) / 2 - (free.y0 + free.y1) / 2) < 3, 'centred up and down')
    // As large as it fits: it reaches the free part's edge one way or the other.
    const slack = Math.min(box.x0 - free.x0, free.x1 - box.x1, box.y0 - free.y0, free.y1 - box.y1)
    assert.ok(slack < 3, `no room is wasted: ${slack}`)
    // Never further back than aiming at the middle of the ground would need.
    const mid = { x: (Math.min(...yard.map((p) => p.x)) + Math.max(...yard.map((p) => p.x))) / 2, z: (Math.min(...yard.map((p) => p.z)) + Math.max(...yard.map((p) => p.z))) / 2 }
    assert.ok(fit.back <= distanceToFit(yard, mid, h) + 1e-6)
  }
  assert.deepEqual(frameOf([], how), { aim: { x: 0, z: 0 }, back: NEAR })
})

test('a full yard is seen whole: every ring of bays and a full quiet lot fit before the far limit', () => {
  for (const [rings, lotRings] of [[2, 1], [3, 2], [5, 3]]) {
    const bays = places(rings).map(centreOf)
    const lot = places(lotRings).map((_, at) => lotCentreOf(at, rings, lotRings))
    const yard = [...bays, ...lot].flatMap((c) => cornersOf(c, BAY_RADIUS))
    const h = { ...how, fov: 32, w: 1440, h: 900, left: 240, right: 80, top: 130, bottom: 100 }
    const fit = frameOf(yard, h)
    assert.ok(fit.back < FAR, `${rings} rings and a lot of ${lotRings}: ${fit.back.toFixed(0)} back`)
    const box = seen(yard, fit, h)
    assert.ok(box.x0 >= 239 && box.x1 <= 1361 && box.y0 >= 129 && box.y1 <= 801, JSON.stringify(box))
  }
})
