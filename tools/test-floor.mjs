#!/usr/bin/env node
/**
 * A floor under the number of tests: a test file that fails to load, or a folder the run no longer
 * finds, can drop its tests out of a run that still looks green. This fails when fewer tests passed
 * than the floor in tools/test-floor.json says.
 *
 *   node tools/test-floor.mjs                           run both suites here and count
 *   node tools/test-floor.mjs --studio FILE --crew FILE read what the suites printed (CI saves it)
 *   node tools/test-floor.mjs --only studio             one suite
 *
 * The studio suite is `npm test` in studio/ (node --test: its summary says `tests`, `pass`, `fail`,
 * as `ℹ pass 720` or, in TAP, `# pass 720`). The crew suite is `python3 -m unittest discover -s tests`
 * in crew/ (`Ran 407 tests`, then `OK` or `FAILED (failures=1, errors=2, skipped=3)`). What counts is
 * the number that passed. Exit status 1 when a count is under its floor or cannot be read.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const FLOORS_FILE = path.join(root, 'tools', 'test-floor.json')
export const SUITES = ['studio', 'crew']

/** The studio suite's summary: what node --test prints at the end, in its spec or TAP form. */
export function studioCount(text) {
  const get = (name) => {
    const all = [...String(text).matchAll(new RegExp(`^(?:ℹ|#) ${name} (\\d+)\\s*$`, 'gm'))]
    return all.length ? Number(all.at(-1)[1]) : null
  }
  const tests = get('tests')
  const pass = get('pass')
  if (tests === null || pass === null) return null
  return { tests, passed: pass, failed: get('fail') ?? 0 }
}

/** The crew suite's summary, as python's unittest prints it. */
export function crewCount(text) {
  const ran = [...String(text).matchAll(/^Ran (\d+) tests? in /gm)].at(-1)
  if (!ran) return null
  const tests = Number(ran[1])
  const end = String(text).slice(ran.index)
  const said = /^(OK|FAILED)(?: \(([^)]*)\))?\s*$/m.exec(end)
  if (!said) return null
  const part = (name) => Number(new RegExp(`\\b${name}=(\\d+)`).exec(said[2] || '')?.[1] || 0)
  const failed = part('failures') + part('errors') + part('unexpected successes')
  return { tests, passed: tests - failed - part('skipped') - part('expected failures'), failed }
}

const COUNT = { studio: studioCount, crew: crewCount }

/** The floors, checked: a whole number for each suite. */
export function readFloors(file = FLOORS_FILE) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  for (const suite of SUITES) if (!Number.isInteger(raw[suite]) || raw[suite] < 0) throw new Error(`${path.basename(file)} needs "${suite}" as a whole number`)
  return Object.fromEntries(SUITES.map((suite) => [suite, raw[suite]]))
}

/** One suite's output against its floor: `{ suite, ok, line }`. */
export function judge(suite, text, floor) {
  const count = COUNT[suite](text)
  if (!count) return { suite, ok: false, line: `${suite}: no test count found in what the run printed. The run did not finish, or its summary changed shape.` }
  if (count.passed < floor) return { suite, ok: false, count, line: `${suite}: ${count.passed} tests passed, under the floor of ${floor}. Some tests dropped out of the run: look for a test file that no longer loads or is no longer found.` }
  return { suite, ok: true, count, line: `${suite}: ${count.passed} tests passed (floor ${floor}).` }
}

/** Run one suite here and give back what it printed. */
function runSuite(suite) {
  const python = process.platform === 'win32' ? 'python' : 'python3'
  const [cwd, command, args] = suite === 'studio'
    ? [path.join(root, 'studio'), process.platform === 'win32' ? 'npm.cmd' : 'npm', ['test']]
    : [path.join(root, 'crew'), python, ['-m', 'unittest', 'discover', '-s', 'tests']]
  const out = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, shell: process.platform === 'win32' })
  return `${out.stdout || ''}\n${out.stderr || ''}`
}

/** Check each suite asked for; `read(suite)` gives its output. Returns the lines and whether all held. */
export function checkFloors({ suites = SUITES, floors = readFloors(), read = runSuite } = {}) {
  const results = suites.map((suite) => judge(suite, read(suite), floors[suite]))
  return { ok: results.every((r) => r.ok), results }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2)
  const value = (flag) => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : '' }
  const files = { studio: value('--studio'), crew: value('--crew') }
  const only = value('--only')
  if (only && !SUITES.includes(only)) { console.error(`--only takes ${SUITES.join(' or ')}`); process.exit(2) }
  const suites = only ? [only] : SUITES
  const { ok, results } = checkFloors({ suites, read: (suite) => (files[suite] ? fs.readFileSync(files[suite], 'utf8') : runSuite(suite)) })
  for (const r of results) (r.ok ? console.log : console.error)(r.line)
  if (!ok) console.error('To raise a floor after adding tests, or to lower one on purpose, change tools/test-floor.json.')
  process.exit(ok ? 0 : 1)
}
