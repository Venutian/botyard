/**
 * Stop holds the runs already going. While the owner's Pace is at Stop, every process of every running bot run (the
 * tool, what it started, and anything else in the run's own scope) is paused with SIGSTOP; when Stop lifts, the same
 * processes are continued with SIGCONT. Nothing is killed or started again: a paused run keeps its memory and goes on
 * where it was. The owner's chats with a bot are never paused.
 *
 * A run's folder holds `paused.json` while it is paused ({ at, procs: [{ pid, start }] }) and `paused-time.json` after
 * ({ ms, resumedAt }): its keeper adds the paused time to its time limit and the quiet watch counts from the resume,
 * so a run is never stopped for the time it was held. A process paused by someone else (state T) is left to them.
 * The whole yard's count is written to `pace-held.json` in the data folder, which the Pace bar shows.
 *
 * Everything outside the store goes through `io`, so the tests pause real child processes or none at all.
 */
import fs from 'node:fs'
import path from 'node:path'
import { runsDir } from './names.mjs'

const PAGE = 4096
export const HELD = 'paused.json'
export const HELD_TIME = 'paused-time.json'
export const heldFile = (dataDir) => path.join(dataDir, 'pace-held.json')

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

/** The processes of this computer, from /proc (none where there is no /proc). */
export const procIo = {
  list() {
    let names = []
    try { names = fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n)) } catch { return [] }
    const out = []
    for (const n of names) {
      try {
        const f = fs.readFileSync(`/proc/${n}/stat`, 'utf8').split(')').pop().trim().split(/\s+/)
        const rss = Number(fs.readFileSync(`/proc/${n}/statm`, 'utf8').split(' ')[1]) || 0
        out.push({ pid: Number(n), state: f[0], ppid: Number(f[1]), start: Number(f[19]), rssMB: Math.round((rss * PAGE) / 1048576) })
      } catch { /* gone while read */ }
    }
    return out
  },
  /** The processes in a run's systemd scope, found through the tool's own cgroup (no systemctl needed). */
  scope(pid, unit) {
    if (!pid || !unit) return []
    try {
      const group = fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8').split('\n').map((l) => l.split('::')[1] || '').find((g) => g.endsWith(`/${unit}`))
      return group ? fs.readFileSync(path.join('/sys/fs/cgroup', group, 'cgroup.procs'), 'utf8').split('\n').map(Number).filter(Boolean) : []
    } catch { return [] }
  },
  signal(pid, sig) { try { process.kill(pid, sig); return true } catch { return false } },
}

/** The pids of a run: its tool and every process under it, plus the rest of its scope. */
export function membersOf(procs, tool, extra = []) {
  const kids = new Map()
  for (const p of procs) kids.set(p.ppid, [...(kids.get(p.ppid) || []), p.pid])
  const seen = new Set()
  const todo = [tool, ...extra]
  while (todo.length) {
    const pid = todo.shift()
    if (!pid || seen.has(pid)) continue
    seen.add(pid)
    todo.push(...(kids.get(pid) || []))
  }
  return [...seen]
}

/** How long a run has been held in all, now included: its keeper adds it to the run's time limit. */
export function heldMs(runDir, now = Date.now()) {
  const done = Number(readJson(path.join(runDir, HELD_TIME))?.ms) || 0
  const at = Date.parse(readJson(path.join(runDir, HELD))?.at || '')
  return done + (Number.isFinite(at) ? Math.max(0, now - at) : 0)
}

/** Whether a run is paused now, and when it was last continued (0 when never). */
export function heldState(runDir) {
  return { held: fs.existsSync(path.join(runDir, HELD)), resumedAt: Date.parse(readJson(path.join(runDir, HELD_TIME))?.resumedAt || '') || 0 }
}

/**
 * One turn: at Stop pause every run's processes (again each turn, so a process started in between is caught), after
 * Stop continue the ones paused. `kept` is the number of wakes held back this turn, shown beside the paused count.
 * @returns {{ runs, processes, heldMB, paused, resumed }} paused and resumed count processes signalled this turn
 */
export function holdRuns(store, { dataDir, stopped = false, kept = 0, now = Date.now(), io = procIo } = {}) {
  const out = { runs: 0, processes: 0, heldMB: 0, paused: 0, resumed: 0 }
  const live = store.objects("SELECT raw FROM runs WHERE status = 'running'")
  const runDirs = live.map((run) => ({ run, dir: path.join(runsDir(dataDir), run.id) }))
  const anyHeld = runDirs.some(({ dir }) => fs.existsSync(path.join(dir, HELD)))
  if (!stopped && !anyHeld) { writeHeld(dataDir, out, kept, now, stopped); return out }
  let procs = io.list()
  // Never this engine, nor what it runs under.
  const mineOwn = new Set()
  for (let pid = process.pid, n = 0; pid > 1 && n < 50; n++) { mineOwn.add(pid); pid = procs.find((p) => p.pid === pid)?.ppid || 0 }
  const byPid = () => new Map(procs.map((p) => [p.pid, p]))
  for (const { run, dir } of runDirs) {
    const file = path.join(dir, HELD)
    const rec = readJson(file)
    if (!stopped) {
      if (!rec) continue
      const now2 = byPid()
      // Continued in the order they were paused, children after their parents, only where pid and start still match.
      for (const r of rec.procs || []) if (now2.get(r.pid)?.start === r.start && io.signal(r.pid, 'SIGCONT')) out.resumed++
      const before = Number(readJson(path.join(dir, HELD_TIME))?.ms) || 0
      const at = Date.parse(rec.at) || now
      fs.writeFileSync(path.join(dir, HELD_TIME), JSON.stringify({ ms: before + Math.max(0, now - at), resumedAt: new Date(now).toISOString() }))
      fs.rmSync(file, { force: true })
      continue
    }
    const job = store.object('SELECT raw FROM jobs WHERE id = ?', run.issueId || '')
    if (job?.conversationAgentId) continue
    const pids = readJson(path.join(dir, 'pid.json'))
    // Only the keeper's own child is a run's tool: a pid left in an old file may belong to something else by now.
    if (!pids?.tool || byPid().get(pids.tool)?.ppid !== pids.keeper) continue
    const held = rec || { at: new Date(now).toISOString(), procs: [] }
    const known = new Set(held.procs.map((r) => `${r.pid}:${r.start}`))
    // Twice: a process that forked while the first pass went round is caught by the second.
    for (let pass = 0; pass < 2; pass++) {
      const map = byPid()
      for (const pid of membersOf(procs, pids.tool, io.scope(pids.tool, pids.unit))) {
        const p = map.get(pid)
        if (!p || mineOwn.has(pid) || known.has(`${p.pid}:${p.start}`) || /[TtZX]/.test(p.state)) continue
        if (!io.signal(pid, 'SIGSTOP')) continue
        known.add(`${p.pid}:${p.start}`)
        held.procs.push({ pid: p.pid, start: p.start })
        out.paused++
      }
      if (pass === 0 && out.paused) procs = io.list()
    }
    if (!held.procs.length) continue
    fs.writeFileSync(file, JSON.stringify(held))
    const map = byPid()
    const mine = held.procs.filter((r) => map.get(r.pid)?.start === r.start)
    out.runs++
    out.processes += mine.length
    out.heldMB += mine.reduce((sum, r) => sum + (map.get(r.pid)?.rssMB || 0), 0)
  }
  writeHeld(dataDir, out, kept, now, stopped)
  return out
}

/** The yard's count for the Pace bar: runs and processes paused, the memory they hold, the wakes kept for later. */
function writeHeld(dataDir, out, kept, now, stopped) {
  const file = heldFile(dataDir)
  const body = { at: new Date(now).toISOString(), stopped, runs: out.runs, processes: out.processes, heldMB: out.heldMB, kept: stopped ? kept : 0 }
  const was = readJson(file)
  // Written when it changes, and once a minute so a reader can tell a live count from one an engine left behind.
  if (was && now - Date.parse(was.at) < 60_000 && ['stopped', 'runs', 'processes', 'heldMB', 'kept'].every((k) => was[k] === body[k])) return
  try { fs.writeFileSync(file, JSON.stringify(body)) } catch { /* the bar shows less; the hold still works */ }
}
