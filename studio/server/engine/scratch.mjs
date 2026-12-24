/**
 * A run's own temp folder (`<tmp>/botyard-run-<job>-<random>`, made by startRun in runner.mjs): the run's TMPDIR,
 * where its tool, its builds and its tests put whatever they make. It is removed when the run is over:
 *
 * - at once, on the turn the run is booked (succeeded, failed, timed out, cancelled, or lost with its keeper);
 * - unless a job the run started to outlive it (detached.mjs) still runs: it has the run's TMPDIR too, so the folder
 *   waits for that job's scope to end;
 * - and a sweep every ten minutes removes any such folder whose run is no longer going (an engine that was down when
 *   the run ended, a crash), and any past MOST_AGE_MS whatever it is, so nothing can pile up again.
 *
 * Why: /tmp is on disk on many computers and is only cleared at a restart. Before this, every run left its folder, some
 * of them gigabytes, and a month of runs filled a 2 TB disk.
 *
 * The sweep only removes folders made after it first ran on this yard (its mark in state/scratch-sweep.json): the
 * folders left before are the owner's to clear, with `node tools/run-folders.mjs --clear-old`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runsDir } from './names.mjs'

export const SCRATCH_PREFIX = 'botyard-run-'
/** How often the whole temp folder is looked through. */
export const SCAN_EVERY_MS = 10 * 60_000
/** A folder no run claims is left this long first: whatever made it may still be setting up. */
export const LEFT_FOR_MS = 10 * 60_000
/** Past this a run's folder goes even if its run still looks live: no run (1 h) or detached job (24 h at most) lasts this long. */
export const MOST_AGE_MS = 2 * 24 * 3600_000

/** True for a folder this module may remove: directly in the temp folder, named like a run's. */
export function isRunFolder(dir, tmp = os.tmpdir()) {
  if (!dir || !path.isAbsolute(dir)) return false
  const full = path.resolve(dir)
  return path.dirname(full) === path.resolve(tmp) && path.basename(full).startsWith(SCRATCH_PREFIX) && path.basename(full).length > SCRATCH_PREFIX.length
}

/** The temp folder a run was given (its TMPDIR, in its spec), or '' when it is not one of ours. */
export function scratchOfRun(dataDir, runId, tmp = os.tmpdir()) {
  if (!dataDir || !runId) return ''
  let dir = ''
  try { dir = JSON.parse(fs.readFileSync(path.join(runsDir(dataDir), String(runId), 'spec.json'), 'utf8')).env?.TMPDIR || '' } catch { return '' }
  return isRunFolder(dir, tmp) ? path.resolve(dir) : ''
}

/** When the folder was made (its birth time where the file system keeps one, else its last change). */
function bornAt(stat) {
  return stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs
}

/** Every folder under `dir` made writable by its owner, so that what was made read-only (Go's module cache) can go. */
function letWrite(dir) {
  let entries = []
  try { fs.chmodSync(dir, 0o700); entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
  for (const e of entries) if (e.isDirectory()) letWrite(path.join(dir, e.name))
}

/** Remove one run folder; true when it is gone. Never anything that is not a run folder in `tmp`. */
export async function removeRunFolder(dir, { tmp = os.tmpdir(), rm = fs.promises.rm } = {}) {
  if (!isRunFolder(dir, tmp)) return false
  try {
    await rm(dir, { recursive: true, force: true, maxRetries: 2 })
  } catch {
    letWrite(dir)
    try { await rm(dir, { recursive: true, force: true, maxRetries: 2 }) } catch { /* the sweep tries again */ }
  }
  return !fs.existsSync(dir)
}

/** The sweep's mark: folders made before it are not its to remove. Written the first time it is read. */
export function sweepMark(dataDir, now = Date.now()) {
  if (!dataDir) return now
  const file = path.join(dataDir, 'state', 'scratch-sweep.json')
  try {
    const since = Number(JSON.parse(fs.readFileSync(file, 'utf8')).since)
    if (since > 0) return since
  } catch { /* first time */ }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify({ since: now, why: 'Run folders made before this were left by older engines: the owner clears them with tools/run-folders.mjs --clear-old.' })}\n`)
  } catch { /* read-only: the mark is now, every time */ }
  return now
}

/** The run folders in the temp folder: [{ dir, born }]. */
export function runFolders(tmp = os.tmpdir()) {
  let names = []
  try { names = fs.readdirSync(tmp) } catch { return [] }
  const out = []
  for (const name of names) {
    if (!name.startsWith(SCRATCH_PREFIX)) continue
    const dir = path.join(tmp, name)
    let stat
    try { stat = fs.lstatSync(dir) } catch { continue }
    if (!stat.isDirectory()) continue
    out.push({ dir, born: bornAt(stat) })
  }
  return out
}

/**
 * Which run folders are over. `live`: the folders still in use (runs going, detached jobs running); `ours`: folders of
 * this yard's own recent runs; `ended`: folders of runs booked just now; `since`: folders made before it are left
 * alone (0 for all). A folder of another engine's (a test's, a second yard's) is only taken past MOST_AGE_MS.
 * @returns string[]
 */
export function foldersOver({ folders, live, ours = new Set(), ended = [], now = Date.now(), since = 0, tmp = os.tmpdir() }) {
  const over = new Set(ended.filter((dir) => dir && !live.has(dir) && isRunFolder(dir, tmp)))
  for (const { dir, born } of folders || []) {
    if (over.has(dir) || born < since) continue
    const age = now - born
    if (age >= MOST_AGE_MS || (ours.has(dir) && !live.has(dir) && age >= LEFT_FOR_MS)) over.add(dir)
  }
  return [...over]
}

/**
 * The engine's sweeper: call it every turn with the runs just booked. It removes their folders at once, and looks
 * through the whole temp folder every SCAN_EVERY_MS. @returns {{ removed: string[], failed: string[] }}
 */
export function scratchSweeper({ every = SCAN_EVERY_MS } = {}) {
  let last = 0
  const busy = new Set()
  return async (store, { dataDir, now = Date.now(), ended = [], detached = async () => [], tmp = os.tmpdir(), since, rm } = {}) => {
    const report = { removed: [], failed: [] }
    const scan = now - last >= every
    if (!ended.length && !scan) return report
    const live = new Set()
    for (const { id } of store.rows("SELECT id FROM runs WHERE status IN ('running', 'queued')")) live.add(scratchOfRun(dataDir, id, tmp))
    let jobs = []
    try { jobs = await detached() } catch { /* none known */ }
    for (const { runId } of jobs) live.add(scratchOfRun(dataDir, runId, tmp))
    live.delete('')
    let folders = []
    const ours = new Set()
    if (scan) {
      last = now
      folders = runFolders(tmp)
      for (const { id } of store.rows('SELECT id FROM runs WHERE created_at >= ?', new Date(now - MOST_AGE_MS).toISOString())) ours.add(scratchOfRun(dataDir, id, tmp))
    }
    const over = foldersOver({ folders, live, ours, ended: ended.map((id) => scratchOfRun(dataDir, id, tmp)), now, since: scan ? (since ?? sweepMark(dataDir, now)) : Infinity, tmp })
    for (const dir of over) {
      if (busy.has(dir)) continue
      busy.add(dir)
      try { (await removeRunFolder(dir, { tmp, rm }) ? report.removed : report.failed).push(dir) } finally { busy.delete(dir) }
    }
    return report
  }
}
