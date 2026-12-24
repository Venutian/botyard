/**
 * Health from real probes: a checklist of what Botyard needs to work, each row found by asking the
 * thing itself, not by reading a setting that says it should work.
 *
 * A row is `{ id, title, state, detail, fix, checkedAt }` (and `lines`, up to three, when a check found things), its state one of:
 *
 *   ready         asked just now, and it answered as it should
 *   needs_setup   not there, not set up, or asked and it did not answer: `fix` says what to do
 *   not_checked   set up, but nobody has asked whether it works (or this computer cannot tell)
 *
 * Nothing is shown green that was not probed. Each probe is a function handed in, run with a time
 * limit, so a test gives its own and a probe that hangs only costs its own row. The rows are kept a
 * minute; "Check again" asks every probe again at once. `ready` (for `GET /api/health`) is true only
 * when the engine, the store and the timetable are ready.
 *
 *   GET  /api/health/checks   the rows        POST /api/health/check   every probe again
 *   GET  /v1/health           the same rows, for the phone's door (read only)
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { awayFile, readAway } from './away.mjs'
import { edgeFile, readEdge } from './edge.mjs'
import { engineBase } from './engine.mjs'
import { crewDir, crewScripts, dataDir, homeShort, keysDir, places, runLogs } from './home.mjs'
import { doorFile, readDoor, DOOR_PORT } from './pairing.mjs'
import { NO_FREE_MODEL, storeFile } from '../engine/names.mjs'
import { keptCounts } from '../engine/kept.mjs'
import { askWords, load } from './load.mjs'
import { crewLinksSeen } from './crew-links.mjs'
import { standingHealth } from './standing-still.mjs'
import { runSettings } from '../engine/boundary.mjs'
import { heldFile as memoryHeldFile, swapHolders, yardUnit } from '../engine/memory.mjs'
import { probeFile, refusedHides, refusedLayouts, sandboxHealth, sandboxSettings } from '../engine/sandbox.mjs'
import { OWNER_KEY_FILE } from '../engine/caller.mjs'
import { codexHeld, codexProbeFile, codexWritableRoots, guardedPlaces, keysStanding, memoryOf } from '../engine/key-rules.mjs'
import { driftedRepos, yardIdentity } from '../engine/git-identity.mjs'
import { createReach } from '../engine/reach.mjs'
import { overlapNumbers, overlapSettings } from '../engine/overlap.mjs'
import { landingNumbers, spanWords } from '../engine/landing-time.mjs'
import { issuesHealth } from './github-issues.mjs'
import { waitingRepositories } from './repository-yes.mjs'

export const STATES = ['ready', 'needs_setup', 'not_checked']
/** The rows `ready` is made of: without these three nothing in Botyard moves. */
export const CORE = ['engine', 'store', 'timetable']
const KEEP_MS = 60_000
const PROBE_MS = 5_000
const CORE_KEEP_MS = 15_000
const GB = 1024 ** 3

const row = (id, title, state, detail, fix = '') => ({ id, title, state, detail, fix: state === 'ready' ? '' : fix })
const flat = (text, most = 300) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, most)
/** As `flat`, for words the owner reads: a longer text is cut at the end of a word and marked, never mid-word and unmarked. */
const shown = (text, most = 400) => {
  const all = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (all.length <= most) return all
  const cut = all.slice(0, most - 1)
  return `${(cut.lastIndexOf(' ') > most * 0.6 ? cut.slice(0, cut.lastIndexOf(' ')) : cut).replace(/[\s,;:(]+$/, '')}…`
}
const ago = (ms) => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} seconds ago` : ms < 90 * 60_000 ? `${Math.round(ms / 60_000)} minutes ago` : `${Math.round(ms / 3_600_000)} hours ago`)
const size = (bytes) => (bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`)

/** A fetch with its own time limit; resolves to the status, or 0 when nothing answered. */
async function statusOf(url, { fetcher = fetch, headers = {}, ms = PROBE_MS } = {}) {
  try {
    const res = await fetcher(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(ms) })
    await res.arrayBuffer().catch(() => null)
    return res.status
  } catch { return 0 }
}

// ── the probes ──────────────────────────────────────────────────────────────────────

/** The engine answers its own health question on this computer. */
export const engineProbe = ({ base = () => engineBase(), fetcher = fetch } = {}) => ({
  id: 'engine', title: 'The engine', core: true,
  run: async () => {
    const fix = 'Start Botyard again (npm start, or restart the service). If it still does not answer, the service\'s log says why on a line that starts with [botyard].'
    let res
    try { res = await fetcher(`${base()}/api/health`, { signal: AbortSignal.timeout(PROBE_MS) }) } catch { return row('engine', 'The engine', 'needs_setup', `Nothing answers at ${base()}.`, fix) }
    const body = await res.json().catch(() => null)
    if (res.status !== 200 || body?.status !== 'ok') return row('engine', 'The engine', 'needs_setup', `It answered ${res.status}, not ok.`, fix)
    return row('engine', 'The engine', 'ready', body.setUp ? 'It answers, and the studio is set up.' : 'It answers. The studio has not been named yet.')
  },
})

/** The store opens and answers a trivial question, read only, beside the engine's own connection. */
export const storeProbe = ({ file = () => storeFile(dataDir()) } = {}) => ({
  id: 'store', title: 'The store', core: true,
  run: async () => {
    const where = file()
    if (!fs.existsSync(where)) return row('store', 'The store', 'needs_setup', 'There is no store yet.', 'Start Botyard once: the engine makes the store when it first starts.')
    const { DatabaseSync } = await import('node:sqlite')
    let db
    try {
      db = new DatabaseSync(where, { readOnly: true })
      db.exec('PRAGMA busy_timeout = 2000')
      const version = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value
      return row('store', 'The store', 'ready', `It opens and answers${version ? ` (schema ${version})` : ''}.`)
    } catch (err) {
      return row('store', 'The store', 'needs_setup', `It does not answer: ${flat(err.message, 200)}`, 'Stop Botyard, make sure the disk is not full and the home folder is yours to write, then start it again. The store is studio.db in the home folder.')
    } finally { try { db?.close() } catch { /* already closed */ } }
  },
})

/** The timetable looks at its clock: the age of its last tick says whether it does. */
export const timetableProbe = ({ state = async () => (await import('./timetable.mjs')).timetableState(), now = Date.now } = {}) => ({
  id: 'timetable', title: 'The helper timetable', core: true,
  run: async () => {
    const t = await state()
    const title = 'The helper timetable'
    if (t?.locked) return row('timetable', title, 'not_checked', t.why || 'Listed only: nothing runs in this copy.')
    if (!t?.tickedAt) return row('timetable', title, 'needs_setup', t?.why || 'The timetable has not ticked yet.', 'Start Botyard with npm start: the helpers run inside the service.')
    const age = now() - t.tickedAt
    const off = (t.jobs || []).filter((j) => j.offBy === 'failures').map((j) => j.name)
    const switched = off.length ? ` Switched off after failures: ${off.join(', ')}.` : ''
    if (age > Math.max(3 * (t.tickMs || 5000), 30_000)) return row('timetable', title, 'needs_setup', `Its last tick was ${ago(age)}.`, 'Restart Botyard: the timetable stopped looking at its clock.')
    if (t.state !== 'on') return row('timetable', title, 'needs_setup', `It ticks (${ago(age)}), but it is turned off: no helper runs on its times. ${flat(t.why, 200)}`.trim(), 'Turn the timetable on under Routines, Helpers.')
    if (t.ownProblem) return row('timetable', title, 'needs_setup', `It ticks (${ago(age)}), but not every helper of your own runs. ${flat(t.ownProblem, 300)}${switched}`, 'Put the mistake right in own/timetable.json in Botyard\'s crew folder, then restart Botyard.')
    return row('timetable', title, 'ready', `It ticks: the last ${ago(age)}.${switched}`)
  },
})

const LOOPBACK = (host) => (!host || host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '[::1]' : host.includes(':') ? `[${host}]` : host)

/** The phone's door answers on this computer: with no key it says 401, which is an answer. */
export const doorProbe = ({ settings = () => ({ ...readDoor(doorFile()), ...pick(process.env, ['BOTYARD_PHONE_TOKEN', 'BOTYARD_PHONE_PORT', 'BOTYARD_PHONE_HOST']) }), fetcher = fetch } = {}) => ({
  id: 'door', title: 'The phone\'s door',
  run: async () => {
    const title = 'The phone\'s door'
    const own = settings()
    if (!own.BOTYARD_PHONE_TOKEN) return row('door', title, 'needs_setup', 'No phone has been paired with this yard yet.', 'Pair a phone: in the map, Setup, then Pair a phone (or npm run pair).')
    const port = Number(own.BOTYARD_PHONE_PORT) || DOOR_PORT
    const status = await statusOf(`http://${LOOPBACK(own.BOTYARD_PHONE_HOST)}:${port}/v1/hello`, { fetcher })
    if (status === 401 || status === 200) return row('door', title, 'ready', `It answers on port ${port}.`)
    return row('door', title, 'needs_setup', status ? `It answered ${status} on port ${port}.` : `Nothing answers on port ${port}.`, `Restart Botyard. If port ${port} is taken by another program, set BOTYARD_PHONE_PORT to a free one.`)
  },
})
const pick = (env, names) => Object.fromEntries(names.filter((name) => env[name]).map((name) => [name, env[name]]))

/** The Cloudflare way, only where edge.json is there: a request to its address must reach the door's gate. */
export const edgeProbe = ({ file = () => edgeFile(), fetcher = fetch } = {}) => ({
  id: 'edge', title: 'Away from home through Cloudflare',
  run: async () => {
    const title = 'Away from home through Cloudflare'
    const where = file()
    if (!fs.existsSync(where)) return null
    const edge = readEdge(where)
    if (!edge) return row('edge', title, 'needs_setup', 'config/edge.json is there but not complete.', 'Give studio and play as the two names (like studio.example.org, without https://) and gate as 64 hex characters (edge/README.md).')
    // With the gate and no key, the door's own refusal (401) is the proof the request came all the way.
    const status = await statusOf(`https://${edge.studio}/v1/hello`, { fetcher, headers: { 'x-botyard-gate': edge.gate }, ms: 8000 })
    if (status === 401 || status === 200) return row('edge', title, 'ready', `A request to ${edge.studio} reached the phone's door.`)
    if (status === 404) return row('edge', title, 'needs_setup', `${edge.studio} answered, but the request stopped at Cloudflare.`, 'Put the same gate in the Worker: pipe it into wrangler secret put GATE, then wrangler deploy (edge/README.md).')
    if (status >= 500) return row('edge', title, 'needs_setup', `Cloudflare answered ${status}: it could not reach this computer.`, 'Check the helper edge under Routines, Helpers: it keeps the tunnel running and needs config/edge-tunnel.env.')
    return row('edge', title, 'needs_setup', status ? `${edge.studio} answered ${status}.` : `Nothing answers at ${edge.studio}.`, 'Check that the name points at the Worker in Cloudflare (wrangler.json) and that this computer is online.')
  },
})

/** The WireGuard way, only where it is set up: the tunnel is up and the door answers on its address. */
export const awayProbe = ({ read = () => readAway(awayFile()), port = () => Number(process.env.BOTYARD_PHONE_PORT) || Number(readDoor(doorFile()).BOTYARD_PHONE_PORT) || DOOR_PORT, platform = process.platform, fetcher = fetch } = {}) => ({
  id: 'wireguard', title: 'Away from home through WireGuard',
  run: async () => {
    const title = 'Away from home through WireGuard'
    const away = read()
    if (!away) return null
    if (platform === 'linux' && !away.up) return row('wireguard', title, 'needs_setup', 'The tunnel is down on this computer.', 'Bring it up again: node tools/away.mjs on this computer sets it up and starts it.')
    if (away.changed) return row('wireguard', title, 'needs_setup', 'Your home internet address changed, and the phone\'s tunnel still points at the old one.', `In the WireGuard app, edit this studio's tunnel and set Endpoint to ${away.endpoint}:${away.port}.`)
    const status = await statusOf(`http://${away.address}:${port()}/v1/hello`, { fetcher })
    if (status === 401 || status === 200) return row('wireguard', title, 'ready', `The door answers on the tunnel address ${away.address}.`)
    return row('wireguard', title, 'needs_setup', `The door does not answer on the tunnel address ${away.address}.`, 'Let the door listen there too: set BOTYARD_PHONE_HOST to 0.0.0.0 in config/phone.env and restart Botyard.')
  },
})

const AI_FIX = { missing: 'Install it with the button on the Setup page below, or leave it: it is only needed for bots on it.', 'signed-out': 'Sign in with the button on the Setup page below.' }
/** Each AI tool the Setup page knows, from the same probes (lib/setup.mjs): installed, and signed in where the tool can say. */
export const aiProbe = ({ state = async () => (await import('./setup.mjs')).setupState() } = {}) => ({
  id: 'ai', title: 'The AI tools', ms: 15_000,
  run: async () => (await state()).items.filter((item) => item.group === 'ai').map((item) => {
    const id = `ai-${item.id}`
    if (item.state === 'ok') return row(id, item.name, 'ready', flat(item.detail))
    // Installed, but the tool cannot tell whether it is signed in: a bot's first run will say.
    if (item.state === 'unknown') return row(id, item.name, 'not_checked', flat(item.detail), 'Run a bot on it once: its run says whether the sign-in works.')
    return row(id, item.name, 'needs_setup', flat(item.detail), AI_FIX[item.state] || AI_FIX.missing)
  }),
})

/** Free models: one answered recently, by what the crew's own scripts keep (lib/models.mjs). */
export const freeProbe = ({ read = async () => (await import('./models.mjs')).readModels({ agents: async () => [] }), now = () => Math.floor(Date.now() / 1000) } = {}) => ({
  id: 'free', title: 'Free models',
  run: async () => {
    const title = 'Free models'
    const models = await read()
    const rows = models.free || []
    if (!rows.length) return row('free', title, 'not_checked', models.freeListError || 'No free model is listed on this computer.', 'Add the starter crew from the first run: it brings the list of free models.')
    const answering = rows.filter((r) => (r.state === 'available' || r.state === 'answering') && r.checkedAt)
    const newest = Math.max(0, ...answering.map((r) => r.checkedAt))
    if (newest && now() - newest < 24 * 3600) return row('free', title, 'ready', `${answering.filter((r) => now() - r.checkedAt < 24 * 3600).length} answered in the last day, the newest ${ago((now() - newest) * 1000)}.`)
    if (rows.every((r) => ['aside', 'rate_limited', 'unavailable'].includes(r.state))) return row('free', title, 'needs_setup', 'Every free model is set aside: none answered when last asked.', 'Wait for the next try (each is tried again by itself), or paste a key for another free provider on this page.')
    return row('free', title, 'not_checked', newest ? `None answered in the last day; the last answer was ${ago((now() - newest) * 1000)}. No free run has asked one since.` : 'No free model has been asked yet.', 'Run a bot on free models once: the crew\'s scripts note which model answered.')
  },
})

/** Disk space left where the home folder is. */
export const diskProbe = ({ folder = () => places().home, statfs = (dir) => fs.statfsSync(dir) } = {}) => ({
  id: 'disk', title: 'Disk space',
  run: async () => {
    const title = 'Disk space'
    let dir = folder()
    while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir)
    const s = statfs(dir)
    const free = Number(s.bavail) * Number(s.bsize)
    const total = Number(s.blocks) * Number(s.bsize)
    const words = `${size(free)} left of ${size(total)} on the disk Botyard's home is on.`
    if (free < 2 * GB || (total && free / total < 0.03)) return row('disk', title, 'needs_setup', words, 'Free some space: runs/ and run-logs/ in the home folder hold old runs, and projects/ holds fetched projects.')
    return row('disk', title, 'ready', words)
  },
})

/**
 * The share of one processor, over the hour, above which the service itself is the slow part. It is one thread:
 * at 52% (11 December 2026) the page's lists already took three to seven seconds, behind the answers ahead of them.
 */
export const LOAD_HIGH = 40

/**
 * The service's own load over the last hour (lib/load.mjs): its share of one processor, and the asks that held it
 * longest. It is one thread, so past `LOAD_HIGH` percent the page, the phone and the crew's scripts all wait.
 */
export const loadProbe = ({ view = () => load().view({ top: 3 }), kept = keptCounts } = {}) => ({
  id: 'load', title: 'The service\'s own load',
  run: async () => {
    const title = 'The service\'s own load'
    const seen = view()
    if (!seen.cpu) return row('load', title, 'not_checked', 'Measured from the first ask the service answers: nothing yet.', '')
    const { share, peak } = seen.cpu
    const span = seen.minutes >= 60 ? 'the last hour' : seen.minutes < 1 ? 'its first minute' : `the last ${seen.minutes} ${seen.minutes === 1 ? 'minute' : 'minutes'}`
    const held = seen.engine.filter((ask) => ask.ms >= 1000).map(askWords)
    const slow = seen.page.filter((ask) => ask.ms >= 1000).slice(0, 2).map(askWords)
    const counts = kept()
    const words = [
      `${share}% of one processor over ${span}${peak ? `, ${peak.share}% in its busiest minute` : ''}.`,
      held.length ? `Held the engine longest: ${held.join('; ')}.` : '',
      slow.length ? `Slowest on the page: ${slow.join('; ')}.` : '',
      counts.asked ? `${Math.round((counts.kept / counts.asked) * 100)}% of repeated lists answered from the kept text.` : '',
    ].filter(Boolean).join(' ')
    // A first minute is the start itself (the store read in, every list worked out once): not a state to fix.
    if (share >= LOAD_HIGH && seen.minutes >= 5) return row('load', title, 'needs_setup', words, 'The service is one thread, so every answer waits behind the asks named here: they are where to look. tools/replay-mix.mjs asks a copy of the yard what this hour asked, and prints what each path cost, before and after a change.')
    return row('load', title, 'ready', words)
  },
})

/** The retention rules: crew/retention-rules.json with the owner's own values (config/retention.json) over them. */
export function retentionRules({ shipped = path.join(crewScripts(), 'retention-rules.json'), own = path.join(places().config, 'retention.json') } = {}) {
  const read = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return {} } }
  const out = { limits: { diskFullPercent: 90, storeGb: 2 }, storeBackup: { keep: 3, everyHours: 20 }, ...read(shipped) }
  for (const [part, values] of Object.entries(read(own))) {
    if (!values || typeof values !== 'object' || !out[part] || typeof out[part] !== 'object') continue
    out[part] = { ...out[part], ...Object.fromEntries(Object.entries(values).filter(([k, v]) => k in out[part] && typeof v === 'number' && v >= 0)) }
  }
  return out
}

/**
 * What Botyard keeps, against its limits (crew/retention-rules.json): the disk fuller than its limit, the store larger
 * than its limit, or no backup of the store for three days. The daily pass (crew/retention.py) is what keeps these down;
 * this row is how the owner hears when it does not. A disk that fills stops every run at once (11 Dec 2026: 89% full,
 * growing over a gigabyte a day, and nothing said so).
 */
export const storageProbe = ({ folder = () => places().home, statfs = (dir) => fs.statfsSync(dir), rules = () => retentionRules(), now = Date.now } = {}) => ({
  id: 'storage', title: 'Data kept',
  run: async () => {
    const title = 'Data kept'
    const home = folder()
    const r = rules()
    let dir = home
    while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir)
    const s = statfs(dir)
    const total = Number(s.blocks) * Number(s.bsize)
    const full = total ? Math.round(100 * (1 - (Number(s.bavail) * Number(s.bsize)) / total)) : 0
    const file = storeFile(home)
    let store = null
    try { store = fs.statSync(file) } catch { /* no store yet */ }
    let wal = 0
    try { wal = fs.statSync(`${file}-wal`).size } catch { /* no WAL */ }
    const storeSize = (store?.size || 0) + wal
    const kept = path.join(home, 'backups', 'store')
    let backups = []
    try { backups = fs.readdirSync(kept).filter((n) => /^studio-\d{8}-\d{6}\.db\.gz$/.test(n)).map((n) => fs.statSync(path.join(kept, n)).mtimeMs) } catch { /* none made yet */ }
    const newest = Math.max(0, ...backups)
    const wanted = Number(r.storeBackup?.keep) > 0 && store
    const stale = Boolean(wanted) && now() - (newest || store.birthtimeMs || store.ctimeMs) > 3 * 86_400_000
    const words = `The disk is ${full}% full; the store is ${size(storeSize)}; ${!store ? 'there is no store yet' : newest ? `its last backup was ${ago(now() - newest)}` : 'it has no backup yet'}.`
    const over = []
    if (full >= Number(r.limits?.diskFullPercent ?? 90)) over.push(`the disk is over its limit of ${r.limits.diskFullPercent}%`)
    if (storeSize >= Number(r.limits?.storeGb ?? 2) * GB) over.push(`the store is over its limit of ${r.limits.storeGb} GB`)
    if (stale) over.push(newest ? 'the store has not been backed up for three days' : 'the store has never been backed up')
    if (!over.length) return row('storage', title, 'ready', words)
    return row('storage', title, 'needs_setup', `${words} Over the line: ${over.join('; ')}.`,
      `Run "python3 crew/retention.py" in the Botyard folder: it lists what is kept and what a pass would free, and "--apply" does it. The limits and ages are in crew/retention-rules.json; write your own in config/retention.json in Botyard's home.${stale ? ' The backup is made by the timetable\'s "retention" job: check that it is on and what its last run said.' : ''}`)
  },
})

/** /proc/meminfo as numbers of bytes. */
export function readMeminfo(text) {
  const out = {}
  for (const line of String(text).split('\n')) {
    const m = /^(\w+):\s+(\d+)\s*kB/.exec(line)
    if (m) out[m[1]] = Number(m[2]) * 1024
  }
  return out
}

/**
 * The swap by who holds it: the processes read from /proc grouped by the unit they run in (a program's scope, a
 * service, the desktop session), largest first: `[{ name, more, unit, swap, yard }]`. `name` is the process with the
 * most of it, `more` how many others share the unit, `yard` whether it is the yard's own (a run, the service).
 */
export function swapByUnit(processes = []) {
  const groups = new Map()
  for (const p of processes) {
    const key = p.unit || `pid ${p.pid}`
    const g = groups.get(key) || { name: p.name, top: 0, more: -1, unit: p.unit || '', swap: 0, yard: yardUnit(p.unit) }
    g.swap += p.swap
    g.more += 1
    if (p.swap > g.top) { g.top = p.swap; g.name = p.name }
    groups.set(key, g)
  }
  return [...groups.values()].map(({ top, ...g }) => g).sort((a, b) => b.swap - a.swap)
}

/** What frees the swap a unit holds, in the owner's words. */
const freesIt = (g) => (g.yard ? 'it is the yard\'s own: it ends with the run'
  : /^session-.*\.scope$/.test(g.unit) ? 'it is part of your desktop session: logging out and in again (or a restart) frees it'
    : /\.service$/.test(g.unit) && !/^app-/.test(g.unit) ? `restarting ${g.unit} frees it`
      : 'closing that program frees it')

let holdersKept = { at: 0, list: [] }
/** The swap's holders, read at most once a minute: every process's status file is a few hundred small reads. */
const holdersNow = (now = Date.now()) => {
  if (now - holdersKept.at > 60_000) holdersKept = { at: now, list: swapHolders({ most: 500, least: 8 * 1024 ** 2 }) }
  return holdersKept.list
}

/**
 * Memory available and swap in use, on Linux from /proc/meminfo; elsewhere not checked. A swap that is nearly full
 * says who holds it and what frees it: "close heavy programs" helps nobody when one desktop program leaked eleven
 * gigabytes. The memory row also says when the engine is holding new runs because memory is short (engine/memory.mjs).
 */
export const memoryProbe = ({ platform = process.platform, read = () => fs.readFileSync('/proc/meminfo', 'utf8'), holders = () => holdersNow(), held = () => { try { return JSON.parse(fs.readFileSync(memoryHeldFile(dataDir()), 'utf8')) } catch { return {} } }, now = () => Date.now() } = {}) => ({
  id: 'memory', title: 'Memory available',
  run: async () => {
    if (platform !== 'linux') return [
      row('memory', 'Memory available', 'not_checked', 'Only read on Linux.', ''),
      row('swap', 'Swap in use', 'not_checked', 'Only read on Linux.', ''),
    ]
    const m = readMeminfo(read())
    const total = m.MemTotal || os.totalmem()
    const available = m.MemAvailable ?? m.MemFree ?? 0
    const swapTotal = m.SwapTotal || 0
    const swapUsed = Math.max(0, swapTotal - (m.SwapFree || 0))
    const lowMemory = available < GB && available / total < 0.1
    const heavySwap = swapTotal > 0 && swapUsed >= 512 * 1024 ** 2 && swapUsed / swapTotal >= 0.85
    const slow = 'Close heavy programs, run fewer jobs at once (a bot\'s Jobs at once), or set the Pace lower.'
    // The engine's own hold: no new run starts while memory is short, and they start again by themselves.
    const hold = held() || {}
    const clock = (iso) => new Date(iso).toTimeString().slice(0, 5)
    const lastHold = hold.last && now() - Date.parse(hold.last.until) < 24 * 3600_000 ? ` New runs were held from ${clock(hold.last.from)} to ${clock(hold.last.until)} while memory was short${hold.last.most ? ` (${hold.last.most} waited)` : ''}; they started again by themselves.` : ''
    const memoryRow = hold.since
      ? row('memory', 'Memory available', 'needs_setup', `${size(available)} available of ${size(total)}. New runs are held since ${clock(hold.since)}: ${flat(hold.why, 200)}. ${hold.waiting || 0} wait${hold.waiting === 1 ? 's' : ''} and start by themselves when there is room; your chats still run.`, slow)
      : row('memory', 'Memory available', lowMemory ? 'needs_setup' : 'ready', `${size(available)} available of ${size(total)}.${lastHold}`, slow)
    if (!heavySwap) return [memoryRow, row('swap', 'Swap in use', 'ready', swapTotal ? `${size(swapUsed)} of ${size(swapTotal)} swap in use.` : 'This computer has no swap.', slow)]
    // Nearly full: who holds it, largest first, and what frees the largest. The yard's own share is said apart.
    let groups = []
    try { groups = swapByUnit(holders()) } catch { groups = [] }
    const yards = groups.filter((g) => g.yard).reduce((n, g) => n + g.swap, 0)
    const top = groups.filter((g) => g.swap >= 256 * 1024 ** 2).slice(0, 3)
    const named = (g) => `${g.name}${g.more > 0 ? ` and ${g.more} more` : ''} ${size(g.swap)}`
    const who = top.length ? ` Most of it: ${top.map(named).join(', ')}.${groups.length ? ` The yard's own runs and service hold ${size(yards)}.` : ''}` : ''
    const lines = top.map((g) => `${named(g)}${g.unit ? ` (${g.unit})` : ''}: ${freesIt(g)}`)
    const fix = top.length && !top[0].yard
      ? `${top[0].name} holds the most, and ${freesIt(top[0])}. The yard cannot free another program's swap; it holds new runs by itself while memory is short, and all runs together are kept to a share of the swap.`
      : slow
    return [memoryRow, { ...(lines.length ? { lines } : {}), ...row('swap', 'Swap in use', 'needs_setup', `${size(swapUsed)} of ${size(swapTotal)} swap in use.${who}`, fix) }]
  },
})

/**
 * Whether bot runs are sandboxed (engine/sandbox.mjs): bubblewrap installed and able to start a sandbox here. Without
 * it runs still work, as before, but can read and change everything the owner can: the row says so plainly.
 */
/**
 * Runs of the last six hours that stopped saying their tool is not installed ('OpenCode is not installed, ...'): when
 * the sandbox is on and the tool is there outside it, the sandbox hid it, and every run of that tool fails until someone sees it.
 */
export async function missingToolRuns(file, now = Date.now()) {
  if (!file || !fs.existsSync(file)) return []
  const { DatabaseSync } = await import('node:sqlite')
  let db
  try {
    db = new DatabaseSync(file, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 2000')
    const since = new Date(now - 6 * 3600_000).toISOString()
    return db.prepare("SELECT error FROM runs WHERE status = 'failed' AND started_at >= ? AND error LIKE '%is not installed%'").all(since).map((r) => String(r.error))
  } catch { return [] } finally { try { db?.close() } catch { /* already closed */ } }
}

/** Free provider keys: each saved key is tested when saved and on every scout run; one that stopped working is said here. */
export const keysProbe = ({ states = async () => (await import('./setup.mjs')).providerStates(crewDir()), saved = () => { try { return fs.readdirSync(keysDir()).filter((f) => f.endsWith('.key')).map((f) => f.slice(0, -4)) } catch { return [] } }, standing = async (row, at) => (await import('./setup.mjs')).keyStanding(row, { savedAt: at }) } = {}) => ({
  id: 'free-keys', title: 'Free provider keys',
  run: async () => {
    const title = 'Free provider keys'
    const all = await states()
    const mine = saved().filter((id) => Object.hasOwn(all, id))
    if (!mine.length) return row('free-keys', title, 'not_checked', 'No free provider key is saved, or none has been tested yet.', 'Paste a key under Setup, Free models: it is tested at once.')
    const looks = await Promise.all(mine.map(async (id) => [id, await standing(all[id], 0)]))
    const bad = looks.filter(([, l]) => l.state === 'failing')
    if (bad.length) return row('free-keys', title, 'needs_setup', `${bad.length} of ${mine.length} saved keys do not work: ${bad.map(([id, l]) => `${id} (${flat(l.detail.replace(/^Saved in Botyard, but /, ''), 140)})`).join('; ')}`, 'Open Setup, Free models: check each key on the provider\'s page and paste it again; it is tested at once.')
    return row('free-keys', title, 'ready', `${mine.length} saved key${mine.length === 1 ? '' : 's'}, none failing when last tested.`)
  },
})

const writeScans = new Map()   // file -> { mtime, paths }: a log is read again only when it has grown
/**
 * Places runs of the last six hours were refused a write in ("Read-only file system"): a folder a bot's work needs that
 * its sandbox does not open for writing. A lead bot's plans folder can be one, and every plan it makes is then lost:
 * a run that only says so in its own log is a fault no one sees, so it is read here.
 */
export function refusedWrites(folder = runLogs(), now = Date.now(), { most = 400 } = {}) {
  const since = now - 6 * 3600_000
  const files = []
  const walk = (dir, depth) => {
    let names = []
    try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const d of names) {
      const full = path.join(dir, d.name)
      if (d.isDirectory() && depth < 3) walk(full, depth + 1)
      else if (d.isFile() && /\.(ndjson|log)$/.test(d.name)) {
        try { const st = fs.statSync(full); if (st.mtimeMs >= since) files.push([full, st.mtimeMs]) } catch { /* gone */ }
      }
    }
  }
  walk(folder, 0)
  const found = new Map()
  for (const [file, mtime] of files.sort((a, b) => b[1] - a[1]).slice(0, most)) {
    let seen = writeScans.get(file)
    if (!seen || seen.mtime !== mtime) {
      let text = ''
      try { text = fs.readFileSync(file, 'utf8') } catch { continue }
      const paths = new Set()
      for (const m of text.matchAll(/(?:cannot (?:touch|create|open|remove|mkdir)[^'"\\]*['‘]?|: )(\/[^\s'"\\:]+)['’]?:? Read-only file system/g)) paths.add(m[1])
      seen = { mtime, paths: [...paths] }
      writeScans.set(file, seen)
    }
    // A run's log is named after the run (<run id>.ndjson): the id says whose folder the write was outside of.
    const id = path.basename(file).replace(/\.(ndjson|log)$/, '')
    for (const p of seen.paths) found.set(p, [...(found.get(p) || []), id])
  }
  return [...found].map(([place, ids]) => ({ place, runs: ids.length, ids })).sort((a, b) => b.runs - a.runs)
}

/**
 * Every job's own folder (its worktree) and, for the runs of the last seven hours, the folder each worked in and how it
 * ended: 'went-on' (finished and reported), 'running', or 'ended' (failed, stopped, or finished with nothing said).
 * Read-only from the store; nothing when the store cannot be read.
 */
export async function jobFolders(file, now = Date.now()) {
  const none = { folders: [], runs: new Map() }
  if (!file || !fs.existsSync(file)) return none
  const { DatabaseSync } = await import('node:sqlite')
  let db
  try {
    db = new DatabaseSync(file, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 2000')
    const folders = db.prepare('SELECT cwd FROM workspaces WHERE cwd IS NOT NULL').all().map((r) => path.normalize(String(r.cwd))).filter(Boolean)
    // A live project's main folder is closed to every run the same way: finished work reaches it by landing, not by a write.
    try { folders.push(...db.prepare('SELECT w.cwd FROM project_workspaces w JOIN projects p ON p.id = w.project_id WHERE w.cwd IS NOT NULL AND p.archived_at IS NULL').all().map((r) => path.normalize(String(r.cwd))).filter(Boolean)) } catch { /* an older store: job folders only */ }
    const since = new Date(now - 7 * 3600_000).toISOString()
    const runs = new Map()
    const rows = db.prepare(`SELECT r.id, r.status, r.result_json, w.cwd,
        (SELECT 1 FROM comments c WHERE c.created_by_run_id = r.id AND c.deleted_at IS NULL LIMIT 1) AS spoke
      FROM runs r LEFT JOIN jobs j ON j.id = r.job_id LEFT JOIN workspaces w ON w.id = j.execution_workspace_id WHERE r.started_at >= ?`).all(since)
    for (const r of rows) {
      let said = ''
      try { said = String(JSON.parse(r.result_json || '{}')?.summary || '').trim() } catch { /* no result kept */ }
      const state = ['running', 'queued'].includes(r.status) ? 'running' : r.status === 'succeeded' && (said || r.spoke) ? 'went-on' : 'ended'
      runs.set(String(r.id), { own: r.cwd ? path.normalize(String(r.cwd)) : '', state })
    }
    return { folders: [...new Set(folders)].sort((a, b) => b.length - a.length), runs }
  } catch { return none } finally { try { db?.close() } catch { /* already closed */ } }
}

/**
 * The job's or project's folder that holds `place` and is not the run's own, or ''. A run writes its own job's folder
 * and no other job's, nor a project's main folder, on purpose. `own` is the run's own folder ('' when its job has none);
 * the project's main folder that holds a job's worktree is not that job's own.
 */
export function othersFolder(place, own, folders) {
  const at = path.normalize(String(place))
  for (const f of folders) {
    if (at !== f && !at.startsWith(`${f}${path.sep}`)) continue
    return own && (f === own || f.startsWith(`${own}${path.sep}`)) ? '' : f
  }
  return ''
}

/**
 * The refused writes that count. A write refused in another job's folder or a project's main folder by a run that went
 * on to finish and report lost nothing (a checker that tried to drop a scratch file into the build it checks, then ran
 * it from its own folder), and one by a run still working is not known yet: both are left out. One whose run ended
 * there is kept and marked `others`, since no setting should open that folder. Everything else is kept as it is.
 */
export function writesThatCount(denied, { folders = [], runs = new Map() } = {}) {
  return denied.map((d) => {
    if (!Array.isArray(d.ids) || !d.ids.length || !folders.length) return { ...d, others: false }
    let kept = 0
    let ended = 0
    for (const id of d.ids) {
      const run = runs.get(id)
      if (!run || !othersFolder(d.place, run.own, folders)) { kept += 1; continue }
      if (run.state === 'ended') { kept += 1; ended += 1 }
    }
    return { ...d, runs: kept, others: kept > 0 && ended === kept }
  }).filter((d) => d.runs > 0).sort((a, b) => b.runs - a.runs)
}

export const sandboxProbe = ({ check = () => sandboxHealth({ run: spawnSync }), settings = () => runSettings(dataDir()), refused = () => refusedLayouts(probeFile(dataDir())), lost = () => missingToolRuns(storeFile(dataDir())), writes = () => refusedWrites(), known = () => jobFolders(storeFile(dataDir())) } = {}) => ({
  id: 'sandbox', title: 'Run sandbox',
  run: async () => {
    const title = 'Run sandbox'
    const set = sandboxSettings(settings())
    if (!set.on) return row('sandbox', title, 'needs_setup', 'Runs are not sandboxed: the sandbox is switched off in config/runs.json.', 'Remove "sandbox": { "on": false } from config/runs.json in Botyard\'s home.')
    const got = check()
    if (!got.ok) return row('sandbox', title, process.platform === 'linux' ? 'needs_setup' : 'not_checked', `Runs are NOT sandboxed: ${got.why}. Each bot can read and change everything you can.`, 'On Linux, install bubblewrap (sudo apt install bubblewrap, or your distribution\'s package), then check again.')
    // Runs whose layout this machine's bubblewrap would not build ran as before: said here, with bubblewrap's reason.
    const no = refused()
    if (no.length) return row('sandbox', title, 'needs_setup', `Some runs are NOT sandboxed: bubblewrap cannot build their sandbox here (${no[0].why || 'no reason given'}), so they ran as before. ${no.length} layout${no.length === 1 ? '' : 's'} refused in the last day.`, 'Update bubblewrap, or check that unprivileged user namespaces are allowed on this computer, then check again.')
    const gone = await lost()
    if (gone.length >= 3) return row('sandbox', title, 'needs_setup', `${gone.length} runs in the last six hours stopped because a tool was "not installed" (${flat(gone[0], 90)}). When that tool is installed on this computer, the run's sandbox did not show it.`, 'Check that the tool runs in a shell here; if it does, its folder (or the folder its link points into) is missing from the sandbox: add it to "sandbox": { "read": [...] } in config/runs.json and tell Botyard\'s maintainers.')
    // A place the owner has since opened for writing is fixed: the row clears with the next run, not six hours later.
    const real = (p) => { let at = p; while (at && !fs.existsSync(at)) at = path.dirname(at); try { return fs.realpathSync(at) } catch { return at } }
    const home = os.homedir()
    const opened = [...set.write, ...Object.values(settings()?.sandbox?.tools || {}).flatMap((t) => (Array.isArray(t?.write) ? t.write : []))]
      .map((w) => real(String(w).replace(/^~(?=\/|$)/, home)))
    const denied = writesThatCount(writes().filter((d) => !opened.some((w) => real(d.place) === w || real(d.place).startsWith(`${w}${path.sep}`))), await known())
    const line = (d) => `${homeShort(d.place)} (${d.runs} run${d.runs === 1 ? '' : 's'}${d.others ? ", not the run's own folder" : ''})`
    // Only writes into another job's folder are left: no setting should open that folder, so the hint is about the job, not the config.
    if (denied.length && denied.every((d) => d.others)) return { lines: denied.slice(0, 3).map(line), ...row('sandbox', title, 'needs_setup', `Runs in the last six hours ended at a write into another job's folder or a project's main folder, in ${denied.length} place${denied.length === 1 ? '' : 's'}${denied.length > 3 ? ', the three with the most runs below' : ''}. A run writes only its own job's folder, so what it tried to put there is not saved.`, `Nothing to open in config/runs.json: those folders stay read-only, and finished work reaches main by landing. Open the run's job, see what it could not write, and send it back; a bot writes its own files in its own folder or its run's temporary folder. If one bot keeps doing this, its instructions point it at the wrong place.`) }
    // The places are a list under the sentence (`lines`, the three with the most runs), each path from the home
    // folder on: three whole paths in one sentence was a wall of text that ended mid-path.
    if (denied.length) return { lines: denied.slice(0, 3).map(line), ...row('sandbox', title, 'needs_setup', `Runs in the last six hours were refused a write they needed (Read-only file system) in ${denied.length} place${denied.length === 1 ? '' : 's'}${denied.length > 3 ? ', the three with the most runs below' : ''}. What they made there was lost.`, `If the bot should write there, add the folder to "sandbox": { "write": [...] } in config/runs.json (for one kind of tool, under "tools": { "<tool>": { "write": [...] } }); it applies from the next run. If it should not, its instructions point it at the wrong place.`) }
    return row('sandbox', title, 'ready', `Every run is held by bubblewrap: system read-only, home ${set.home === 'read' ? 'read-only' : 'hidden'}, keys hidden, network ${set.network} by default.${got.gvisor ? ` gVisor is installed${set.gvisor ? ' and used for runs with no network' : ' (switch it on with "gvisor": true)'}.` : ''}`)
  },
})

/** Every project folder the store knows, read-only. */
async function projectFolders(file) {
  if (!fs.existsSync(file)) return []
  const { DatabaseSync } = await import('node:sqlite')
  let db
  try {
    db = new DatabaseSync(file, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 2000')
    return db.prepare('SELECT cwd FROM project_workspaces').all().map((r) => r.cwd).filter(Boolean)
  } catch { return [] } finally { try { db?.close() } catch { /* already closed */ } }
}

/**
 * No project repo signs commits as someone else (engine/git-identity.mjs): a repository's own user.name or user.email
 * that differs from the yard's is what a bot's `git config` left there, and it changes who everyone in that repo
 * commits as, the owner included. No AI: git's own config, read.
 */
export const gitIdentityProbe = ({ folders = () => projectFolders(storeFile(dataDir())), yard = () => yardIdentity() } = {}) => ({
  id: 'git-identity', title: 'Commit identity of the project repos', ms: 10_000,
  run: async () => {
    const title = 'Commit identity of the project repos'
    const who = yard()
    if (!who.email && !who.name) return row('git-identity', title, 'not_checked', 'The yard has no commit identity: your global git user.name and user.email are not set.', 'Set them: git config --global user.name "Your Name" and git config --global user.email "you@example.com" (a GitHub no-reply address keeps yours private).')
    const list = await folders()
    const bad = driftedRepos(list, who)
    const yardText = `${who.name || '(any name)'} <${who.email || 'any address'}>`
    if (!bad.length) return row('git-identity', title, 'ready', `${list.length ? 'No project repo' : 'No project yet'} sets a commit identity other than the yard's, ${yardText}. Bots sign through their run's environment.`)
    const differs = (b) => [b.name && who.name && b.name !== who.name ? `config user.name "${who.name}"` : '', b.email && who.email && b.email.toLowerCase() !== who.email.toLowerCase() ? `config user.email "${who.email}"` : ''].filter(Boolean)
    const fix = bad.map((b) => differs(b).map((c) => `git -C ${b.repo} ${c}`).join(' && ')).join('; ')
    return row('git-identity', title, 'needs_setup', `${bad.length} repo${bad.length === 1 ? '' : 's'} commit${bad.length === 1 ? 's' : ''} as someone else, for everyone working in ${bad.length === 1 ? 'it' : 'them'}: ${bad.map((b) => `${b.repo} (${b.name || who.name} <${b.email || who.email}>)`).join(', ')}. The yard's identity is ${yardText}.`, `Set it back: ${fix}. Bots never need a repo's user.* (they sign through their environment); a setting of a run's own goes in its worktree's config.`)
  },
})

/** The owner's chats whose message has waited: `[{ bot, minutes, why }]`, read-only from the store. */
export async function waitingChats(file, now = Date.now(), { after = 5 * 60_000 } = {}) {
  if (!fs.existsSync(file)) return []
  const { DatabaseSync } = await import('node:sqlite')
  let db
  try {
    db = new DatabaseSync(file, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 2000')
    const rows = db.prepare(`SELECT a.name AS bot, a.status AS status, MIN(w.requested_at) AS since
      FROM wakes w JOIN jobs j ON j.id = json_extract(w.raw, '$.payload.issueId') JOIN agents a ON a.id = w.agent_id
      WHERE w.status = 'queued' AND j.conversation_agent_id IS NOT NULL AND w.requested_at <= ?
        AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.job_id = j.id AND r.status IN ('running', 'queued'))
      GROUP BY a.id`).all(new Date(now - after).toISOString())
    return rows.map((r) => ({ bot: r.bot, minutes: Math.round((now - Date.parse(r.since)) / 60_000), why: r.status === 'paused' ? 'the bot is paused' : '' }))
  } catch { return [] } finally { try { db?.close() } catch { /* already closed */ } }
}

/** What the engine wrote down when it brought this yard over to per-bot project permissions; null when it never had to. */
export async function shapersKept(file) {
  if (!fs.existsSync(file)) return null
  const { DatabaseSync } = await import('node:sqlite')
  let db
  try {
    db = new DatabaseSync(file, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 2000')
    const kept = JSON.parse(db.prepare('SELECT value FROM meta WHERE key = ?').get('upgrade:shape-projects')?.value || 'null')
    return kept && kept.decided ? kept : null
  } catch { return null } finally { try { db?.close() } catch { /* already closed */ } }
}

/** How long the note about the upgrade stays on the checklist. */
export const SHAPERS_SAID_FOR_MS = 7 * 24 * 3600_000

/**
 * Said once, for a week after the upgrade: making and changing projects became a setting on each bot
 * (engine/project-shape.mjs), and these bots kept it because they lead the crew or had done it before.
 * A yard that started with the setting never sees this row.
 */
export const shapersProbe = ({ kept = () => shapersKept(storeFile(dataDir())), now = Date.now } = {}) => ({
  id: 'shape-projects', title: 'Who may shape projects',
  run: async () => {
    const note = await kept()
    const until = note ? Date.parse(note.at) + SHAPERS_SAID_FOR_MS : 0
    if (!note || !(now() < until)) return null
    const why = (k) => (k.leads ? 'leads the crew' : `changed projects ${k.times} time${k.times === 1 ? '' : 's'}`)
    const names = note.kept.slice(0, 4).map((k) => `${k.name} (${why(k)})`).join(', ') + (note.kept.length > 4 ? ` and ${note.kept.length - 4} more` : '')
    const day = new Date(until).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
    return row('shape-projects', 'Who may shape projects', 'ready', `Making and changing projects and their folders is now a setting on each bot. Kept on upgrade: ${names || 'no bot'}. Every other bot asks its lead or you. Change it in a bot's settings, under Projects. This note is shown until ${day}.`)
  },
})

/** Notes for a while after an upgrade, shown after every check. A probe here gives no row once its time is over. */
export const upgradeNotes = () => [shapersProbe()]

/**
 * A word of the owner's in a chat reaches the bot: no message waits unanswered with no run on it. A chat is started
 * beside the bot's own work (engine/runner.mjs), so one that waits means something holds it that should not (a message to the lead bot
 * once waited behind its long plan and nothing said so).
 */
export const chatProbe = ({ waiting = () => waitingChats(storeFile(dataDir())) } = {}) => ({
  id: 'chat', title: 'Your chats with the bots', ms: 5000,
  run: async () => {
    const title = 'Your chats with the bots'
    const list = await waiting()
    if (!list.length) return row('chat', title, 'ready', 'No message of yours waits for a bot: a chat starts beside the bot\'s own work.')
    return row('chat', title, 'needs_setup', `Your message waits with no run on it: ${list.map((c) => `${c.bot} (${c.minutes} min${c.why ? `, ${c.why}` : ''})`).join(', ')}.`,
      'A paused bot answers when it is resumed. Otherwise open the bot\'s runs: the newest says why it did not start (out of its AI\'s allowance, a budget, the sandbox).')
  },
})

/** The overlap rule's numbers from the store, read-only (engine/overlap.mjs `overlapNumbers`), or null when it cannot be read. */
export async function overlapSeen(file, now = Date.now()) {
  if (!fs.existsSync(file)) return null
  const { DatabaseSync } = await import('node:sqlite')
  let db
  try {
    db = new DatabaseSync(file, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 2000')
    return overlapNumbers((sql, ...args) => db.prepare(sql).all(...args), { now, days: 7 })
  } catch { return null } finally { try { db?.close() } catch { /* already closed */ } }
}

/**
 * Two jobs that change the same file (engine/overlap.mjs): how many jobs the rule kept waiting for another, for how
 * long, and how often it was right: the share of guessed files that were changed, and the share of waits where the
 * two jobs did change a file in common. A wait is only worth its time when the two would have met; this row is where
 * that is counted, and it asks for a fix when most waits were for nothing or a job waits past its limit. While the
 * rule only watches (its default) the row says what it would have held.
 */
export const overlapProbe = ({ seen = () => overlapSeen(storeFile(dataDir())), settings = () => runSettings(dataDir()) } = {}) => ({
  id: 'overlap', title: 'Jobs on the same files', ms: 5000,
  run: async () => {
    const title = 'Jobs on the same files'
    const set = overlapSettings(settings())
    if (!set.on && !set.watch) return row('overlap', title, 'not_checked', 'Switched off: two jobs that change the same file may run together, and nothing is counted.', 'To count what the rule would hold, or to have it hold, set "overlap" in config/runs.json in Botyard\'s home (docs/overlap.md).')
    const n = await seen()
    if (!n) return row('overlap', title, 'not_checked', 'The store could not be read, so nothing is known.', 'Check the Store row above.')
    const share = (a, b) => `${a} of ${b}${b ? ` (${Math.round(100 * a / b)}%)` : ''}`
    const guess = n.jobsScored ? ` The guess of what a job would change: ${share(n.right, n.guessed)} guessed files were changed, over ${n.jobsScored} finished job${n.jobsScored === 1 ? '' : 's'}.` : ' No finished job had a guess to score yet.'
    if (!set.on) {
      const met = n.wouldScored ? ` Of ${n.wouldScored} that finished, ${n.wouldRight} did change a file in common with the job they would have waited for.` : ''
      return row('overlap', title, 'ready', `Watching only: no job is held. In seven days the rule would have held ${n.would} job${n.would === 1 ? '' : 's'}.${met}${guess}`)
    }
    const ended = Object.entries(n.ended).map(([how, count]) => `${count} ${{ 'in main': 'when the other job was in main', limit: `at the limit of ${set.waitMinutes} min`, clear: 'when the other job let go of the file' }[how] || how}`).join(', ')
    const words = `${n.waiting ? `${n.waiting} job${n.waiting === 1 ? ' waits' : 's wait'} for another now (the longest ${n.longest} min).` : 'No job waits for another now.'} In seven days ${n.waits} wait${n.waits === 1 ? '' : 's'} ended${n.waits ? `, ${n.minutes} min in all, the longest ${n.longestEnded} min: ${ended}` : ''}.${n.waitsScored ? ` ${share(n.waitsRight, n.waitsScored)} waits were between jobs that did change a file in common.` : ''}${guess}`
    const stuck = n.longest > set.waitMinutes + 10
    const forNothing = n.waitsScored >= 8 && n.waitsRight / n.waitsScored < 0.3
    if (!stuck && !forNothing) return row('overlap', title, 'ready', words)
    return row('overlap', title, 'needs_setup', `${words} ${stuck ? `A job has waited longer than the limit of ${set.waitMinutes} min.` : 'Most waits were for nothing: the jobs changed no file in common.'}`,
      stuck ? 'The engine lets a job go at its limit when it next looks at it: check the Engine row, and that the job\'s bot is not paused.'
        : 'Set "overlap": { "on": false } in config/runs.json in Botyard\'s home to go back to watching only, or raise "confidence" to "sure" (docs/overlap.md).')
  },
})

/** Runs that ended for want of the network since `since`, and wakes that wait: `{ failed, waiting, last }`, read-only. */
export async function offlineRuns(file, now = Date.now(), { within = 6 * 3600_000 } = {}) {
  const none = { failed: 0, waiting: 0, last: '' }
  if (!fs.existsSync(file)) return none
  const { DatabaseSync } = await import('node:sqlite')
  let db
  try {
    db = new DatabaseSync(file, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 2000')
    const got = db.prepare("SELECT COUNT(*) AS n, MAX(finished_at) AS last FROM runs WHERE error_code = 'offline' AND finished_at >= ?").get(new Date(now - within).toISOString())
    const waiting = db.prepare("SELECT COUNT(*) AS n FROM wakes WHERE status = 'queued' AND reason = 'retry_after_offline'").get()
    return { failed: got.n || 0, waiting: waiting.n || 0, last: got.last || '' }
  } catch { return none } finally { try { db?.close() } catch { /* already closed */ } }
}

/**
 * This computer is on the internet. Bots on an AI service cannot run without it, and the engine keeps their runs
 * waiting rather than failing them (engine/reach.mjs); this row says so while it lasts and counts what it cost.
 * A night without Wi-Fi would otherwise end every run that needs the service, with nothing on the page saying why.
 */
export const networkProbe = ({ online = createReach({ keepMs: 0 }), runs = () => offlineRuns(storeFile(dataDir())), now = Date.now } = {}) => ({
  id: 'network', title: 'Internet', ms: 8000,
  run: async () => {
    const title = 'Internet'
    const [up, seen] = await Promise.all([online(), runs()])
    const cost = seen.failed ? ` ${seen.failed} run${seen.failed === 1 ? '' : 's'} ended for want of it in the last six hours, the last ${Math.max(0, Math.round((now() - Date.parse(seen.last)) / 60_000))} min ago; each is started again by itself.` : ''
    if (up) return row('network', title, 'ready', `This computer reaches the internet.${cost}`)
    return row('network', title, 'needs_setup', `This computer does not reach the internet: no name answers.${cost}${seen.waiting ? ` ${seen.waiting} run${seen.waiting === 1 ? ' waits' : 's wait'} for it.` : ''}`,
      'Check the Wi-Fi or the cable. Runs on an AI service wait and start by themselves when it is back; bots that run on this computer alone go on.')
  },
})

/**
 * What the free pace held in the last `within`: wakes still waiting for it (`waiting`, the longest of them in
 * minutes and why), wakes it held that have started since (`started`, with the minutes they waited in all and the
 * longest), and the two endings this replaced: runs that slept inside the run and ended held (`asleep`, with their
 * run-hours), and runs that ended because no free model answered (`noModel`), with the wakes that rest after such
 * an ending instead of asking the same models again (`resting`, the longest in minutes). Read-only.
 */
export async function paceWaits(file, now = Date.now(), { within = 24 * 3600_000 } = {}) {
  const none = { waiting: 0, longest: 0, why: '', started: 0, waited: 0, longestStarted: 0, asleep: 0, asleepHours: 0, noModel: 0, resting: 0, restingLongest: 0 }
  if (!fs.existsSync(file)) return none
  const { DatabaseSync } = await import('node:sqlite')
  const minutes = (from, to) => Math.max(0, Math.round((to - Date.parse(from)) / 60_000))
  let db
  try {
    db = new DatabaseSync(file, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 2000')
    const since = new Date(now - within).toISOString()
    const out = { ...none }
    // A wake older than a week is not read: the pace holds for hours, not weeks.
    const held = db.prepare(`SELECT status, json_extract(raw, '$.paceHold.since') AS since, json_extract(raw, '$.paceHold.until') AS until, json_extract(raw, '$.paceHold.why') AS why, json_extract(raw, '$.paceHold.for') AS waitsFor
      FROM wakes WHERE requested_at >= ? AND json_extract(raw, '$.paceHold.since') IS NOT NULL ORDER BY since`).all(new Date(now - 7 * 24 * 3600_000).toISOString())
    for (const wake of held) {
      if (wake.status === 'queued' && !wake.until && wake.waitsFor === 'model') {
        // It rests after a "no free model" ending (free-pace.mjs modelRest), which is not the pace's hold.
        out.resting += 1
        out.restingLongest = Math.max(out.restingLongest, minutes(wake.since, now))
      } else if (wake.status === 'queued' && !wake.until) {
        out.waiting += 1
        const waited = minutes(wake.since, now)
        if (waited >= out.longest) { out.longest = waited; out.why ||= wake.why || '' }
      } else if (wake.until && wake.until >= since && wake.waitsFor !== 'model') {
        const waited = minutes(wake.since, Date.parse(wake.until))
        out.started += 1
        out.waited += waited
        out.longestStarted = Math.max(out.longestStarted, waited)
      }
    }
    const asleep = db.prepare("SELECT COUNT(*) AS n, SUM((julianday(finished_at) - julianday(started_at)) * 24) AS hours FROM runs WHERE error_code = 'pace_hold' AND finished_at >= ?").get(since)
    out.asleep = asleep.n || 0
    out.asleepHours = Math.round((asleep.hours || 0) * 10) / 10
    out.noModel = db.prepare('SELECT COUNT(*) AS n FROM runs WHERE error_code = ? AND finished_at >= ?').get(NO_FREE_MODEL, since).n || 0
    return out
  } catch { return none } finally { try { db?.close() } catch { /* already closed */ } }
}

/**
 * A free run that the pace holds waits as a queued wake and costs nothing (engine/free-pace.mjs). This row counts
 * the wakes held and for how long, and is not ready when a run still slept inside itself and ended held: in the
 * week to 11 Dec 2026 that was 194 runs and 146 run-hours booked as failures, and nothing on the page counted it.
 */
export const paceProbe = ({ waits = () => paceWaits(storeFile(dataDir())) } = {}) => ({
  id: 'free-pace', title: 'Free runs and the pace', ms: 5000,
  run: async () => {
    const title = 'Free runs and the pace'
    const seen = await waits()
    const s = (n) => (n === 1 ? '' : 's')
    const now = seen.waiting ? `The free pace holds ${seen.waiting} wake${s(seen.waiting)}, the longest for ${seen.longest} min${seen.why ? ` (${flat(seen.why, 160)})` : ''}; they stay queued and no run is spent.` : 'No wake waits for the free pace.'
    const day = seen.started ? ` In the last 24 hours ${seen.started} held wake${s(seen.started)} started after waiting ${seen.waited} min in all (longest ${seen.longestStarted} min).` : ''
    const noModel = seen.noModel ? ` ${seen.noModel} run${s(seen.noModel)} ended because no free model answered; ${seen.noModel === 1 ? 'it is' : 'they are'} not counted against the bot.` : ''
    const resting = seen.resting ? ` ${seen.resting} wake${s(seen.resting)} wait${seen.resting === 1 ? 's' : ''} for a free model after such an ending, the longest for ${seen.restingLongest} min; no run is spent asking again.` : ''
    if (!seen.asleep) return row('free-pace', title, 'ready', `${now}${day}${noModel}${resting}`)
    return row('free-pace', title, 'needs_setup', `${seen.asleep} free run${s(seen.asleep)} slept inside the run and ended held by the pace in the last 24 hours (${seen.asleepHours} run-hours). ${now}${day}${noModel}${resting}`,
      'The engine asks the pace before it makes a free run; a run that still waits inside itself was started another way, or by an engine from before this check. Restart Botyard\'s engine so it runs the current one.')
  },
})

/** What the breaker (engine/breaker.mjs) holds and did: `{ stopped: [{ job, runs, hours }], day: { stopped, skipped, restarted } }`, read-only. */
export async function breakerState(file, now = Date.now(), { within = 24 * 3600_000 } = {}) {
  const none = { stopped: [], day: { stopped: 0, skipped: 0, restarted: 0 } }
  if (!fs.existsSync(file)) return none
  const { DatabaseSync } = await import('node:sqlite')
  let db
  try {
    db = new DatabaseSync(file, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 2000')
    const stopped = db.prepare("SELECT identifier AS job, json_extract(raw, '$.breaker.at') AS at, json_extract(raw, '$.breaker.runs') AS runs FROM jobs WHERE status = 'blocked' AND json_extract(raw, '$.breaker.at') IS NOT NULL ORDER BY at").all()
      .map((r) => ({ job: r.job, runs: r.runs || 0, hours: Math.max(0, Math.round((now - Date.parse(r.at)) / 3_600_000)) }))
    const day = { ...none.day }
    for (const r of db.prepare("SELECT action, COUNT(*) AS n FROM activity WHERE created_at >= ? AND action IN ('breaker.stopped', 'breaker.skipped', 'breaker.restarted') GROUP BY action").all(new Date(now - within).toISOString())) day[r.action.slice(8)] = r.n
    return { stopped, day }
  } catch { return none } finally { try { db?.close() } catch { /* already closed */ } }
}

/**
 * No job is run again and again without anything changing. The engine stops such a job and does not start a wake
 * that brings nothing new (engine/breaker.mjs); this row names what it holds, so a stopped job never sits unseen.
 */
export const breakerProbe = ({ state = () => breakerState(storeFile(dataDir())) } = {}) => ({
  id: 'breaker', title: 'Jobs that run without changing anything', ms: 5000,
  run: async () => {
    const title = 'Jobs that run without changing anything'
    const { stopped, day } = await state()
    const saved = day.skipped ? ` In the last day ${day.skipped} wake${day.skipped === 1 ? '' : 's'} that brought nothing new started no run.` : ''
    const again = day.restarted ? ` ${day.restarted} stopped job${day.restarted === 1 ? '' : 's'} started again on news.` : ''
    if (!stopped.length) return row('breaker', title, 'ready', `No job is stopped for running without changing anything.${saved}${again}`)
    const names = stopped.slice(0, 8).map((j) => `${j.job} (${j.runs} run${j.runs === 1 ? '' : 's'}, ${j.hours} h ago)`).join(', ')
    return row('breaker', title, 'needs_setup', `${stopped.length} job${stopped.length === 1 ? ' is' : 's are'} stopped because the last runs changed nothing: ${names}${stopped.length > 8 ? ', and more' : ''}.${saved}${again}`,
      'Open the job and read its last note. Write on it what is missing, set it to todo, or give it to another bot: it starts again by itself. The limit is "breaker" in config/runs.json.')
  },
})

/** The crew as the store has it, read-only: [{ name, adapterType, adapterConfig }]. Retired and removed bots are left out. */
export async function botsIn(file) {
  if (!fs.existsSync(file)) return []
  const { DatabaseSync } = await import('node:sqlite')
  let db
  try {
    db = new DatabaseSync(file, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 2000')
    return db.prepare('SELECT raw FROM agents').all().map((r) => { try { return JSON.parse(r.raw) } catch { return null } })
      .filter((a) => a && a.status !== 'terminated').map((a) => ({ name: String(a.name || ''), adapterType: a.adapterType || '', adapterConfig: a.adapterConfig || {} }))
  } catch { return [] } finally { try { db?.close() } catch { /* already closed */ } }
}

/**
 * What keeps a bot's run from acting as the owner, said as it is on this computer (engine/key-rules.mjs): whether the
 * owner key is hidden from bots, whether Botyard's keys and settings folders are, and whether the map's port can tell
 * a bot's run from the owner. Each answer starts with Yes, Only by the tool's own rules, or No. A row is green only
 * for Yes; on a system where nothing can be set up to change the answer it is shown as not checked, with the answer
 * in words. The owner key is in a file only when the service was started with BOTYARD_OWNER_KEY=file (or the engine
 * by itself): the file being there is what a run could read, so that is what is looked at.
 */
const ANSWERS = { yes: 'Yes', tool: 'Only by the tool\'s own rules', no: 'No' }
export const ownerKeyProbe = ({
  platform = process.platform, place = () => (fs.existsSync(path.join(keysDir(), OWNER_KEY_FILE)) ? 'file' : 'memory'), check = () => sandboxHealth({ run: spawnSync }), settings = () => runSettings(dataDir()),
  bots = () => botsIn(storeFile(dataDir())), codexOf = (bot) => codexHeld(bot.adapterConfig?.command || 'codex', guardedPlaces(dataDir()), { file: codexProbeFile(dataDir()), writable: codexWritableRoots(bot.adapterConfig || {}) }),
  hides = () => refusedHides(probeFile(dataDir())), memory = () => memoryOf(platform),
} = {}) => ({
  id: 'owner-key', title: 'The owner key is hidden from bots', ms: 12_000,
  run: async () => {
    const set = settings() || {}
    const standing = keysStanding({
      // bubblewrap that started for the check but could not hide the keys from a run in the last day does not count.
      platform, place: place(), memory: memory(), bwrap: check().ok && !hides().length, hidden: sandboxSettings(set).on || set.hide !== false,
      bots: await bots(), codexOf: (bot) => (bot.adapterType === 'codex_local' ? codexOf(bot) : null),
    })
    const state = (part, fixable) => (part.answer === 'yes' ? 'ready' : fixable ? 'needs_setup' : 'not_checked')
    const said = (id, title, part, fixable) => ({ ...row(id, title, state(part, fixable), part.detail, part.fix), answer: ANSWERS[part.answer] })
    const onLinux = platform === 'linux'
    return [
      // The key in a file is the owner's own choice, which the owner can take back on any system.
      said('owner-key', 'The owner key is hidden from bots', standing.owner, true),
      said('bot-keys', 'Botyard\'s keys and settings are hidden from bots', standing.folders, onLinux),
      said('map-port', 'The map\'s port tells a bot\'s run from you', standing.port, false),
    ]
  },
})

/**
 * The bots' instructions and settings, and the projects' records, as the crew's daily check left them
 * (crew/instruction-check.py, no AI): how many lines have gone stale, and the three worst. The check's own file is read;
 * nothing is run here. A result older than three days is not a result.
 */
export const instructionsProbe = ({ file = () => path.join(crewDir(), 'instruction-check.json'), now = Date.now } = {}) => ({
  id: 'instructions', title: 'Bot instructions and settings',
  run: async () => {
    const title = 'Bot instructions and settings'
    const how = 'The helper instruction-check runs daily (Routines, Helpers), or run it now: python3 crew/instruction-check.py.'
    let kept
    try { kept = JSON.parse(fs.readFileSync(file(), 'utf8')) } catch { return row('instructions', title, 'not_checked', 'The instruction check has not run yet.', how) }
    const age = now() - Number(kept.at || 0) * 1000
    if (!(age < 3 * 86_400_000)) return row('instructions', title, 'not_checked', `The instruction check last ran ${ago(age)}.`, how)
    const count = Number(kept.count) || 0
    const bots = (kept.sizes || []).length
    if (!count) return row('instructions', title, 'ready', `Checked ${ago(age)}: nothing stale in the instructions and settings of ${bots} bot${bots === 1 ? '' : 's'} or in the projects' records.`)
    const kinds = Object.entries(kept.kinds || {}).sort((a, b) => b[1] - a[1]).map(([kind, n]) => `${n} ${kind}`).join(', ')
    return { ...row('instructions', title, 'needs_setup', `${count} stale line${count === 1 ? '' : 's'} in the bots' instructions, their settings and the projects' records (${kinds}). The worst:`,
      'Each line names the file and the line to fix. The lead gets them all as one job, at most once a week; python3 crew/instruction-check.py prints them now.'),
    lines: (kept.worst || []).slice(0, 3) }
  },
})

/** The landing numbers from the store, read-only (engine/landing-time.mjs `landingNumbers`), or null when it cannot be read. */
export async function landingSeen(file, now = Date.now()) {
  if (!fs.existsSync(file)) return null
  const { DatabaseSync } = await import('node:sqlite')
  let db
  try {
    db = new DatabaseSync(file, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 2000')
    return landingNumbers((sql, ...args) => db.prepare(sql).all(...args), { now, days: 7 })
  } catch { return null } finally { try { db?.close() } catch { /* already closed */ } }
}

/**
 * First run to main (docs/landing.md): how long a request took from its builder's first run until its work was in
 * main, the median and the worst of seven days, and what stands between finished work and main now. It asks for a
 * fix when a landing has waited over an hour on the project's folder, when main fails its own tests under the work
 * that lands, or when work is done and has not been in main for a day. Finished means in main.
 */
export const landingProbe = ({ seen = () => landingSeen(storeFile(dataDir())) } = {}) => ({
  id: 'landing', title: 'First run to main', ms: 5000,
  run: async () => {
    const title = 'First run to main'
    const n = await seen()
    if (!n) return row('landing', title, 'not_checked', 'The store could not be read, so nothing is known.', 'Check the Store row above.')
    const many = (count, one, more = `${one}s`) => `${count} ${count === 1 ? one : more}`
    const tries = n.tries.landed + n.tries.waited + n.tries.sentBack
    const took = n.reached
      ? `In seven days ${many(n.reached, 'request')} reached main: from first run to main, median ${spanWords(n.medianMinutes)}, worst ${spanWords(n.worst.minutes)}${n.worst.job ? ` (${n.worst.job})` : ''}.`
      : 'No request on a track reached main in seven days.'
    const landings = tries ? ` The landing step was tried ${many(tries, 'time')}: ${n.tries.landed} merged, ${n.tries.sentBack} went back to the builder, ${n.tries.waited} waited for a reason not in the work.` : ''
    const held = n.waiting.filter((w) => w.minutes >= 60)
    const late = n.notInMain.count && n.notInMain.oldestMinutes >= 1440
    const waits = n.waiting.length ? ` ${many(n.waiting.length, 'landing waits', 'landings wait')} now: ${n.waiting.slice(0, 4).map((w) => `${w.job || w.title}${w.project ? ` (${w.project})` : ''}, ${spanWords(w.minutes)}, ${w.why === 'main' ? 'main fails its own check' : w.why === 'repository' ? 'Botyard runs no git in the project\'s folder yet' : `the project's folder is in the way${w.files.length ? `: ${w.files.slice(0, 3).join(', ')}` : ''}`}`).join('; ')}.` : ''
    const red = n.redMain.length ? ` Main fails its own tests in ${n.redMain.map((r) => r.project || 'a project').join(', ')}: work that adds no failure still lands there.` : ''
    const open = n.notInMain.count ? ` ${many(n.notInMain.count, 'request is', 'requests are')} done and not in main, the oldest for ${spanWords(n.notInMain.oldestMinutes)}.` : ''
    const words = `${took}${landings}${waits}${red}${open}`
    if (!held.length && !n.redMain.length && !late) return row('landing', title, 'ready', words)
    const fix = [
      held.some((w) => w.why === 'repository') ? 'The project\'s page says why no git runs there. A repository that waits for your yes is accepted there; the landing goes on by itself at its next try.' : '',
      held.some((w) => !['main', 'repository'].includes(w.why)) ? `Commit or discard the changes named above in the project's folder (git status there shows them); the landing goes on by itself at its next try.` : '',
      n.redMain.length || held.some((w) => w.why === 'main') ? `Fix main's own tests: ${n.redMain.map((r) => r.summary.split('Not pushed. ')[1] || r.summary).join(' ').slice(0, 500) || 'the waiting landing names them'}` : '',
      late ? 'Open Work, "Done, not in main": each one says which commit is missing from main.' : '',
    ].filter(Boolean).join(' ')
    return row('landing', title, 'needs_setup', words, fix)
  },
})

/**
 * The crew's script links point at the checkout Botyard runs from. A run that installs from its job's folder takes
 * them; the service puts them back within seconds (lib/crew-links.mjs) and this row counts how often it had to.
 */
export const crewLinksProbe = ({ seen = () => crewLinksSeen() } = {}) => ({
  id: 'crew-links', title: "The crew's scripts", ms: 5000,
  run: async () => {
    const title = "The crew's scripts"
    const n = seen()
    const count = n.heals.reduce((sum, h) => sum + (Number(h.count) || 0), 0)
    const last = n.heals[n.heals.length - 1]
    const healed = n.heals.length
      ? ` In seven days they were put back ${n.heals.length} time${n.heals.length === 1 ? '' : 's'} (${count} link${count === 1 ? '' : 's'}), last from ${homeShort((last.from || [])[0] || 'a folder that is gone')}: a run installed the crew from its job's folder.`
      : ''
    if (n.wrong.length) {
      return row('crew-links', title, 'needs_setup', `${n.wrong.length} of the crew's script links point at ${n.wrong[0].why === 'gone' ? 'nothing' : "a job's folder"} (${n.wrong.slice(0, 4).map((w) => w.name).join(', ')}) and could not be put back.${healed}`,
        `Run ${homeShort(path.join(n.source, 'install.sh'))} and look at who owns the crew's folder.`)
    }
    if (n.other.length) {
      return row('crew-links', title, 'needs_setup', `${n.other.length} of the crew's script links point at another copy of Botyard (${homeShort(path.dirname(n.other[0].to))}), not at the one this service runs from (${homeShort(n.source)}): bots and helpers run that copy's scripts.${healed}`,
        `If that is not meant, run ${homeShort(path.join(n.source, 'install.sh'))}.`)
    }
    if (!n.looked) return row('crew-links', title, 'ready', "The crew's folder holds no links to this checkout's scripts (a copy, or not installed yet), so there is nothing to watch.")
    return row('crew-links', title, 'ready', `All ${n.looked} links in the crew's folder point at the scripts of the checkout this service runs from.${healed}`)
  },
})

/**
 * The yard's GitHub issues (docs/issue-to-pr.md): how many are open, how many have a job, and why any has none. Read
 * from what the timer's last pass saw, so a page load never asks GitHub.
 */
export const githubIssuesProbe = ({ read = () => issuesHealth() } = {}) => ({
  id: 'github-issues', title: 'GitHub issues', ms: 5000,
  run: async () => read(),
})

/** Project folders Botyard runs no git in: a repository there waits for the owner's yes, or is damaged or gone (docs/projects.md). */
export const repositoriesProbe = ({ list = () => waitingRepositories() } = {}) => ({
  id: 'repositories', title: 'Whose repositories the projects use',
  run: async () => {
    const title = 'Whose repositories the projects use'
    const held = await list()
    if (!held.length) return row('repositories', title, 'ready', 'Every project repository is one you brought or accepted. Botyard runs no git in one a run may have made.')
    return { lines: held.slice(0, 5).map((r) => `${r.project}: ${r.folder}`), ...row('repositories', title, 'needs_setup',
      `Botyard runs no git in ${held.length} project folder${held.length === 1 ? '' : 's'}. ${held[0].words}`,
      held.some((r) => r.state === 'waiting') ? 'Open the project named here, on the PC or the phone, look at what the repository would run, and accept it if it is yours.' : held[0].state === 'unreadable' ? 'Put the file named here back from a backup, or move it away and restart Botyard.' : 'Put the repository back or repair it. Git goes on by itself.') }
  },
})

/** Every probe, in the order the checklist shows them. */
/**
 * The yard as a whole is working: the last hour's runs against the jobs in bots' hands (lib/standing-still.mjs).
 * Every other row looks at one part; this one is not ready when all of them read fine and nothing moves.
 */
export const movingProbe = ({ seen = () => standingHealth() } = {}) => ({
  id: 'moving', title: 'The crew is working',
  run: async () => { const n = seen(); return row('moving', 'The crew is working', n.state, n.detail, n.fix) },
})

export const defaultProbes = () => [engineProbe(), storeProbe(), timetableProbe(), movingProbe(), networkProbe(), paceProbe(), doorProbe(), edgeProbe(), awayProbe(), aiProbe(), freeProbe(), keysProbe(), sandboxProbe(), crewLinksProbe(), ownerKeyProbe(), gitIdentityProbe(), repositoriesProbe(), chatProbe(), landingProbe(), githubIssuesProbe(), overlapProbe(), instructionsProbe(), breakerProbe(), diskProbe(), storageProbe(), loadProbe(), memoryProbe()]

// ── running them ────────────────────────────────────────────────────────────────────

/** One probe, with its time limit: a probe that throws or hangs is a row that says so. */
async function runProbe(probe, at) {
  const ms = probe.ms || PROBE_MS
  let timer
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve('late'), ms); timer.unref?.() })
  let out
  try {
    out = await Promise.race([Promise.resolve().then(() => probe.run()), late])
  } catch (err) {
    out = row(probe.id, probe.title || probe.id, 'needs_setup', `The check failed: ${flat(err?.message || err, 200)}`, 'Check again. If it fails again, the service\'s log may say more.')
  } finally { clearTimeout(timer) }
  if (out === 'late') out = row(probe.id, probe.title || probe.id, 'needs_setup', `No answer within ${Math.round(ms / 1000)} seconds.`, 'Check again. A check that keeps taking this long points at what is slow.')
  const rows = (Array.isArray(out) ? out : out ? [out] : []).filter((r) => r && STATES.includes(r.state))
  return rows.map((r) => ({ id: String(r.id), title: String(r.title), state: r.state, detail: shown(r.detail, 400), fix: r.state === 'ready' ? '' : shown(r.fix, 400), checkedAt: r.state === 'not_checked' && !r.answer ? null : at, ...(r.answer ? { answer: flat(r.answer, 60) } : {}), ...(Array.isArray(r.lines) && r.lines.length ? { lines: r.lines.slice(0, 3).map((line) => shown(line, 320)) } : {}) }))
}

/**
 * A checklist over these probes. `rows()` is the kept list (asked again once a minute old),
 * `check()` asks every probe now, `ready()` answers fast from the three core rows.
 */
export function createHealth({ probes = [...defaultProbes(), ...upgradeNotes()], keepMs = KEEP_MS, now = Date.now } = {}) {
  let kept = null
  let running = null
  let core = null
  let coreRunning = null
  const all = () => {
    if (running) return running
    const at = now()
    running = Promise.all(probes.map((probe) => runProbe(probe, at))).then((lists) => {
      const rows = lists.flat()
      kept = { at, rows }
      core = { at, ready: coreReady(rows) }
      return kept
    }).finally(() => { running = null })
    return running
  }
  const coreReady = (rows) => CORE.every((id) => rows.some((r) => r.id === id && r.state === 'ready'))
  const view = (k) => ({ ready: coreReady(k.rows), checkedAt: k.at, rows: k.rows })
  return {
    async rows() {
      if (!kept || now() - kept.at > keepMs) await all()
      return view(kept)
    },
    async check() { await (running || Promise.resolve()); return view(await all()) },
    /** True only when the engine, the store and the timetable answered: kept briefly, never waits long. */
    async ready({ waitMs = 500 } = {}) {
      if (!core || now() - core.at > CORE_KEEP_MS) {
        if (!coreRunning) {
          const at = now()
          coreRunning = Promise.all(probes.filter((p) => p.core).map((p) => runProbe(p, at)))
            .then((lists) => { core = { at, ready: coreReady(lists.flat()) } })
            .finally(() => { coreRunning = null })
        }
        let timer
        await Promise.race([coreRunning, new Promise((resolve) => { timer = setTimeout(resolve, waitMs); timer.unref?.() })])
        clearTimeout(timer)
      }
      return core ? core.ready : false
    },
  }
}

let current = null
/** This process's checklist, made on first use; a test hands in its own. */
export const health = () => (current ||= createHealth())
export function useHealth(made) { current = made }
