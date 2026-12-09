/**
 * The yard's look, where it is a rule and not a taste: its edge is the page's own ground colour, a bay's paint is
 * never one of the page's state colours, a bay's few bots stand clear of each other and of its sign, the light masts
 * stand where the lanes run out, and a bot's lamp says its state in the page's colours. Run in node: nothing is drawn.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as THREE from 'three'
import { LIGHTS } from '../src/yard/ground.js'
import { BAY_PAINTS, DEPOT_PAINT, BEACON, buildBay } from '../src/yard/bays.js'
import { BAY_RADIUS, BAY_STEP, centreOf, gateAt, places } from '../src/yard/layout.js'
import { mastsFor, standFor } from '../src/yard/yard.js'
import { STATES, lightness } from '../src/robots/look.js'

const tokens = fs.readFileSync(new URL('../src/ui/system/tokens.css', import.meta.url), 'utf8')
/** A token's value by day (the first time it is given) and by night (the last). */
const token = (name) => [...tokens.matchAll(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'gi'))].map((m) => m[1].toLowerCase())
const hsl = (hex) => new THREE.Color(hex).getHSL({}, THREE.SRGBColorSpace)
const hueApart = (a, b) => { const d = Math.abs(hsl(a).h - hsl(b).h); return Math.min(d, 1 - d) * 360 }

test('the yard fades into the page: its air is the frame colour, by day and by night', () => {
  const [day, night] = [token('bg')[0], token('bg').at(-1)]
  assert.equal(LIGHTS.day.sky, day)
  assert.equal(LIGHTS.night.sky, night)
})

test('the bay paints are one family, and none is a colour the page keeps for a state', () => {
  assert.equal(new Set(BAY_PAINTS).size, BAY_PAINTS.length)
  const light = BAY_PAINTS.map(lightness)
  assert.ok(Math.max(...light) - Math.min(...light) < 0.16, 'they are much the same lightness to the eye, so none shouts')
  for (const p of BAY_PAINTS) assert.ok(hsl(p).s < 0.68 && hsl(p).s > 0.25, `${p} is neither loud nor grey`)
  // The page's own paints for a state: working, checked, stopped, and the owner's yellow.
  const states = ['green-paint', 'blue-paint', 'red-paint', 'yellow-paint'].flatMap(token)
  for (const p of BAY_PAINTS) {
    for (const s of states) {
      const sameHue = hueApart(p, s) < 12
      assert.ok(!sameHue || hsl(s).s - hsl(p).s > 0.18, `${p} is not ${s}: a like hue is told apart by being far quieter`)
    }
  }
  assert.ok(hsl(DEPOT_PAINT).s < 0.15, 'the Depot is plain steel')
})

test('a bay is drawn with its corners north and south, as the honeycomb and its sign take it to be', () => {
  const bay = buildBay({ name: 'Lantern', paint: BAY_PAINTS[0], concrete: LIGHTS.day.concrete })
  const box = new THREE.Box3().setFromObject(bay)
  // Corner to corner along z, flat to flat along x (the step under the pad is a little wider than the pad).
  assert.ok(Math.abs(box.max.z - BAY_RADIUS) < 0.3 && Math.abs(box.min.z + BAY_RADIUS) < 0.3, `${box.min.z} to ${box.max.z}`)
  assert.ok(Math.abs(box.max.x - BAY_RADIUS * Math.cos(Math.PI / 6)) < 0.3, `${box.max.x}`)
  bay.userData.dispose()
})

test('by night a lit bay shows its line in light; a bay whose lamp is off never does', () => {
  const args = { name: 'Lantern', paint: BAY_PAINTS[2], concrete: LIGHTS.night.concrete }
  const lit = (g) => g.children.filter((m) => m.material.isMeshBasicMaterial && !m.material.transparent).reduce((n, m) => n + m.geometry.attributes.position.count, 0)
  const day = buildBay(args), night = buildBay({ ...args, night: true })
  assert.ok(lit(night) > lit(day) && lit(day) > 0, 'the line and the post caps are lit by night')
  for (const look of ['keep', 'frozen', 'parked']) assert.equal(lit(buildBay({ ...args, look, night: true })), 0, look)
  assert.notEqual(BEACON.ok, BEACON.red)
})

test('up to six bots of a bay stand on one ring, clear of each other, on the pad, and off its far side while they are few', () => {
  for (let count = 1; count <= 6; count++) {
    const spots = Array.from({ length: count }, (_, n) => standFor(n, count))
    for (const s of spots) assert.ok(Math.hypot(s.x, s.z) < BAY_RADIUS * 0.5, 'near the middle of the pad')
    for (let a = 0; a < count; a++) {
      for (let b = a + 1; b < count; b++) assert.ok(Math.hypot(spots[a].x - spots[b].x, spots[a].z - spots[b].z) >= 2.69, `${count} bots: ${a} and ${b} stand apart`)
    }
    // The far side as the yard is first seen is toward -x and -z: the bay's sign stands over it.
    if (count <= 4) for (const s of spots) assert.ok(-(s.x + s.z) / Math.SQRT2 < 1.6, `${count} bots: none stands under the sign`)
    for (const s of spots) assert.ok(Math.abs(Math.atan2(s.x, s.z) - (s.facing > Math.PI ? s.facing - Math.PI * 2 : s.facing)) < 1e-9, 'facing is the way out from the middle')
  }
  // A crowd keeps the layout's rings, and still fits the pad.
  for (const count of [7, 18, 30]) for (let n = 0; n < count; n++) { const s = standFor(n, count); assert.ok(Math.hypot(s.x, s.z) < BAY_RADIUS - 0.4, `${n} of ${count}`) }
})

test('the light masts stand where a lane runs out of the build rings, about six round the yard, never in a bay or on the gate lane', () => {
  for (const rings of [1, 2, 3, 5]) {
    const masts = mastsFor(rings)
    assert.ok(masts.length >= 5 && masts.length <= 6, `${rings} rings: ${masts.length} masts`)
    const gate = gateAt(rings)
    for (const m of masts) {
      for (const p of places(rings + 1)) {
        const c = centreOf(p)
        assert.ok(Math.hypot(m.x - c.x, m.z - c.z) > BAY_RADIUS + 0.5, 'a mast stands in a lane, not in a place a bay could have')
      }
      assert.ok(!(Math.abs(m.x - gate.x) < 2 && m.z < 0), 'the walk in from the gate is clear')
      assert.ok(Math.hypot(m.x, m.z) < (rings + 1) * BAY_STEP)
    }
  }
})

test('a lamp says a state in the page\'s colours: green working, blue checking, amber waiting, red stopped', () => {
  const hue = (state) => hsl(STATES[state].lamp).h * 360
  assert.ok(hue('building') > 120 && hue('building') < 165)
  assert.ok(hue('checking') > 205 && hue('checking') < 235)
  assert.ok(hue('waiting') > 30 && hue('waiting') < 50)
  assert.ok(hue('paused') > 30 && hue('paused') < 50 && hsl(STATES.paused.lamp).l < hsl(STATES.waiting.lamp).l, 'paused is the same amber, lower')
  assert.ok(hue('stopped') < 12 || hue('stopped') > 350)
  assert.ok(hsl(STATES.free.lamp).s < 0.3, 'a free bot\'s lamp is plain white')
})
