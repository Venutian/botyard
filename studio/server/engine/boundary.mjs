/**
 * A run's boundary: one place that holds everything a run starts, so the run's end stops all of it.
 *
 * A bot's tool starts servers, headless browsers and workers that leave its process group and outlive it. Finding them
 * afterwards by a variable in their environment (leftovers.mjs) misses the ones that drop it, and nothing limited what
 * they could take: hundreds of headless browsers left by old runs can hold gigabytes of swap and
 * make the whole service too slow to use.
 *
 * On Linux with systemd, each run's tool is started in a scope of its own (`botyard-run-<run id>.scope`). A scope is a
 * control group: every process the tool starts is in it however it detaches, the group has a memory limit, a swap limit
 * and a task limit of its own, and stopping the scope stops everything in it at once. Where systemd is not there (macOS,
 * Windows, a container), the run starts as before and leftovers.mjs is the only clean-up.
 *
 * The same start can keep named files and folders out of the run's sight (the keys folder, and whatever the owner
 * lists), with bubblewrap when it is installed: inside the run those places are empty. This is the system refusing, not
 * a rule the bot is asked to follow. It holds with the run sandbox switched off too, and without a scope. Where there
 * is no bubblewrap (macOS, Windows), each tool's own rules are all there is (key-rules.mjs), and the owner key is not
 * in a file at all (caller.mjs).
 *
 * All runs together have a limit too. Each scope is started in one slice (`botyard-runs.slice`), and the slice has a
 * memory line above which the kernel slows the runs and takes their memory back first (MemoryHigh), a hard line above
 * which the run that grows is ended, never a program of the owner's (MemoryMax), and a share of the swap
 * (MemorySwapMax). Without it ten runs with 2 GB of swap each could fill a 20 GB swap by themselves, and the desktop
 * was what stalled. The lines are set on the slice when the engine starts and every ten minutes (ensureRunsSlice).
 *
 * Settings: `config/runs.json` in Botyard's home ({ memoryGb, swapGb, tasks, browsers, endGraceSec, maxRuns, hide,
 * hideFrom, showTo, bounded, all: { memoryGb, memoryMaxGb, swapGb } }), and `limits` in a bot's own settings for the
 * first five. 0 means no limit.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const GB = 1024 ** 3
export const UNIT_PREFIX = 'botyard-run-'
export const unitOf = (runId) => `${UNIT_PREFIX}${String(runId).replace(/[^A-Za-z0-9_.-]/g, '')}.scope`
export const runOfUnit = (unit) => (String(unit).startsWith(UNIT_PREFIX) && String(unit).endsWith('.scope') ? String(unit).slice(UNIT_PREFIX.length, -'.scope'.length) : '')

/** What a run may take when nothing says otherwise. Half the memory, a little swap: a run that needs more is stopped, not the computer. */
export const DEFAULTS = { swapGb: 2, tasks: 8192, browsers: 8, endGraceSec: 30, maxRuns: 0 }

const number = (value, fallback) => (value === undefined || value === null || value === '' || !Number.isFinite(Number(value)) || Number(value) < 0 ? fallback : Number(value))

/** The file the owner sets limits in, read fresh each time (it is small and rarely there). */
export function runSettings(dataDir, { read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  if (!dataDir) return {}
  try {
    const got = JSON.parse(read(path.join(dataDir, 'config', 'runs.json')))
    return got && typeof got === 'object' && !Array.isArray(got) ? got : {}
  } catch { return {} }
}

/**
 * The limits of one run: the bot's own, else the owner's file, else the defaults.
 * @returns {{ memoryMax: number, swapMax: number, tasksMax: number, browsers: number, endGraceSec: number }} bytes and counts; 0 is no limit
 */
export function limitsOf(settings = {}, own = {}, { totalMem = os.totalmem() } = {}) {
  const pick = (name, fallback) => number(own?.[name], number(settings?.[name], fallback))
  const memoryGb = pick('memoryGb', Math.max(4, Math.floor(totalMem / GB / 2)))
  return {
    memoryMax: Math.round(memoryGb * GB),
    swapMax: Math.round(pick('swapGb', DEFAULTS.swapGb) * GB),
    tasksMax: Math.round(pick('tasks', DEFAULTS.tasks)),
    browsers: Math.round(pick('browsers', DEFAULTS.browsers)),
    endGraceSec: pick('endGraceSec', DEFAULTS.endGraceSec),
  }
}

/** The slice every run's scope is started in: one control group for the whole crew's runs. */
export const RUNS_SLICE = 'botyard-runs.slice'
/** What all runs together may take when nothing says otherwise, as shares of the memory and of the swap. */
export const ALL_SHARES = { memory: 0.6, memoryMax: 0.75, swap: 0.5 }

const swapTotal = () => { try { return Number(/^SwapTotal:\s+(\d+)\s*kB/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'))?.[1] || 0) * 1024 } catch { return 0 } }

/**
 * The limits of all runs together: the owner's (`all` in config/runs.json, in GB, 0 for none), else shares of this
 * computer's memory and swap. The hard line is never under the soft one.
 * @returns {{ memoryHigh: number, memoryMax: number, swapMax: number }} bytes; 0 is no limit
 */
export function allLimits(settings = {}, { totalMem = os.totalmem(), totalSwap = swapTotal() } = {}) {
  const own = settings?.all && typeof settings.all === 'object' ? settings.all : {}
  const high = Math.round(number(own.memoryGb, (ALL_SHARES.memory * totalMem) / GB) * GB)
  const max = Math.round(number(own.memoryMaxGb, (ALL_SHARES.memoryMax * totalMem) / GB) * GB)
  return { memoryHigh: high, memoryMax: max > 0 && high > 0 ? Math.max(max, high) : max, swapMax: Math.round(number(own.swapGb, (ALL_SHARES.swap * totalSwap) / GB) * GB) }
}

/** The words that set those lines on the slice, for `systemctl`: kept until the user's session ends, set again at each start. */
export const sliceWords = (limits) => ['--user', 'set-property', '--runtime', RUNS_SLICE,
  `MemoryHigh=${limits.memoryHigh > 0 ? limits.memoryHigh : 'infinity'}`, `MemoryMax=${limits.memoryMax > 0 ? limits.memoryMax : 'infinity'}`, `MemorySwapMax=${limits.swapMax > 0 ? limits.swapMax : 'infinity'}`]

/**
 * Set the limits of all runs together on their slice. `{ ok, limits, why }`; where there is no systemd nothing is set
 * and each run's own limits are all there is.
 */
export function ensureRunsSlice(settings = {}, { run = spawnSync, env = process.env, can = canBound({ env }), totals } = {}) {
  const limits = allLimits(settings, totals)
  if (!can.ok) return { ok: false, limits, why: can.why }
  try {
    const got = run('systemctl', sliceWords(limits), { env, stdio: 'ignore', timeout: 8000 })
    return got.status === 0 ? { ok: true, limits, why: '' } : { ok: false, limits, why: `systemctl could not set the limits of ${RUNS_SLICE}` }
  } catch (err) { return { ok: false, limits, why: err.message } }
}

/** The most runs at once across every bot (0: only each bot's own limit applies). */
export const maxRunsOf = (settings = {}) => Math.round(number(settings?.maxRuns, DEFAULTS.maxRuns))

const onPath = (name, env = process.env) => {
  for (const dir of String(env.PATH || '/usr/local/bin:/usr/bin:/bin').split(':').filter(Boolean)) {
    try { if (fs.statSync(path.join(dir, name)).isFile()) return path.join(dir, name) } catch { /* not here */ }
  }
  return ''
}

/**
 * Whether a scope can be made here: Linux, systemd-run on the PATH, and a user manager that makes one when asked.
 * The asking is the only real proof (a container has the program and no manager), so it is tried once, with `true`.
 */
export function canBound({ platform = process.platform, env = process.env, find = onPath, run = spawnSync } = {}) {
  if (platform !== 'linux') return { ok: false, why: 'Scopes are a Linux (systemd) feature' }
  if (!find('systemd-run', env) || !find('systemctl', env)) return { ok: false, why: 'systemd-run is not on this computer' }
  try {
    const got = run('systemd-run', ['--user', '--scope', '--quiet', '--collect', '--', 'true'], { env, stdio: 'ignore', timeout: 8000 })
    return got.status === 0 ? { ok: true, why: '' } : { ok: false, why: 'This computer\'s user manager did not make a scope' }
  } catch (err) {
    return { ok: false, why: `systemd-run could not be started: ${err.message}` }
  }
}

/** `~/x` and plain paths, as full paths; nothing else. */
const full = (place, home) => {
  const text = String(place || '').trim()
  if (!text) return ''
  if (text === '~') return home
  if (text.startsWith('~/')) return path.join(home, text.slice(2))
  return path.isAbsolute(text) ? path.normalize(text) : ''
}

/**
 * The places a run of this kind of bot must not see: every file in the keys folder but the scripts' own key (the
 * crew's launchers call the engine with it from inside a run), Botyard's settings folder, and what the owner's settings list (`hide` for every
 * bot, `hideFrom[<adapter type>]` for one kind). `showTo[<place>]` names the bots a listed place stays open to: the one
 * bot whose job needs it, by its exact name, so a lane of it on another AI is not one. A key is never opened this way.
 * Places that are not there are left out.
 */
export function hiddenFor({ dataDir, adapterType = '', agentName = '', settings = {}, home = os.homedir(), keep = ['engine-scripts.key'], exists = fs.existsSync, list = (d) => fs.readdirSync(d) } = {}) {
  if (settings.hide === false) return []
  const out = []
  const keys = dataDir ? path.join(dataDir, 'keys') : ''
  if (keys && exists(keys)) {
    let names = []
    try { names = list(keys) } catch { names = [] }
    for (const name of names.sort()) if (!keep.includes(name)) out.push(path.join(keys, name))
  }
  // The settings folder too: the run limits and the sandbox's own switch, the phone door's token. No run reads it.
  const config = dataDir ? path.join(dataDir, 'config') : ''
  if (config && exists(config)) out.push(config)
  const listed = [...(Array.isArray(settings.hide) ? settings.hide : []), ...(Array.isArray(settings.hideFrom?.[adapterType]) ? settings.hideFrom[adapterType] : [])]
  const open = new Set()
  if (agentName && settings.showTo && typeof settings.showTo === 'object') {
    for (const [place, names] of Object.entries(settings.showTo)) if (Array.isArray(names) && names.includes(agentName)) open.add(full(place, home))
  }
  for (const place of listed) {
    const at = full(place, home)
    if (at && exists(at) && !out.includes(at) && !open.has(at)) out.push(at)
  }
  return out
}

/** The places the owner's `showTo` opens to this bot by name: in its sandbox they are put back, read-only. */
export function shownTo({ settings = {}, agentName = '', home = os.homedir() } = {}) {
  if (!agentName || !settings.showTo || typeof settings.showTo !== 'object') return []
  return Object.entries(settings.showTo).filter(([, names]) => Array.isArray(names) && names.includes(agentName)).map(([place]) => full(place, home)).filter((p) => p && !p.includes(`${path.sep}keys${path.sep}`))
}

/** bubblewrap's words that leave everything as it is except the hidden places: a folder reads as empty, a file as nothing. */
export function hideWords(places, { isDir = (p) => { try { return fs.statSync(p).isDirectory() } catch { return false } } } = {}) {
  const words = ['--dev-bind', '/', '/']
  for (const place of places) words.push(...(isDir(place) ? ['--tmpfs', place] : ['--ro-bind', '/dev/null', place]))
  return words
}

/**
 * The command that starts a run's tool inside its boundary.
 * @param can what canBound said; @param limits from limitsOf; @param hide full paths from hiddenFor
 * @param sandbox a plan from sandbox.mjs sandboxPlan: the run is started inside it when bubblewrap is here, scope or not
 * @param runsc gVisor's program when the owner switched it on and it is installed
 * @param unit the scope's name when it is not the run's own (a detached job's, detached.mjs); limits.runtimeMaxSec caps its time
 * @returns {{ command, args, unit, hidden }} `unit` is '' when no scope is made, `hidden` the places really hidden
 */
export function bounded(command, args, { runId, unit: unitName = '', limits = {}, hide = [], can = { ok: false }, bwrap = onPath('bwrap'), isDir, sandbox = null, runsc = '' } = {}) {
  let cmd = command
  let words = [...args]
  let hidden = []
  if (sandbox?.words && bwrap) {
    // The run's sandbox (sandbox.mjs), with or without a scope around it. gVisor goes inside it for a run with no
    // network: such a run is a check, and gVisor keeps what it writes in its own overlay.
    const inner = runsc && sandbox.network === 'closed' ? [runsc, '--rootless', '--network=none', '--ignore-cgroups', 'do', '--', cmd] : [cmd]
    words = [...sandbox.words, '--', ...inner, ...words]
    cmd = bwrap
    hidden = [...(sandbox.hidden || [])]
  } else if (hide.length && bwrap) {
    // No sandbox holds this run (switched off, or its layout cannot be built here): the hidden places are hidden all
    // the same, with or without a scope around the run. The keeper gives `bwrap` only where it can do this much.
    words = [...hideWords(hide, { isDir }), '--', cmd, ...words]
    cmd = bwrap
    hidden = [...hide]
  }
  if (!can.ok) return { command: cmd, args: words, unit: '', hidden }
  const unit = unitName || unitOf(runId)
  const props = []
  if (limits.memoryMax > 0) props.push('-p', `MemoryMax=${limits.memoryMax}`)
  if (limits.swapMax > 0 || limits.swapMax === 0) props.push('-p', `MemorySwapMax=${limits.swapMax > 0 ? limits.swapMax : 'infinity'}`)
  if (limits.tasksMax > 0) props.push('-p', `TasksMax=${limits.tasksMax}`)
  // A detached job (detached.mjs) is stopped by systemd after its time cap, whatever it is doing.
  if (limits.runtimeMaxSec > 0) props.push('-p', `RuntimeMaxSec=${limits.runtimeMaxSec}`)
  const description = unitName ? 'A job a Botyard run started to outlive it' : 'A Botyard run and everything it started'
  // Every scope goes in the runs' slice, whose own limits hold for all of them together.
  return { command: 'systemd-run', args: ['--user', '--scope', '--quiet', '--collect', `--slice=${RUNS_SLICE}`, `--unit=${unit}`, `--description=${description}`, ...props, '--', cmd, ...words], unit, hidden }
}

const quiet = (cmd, words, { env = process.env, timeout = 15_000 } = {}) => new Promise((resolve) => {
  let out = ''
  try {
    const child = spawn(cmd, words, { env, stdio: ['ignore', 'pipe', 'ignore'] })
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* gone */ } }, timeout)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (c) => { out += c })
    child.on('error', () => { clearTimeout(timer); resolve({ ok: false, out }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, out }) })
  } catch { resolve({ ok: false, out }) }
})

/** Signal everything in a run's scope. A scope that is gone already is no error. */
export const signalUnit = (unit, signal = 'SIGTERM', { run = quiet } = {}) => (unit ? run('systemctl', ['--user', 'kill', `--signal=${signal}`, unit]) : Promise.resolve({ ok: true, out: '' }))

/** The process ids in a run's scope now ([] when it is gone). */
export async function unitPids(unit, { run = quiet, read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  const got = await run('systemctl', ['--user', 'show', '-p', 'ControlGroup', '--value', unit])
  const group = got.out.trim()
  if (!got.ok || !group) return []
  try { return read(path.join('/sys/fs/cgroup', group, 'cgroup.procs')).split('\n').map(Number).filter(Boolean) } catch { return [] }
}

/**
 * End a run's scope: ask everything in it to stop, wait, then kill what is left. The scope removes itself when empty.
 * @returns how many processes were still in it when asked
 */
export async function endUnit(unit, { waitMs = 5000, run = quiet, read, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (!unit) return 0
  const left = await unitPids(unit, { run, read })
  if (!left.length) return 0
  await signalUnit(unit, 'SIGTERM', { run })
  await sleep(waitMs)
  if ((await unitPids(unit, { run, read })).length) await signalUnit(unit, 'SIGKILL', { run })
  return left.length
}

/** Every run scope there is now: [{ unit, runId }]. */
export async function listUnits({ run = quiet } = {}) {
  const got = await run('systemctl', ['--user', 'list-units', '--type=scope', '--all', '--plain', '--no-legend', `${UNIT_PREFIX}*`])
  if (!got.ok) return []
  return got.out.split('\n').map((line) => line.trim().split(/\s+/)[0]).filter((unit) => runOfUnit(unit)).map((unit) => ({ unit, runId: runOfUnit(unit) }))
}

/** A browser's own main process (not one of its helpers, which carry --type=). */
const BROWSER = /^(chrome|chromium|chromium-browser|google-chrome(-stable)?|brave|brave-browser(-stable)?|msedge|microsoft-edge(-stable)?|headless_shell|chrome-headless-shell|firefox|firefox-bin)$/
export const isBrowserMain = (cmd = []) => BROWSER.test(path.basename(String(cmd[0] || ''))) && !cmd.some((word) => String(word).startsWith('--type=') || word === '-contentproc')

/**
 * The browsers a run has open beyond its limit, oldest first: the ones to close. A run that opens a browser for each
 * check and never closes one keeps only its newest `most`.
 * @param processes Map of pid → { pid, cmd, startTicks } (lib/heavy.mjs readAll)
 */
export function browsersOver(pids, processes, most) {
  if (!(most > 0)) return []
  const mains = pids.map((pid) => processes.get(pid)).filter((p) => p && isBrowserMain(p.cmd)).sort((a, b) => a.startTicks - b.startTicks || a.pid - b.pid)
  return mains.slice(0, Math.max(0, mains.length - most))
}

export const GONE_AFTER_MS = 2 * 60_000
export const SWEEP_EVERY_MS = 60_000

/**
 * The engine's turn calls this (at most once a minute): scopes of runs that ended and whose keeper did not end them
 * (it was killed, or the computer restarted the service mid-run) are ended, and a live run with more browsers open
 * than its limit has its oldest closed. A scope whose run the store does not know is left alone. A detached job's scope
 * (`detached` lists them) is ended once its job is closed.
 * @returns {{ ended: string[], closed: { runId, pid }[] }}
 */
export function unitSweeper({ every = SWEEP_EVERY_MS, platform = process.platform } = {}) {
  let last = 0
  return async (store, { now = Date.now(), dataDir, list = listUnits, detached = async () => [], end = endUnit, pidsOf = unitPids, processes, kill = process.kill.bind(process), settings } = {}) => {
    const report = { ended: [], closed: [] }
    if (platform !== 'linux' || now - last < every) return report
    last = now
    // A job a run started to outlive it (detached.mjs) ends with its job: once the job is closed nobody waits for it.
    for (const { unit, runId } of await detached()) {
      const job = store.row('SELECT j.status AS status FROM runs r JOIN jobs j ON j.id = r.job_id WHERE r.id = ?', runId)
      if (job && ['done', 'cancelled'].includes(job.status)) { await end(unit); report.ended.push(unit) }
    }
    const units = await list()
    if (!units.length) return report
    const most = limitsOf(settings || runSettings(dataDir)).browsers
    let all = processes
    for (const { unit, runId } of units) {
      const row = store.row('SELECT status, finished_at FROM runs WHERE id = ?', runId)
      if (!row) continue
      if (!['running', 'queued'].includes(row.status)) {
        const at = Date.parse(row.finished_at || '') || 0
        if (now - at >= GONE_AFTER_MS) { await end(unit); report.ended.push(runId) }
        continue
      }
      const pids = await pidsOf(unit)
      if (!all) all = (await import('../lib/heavy.mjs')).readAll()
      for (const p of browsersOver(pids, all, most)) {
        try { kill(p.pid, 'SIGTERM'); report.closed.push({ runId, pid: p.pid }) } catch { /* gone already */ }
      }
    }
    return report
  }
}
