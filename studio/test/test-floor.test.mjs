/**
 * The floor under the number of tests (tools/test-floor.mjs): it reads both suites' summaries, in
 * node's spec and TAP forms and as python's unittest prints them, and fails when fewer passed than
 * the floor, or when no count can be read at all.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { FLOORS_FILE, checkFloors, crewCount, judge, readFloors, studioCount } from '../../tools/test-floor.mjs'

const tool = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'tools', 'test-floor.mjs')
const SPEC = '✔ a test (1ms)\nℹ tests 721\nℹ suites 0\nℹ pass 720\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 1\nℹ duration_ms 36580.39\n'
const TAP = 'ok 1 - a test\n1..3\n# tests 3\n# suites 0\n# pass 2\n# fail 1\n'
const UNIT_OK = '..........\n----------------------------------------------------------------------\nRan 407 tests in 29.316s\n\nOK\n'
const UNIT_BAD = 'F.E.s\nRan 50 tests in 1.2s\n\nFAILED (failures=2, errors=1, skipped=3)\n'

test('the studio suite\'s count is read from node\'s summary, in either form', () => {
  assert.deepEqual(studioCount(SPEC), { tests: 721, passed: 720, failed: 0 })
  assert.deepEqual(studioCount(TAP), { tests: 3, passed: 2, failed: 1 })
  assert.equal(studioCount('✖ test/broken.test.mjs\nSyntaxError: Unexpected token'), null)
})

test('the crew suite\'s count is read from unittest\'s summary: what passed, not what ran', () => {
  assert.deepEqual(crewCount(UNIT_OK), { tests: 407, passed: 407, failed: 0 })
  assert.deepEqual(crewCount(`noise\n${UNIT_BAD}`), { tests: 50, passed: 44, failed: 3 })
  assert.deepEqual(crewCount('Ran 7 tests in 0.1s\n\nOK (skipped=2)\n'), { tests: 7, passed: 5, failed: 0 })
  assert.equal(crewCount('Traceback (most recent call last):\nImportError'), null)
})

test('a count under its floor fails and says what to look for; one at or over it holds', () => {
  assert.equal(judge('studio', SPEC, 720).ok, true)
  const under = judge('studio', SPEC, 750)
  assert.equal(under.ok, false)
  assert.match(under.line, /studio: 720 tests passed, under the floor of 750\. Some tests dropped out/)
  const unread = judge('crew', 'it crashed', 1)
  assert.equal(unread.ok, false)
  assert.match(unread.line, /no test count found/)
  const both = checkFloors({ floors: { studio: 700, crew: 400 }, read: (suite) => (suite === 'studio' ? SPEC : UNIT_BAD) })
  assert.equal(both.ok, false)
  assert.deepEqual(both.results.map((r) => r.ok), [true, false])
})

test('the floors file is in the tree, says how to raise it, and sits a little under the real counts', () => {
  const floors = readFloors()
  assert.ok(floors.studio >= 700 && floors.crew >= 380, 'a floor of almost nothing would catch nothing')
  assert.match(JSON.parse(fs.readFileSync(FLOORS_FILE, 'utf8')).how, /raise the number/)
  const bad = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-floor-')), 'floors.json')
  fs.writeFileSync(bad, JSON.stringify({ studio: 'many', crew: 3 }))
  assert.throws(() => readFloors(bad), /needs "studio" as a whole number/)
})

test('from the command line it reads saved output and ends with status 1 under the floor', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-floor-'))
  const write = (name, text) => { fs.writeFileSync(path.join(dir, name), text); return path.join(dir, name) }
  const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' })
  const good = run('--studio', write('studio.txt', SPEC.replace('pass 720', 'pass 5000').replace('tests 721', 'tests 5001')), '--crew', write('crew.txt', UNIT_OK.replace('Ran 407', 'Ran 5000')))
  assert.equal(good.status, 0, good.stderr)
  assert.match(good.stdout, /studio: 5000 tests passed \(floor \d+\)\.\ncrew: 5000 tests passed/)
  const low = run('--only', 'crew', '--crew', write('few.txt', 'Ran 3 tests in 0.1s\n\nOK\n'))
  assert.equal(low.status, 1)
  assert.match(low.stderr, /crew: 3 tests passed, under the floor/)
  assert.match(low.stderr, /change tools\/test-floor\.json/)
  assert.equal(run('--only', 'nothing').status, 2)
})
