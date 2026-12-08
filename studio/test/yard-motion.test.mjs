/**
 * The yard's clock and what the bots do on it: how many ticks a second it gets, the pose for each state,
 * and a walk from one bay to another. Plain numbers, so no browser.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { ASLEEP_MS, IDLE_MS, MOTIONS, fpsFor } from '../src/yard/motion.js'
import { WALK_SPEED, phaseOf, poseOf, stepOf, walkOf } from '../src/yard/life.js'
import { MapSettings } from '../src/yard/settings.js'

const store = () => { const data = {}; return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = String(v) } } }

test('the clock is capped, backs off when nobody is there, and stops when the yard may not move', () => {
  assert.deepEqual(Object.keys(MOTIONS), ['lively', 'calm', 'still'])
  assert.equal(fpsFor({ motion: 'lively' }), 30)
  assert.equal(fpsFor({ motion: 'calm' }), 15)
  assert.equal(fpsFor({ motion: 'still' }), 0)
  // An unknown word is the default, lively.
  assert.equal(fpsFor({ motion: 'wild' }), 30)
  assert.equal(fpsFor({ motion: 'lively', idleMs: IDLE_MS }), 10)
  assert.equal(fpsFor({ motion: 'lively', idleMs: ASLEEP_MS }), 4)
  assert.equal(fpsFor({ motion: 'calm', idleMs: IDLE_MS }), 10)
  for (const off of [{ reduced: true }, { hidden: true }, { paused: true }]) assert.equal(fpsFor({ motion: 'lively', ...off }), 0, JSON.stringify(off))
})

test('motion is a map setting: lively by default, kept, and tidied', () => {
  const s = new MapSettings(store())
  assert.equal(s.get('motion'), 'lively')
  assert.equal(s.set('motion', 'still'), true)
  assert.equal(s.get('motion'), 'still')
  assert.equal(s.set('motion', 'bouncy'), true)
  assert.equal(s.get('motion'), 'lively')
})

test('each state has its own pose, and paused stands still', () => {
  const at = (state) => Array.from({ length: 200 }, (_, i) => poseOf(state, i * 0.05))
  const span = (list, key) => Math.max(...list.map((p) => p[key])) - Math.min(...list.map((p) => p[key]))
  // Building lifts and drops, and its blows land once every 0.75 s, counted even by a slow clock.
  const building = at('building')
  assert.ok(span(building, 'y') > 0.1)
  const blows = (list) => new Set(list.map((p) => p.beat)).size - 1
  assert.equal(blows(building), 13)
  assert.equal(blows(Array.from({ length: 16 }, (_, i) => poseOf('building', i * 0.25))), 5, 'at 4 ticks a second')
  // Checking scans from side to side; waiting sways; free breathes a little.
  assert.ok(span(at('checking'), 'turn') > 0.5)
  assert.ok(span(at('waiting'), 'roll') > 0.05)
  assert.ok(span(at('free'), 'y') > 0.02 && span(at('free'), 'y') < 0.1)
  for (const p of at('paused')) assert.deepEqual(p, { y: 0, turn: 0, tip: 0, roll: 0, beat: -1 })
  // Only building bots throw sparks.
  for (const state of ['checking', 'waiting', 'free', 'stopped', 'paused']) assert.ok(at(state).every((p) => p.beat === -1), state)
})

test('two bots do not move in step', () => {
  assert.notEqual(phaseOf('bot-a'), phaseOf('bot-b'))
  assert.equal(phaseOf('bot-a'), phaseOf('bot-a'))
  assert.ok(phaseOf('x') >= 0 && phaseOf('x') < Math.PI * 2)
})

test('a walk goes at a steady pace, faces where it goes, steps off the deck and ends exactly at its place', () => {
  const walk = walkOf({ x: 0, z: 0 }, { x: 14, z: 0 })
  assert.equal(walk.dur, 14 / WALK_SPEED)
  assert.equal(walk.facing, Math.PI / 2)
  const floor = (x) => (x < 3 || x > 11 ? 0.3 : 0)
  const mid = stepOf(walk, walk.dur / 2, floor)
  assert.ok(Math.abs(mid.x - 7) < 1e-9 && !mid.done)
  assert.ok(mid.y < 0.2, 'on the asphalt between the bays')
  const end = stepOf(walk, walk.dur + 1, floor)
  assert.deepEqual(end, { x: 14, z: 0, y: 0.3, done: true })
  // A short hop still takes a moment.
  assert.equal(walkOf({ x: 0, z: 0 }, { x: 0.5, z: 0 }).dur, 0.4)
})
