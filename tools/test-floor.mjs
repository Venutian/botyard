#!/usr/bin/env node
/**
 * A floor under the number of tests: a test file that fails to load, or a folder the run no longer
 * finds, can drop its tests out of a run that still looks green. This fails when fewer tests passed
 * than the floor in tools/test-floor.json says, and when any test failed, so a landing that runs it
 * (studio/server/engine/track-tools/land.mjs) runs every suite and needs all of it green. In a fresh
 * checkout with no studio/node_modules it installs the studio's packages first (npm ci, offline when
 * the cache has them).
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

/** The failing tests a suite's output names, each once: node's `✖ name (12ms)` lines, unittest's `FAIL: name` and `ERROR: name`. */
export function failingNames(suite, text) {
  const names = new Set()
  for (const row of String(text || '').split('\n')) {
    const found = suite === 'studio' ? /^\s*✖\s+(.+?)(?:\s+\([\d.]+m?s\))?\s*$/.exec(row) : /^(?:FAIL|ERROR): (.+?)\s*$/.exec(row)
    if (found && !/^failing tests:?$/.test(found[1])) names.add(found[1].slice(0, 200))
  }
  return [...names].slice(0, 40)
}

/** The floors, checked: a whole number for each suite. */
export function readFloors(file = FLOORS_FILE) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  for (const suite of SUITES) if (!Number.isInteger(raw[suite]) || raw[suite] < 0) throw new Error(`${path.basename(file)} needs "${suite}" as a whole number`)
  return Object.fromEntries(SUITES.map((suite) => [suite, raw[suite]]))
}

/** One suite's output against its floor: `{ suite, ok, line }`. */
export function judge(suite, text, floor) {
  const count = COUNT[suite](text)
  if (!count) {
    // What the run printed last says why it gave no count (a package missing, a crash before the first test).
    const tail = String(text || '').trim().split('\n').slice(-25).join('\n')
    return { suite, ok: false, line: `${suite}: no test count found in what the run printed. The run did not finish, or its summary changed shape.${tail ? `\nIts last lines:\n${tail}` : ' It printed nothing.'}` }
  }
  if (count.failed > 0) {
    // Each failing test by name, one `✖` line each: a landing tells main's own failures from the work's by these names.
    const names = failingNames(suite, text)
    return { suite, ok: false, count, line: `${suite}: ${count.failed} test${count.failed === 1 ? '' : 's'} failed (${count.passed} passed). Every test must pass.${names.map((n) => `\n✖ ${n}`).join('')}` }
  }
  if (count.passed < floor) return { suite, ok: false, count, line: `${suite}: ${count.passed} tests passed, under the floor of ${floor}. Some tests dropped out of the run: look for a test file that no longer loads or is no longer found.` }
  return { suite, ok: true, count, line: `${suite}: ${count.passed} tests passed (floor ${floor}).` }
}

/** Run one suite here and give back what it printed. */
function runSuite(suite) {
  const python = process.platform === 'win32' ? 'python' : 'python3'
  const [cwd, command, args] = suite === 'studio'
    ? [path.join(root, 'studio'), process.platform === 'win32' ? 'npm.cmd' : 'npm', ['test']]
    : [path.join(root, 'crew'), python, ['-m', 'unittest', 'discover', '-s', 'tests']]
  if (suite === 'studio' && !fs.existsSync(path.join(cwd, 'node_modules')) && fs.existsSync(path.join(cwd, 'package-lock.json'))) {
    // A fresh checkout (a landing's trial tree): the suite cannot load without the studio's packages.
    spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--no-audit', '--no-fund', '--ignore-scripts', '--prefer-offline'], { cwd, stdio: 'ignore', timeout: 15 * 60_000, shell: process.platform === 'win32' })
  }
  const out = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, shell: process.platform === 'win32' })
  const text = `${out.stdout || ''}\n${out.stderr || ''}`
  return suite === 'studio' ? aloneAgain(text, (files) => {
    const again = spawnSync(process.execPath, ['--import', './tools/test-home.mjs', '--import', './tools/test-watchdog.mjs', '--test-concurrency=1', '--test', ...files], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    return `${again.stdout || ''}\n${again.stderr || ''}`
  }) : text
}

/**
 * The studio suite's output, with failures that were only the machine's load taken out. On a loaded computer a few
 * tests that wait on a timer or a socket fail inside the full run and pass alone (one yard, 15 Dec 2026, load 30: two
 * such tests, every time, in a suite that is green on CI); a landing that ran this would send good work back. So the
 * files that failed run once more, alone and one after another. When every test passes then, the count says so and a line names each test as
 * failing under load only, so it stays seen; when any fails again, the first run stands. `rerun(files)` gives that
 * run's output. Not run on saved output (--studio FILE): CI's runners are not loaded so.
 */
export function aloneAgain(text, rerun) {
  const count = studioCount(text)
  if (!count || !count.failed) return text
  const files = [...new Set([...String(text).matchAll(/^\s*test at (\S+?\.test\.mjs):\d+:\d+\s*$/gm)].map((m) => m[1].replace(/\\/g, '/')))]
  if (!files.length) return text
  const again = studioCount(rerun(files))
  if (!again || again.failed) return text
  const names = failingNames('studio', text)
  return `${text}\n${names.map((n) => `failed under load only (passed when its file ran alone): ${n}`).join('\n')}\nℹ tests ${count.tests}\nℹ pass ${count.passed + count.failed}\nℹ fail 0\n`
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
