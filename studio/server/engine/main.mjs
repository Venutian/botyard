#!/usr/bin/env node
/**
 * Botyard's engine: it answers the crew's calls from Botyard's store and runs the wake queue and the
 * routines. `startEngine` gives it to whoever holds it: one process can carry the engine beside the
 * map (calls answered in-process through `handle`, no port needed), or this file is run by itself
 * and listens on a port of this computer. Each run has its own keeper, so stopping the engine never
 * stops a bot in the middle of its work.
 *
 * Run by itself it reads three variables (their names are in names.mjs): the port (3210 unless
 * given), Botyard's home folder (the store, the run logs, the runs' folders; `~/.botyard` unless
 * given), and runs "off" to answer calls but start nothing.
 */
import { useMixFile } from './guard.mjs'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { answer } from './api.mjs'
import { callerOf, ensureKeys, keyMode as modeFromEnv, logUnkeyed, onWouldRefuse, ownerKeyPlace } from './caller.mjs'
import { CALLS_FILE, scriptCalls } from './script-calls.mjs'
import { notFromHere } from '../lib/local-call.mjs'
import { paceReader, markPace } from './pace.mjs'
import { holdRuns } from './hold-runs.mjs'
import { throttleState, throttleTool } from '../lib/throttle.mjs'
import { DEFAULT_PORT, ENGINE_VARS, defaultDataDir, keysDir as keysIn, storeFile } from './names.mjs'
import { tickRoutines } from './routines.mjs'
import { realIo, tick } from './runner.mjs'
import { tickEvals } from './evals.mjs'
import { seeSessions } from './claims.mjs'
import { costOfRow, tickTracks } from './tracks.mjs'
import { dailyBlockedSweep } from './signals.mjs'
import { applyDefaults } from './digest.mjs'
import { openStore } from './store.mjs'
import { leftoverSweeper } from './leftovers.mjs'
import { ensureRunsSlice, runSettings, unitSweeper } from './boundary.mjs'
import { memoryReader, noteMemoryHold } from './memory.mjs'
import { scratchSweeper } from './scratch.mjs'
import { putBackLeft } from './second-worktree.mjs'
import { lookAgain } from './left-in-git.mjs'
import { blockerSweeper } from './write.mjs'
import { DETACHED_MAX_SEC, detachedSweeper, listDetachedUnits } from './detached.mjs'
import { ensureStudio } from './studio.mjs'
import { keepShapers } from './project-shape.mjs'
import { writeAllDown } from './repositories.mjs'
import { leaveYard, serveYard } from '../lib/repositories.mjs'
import { resumeTrips } from './journal.mjs'
import { tracer } from './trace.mjs'
import { exporter } from './trace-export.mjs'

const TICK_MS = 5000
const MAX_BODY = 12 * 1024 * 1024

/**
 * Start the engine.
 * @param {object} options
 * @param {string} options.dataDir  where the store, the run logs and the runs' folders live
 * @param {number|null} [options.port]  a port of this computer to listen on (0 picks a free one); none when left out
 * @param {boolean} [options.runs]  false answers calls but starts no bot and no routine
 * @param {boolean} [options.tracks]  move trips along their tracks (with runs, unless asked: the demo moves its sample trip with no bot)
 * @param {(line: string) => void} [options.log]
 * @param {string} [options.apiUrl]  the address a bot's run is told to call; needed when the engine has no port of its own
 * @param {number} [options.tickMs]
 * @param {string} [options.keysDir]  where the owner's and the scripts' keys are kept (made when missing); `<dataDir>/keys` when left out
 * @param {'log'|'enforce'} [options.keyMode]  a call with no pass and no key: still the owner and written down, or refused (caller.mjs)
 * @returns {Promise<{ store, server: http.Server|null, apiUrl: string, handle: (req) => Promise<object>, turn: () => Promise<void>, stop: () => Promise<void> }>}
 */
export async function startEngine({ dataDir, port = null, runs = true, tracks = runs, log = console.log, apiUrl = '', tickMs = TICK_MS, keysDir = '', keyMode = modeFromEnv(), ownerKey = ownerKeyPlace() } = {}) {
  if (!dataDir) throw new Error('The engine needs its data folder')
  const dir = path.resolve(dataDir)
  // The yard's limits on the crew's own upkeep and on repeated work (lib/work-mix.mjs), read by the job guard.
  // It sits in this engine's own data folder (the home folder's config in a real studio), so an engine started on a test's folder never touches the owner's.
  useMixFile(path.join(dir, 'config', 'work-mix.json'))
  // Opening brings the store's file up to this Botyard (migrate.mjs) and says here what it did.
  const store = openStore(storeFile(dir), { log: (line) => log(`[store] ${line}`) })
  const made = ensureStudio(store)
  if (made) log(`[engine] a new studio was made in ${dir}`)
  // Trips still moving go on from the last step that ended; the step journal says so (journal.mjs).
  const resumed = tracks ? resumeTrips(store) : []
  if (resumed.length) log(`[engine] ${resumed.length} trip(s) go on from where they were`)
  // A yard from before bots needed a permission to shape projects: the ones that did keep it (project-shape.mjs).
  const shapers = keepShapers(store)
  if (shapers?.decided) log(`[engine] "May shape projects" is now a setting on each bot. Kept by: ${shapers.kept.map((k) => k.name).join(', ') || 'no bot'}. Every other bot asks its lead or the owner.`)

  // Which git folder each project folder uses, written down before any git is run (repositories.mjs, DECISIONS.md).
  serveYard(dir)
  let repos = { written: 0, waiting: [] }
  // A record that cannot be read stops git, not the engine: the owner needs the map to be told.
  try { repos = writeAllDown(store) } catch (err) { log(`[engine] ${err.message}. No git is run until then`) }
  if (repos.written) log(`[engine] wrote down which repository ${repos.written} project folder(s) use${repos.waiting.length ? `. Waiting for the owner, because jobs worked in the folder itself: ${repos.waiting.join(', ')}` : ''}`)

  /**
   * Answer one call in-process: `{ method, url, headers, body, raw }` → `{ status, body }`, or
   * `{ status, file }` for a file's own bytes. `headers` are lower-cased; `raw` is an upload's bytes.
   */
  // The owner key is held here, in memory, unless the owner chose a file (caller.mjs).
  const keys = ensureKeys(keysDir || keysIn(dir), { ownerKey })
  const callersLog = path.join(dir, 'engine-callers.log')
  // Which scripts call, how often and when last (script-calls.mjs): the MCP server's use is read from it.
  const calls = scriptCalls(path.join(dir, CALLS_FILE))
  onWouldRefuse((line) => log(`[engine] would refuse: ${line}`))
  const handle = async (req = {}, caller = null) => {
    const call = { method: 'GET', url: '/', headers: {}, body: {}, ...req }
    try {
      return call.notJson ? { status: 400, body: { error: 'That was not JSON' } } : answer(store, call, { dataDir: dir, keysDir: keysDir || keysIn(dir), caller, keyMode })
    } catch (err) {
      return { status: 500, body: { error: `The engine failed on this call: ${String(err?.message || err).slice(0, 160)}` } }
    }
  }

  let server = null
  if (port !== null && port !== undefined && port !== false) {
    server = http.createServer((req, res) => {
      // `ready` is an answer that is already JSON text (http.mjs AsText): the job list, sent as the store keeps it.
      const send = (status, body, ready) => {
        const text = ready ?? JSON.stringify(body)
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store' })
        res.end(text)
        if (status >= 400) log(`[engine] ${status} ${req.method} ${String(req.url).slice(0, 160)}: ${String(body?.error || '').slice(0, 200)}`)
      }
      // Only this computer, asked for by this computer's own name: the crew's scripts, the bots, and
      // Botyard's own server. A page elsewhere, or one that points its name here, is refused.
      const away = notFromHere(req)
      if (away) return send(403, { error: `The engine only answers this computer: this call was ${away}` })
      // "Is the engine up?" says nothing about the studio, so a probe may ask it with no key.
      const probe = String(req.method).toUpperCase() === 'GET' && /^\/api\/health\/?(\?.*)?$/.test(String(req.url))
      const told = callerOf(req.headers, keys)
      const caller = told.kind === 'none' && probe ? { kind: 'probe' } : told
      if (caller.kind === 'wrong') return send(401, { error: 'That key is not one of this engine\'s keys' })
      const enginePort = server.address().port
      if (caller.kind === 'none') {
        if (keyMode === 'enforce') return send(401, { error: 'Say who is calling: a run\'s pass, or the owner\'s or a script\'s key' })
        logUnkeyed(callersLog, { req, why: 'no key', enginePort })
      }
      const write = !['GET', 'HEAD', 'OPTIONS'].includes(String(req.method).toUpperCase())
      if (caller.kind === 'script') calls.note(caller.script, { write })
      const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
      const plain = write && type !== 'application/json' && type !== 'multipart/form-data'
      const chunks = []
      let size = 0
      req.on('data', (chunk) => { size += chunk.length; if (size > MAX_BODY) req.destroy(); else chunks.push(chunk) })
      req.on('end', async () => {
        let body = {}
        const raw = Buffer.concat(chunks)
        const form = String(req.headers['content-type'] || '').startsWith('multipart/form-data')
        let notJson = false
        if (raw.length && !form) { try { body = JSON.parse(raw.toString('utf8')) } catch { notJson = true } }
        // A write says it is JSON (or a file's form): a page elsewhere cannot send that without asking first.
        if (plain && raw.length) {
          if (keyMode === 'enforce') return send(415, { error: 'The engine takes JSON: send Content-Type: application/json' })
          logUnkeyed(callersLog, { req, why: `not JSON (${type || 'no type'})`, enginePort })
        }
        const tally = notJson ? null : calls.answer({ method: req.method, url: req.url, caller, body })
        if (tally) return send(tally.status, tally.body)
        const out = await handle({ method: req.method, url: req.url, headers: req.headers, body, raw: form ? raw : null, notJson }, caller)
        if (out.file) {
          res.writeHead(200, { 'Content-Type': out.file.type, 'Content-Length': fs.statSync(out.file.path).size, 'Content-Disposition': `${/[?&]download=1/.test(req.url) ? 'attachment' : 'inline'}; filename="${encodeURIComponent(out.file.name)}"`, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' })
          return fs.createReadStream(out.file.path).pipe(res)
        }
        if (typeof out.text === 'string') return send(out.status, null, out.text)
        send(out.status, out.body)
      })
    })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(Number(port) || 0, '127.0.0.1', resolve)
    })
  }
  const address = apiUrl || (server ? `http://127.0.0.1:${server.address().port}` : '')

  let ticking = false
  let looking = false
  const sweepState = {}
  const sweepLeftovers = leftoverSweeper()
  const sweepUnits = unitSweeper()
  const sweepDetached = detachedSweeper()
  const sweepScratch = scratchSweeper()
  const sweepBlockers = blockerSweeper()
  // Run traces (trace.mjs), sent on only when the owner names a collector (trace-export.mjs).
  const traceRuns = tracer({ costOf: costOfRow })
  const sendTraces = exporter({ log })
  let stopped = false
  let lastKept = 0
  let lastOffline = 0
  let lastPaceHeld = 0
  let lastModelHeld = 0
  // The pace tool named in this engine's own data folder, so an engine on another folder (a test) is never held by the yard's.
  const paceStopped = paceReader({ read: () => throttleState({ tool: throttleTool({ settingsFile: path.join(dir, 'config', 'pc-load.json'), env: {} }) }) })
  // The computer's memory, read every few seconds (memory.mjs): while it is short no new run starts. A test's engine
  // reads nothing, so a loaded test machine never holds a test's runs.
  const memoryWhy = process.env.NODE_TEST_CONTEXT ? () => '' : memoryReader({ settings: () => runSettings(dir) })
  let lastMemory = ''
  // All runs together have a memory and swap limit on their slice (boundary.mjs): set at start and every ten minutes,
  // so a changed setting or a restarted user session is picked up. Said when it changes, never in a test's engine.
  let sliceAt = -Infinity
  let sliceSaid = ''
  const keepSlice = (now = Date.now()) => {
    if (process.env.NODE_TEST_CONTEXT || now - sliceAt < 600_000) return
    sliceAt = now
    const got = ensureRunsSlice(runSettings(dir))
    const gb = (n) => (n > 0 ? `${(n / 1024 ** 3).toFixed(1)} GB` : 'no limit')
    const say = got.ok ? `all runs together: slowed above ${gb(got.limits.memoryHigh)} of memory, the growing run ended above ${gb(got.limits.memoryMax)}, ${gb(got.limits.swapMax)} of swap` : `all runs together have no memory limit here: ${got.why}`
    if (say !== sliceSaid) log(`[engine] ${say}`)
    sliceSaid = say
  }
  /** One turn of the engine's own work: routines whose time has come, runs that ended, wakes that may start. */
  const turn = async ({ bots = true } = {}) => {
    if (ticking || stopped) return
    ticking = true
    let finished = []
    let held = false
    try {
      if (bots) {
        for (const run of tickRoutines(store)) log(`[engine] routine ${run.routineId}: ${run.status}`)
        held = markPace(dir, await paceStopped())
        keepSlice()
        const short = memoryWhy()
        const report = await tick(store, { dataDir: dir, apiUrl: address, stopped: held, memory: short })
        // Said once when it starts and once when it ends; the health page reads the file (memory-held.json).
        if (Boolean(short) !== Boolean(lastMemory)) log(short ? `[engine] memory is short: ${short}. No new run starts (the owner's chats still do); the waiting wakes start by themselves when there is room` : '[engine] memory is back: the waiting wakes start')
        lastMemory = short
        noteMemoryHold(dir, { why: short, waiting: report.memoryWaiting || 0 })
        for (const run of report.started) log(`[engine] started ${run.id} for ${run.agentId} on ${run.issueId}`)
        for (const run of report.finished) log(`[engine] ${run.status} ${run.id}${run.error ? `: ${run.error}` : ''}`)
        finished = report.finished.map((run) => run.id)
        // Said once per change of the count, not on every turn of a long Stop.
        if (held && report.paced && report.paced !== lastKept) log(`[engine] pace is at Stop: ${report.paced} wake(s) kept, none started (the owner's chats still run); they start when Stop lifts`)
        lastKept = held ? report.paced || 0 : 0
        if ((report.offline || 0) !== lastOffline) log(report.offline ? `[engine] this computer is off the network: ${report.offline} wake(s) wait and start by themselves when it is back` : '[engine] the network is back: the waiting wakes start')
        lastOffline = report.offline || 0
        const paceHeld = report.paceHeld?.length || 0
        if (paceHeld !== lastPaceHeld) log(paceHeld ? `[engine] the free pace holds ${paceHeld} wake(s): ${report.paceHeld[0].why}; they stay queued and start when it opens` : '[engine] the free pace is open again: the waiting wakes start')
        lastPaceHeld = paceHeld
        const modelHeld = report.modelHeld?.length || 0
        if (modelHeld !== lastModelHeld) log(modelHeld ? `[engine] ${modelHeld} free wake(s) wait for a free model: ${report.modelHeld[0].why}; they stay queued` : '[engine] no free wake waits for a model any more')
        lastModelHeld = modelHeld
        for (const skip of report.skipped) log(`[engine] wake ${skip.id} not started: ${skip.why}`)
        // Runs already going are paused at Stop (SIGSTOP) and continued when it lifts (hold-runs.mjs); never replaced.
        try {
          const hold = holdRuns(store, { dataDir: dir, stopped: held, kept: report.paced || 0 })
          if (hold.paused) log(`[engine] pace is at Stop: paused ${hold.paused} process(es); ${hold.runs} run(s) held, ${hold.heldMB} MB kept in memory (the owner's chats go on)`)
          if (hold.resumed) log(`[engine] pace lifted: continued ${hold.resumed} paused process(es)`)
        } catch (err) { log(`[engine] holding runs failed: ${err.message}`) }
        // Bot evals (evals.mjs): replays asked for or owed by a changed bot start (not at Stop), ended ones are graded.
        await tickEvals(store, { dataDir: dir, stopped: held, log })
        // Work outside the board (the owner's own sessions) holds its piece too: looked for every few minutes (claims.mjs).
        // It asks git about many folders, so the turn does not wait for it.
        if (!looking) { looking = true; seeSessions(store, { io: realIo, settings: runSettings(dir), log }).catch((err) => log(`[engine] looking for sessions failed: ${err.message}`)).finally(() => { looking = false }) }
      }
      // Default cards that waited their day are answered first, so a gate answered this way moves on this same turn.
      for (const card of applyDefaults(store)) log(`[engine] applied by default on ${card.job}: "${String(card.title).slice(0, 80)}" → ${card.answer}`)
      // Tracks move after the runs are booked, so a step whose job just ended is read on this same turn.
      for (const stuck of (await tickTracks(store, { dataDir: dir, stopped: held })).stuck) log(`[engine] trip ${stuck.id} is stuck: ${stuck.reason}`)
      try { traceRuns(store, { dataDir: dir, runIds: finished }) } catch (err) { log(`[engine] tracing failed: ${err.message}`) }
      sendTraces(store, { dataDir: dir })
      // Programs ended runs left running (leftovers.mjs): stopped ten minutes after their run.
      // A run's scope its keeper did not end, and browsers past a run's limit (boundary.mjs).
      const units = runs ? await sweepUnits(store, { dataDir: dir, detached: () => listDetachedUnits() }) : { ended: [], closed: [] }
      if (units.ended.length) log(`[engine] ended the scope of ${units.ended.length} run(s) that were over: ${units.ended.join(', ')}`)
      // A job left to outlive its run is ended after its hours of running, queueing not counted (detached.mjs).
      const overdue = runs ? await sweepDetached(store, { dataDir: dir }) : { ended: [] }
      if (overdue.ended.length) log(`[engine] ended ${overdue.ended.length} detached job(s) that had run for ${DETACHED_MAX_SEC / 3600} hours: ${overdue.ended.join(', ')}`)
      if (units.closed.length) log(`[engine] closed ${units.closed.length} browser(s) past a run's limit`)
      // Each run's temp folder goes when the run is over, and a sweep removes any one a crash left (scratch.mjs).
      if (runs) {
        const scratch = await sweepScratch(store, { dataDir: dir, ended: finished, detached: () => listDetachedUnits() })
        if (scratch.removed.length > finished.length) log(`[engine] removed ${scratch.removed.length} run temp folder(s)`)
        // A job folder in a second repository whose run was killed, or that a detached job used, is put back (second-worktree.mjs).
        for (const at of putBackLeft()) log(`[engine] put back the git folder of ${at}`)
        lookAgain(store)
        if (scratch.failed.length) log(`[engine] could not remove ${scratch.failed.length} run temp folder(s): ${scratch.failed.slice(0, 3).join(', ')}`)
      }
      const left = runs ? sweepLeftovers(store) : []
      if (left.length) log(`[engine] stopped ${left.length} program(s) that ended runs left running: ${[...new Set(left.map((l) => l.what))].join(', ')}`)
      const freed = sweepBlockers(store)
      if (freed.length) log(`[engine] released ${freed.length} job(s) that waited on a closed job: ${freed.join(', ')}`)
      const swept = dailyBlockedSweep(store, sweepState)
      if (swept) log(`[engine] blocked-jobs sweep: ${swept.closed} closed, ${swept.found - swept.closed} left for the owner or ruler`)
    } catch (err) {
      log(`[engine] tick failed: ${err.message}`)
    }
    ticking = false
  }
  let timer = null
  if (runs || tracks) {
    if (runs && !address) log('[engine] no address was given for the bots to call back: runs will start without one')
    // With runs off, the timer moves only the tracks: no bot and no routine is started.
    const own = () => turn({ bots: runs })
    own()
    timer = setInterval(own, tickMs)
    timer.unref?.()
  }

  /** Stop answering and ticking, and close the store. Runs in progress go on under their keepers. */
  const stop = async () => {
    if (stopped) return
    stopped = true
    if (timer) clearInterval(timer)
    if (server) await new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.() })
    // A turn that is halfway through finishes before the store closes under it.
    for (let n = 0; ticking && n < 200; n++) await new Promise((resolve) => setTimeout(resolve, 25))
    store.close()
    leaveYard(dir)
    calls.stop()
  }

  return { store, server, apiUrl: address, dataDir: dir, keyMode, ownerKey: keys.ownerKey, handle, turn, stop, close: stop, calls }
}

// Run by itself: the engine as its own service.
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const dataDir = path.resolve(process.env[ENGINE_VARS.dataDir] || defaultDataDir())
  const port = Number(process.env[ENGINE_VARS.port]) || DEFAULT_PORT
  const runs = process.env[ENGINE_VARS.runs] !== 'off'
  // By itself the engine has no map or door in its process to hold the owner key for: it is kept in a file, as
  // whatever calls it as the owner is another program. BOTYARD_OWNER_KEY=memory says no such program is wanted.
  const engine = await startEngine({ dataDir, port, runs, ownerKey: process.env.BOTYARD_OWNER_KEY ? ownerKeyPlace() : 'file' })
  console.log(`Botyard engine → ${engine.apiUrl} (${runs ? 'running bots' : 'reading only'}), store ${storeFile(dataDir)}`)
  if (engine.ownerKey === 'file') console.log('The owner key is kept in keys/engine-owner.key, for the program that calls this engine as the owner. Only the run sandbox keeps a bot from reading it there.')
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { engine.stop().finally(() => process.exit(0)) })
}
