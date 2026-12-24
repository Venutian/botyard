/**
 * Programs a run left running after it ended. A run's tools start servers, headless browsers and workers that often
 * leave their process group (a browser's own helpers, a `serve` started in the background), so the run's end does not
 * stop them, and they can run for days.
 *
 * Every process a run starts carries BOTYARD_RUN_ID. Once a run has been over for GRACE_MS, its processes are told to
 * stop (SIGTERM), and on a later turn killed (SIGKILL) if they are still there. A run the store does not know is left
 * alone, as are the shared servers in SHARED (adb's server serves every run that uses the test phone).
 *
 * A job the run's keeper started to outlive the run (detached.mjs) is never stopped here. It is known by its systemd
 * scope (`botyard-detached-*`), which a process cannot leave or drop, whatever it does to its environment; its scope's
 * running time (detached.mjs detachedSweeper), its hard cap and the unit sweeper (once its job is closed) end it. Where
 * there is no scope (no systemd), DETACHED_VAR in its environment gives it the same running time here, and the same hard
 * cap counted from its run's end. (A sweep that knew detached jobs only by that variable would miss them
 * when the /proc reader drops it, and stop them right after their runs ended.)
 */
import fs from 'node:fs'
import { readAll } from '../lib/heavy.mjs'
import { RUN_VARS } from './names.mjs'
import { DETACHED_HARD_MAX_SEC, DETACHED_MAX_SEC, DETACHED_PREFIX, DETACHED_VAR, clockOf } from './detached.mjs'

// A minute after the run, looked for every minute: a program a run left running holds processors and memory the next
// run needs, and nothing uses it once its run is over (a job meant to outlive its run is a detached job, never stopped
// here). It was ten minutes and a look every five: with the minute before the kill, up to sixteen minutes of a
// headless browser nobody was waiting for.
export const GRACE_MS = 60_000
export const EVERY_MS = 60_000
const SHARED = /(^|\/)adb$/

/** True when the process lives in a detached job's systemd scope (its cgroup path, which only systemd sets). */
export function inDetachedScope(pid, { read = (file) => fs.readFileSync(file, 'utf8') } = {}) {
  try {
    return read(`/proc/${pid}/cgroup`).split('\n').some((line) => line.split('/').some((part) => part.startsWith(DETACHED_PREFIX) && part.endsWith('.scope')))
  } catch {
    return false // gone, or not ours: the env mark alone decides
  }
}

/**
 * One sweep. `processes` is a Map of pid → { pid, cmd, env } (lib/heavy.mjs readAll). Returns what was stopped:
 * [{ pid, runId, what, signal }].
 */
export function stopLeftovers(store, { processes = readAll(), now = Date.now(), kill = process.kill.bind(process), told = new Map(), self = process.pid, detachedScope = inDetachedScope } = {}) {
  const runOf = new Map()
  const ended = (id, grace = GRACE_MS) => {
    if (!runOf.has(id)) {
      const row = store.row('SELECT status, finished_at FROM runs WHERE id = ?', id)
      runOf.set(id, row && !['running', 'queued'].includes(row.status) ? Date.parse(row.finished_at || '') || 0 : null)
    }
    const at = runOf.get(id)
    return at !== null && at !== undefined && (at === 0 || now - at >= grace)
  }
  // A detached job with no scope: stopped once it has run its time, and never later than the hard cap after its run.
  // With nothing to read its time from, it has its time from its run's end.
  const overdue = (runId, env) => {
    if (ended(runId, GRACE_MS + DETACHED_HARD_MAX_SEC * 1000)) return true
    const clock = clockOf(env[RUN_VARS.detachState], { now })
    return clock ? ended(runId) && clock.runningS >= DETACHED_MAX_SEC : ended(runId, GRACE_MS + DETACHED_MAX_SEC * 1000)
  }
  const out = []
  for (const p of processes.values()) {
    const runId = p.env?.[RUN_VARS.runId]
    if (!runId || p.pid === self || SHARED.test(p.cmd[0] || '') || !(p.env[DETACHED_VAR] ? overdue(runId, p.env) : ended(runId))) continue
    if (detachedScope(p.pid)) continue // a detached job: its own scope ends it, never this sweep
    const signal = told.has(p.pid) && now - told.get(p.pid) >= 60_000 ? 'SIGKILL' : 'SIGTERM'
    if (signal === 'SIGTERM' && told.has(p.pid)) continue // told already; waits a minute before the kill
    try { kill(p.pid, signal) } catch { continue } // gone already, or not ours
    told.set(p.pid, now)
    out.push({ pid: p.pid, runId, what: (p.cmd[0] || '').split('/').pop(), signal })
  }
  for (const pid of told.keys()) if (!processes.has(pid)) told.delete(pid)
  return out
}

/** The engine's turn calls this; it sweeps at most every EVERY_MS. Linux only (it reads /proc). */
export function leftoverSweeper({ every = EVERY_MS, platform = process.platform } = {}) {
  let last = 0
  const told = new Map()
  return (store, { now = Date.now(), ...rest } = {}) => {
    if (platform !== 'linux' || now - last < every) return []
    last = now
    return stopLeftovers(store, { now, told, ...rest })
  }
}
