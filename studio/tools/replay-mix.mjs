#!/usr/bin/env node
/**
 * Replay a request mix against a running Botyard and print what each path cost.
 *
 *   node tools/replay-mix.mjs --mix tools/mixes/sample.json --seconds 180
 *   node tools/replay-mix.mjs --from http://127.0.0.1:5274 --page http://127.0.0.1:5374 --engine http://127.0.0.1:3310
 *                                 the mix the service in use recorded in its last hour, asked of a copy on other ports
 *   node tools/replay-mix.mjs --mix my.json --serial 5                         each ask alone, five times: its own cost
 *
 * A mix is a list of asks, each with the door it goes to and how often it is made:
 *
 *   { "asks": [
 *     { "door": "engine", "method": "GET", "path": "/api/companies/:company/issues?limit=100000", "every": 60, "who": "script:health" },
 *     { "door": "page",   "path": "/api/studio", "every": 5, "who": "page" },
 *     { "door": "phone",  "path": "/v1/live", "hold": true, "who": "phone" } ] }
 *
 * `every` is seconds between asks (or `perHour`); `hold` keeps one stream open for the whole replay (the phone's
 * live line). In a path, `:company`, `:bot`, `:job`, `:run`, `:chat`, `:project` and `:workspace` are filled in from the yard that is asked,
 * `:id` with the job's id, and `:time` with the time a day ago.
 *
 * It asks at the real rate (`--speed 2` is twice as fast), every ask on its own clock as the real callers are,
 * and prints per path: how many, how long the service held each answer, and how much of the replay that was.
 * With `--pid` (or a service on this computer whose port it can find the owner of) it also prints the share of
 * one processor the service used while the replay ran, which is the number that matters.
 *
 * Reads only, unless `--writes` is given: an ask that changes something (any method but GET) is left out and said.
 * Point it at a copy of a yard, not at the yard in use: the asks are real, and they cost what they cost. A copy is
 * the store file copied to another home (`BOTYARD_HOME`), served with `BOTYARD_ENGINE_RUNS=off` on other ports.
 * `--from` with the doors of the yard it was recorded from is refused unless `--here` says it is meant.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const DOORS = { page: 'http://127.0.0.1:5274', engine: 'http://127.0.0.1:3210', phone: 'http://127.0.0.1:5288' }

export function options(argv) {
  const out = { seconds: 120, speed: 1, serial: 0, writes: false, here: false, doors: { ...DOORS }, keys: '', phoneToken: '', pid: 0, json: '', mix: '', from: '' }
  for (let i = 0; i < argv.length; i++) {
    const [flag, value] = [argv[i], argv[i + 1]]
    const take = () => { i++; return value }
    if (flag === '--mix') out.mix = take()
    else if (flag === '--from') out.from = take()
    else if (flag === '--seconds') out.seconds = Number(take())
    else if (flag === '--speed') out.speed = Number(take())
    else if (flag === '--serial') out.serial = Number(take())
    else if (flag === '--writes') out.writes = true
    else if (flag === '--here') out.here = true
    else if (flag === '--page' || flag === '--engine' || flag === '--phone') out.doors[flag.slice(2)] = String(take()).replace(/\/+$/, '')
    else if (flag === '--keys') out.keys = take()
    else if (flag === '--phone-token') out.phoneToken = take()
    else if (flag === '--pid') out.pid = Number(take())
    else if (flag === '--json') out.json = take()
    else throw new Error(`Unknown option ${flag}`)
  }
  if (!out.mix && !out.from) throw new Error('Name a mix: --mix <file.json>, or --from <the service\'s address> for the one it recorded')
  if (!(out.seconds > 0) || !(out.speed > 0)) throw new Error('--seconds and --speed are numbers above zero')
  // The recorded hour of a yard asked of that same yard doubles its load: only when that is meant.
  if (out.from && !out.here && out.from.replace(/\/+$/, '') === out.doors.page) throw new Error('That asks the yard in use its own hour again. Name a copy\'s doors (--page, --engine, --phone), or give --here to do it anyway')
  return out
}

/** Seconds between two asks of one entry, from `every` or `perHour`; 0 when it says neither. */
export const gapOf = (ask) => (ask.every > 0 ? Number(ask.every) : ask.perHour > 0 ? 3600 / Number(ask.perHour) : 0)

/** The asks of a mix that can be replayed, and the ones left out with the reason. */
export function plan(mix, { writes = false } = {}) {
  const asks = []
  const left = []
  for (const raw of mix?.asks || []) {
    const ask = { door: 'engine', method: 'GET', who: '', ...raw, method: String(raw.method || 'GET').toUpperCase() }
    if (!DOORS[ask.door]) left.push({ ask, why: `no door called ${ask.door}` })
    else if (typeof ask.path !== 'string' || !ask.path.startsWith('/')) left.push({ ask, why: 'no path' })
    else if (ask.method !== 'GET' && !writes) left.push({ ask, why: 'it changes something (give --writes to send it, to a copy of a yard only)' })
    else if (!ask.hold && !gapOf(ask)) left.push({ ask, why: 'it does not say how often (every, perHour or hold)' })
    else asks.push(ask)
  }
  return { asks, left }
}

/** A path with its `:names` filled in. A name the yard has nothing for stays, and the ask then fails in the open. */
export function fill(pathname, names) {
  return pathname.replace(/:(company|bot|job|run|chat|workspace|project|id|time|code|pass)\b/g, (all, name) => (names[name] ? encodeURIComponent(names[name]) : all))
}

/** When each ask is first made: spread over its own gap by its place in the list, so a replay is the same twice. */
export function firstAt(ask, index, speed = 1) {
  const gap = gapOf(ask) / speed
  return gap ? ((index * 0.618033988749895) % 1) * Math.min(gap, 30 / speed) : 0
}

/** One row per ask, the most time held first. `seconds` is how long the replay ran. */
export function table(rows, seconds) {
  const sorted = [...rows].sort((a, b) => b.ms - a.ms)
  const total = sorted.reduce((sum, r) => sum + r.ms, 0)
  const lines = ['  held s  share   asks  failed   avg ms   max ms      MB  door    who                   path']
  for (const r of sorted) {
    lines.push([
      (r.ms / 1000).toFixed(1).padStart(8), `${total ? Math.round((r.ms / total) * 100) : 0}%`.padStart(6), String(r.n).padStart(6), String(r.failed).padStart(7),
      (r.n ? r.ms / r.n : 0).toFixed(0).padStart(8), r.max.toFixed(0).padStart(8), (r.bytes / 1e6).toFixed(1).padStart(7), ` ${r.door.padEnd(7)}`, (r.who || '').slice(0, 21).padEnd(21), `${r.method === 'GET' ? '' : `${r.method} `}${r.path}`,
    ].join(' '))
  }
  lines.push(`  ${(total / 1000).toFixed(1)} s of answers held in ${seconds.toFixed(0)} s. Answers overlap, so this is not the processor's time: the service's share is below.`)
  return lines.join('\n')
}

// ── asking ──────────────────────────────────────────────────────────────────────────

const readKey = (dir, name) => { try { return fs.readFileSync(path.join(dir, name), 'utf8').trim() } catch { return '' } }

/**
 * What each door is sent to say who is calling: the phone's token for its door; for the engine the scripts' key
 * with the script's name, or the owner's key for the owner's and the bots' asks where the yard keeps it in a file.
 * A yard that keeps the owner's key in the service alone is asked everything as a script called `replay`.
 */
export function headersFor(ask, opts, keys) {
  if (ask.door === 'phone') return opts.phoneToken ? { Authorization: `Bearer ${opts.phoneToken}` } : {}
  if (ask.door !== 'engine') return {}
  const script = /^script:(.+)$/.exec(ask.who || '')?.[1]
  if (keys.scripts && (script || !keys.owner)) return { 'X-Botyard-Key': keys.scripts, 'X-Botyard-Script': (script || 'replay').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 60) || 'replay' }
  return keys.owner ? { 'X-Botyard-Key': keys.owner } : {}
}

async function askOnce(ask, url, headers, signal) {
  const started = performance.now()
  let bytes = 0
  let ok = false
  try {
    const res = await fetch(url, { method: ask.method, headers: { ...headers, ...(ask.body ? { 'Content-Type': 'application/json' } : {}) }, body: ask.body ? JSON.stringify(ask.body) : undefined, signal })
    for await (const chunk of res.body || []) bytes += chunk.length
    ok = res.status < 400
  } catch { /* counted as failed */ }
  return { ms: performance.now() - started, bytes, ok }
}

/** Processor time a process has used so far, in ms, from /proc (Linux); null elsewhere. */
export function cpuMs(pid) {
  try {
    const fields = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /, '').split(' ')
    return ((Number(fields[11]) + Number(fields[12])) * 1000) / 100
  } catch { return null }
}

/** The process listening on a port of this computer, or 0. */
function pidOnPort(address) {
  try {
    const port = new URL(address).port
    const out = execFileSync('ss', ['-Htlnp', `sport = :${port}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    return Number(/pid=(\d+)/.exec(out)?.[1]) || 0
  } catch { return 0 }
}

/** The yard's own ids for the `:names` in a mix's paths. */
async function namesOf(opts, keys) {
  const head = headersFor({ door: 'engine' }, opts, keys)
  const get = async (p) => { try { const r = await fetch(`${opts.doors.engine}/api${p}`, { headers: head }); return r.ok ? await r.json() : null } catch { return null } }
  const companies = await get('/companies')
  const company = (companies || []).find((c) => c.status === 'active')?.id || companies?.[0]?.id || ''
  if (!company) return { time: new Date(Date.now() - 24 * 3600 * 1000).toISOString() }
  const [agents, jobs, runs, chats, done, projects] = await Promise.all([get(`/companies/${company}/agents`), get(`/companies/${company}/issues?status=in_progress,todo,blocked,in_review&limit=20`), get(`/companies/${company}/heartbeat-runs?limit=1`), get(`/companies/${company}/chats`), get(`/companies/${company}/issues?status=done&limit=200`), get(`/companies/${company}/projects`)])
  const job = jobs?.[0]
  const workspace = [...(jobs || []), ...(done || [])].find((j) => j.executionWorkspaceId)?.executionWorkspaceId || ''
  return { company, bot: agents?.[0]?.id || '', job: job?.id || '', id: job?.id || '', code: job?.identifier || '', run: runs?.[0]?.id || '', chat: chats?.[0]?.id || '', project: job?.projectId || projects?.[0]?.id || '', workspace, time: new Date(Date.now() - 24 * 3600 * 1000).toISOString() }
}

export async function replay(mix, opts, { log = console.log } = {}) {
  const keysDir = opts.keys || path.join(process.env.BOTYARD_HOME || path.join(os.homedir(), '.botyard'), 'keys')
  const keys = { owner: readKey(keysDir, 'engine-owner.key'), scripts: readKey(keysDir, 'engine-scripts.key') }
  const { asks, left } = plan(mix, { writes: opts.writes })
  for (const { ask, why } of left) log(`left out: ${ask.method || 'GET'} ${ask.path}: ${why}`)
  const names = await namesOf(opts, keys)
  const rows = asks.map((ask) => ({ door: ask.door, method: ask.method, path: ask.path, who: ask.who, n: 0, failed: 0, ms: 0, max: 0, bytes: 0 }))
  const urlOf = (ask) => `${opts.doors[ask.door]}${fill(ask.path, names)}`
  const book = (row, got) => { row.n++; row.ms += got.ms; row.max = Math.max(row.max, got.ms); row.bytes += got.bytes; if (!got.ok) row.failed++ }
  const pid = opts.pid || pidOnPort(opts.doors.page) || pidOnPort(opts.doors.engine)
  const cpuBefore = pid ? cpuMs(pid) : null
  const started = performance.now()

  if (opts.serial) {
    // Each ask alone, one after another: what one answer costs with nothing else going on.
    for (const [i, ask] of asks.entries()) {
      if (ask.hold) continue
      const before = pid ? cpuMs(pid) : null
      for (let n = 0; n < opts.serial; n++) book(rows[i], await askOnce(ask, urlOf(ask), headersFor(ask, opts, keys)))
      if (before !== null) rows[i].cpu = (cpuMs(pid) - before) / opts.serial
    }
  } else {
    const stop = new AbortController()
    const going = new Set()
    const timers = []
    for (const [i, ask] of asks.entries()) {
      const fire = () => {
        const run = askOnce(ask, urlOf(ask), headersFor(ask, opts, keys), ask.hold ? stop.signal : undefined).then((got) => { if (!ask.hold) book(rows[i], got); else rows[i].n++ }).finally(() => going.delete(run))
        going.add(run)
      }
      if (ask.hold) { fire(); continue }
      const gap = (gapOf(ask) / opts.speed) * 1000
      timers.push(setTimeout(() => { fire(); timers.push(setInterval(fire, gap)) }, firstAt(ask, i, opts.speed) * 1000))
    }
    await new Promise((resolve) => setTimeout(resolve, opts.seconds * 1000))
    for (const t of timers) { clearTimeout(t); clearInterval(t) }
    const cpuAtEnd = pid ? cpuMs(pid) : null
    stop.abort()
    await Promise.allSettled([...going])
    const seconds = (performance.now() - started) / 1000
    const share = cpuBefore !== null && cpuAtEnd !== null ? (cpuAtEnd - cpuBefore) / (opts.seconds * 10) : null
    return { rows, seconds, pid, share }
  }
  return { rows, seconds: (performance.now() - started) / 1000, pid, share: null }
}

async function main() {
  const opts = options(process.argv.slice(2))
  let mix
  if (opts.from) {
    const res = await fetch(`${opts.from.replace(/\/+$/, '')}/api/studio/load?mix=1`)
    if (!res.ok) throw new Error(`${opts.from} gave ${res.status} for its recorded mix`)
    mix = await res.json()
  } else mix = JSON.parse(fs.readFileSync(opts.mix, 'utf8'))
  const out = await replay(mix, opts)
  console.log(table(out.rows.filter((r) => r.n), out.seconds))
  if (opts.serial) for (const r of out.rows.filter((x) => x.cpu !== undefined).sort((a, b) => b.cpu - a.cpu).slice(0, 15)) console.log(`  ${r.cpu.toFixed(0).padStart(6)} ms of processor per ask  ${r.door} ${r.path}`)
  if (out.share !== null) console.log(`  The service (process ${out.pid}) used ${out.share.toFixed(1)}% of one processor while the replay ran.`)
  else if (!opts.serial) console.log('  The service\'s processor share was not read: give --pid <its process>.')
  if (opts.json) fs.writeFileSync(opts.json, JSON.stringify({ at: new Date().toISOString(), seconds: out.seconds, share: out.share, rows: out.rows }, null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().catch((err) => { console.error(err.message); process.exit(1) })
}
