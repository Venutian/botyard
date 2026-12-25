/**
 * A job a run starts so that it outlives the run: a long test suite, a build, a simulation. The run registers its done
 * file with botyard-wait and ends, and Botyard wakes the same session when the file appears.
 *
 * Why the engine starts it: a run is held in a sandbox with a process namespace of its own (sandbox.mjs), inside a
 * scope that is stopped when the run ends (boundary.mjs). Whatever the run starts, however it detaches (setsid, nohup,
 * &), lives in that namespace and that scope, and dies when the run ends; and the run cannot reach systemd to leave
 * them, because the sandbox shuts the desktop session's bus. Without that, a wait a builder registered can be for a job that
 * died with its run, and the job then sits until a later scan finds the wait dead.
 *
 * So the run asks its keeper (run-one.mjs), which is outside the sandbox: `botyard-detach CMD` (crew/detach.py) writes
 * a request into the run's detach folder (DETACH_FOLDER in its temp folder, which only it and the keeper can write).
 * The keeper starts CMD in a sandbox built exactly like the run's own, with the run's environment, in a scope of its
 * own with the run's limits and a time cap, and answers with a `.started` or a `.refused` file beside the request.
 * The job is held as tightly as the run was; it only outlives it. Its output goes where the caller's own output went,
 * by a redirection made inside the sandbox, so the job can only write what the run could.
 *
 * A request is `<name>.json`: { argv: [program, ...args], cwd, out } (`out` '' when the caller's output went nowhere).
 * Time limit: a job is stopped after DETACHED_MAX_SEC of running, and waiting in a queue does not count. The keeper ends
 * with the run, so the engine's turn keeps that time (detachedSweeper). The job says which it is doing in
 * `<name>.state` (its path is in BOTYARD_DETACH_STATE): one line `queued <epoch seconds>` when it starts to wait, one
 * `running <epoch seconds>` when its command starts, as often as it queues. No file, or no line, means running since it
 * started. The job writes that file, so systemd's own cap on the scope (DETACHED_HARD_MAX_SEC) holds whatever it says.
 *
 * A job that ends by itself leaves its exit code in `<name>.exit` beside it, written by a shell inside the sandbox: a wait
 * whose job has gone without its done file (crew/botyard-wait.py) then says how it ended; no exit file means it was stopped.
 */
import { spawn as realSpawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { bounded, endUnit } from './boundary.mjs'
import { DETACHED_VAR, DETACH_FOLDER, RUN_VARS } from './names.mjs'
import { scratchOfRun } from './scratch.mjs'

export { DETACHED_VAR, DETACH_FOLDER }
/** At most this many detached jobs per run: a suite, a build, a few sim arms. More is a mistake, not a plan. */
export const MOST_PER_RUN = 6
/** A detached job is stopped after this long of running; time it waits in a queue does not count. */
export const DETACHED_MAX_SEC = 6 * 3600
/** And after this long whatever it is doing or says (systemd's RuntimeMaxSec on its scope). */
export const DETACHED_HARD_MAX_SEC = 24 * 3600
export const SWEEP_EVERY_MS = 60_000
/** A state or answer file larger than this is not read. */
const MOST_FILE_BYTES = 1024 * 1024
export const DETACHED_PREFIX = 'botyard-detached-'

const safe = (text) => String(text).replace(/[^A-Za-z0-9_.-]/g, '')
export const detachedUnit = (runId, n) => `${DETACHED_PREFIX}${safe(runId)}-${Number(n) || 0}.scope`
/** The run a detached job's scope belongs to, or '' (also '' for the older `botyard-detached-<pid>.scope` of detach.py). */
export function runOfDetached(unit) {
  const m = /^botyard-detached-(.+)-(\d+)\.scope$/.exec(String(unit || ''))
  return m ? m[1] : ''
}

/**
 * The seconds a job has been running: from `startS` to `nowS` (epoch seconds), less the time the state file's lines say
 * it was queued. Lines that cannot be read are skipped. A time before the one above it counts as that one, and a time
 * in the future as now, so no line can add running time or make it negative.
 */
export function runningSeconds(startS, text, nowS) {
  let at = Math.min(startS, nowS)
  let queued = false
  let ran = 0
  for (const [word, time] of stateLines(text)) {
    const t = Math.min(Math.max(time, at), nowS)
    if (!queued) ran += t - at
    at = t
    queued = word === 'queued'
  }
  return queued ? ran : ran + (nowS - at)
}

const stateLines = (text) => [...String(text || '').matchAll(/^(queued|running) +(\d+(?:\.\d+)?)[ \t\r]*$/gm)].map((m) => [m[1], Number(m[2])])

/**
 * A small plain file's text, or null. The job can write these, so a link, a pipe (which would hold the engine up for
 * ever) or a huge file is not read.
 */
function readPlain(file) {
  let fd = null
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) | (fs.constants.O_NOFOLLOW || 0))
    const stat = fs.fstatSync(fd)
    return stat.isFile() && stat.size <= MOST_FILE_BYTES ? fs.readFileSync(fd, 'utf8') : null
  } catch {
    return null
  } finally {
    if (fd !== null) fs.closeSync(fd)
  }
}

const startedOf = (file) => {
  try { return JSON.parse(readPlain(file)) } catch { return null }
}

/**
 * The clock of the job whose state file this is: { startS, runningS, queued } by its `.started` answer and its state
 * file, or null when there is no answer to count from. `queued` is null when the job has said nothing. `startS` given:
 * counted from there instead of the answer's time.
 */
export function clockOf(stateFile, { now = Date.now(), startS = 0 } = {}) {
  if (!stateFile || !String(stateFile).endsWith('.state')) return null
  const from = startS || Date.parse(startedOf(`${stateFile.slice(0, -'.state'.length)}.started`)?.at) / 1000
  if (!(from > 0)) return null
  const text = readPlain(stateFile)
  const last = stateLines(text).at(-1)
  return { startS: from, runningS: runningSeconds(from, text, now / 1000), queued: last ? last[0] === 'queued' : null }
}

/** The state file of the job in this scope, found by the keeper's `.started` answers in the run's folder, or ''. */
function stateFileOf(folder, unit) {
  let names = []
  try { names = fs.readdirSync(folder) } catch { return '' }
  const name = names.find((f) => f.endsWith('.started') && startedOf(path.join(folder, f))?.unit === unit)
  return name ? path.join(folder, `${name.slice(0, -'.started'.length)}.state`) : ''
}

/** A request as the run wrote it, checked: { argv, cwd, out } or { why }. Nothing in it is trusted beyond its shape. */
export function readRequest(text) {
  let req
  try { req = JSON.parse(text) } catch { return { why: 'the request is not JSON' } }
  if (!req || typeof req !== 'object') return { why: 'the request is not an object' }
  const { argv, cwd = '', out = '' } = req
  if (!Array.isArray(argv) || !argv.length || argv.length > 500 || argv.some((a) => typeof a !== 'string')) return { why: 'argv must be a list of words, the program first' }
  if (!argv[0] || argv.join(' ').length > 200_000 || argv.some((a) => a.includes('\0'))) return { why: 'the command is empty or too long' }
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return { why: 'cwd must be a full path' }
  if (typeof out !== 'string' || (out && !path.isAbsolute(out)) || out.includes('\0')) return { why: 'out must be a full path or empty' }
  return { argv, cwd: path.resolve(cwd), out: out ? path.resolve(out) : '' }
}

/** The run's bubblewrap words, starting the job in another folder. */
export function wordsIn(words, cwd) {
  const out = [...words]
  const at = out.lastIndexOf('--chdir')
  if (at >= 0 && at + 1 < out.length) out[at + 1] = cwd
  else out.push('--chdir', cwd)
  return out
}

/**
 * How one detached job is started: the run's sandbox (or its hiding, where there is no sandbox) in a scope of its own
 * with the run's limits and the time cap. `out` is opened by a shell inside the sandbox, never by the keeper.
 */
const WITH_EXIT = 'x=$0; o=$1; shift; if [ -n "$o" ]; then "$@" >>"$o" 2>&1; else "$@"; fi; c=$?; echo "$c" >"$x.tmp" && mv -f "$x.tmp" "$x"; exit "$c"'
export function detachedStart(req, { runId, n, plan = null, limits = {}, can = { ok: false }, bwrap = '', runsc = '', hide = [] }) {
  const argv = req.exitFile ? ['/bin/sh', '-c', WITH_EXIT, req.exitFile, req.out || '', ...req.argv]
    : req.out ? ['/bin/sh', '-c', 'exec "$@" >>"$0" 2>&1', req.out, ...req.argv] : req.argv
  const sandbox = plan ? { ...plan, words: wordsIn(plan.words, req.cwd) } : null
  return bounded(argv[0], argv.slice(1), { runId, unit: detachedUnit(runId, n), limits: { ...limits, runtimeMaxSec: DETACHED_HARD_MAX_SEC }, can, bwrap, sandbox, runsc, hide })
}

/** The requests in the folder not yet answered, oldest name first. */
export function unanswered(dir, { list = (d) => fs.readdirSync(d) } = {}) {
  let names = []
  try { names = list(dir) } catch { return [] }
  const have = new Set(names)
  return names.filter((f) => f.endsWith('.json') && !f.endsWith('.tmp'))
    .map((f) => f.slice(0, -'.json'.length))
    .filter((base) => !have.has(`${base}.started`) && !have.has(`${base}.refused`))
    .sort()
}

const answer = (dir, base, kind, body) => {
  const file = path.join(dir, `${base}.${kind}`)
  // The run can write this folder: a link it left under this name is taken away, never written through.
  fs.rmSync(`${file}.tmp`, { recursive: true, force: true })
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(body), { flag: 'wx' })
  fs.renameSync(`${file}.tmp`, file)
}

/**
 * The keeper's side: one call answers every request waiting in the folder. Returns what it did, for the run's log.
 * @param ctx { dir, runId, env (the run's own, as the tool got it), logDir (the keeper's folder for each job's own errors),
 *   start (req, n) → the bounded() start, spawn, exists, now }
 */
export function makeDetacher(ctx) {
  const { dir, runId, env, logDir, start, spawn = realSpawn, exists = fs.existsSync, isDir = (p) => { try { return fs.statSync(p).isDirectory() } catch { return false } } } = ctx
  let count = 0
  const units = []
  const jobEnv = { ...env, [DETACHED_VAR]: '1' }
  delete jobEnv[RUN_VARS.detachDir]
  delete jobEnv[RUN_VARS.detachState]
  delete jobEnv[RUN_VARS.worktreeDir]
  const poll = () => {
    const did = []
    for (const base of unanswered(dir)) {
      // Not a pipe either: reading one would hold the keeper up for ever.
      const req = readRequest(readPlain(path.join(dir, `${base}.json`)))
      const refuse = (why) => { try { answer(dir, base, 'refused', { why, at: new Date().toISOString() }) } catch { /* the folder went away */ } did.push({ base, refused: why }) }
      if (req.why) { refuse(req.why); continue }
      if (!isDir(req.cwd)) { refuse(`the folder ${req.cwd} is not there`); continue }
      if (count >= MOST_PER_RUN) { refuse(`this run has already started ${MOST_PER_RUN} detached jobs`); continue }
      count += 1
      const n = count
      try {
        const exitFile = path.join(dir, `${base}.exit`)
        const how = start({ ...req, exitFile }, n)
        const log = path.join(logDir, `detached-${n}.log`)
        const fd = fs.openSync(log, 'a')
        const child = spawn(how.command, how.args, { cwd: exists(req.cwd) ? req.cwd : '/', env: { ...jobEnv, [RUN_VARS.detachState]: path.join(dir, `${base}.state`) }, stdio: ['ignore', fd, fd], detached: true })
        fs.closeSync(fd)
        child.on('error', () => { /* said in its log by the spawn; the waiting scan finds the wait dead */ })
        child.unref()
        if (how.unit) units.push(how.unit)
        answer(dir, base, 'started', { unit: how.unit, pid: child.pid, argv: req.argv, cwd: req.cwd, out: req.out, log, exitFile, at: new Date().toISOString(), maxSec: DETACHED_MAX_SEC })
        did.push({ base, unit: how.unit, pid: child.pid })
      } catch (err) {
        refuse(`it could not be started: ${err.message}`)
      }
    }
    return did
  }
  return { poll, units, count: () => count }
}

/** A systemctl question: { ok, out }. */
async function ask(cmd, words) {
  const { spawn: sp } = await import('node:child_process')
  return new Promise((resolve) => {
    let out = ''
    try {
      const child = sp(cmd, words, { stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 })
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (c) => { out += c })
      child.on('error', () => resolve({ ok: false, out }))
      child.on('close', (code) => resolve({ ok: code === 0, out }))
    } catch { resolve({ ok: false, out }) }
  })
}

/** The detached jobs' scopes on this computer: [{ unit, runId }]. */
export async function listDetachedUnits({ run = ask } = {}) {
  const got = await run('systemctl', ['--user', 'list-units', '--type=scope', '--all', '--plain', '--no-legend', `${DETACHED_PREFIX}*`])
  if (!got.ok) return []
  return got.out.split('\n').map((line) => line.trim().split(/\s+/)[0]).filter((unit) => runOfDetached(unit)).map((unit) => ({ unit, runId: runOfDetached(unit) }))
}

/**
 * The engine's turn calls this (at most once a minute): a detached job that has been running for DETACHED_MAX_SEC is
 * ended, by its unit's name, once. Everything is read from systemd and the run's files, so a restarted engine reaches
 * the same answer. When it started is what systemd says, which the job cannot change; the keeper's answer where
 * systemd does not say. A unit that is not running, or whose run the store does not know, is left alone.
 * @returns {{ ended: string[] }}
 */
export function detachedSweeper({ every = SWEEP_EVERY_MS, platform = process.platform } = {}) {
  let last = 0
  const told = new Set()
  return async (store, { dataDir, now = Date.now(), tmp = os.tmpdir(), run = ask, end = endUnit } = {}) => {
    const report = { ended: [] }
    if (platform !== 'linux' || now - last < every) return report
    last = now
    const units = await listDetachedUnits({ run })
    for (const unit of told) if (!units.some((u) => u.unit === unit)) told.delete(unit)
    for (const { unit, runId } of units) {
      if (told.has(unit) || !store.row('SELECT id FROM runs WHERE id = ?', runId)) continue
      const got = await run('systemctl', ['--user', 'show', '--timestamp=unix', '-p', 'ActiveState', '-p', 'ActiveEnterTimestamp', unit])
      if (got.ok && !/^ActiveState=active$/m.test(got.out)) continue
      const since = got.ok ? Number(/^ActiveEnterTimestamp=@(\d+)$/m.exec(got.out)?.[1] || 0) : 0
      const scratch = scratchOfRun(dataDir, runId, tmp)
      const stateFile = scratch ? stateFileOf(path.join(scratch, DETACH_FOLDER), unit) : ''
      const clock = clockOf(stateFile, { now, startS: since })
      // No file to read at all: running since the start.
      const ran = clock ? clock.runningS : since ? now / 1000 - since : 0
      if (ran < DETACHED_MAX_SEC) continue
      told.add(unit)
      report.ended.push(unit)
    }
    await Promise.all(report.ended.map((unit) => end(unit).catch(() => 0)))
    return report
  }
}
