/**
 * Whose failure a failed landing is: the work's, or main's own.
 *
 * The landing step runs the project's checks on the merged tree. When they fail there, the same check is run on main
 * as it stands. Main passes: the work broke it, and the failure goes back to its builder. Main fails the same tests:
 * the work adds nothing, and sending it back would ask a builder to mend what is not in the work. Main fails and the
 * merged tree fails more: only what the work added goes back. When the two cannot be compared (one run names its
 * failing tests and the other does not), the failure stays the work's, as before.
 *
 * (30 days to 11 Dec 2026, one yard: 93 of 231 landings failed, 51 of them on tests that failed the same way for
 * other work too; 30 requests were refused for a reason not in the work, and 10 of them landed on that trip.)
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gitSpawnSync } from '../../lib/safe-git.mjs'

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g
/** A line that names a failing test, by runner: TAP, node:test / jest / vitest / mocha, pytest, go, cargo, unittest. */
const NAMED = [
  /^\s*not ok \d+\s*(?:-\s*)?(.+)$/,
  /^\s*[✖✗✕×]\s+(.+)$/,
  /^\s*(?:FAIL|FAILED|ERROR)\s+(\S.*?)(?:\s+-\s.*)?$/,
  /^\s*--- FAIL: (\S+)/,
  /^test (\S+) \.\.\. FAILED\s*$/,
  /^(?:FAIL|ERROR): (\S+(?: \(\S+\))?)/,
]
const NOT_A_TEST = /^(failing tests:?|\d+ (?:tests?|suites?|files?)\b.*)$/i

const plain = (output, strip = []) => {
  let text = String(output || '').replace(ANSI, '')
  for (const dir of strip) if (dir) text = text.split(dir).join('')
  return text
}

/** The tests a run's output says failed, each once; [] when it names none. `strip` holds folders to take out of names. */
export function failingTests(output, { strip = [] } = {}) {
  const names = new Set()
  for (const line of plain(output, strip).split('\n')) {
    if (/#\s*(?:TODO|SKIP)\b/i.test(line)) continue
    for (const shape of NAMED) {
      const found = shape.exec(line)
      if (!found) continue
      const name = found[1].replace(/\s*[([]\s*[\d.]+\s*m?s\s*[)\]]\s*$/, '').replace(/\s+[\d.]+\s*m?s$/, '').trim().slice(0, 200)
      if (name && !NOT_A_TEST.test(name)) names.add(name)
      break
    }
  }
  return [...names]
}

/** A failed run's last words with what changes from run to run taken out: folders, numbers, ids. */
function shapeOf(output, strip) {
  // node wraps an object over lines by how long its line would be, and a trial tree's folder name is part of that length: the same error reads as one line in one tree and three in another. Space inside brackets is not part of the shape.
  const flat = plain(output, strip).replace(/([[{(])\s+/g, '$1').replace(/\s+([\]})])/g, '$1')
  return flat.split('\n').map((l) => l.trim().replace(/\b[0-9a-f]{7,40}\b/g, 'H').replace(/\d+(?:\.\d+)?/g, 'N')).filter(Boolean).slice(-80).join('\n')
}

/**
 * Two failed runs' last words, compared with their layout taken out: an error printer wraps a line by its length, so
 * the same failure from a folder with a longer name breaks onto more lines (Node prints `requireStack: [ '...' ]` on
 * one line or on three). Only the last 6000 characters that are not spaces count.
 */
const sameShape = (a, b, strip) => {
  const flat = (output) => shapeOf(output, strip).replace(/\s+/g, '')
  return flat(a).slice(-6000) === flat(b).slice(-6000)
}

/** One word for how a run failed, the same for two runs that failed alike: its failing tests, else its first line that says "error". */
export function failureKey(output, { strip = [] } = {}) {
  const names = failingTests(output, { strip })
  if (names.length) return names.sort().join('\n')
  return shapeOf(output, strip).split('\n').find((l) => /\berr(?:or)?\b|ERR_|not found|cannot find/i.test(l)) || ''
}

/**
 * Whose failure it is. `main` is the same check run on main as it stands (`{ failed, output }`, or null when it was
 * not run); `merged` is the failed run on the merged tree (`{ output }`). Returns `whose` ('work' or 'main'),
 * `added` (failing tests the work adds), `already` (failing on main too) and `known` (false when the runs could not
 * be compared, and the failure stays the work's).
 */
export function whoseFailure(main, merged, { strip = [] } = {}) {
  const theirs = failingTests(merged?.output, { strip })
  if (!main) return { whose: 'work', added: theirs, already: [], known: false, mainFailed: false }
  if (!main.failed) return { whose: 'work', added: theirs, already: [], known: true, mainFailed: false }
  const mains = failingTests(main.output, { strip })
  if (mains.length && theirs.length) {
    const added = theirs.filter((name) => !mains.includes(name))
    return { whose: added.length ? 'work' : 'main', added, already: mains, known: true, mainFailed: true }
  }
  // Neither run names a test (it broke before any ran, or the runner is not one read here): the same last words are the same failure.
  if (!mains.length && !theirs.length && sameShape(main.output, merged?.output, strip)) return { whose: 'main', added: [], already: [], known: true, mainFailed: true }
  return { whose: 'work', added: theirs, already: mains, known: false, mainFailed: true }
}

/**
 * A trial tree is a bare checkout, and a builder's folder often is too: its dependencies come from its own lockfile
 * (npm ci, scripts off), never from a main checkout. A repo with no lockfile, or a tree that has them, is left as it is;
 * a failed install shows in the tests.
 * (Without them, landings are refused because the merged tree's tests cannot find the repo's own packages.)
 * BOTYARD_LAND_INSTALL=0 turns it off.
 */
export function installDependencies(dir, env = process.env) {
  if (env.BOTYARD_LAND_INSTALL === '0' || !fs.existsSync(path.join(dir, 'package-lock.json')) || fs.existsSync(path.join(dir, 'node_modules'))) return
  spawnSync('npm', ['ci', '--no-audit', '--no-fund', '--ignore-scripts', '--prefer-offline'], { cwd: dir, encoding: 'utf8', timeout: 15 * 60_000, stdio: 'ignore' })
}

/** Where main's own results are kept: in the repository's git folder, so nothing shows in the project. */
function keepDir(repo) {
  const r = gitSpawnSync(['-C', repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' })
  return r.status === 0 && r.stdout.trim() ? path.join(r.stdout.trim(), 'botyard-land') : ''
}

/**
 * The same check on main as it stands: `{ failed, output, kept }`, or null when it could not be run. Run once per
 * commit of main and command, then kept: ten landings against the same main ask once. A failing result is kept for
 * `failKeepMs` only, so a test that fails now and then is asked again.
 */
export function checkOnMain({ repo, main = 'main', what, run, prepare = () => {}, failKeepMs = 30 * 60_000, now = Date.now() }) {
  const sha = gitSpawnSync(['-C', repo, 'rev-parse', '--verify', '-q', `${main}^{commit}`], { encoding: 'utf8' }).stdout?.trim()
  if (!sha) return null
  const dir = keepDir(repo)
  const file = dir ? path.join(dir, `${createHash('sha256').update(`${sha}\n${what}`).digest('hex').slice(0, 24)}.json`) : ''
  try {
    const kept = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
    if (kept && kept.sha === sha && (!kept.failed || now - kept.at < failKeepMs)) return { failed: kept.failed, output: kept.output, kept: true }
  } catch { /* nothing kept, or unreadable: run it */ }
  const place = fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-land-main-'))
  let result = null
  const began = Date.now()
  try {
    if (gitSpawnSync(['-C', repo, 'worktree', 'add', '--detach', place, sha], { stdio: 'ignore' }).status !== 0) return null
    prepare(place)
    const r = run(place)
    // Stopped at the time limit: nothing is known about main, and nothing is kept.
    if (r.error?.code === 'ETIMEDOUT') return null
    result = { failed: r.status !== 0, output: plain(`${r.stdout || ''}\n${r.stderr || ''}`, [place]).trim().slice(-20_000) }
  } finally {
    gitSpawnSync(['-C', repo, 'worktree', 'remove', '--force', place], { stdio: 'ignore' })
    fs.rmSync(place, { recursive: true, force: true })
  }
  if (file && result) {
    try {
      fs.mkdirSync(dir, { recursive: true })
      // What was kept for commits main has left behind is of no use: a week is plenty.
      for (const old of fs.readdirSync(dir)) { const f = path.join(dir, old); if (now - fs.statSync(f).mtimeMs > 7 * 86_400_000) fs.rmSync(f, { force: true }) }
      fs.writeFileSync(file, JSON.stringify({ sha, what, at: now + (Date.now() - began), ...result }))
    } catch { /* a result that cannot be kept is asked again next time */ }
  }
  return result
}

/** The words a refusal carries when main fails the check too: what the work added, and what was failing already. */
export function causeWords(cause, what, main, where = 'on the merged tree') {
  const list = (names) => names.slice(0, 20).map((n) => `- ${n}`).join('\n')
  if (cause.whose === 'main') return `${what} failed ${where} exactly as on ${main} without this work${cause.already.length ? `:\n${list(cause.already)}` : '.'}`
  if (cause.known && cause.already.length) return `The work adds ${cause.added.length} failing test${cause.added.length === 1 ? '' : 's'}:\n${list(cause.added)}\n${main} fails these by itself, they are not yours to fix:\n${list(cause.already)}`
  if (!cause.known && cause.mainFailed) return `${main} fails this check by itself too, in another way: what is the work's and what is ${main}'s could not be told apart.`
  return ''
}
