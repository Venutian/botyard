#!/usr/bin/env node
/**
 * Botyard, the whole of it, in one process:
 *
 *   the map       the built page and its API, for people, on PORT (5274)
 *   the engine    the store, the jobs, the wake queue and the routines, for this computer only,
 *                 on BOTYARD_ENGINE_PORT (3210) and under /api on the people port
 *   the phone     the phone app's door, on BOTYARD_PHONE_PORT (5288), once a phone has been paired
 *   the timetable the crew's helper scripts on their times (lib/timetable.mjs)
 *
 * `npm start` runs this file. `--demo` starts the same service on a made-up yard in a throwaway
 * home folder: no bot is started, no helper runs, the phone's door stays closed (tools/sample-yard.mjs).
 *
 * Who answers a path under /api on the people port:
 *   /api/studio/setup, /api/studio/timetable      this file (lib/setup.mjs, lib/timetable.mjs)
 *   /api/studio/throttle                          this file (lib/throttle.mjs): the PC load level
 *   /api/studio..., and the map's own short list   the map's API (api.mjs)
 *   anything else                                  the engine, and only for a caller on this computer
 * Someone who comes in through the phone's door or from the internet never reaches the engine raw:
 * the door has its own short list of what a phone may ask.
 *
 * Each bot's run has a keeper process of its own, so stopping or restarting this service never
 * stops a bot in the middle of its work.
 */
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { Console } from 'node:console'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { builtPage } from './lib/built-page.mjs'
import { botBehind, ownerKeyHeaders } from './engine/caller.mjs'
import { isRepositoryPage } from './engine/repositories.mjs'
import { fromThisComputer } from './lib/local-call.mjs'
import { createGate, ensurePhrase, loopbackOnly, madePhrase, setPhrase, signInFile, signInState } from './lib/map-signin.mjs'
import { devicesFile, readDevices } from './lib/devices.mjs'
import { configDir, dataDir, keysDir, studioRoot } from './lib/home.mjs'
import { DOOR_PORT, doorFile, localAddresses, pairPhone, readDoor } from './lib/pairing.mjs'
import { ntfyFile, ntfyView, publish, readNtfy, testPush, writeNtfy } from './lib/ntfy.mjs'
import { tailnetAddress, tailnetName } from './lib/tailnet.mjs'
import { setupAct, setupState } from './lib/setup.mjs'
import { throttleAct, throttleState } from './lib/throttle.mjs'
import { fromOwnPage } from './lib/page-guard.mjs'
import { heldFile } from './engine/hold-runs.mjs'
import { startTimetable, stopTimetable, timetableAct, timetableRetryFailed, timetableState } from './lib/timetable.mjs'
import { keepCrewLinks } from './lib/crew-links.mjs'
import { lookAtYard, STILL_EVERY_MS } from './lib/standing-still.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
/** Where `npm run build` leaves the page, and the answerer that hands it out. */
const BUILT = path.join(studioRoot(), 'dist')
const page = builtPage(BUILT)
/** The map's own paths outside /api/studio. A new one goes under /api/studio, which is always the map's. */
const MAP_PATHS = new Set(['health', 'state'])
/** The health checklist's two paths (lib/health.mjs); anything else under /api/health/ is still the engine's. */
const HEALTH_PATHS = new Set(['/api/health/checks', '/api/health/check'])
/** A bot's call to a connector: /api/mcp/<connector>/<the bot's pass>. The gateway in api.mjs answers it. */
export const GATEWAY_PATH = /^\/api\/mcp\/[a-z0-9-]+\/[\w-]+$/
/** How often the crew's script links are looked at (lib/crew-links.mjs): a few dozen readlink calls each time. */
const CREW_LINKS_MS = 10_000
const MINE = new Set(['/api/studio/setup', '/api/studio/timetable', '/api/studio/pair', '/api/studio/throttle', '/api/studio/ntfy', '/api/studio/ntfy/test', '/api/studio/running/stop', '/api/studio/models/check'])
/** The Tools page's calls (lib/tools.mjs): they start programs, so they are the owner's alone, like the timetable. */
const TOOLS_PATH = '/api/studio/tools'
const MAX_BODY = 64 * 1024


/** Did this request start on this computer? See lib/local-call.mjs: the engine's port asks the same. */
export { fromThisComputer }

/** Whose path is it: 'mine', 'map' or 'engine'. */
export function whose(pathname) {
  if (MINE.has(pathname) || pathname === TOOLS_PATH || pathname.startsWith(`${TOOLS_PATH}/`)) return 'mine'
  if (GATEWAY_PATH.test(pathname) || HEALTH_PATHS.has(pathname)) return 'map'
  if (pathname === '/api/studio' || pathname.startsWith('/api/studio/')) return 'map'
  return MAP_PATHS.has(pathname.split('/')[2] || '') && pathname.split('/').length === 3 ? 'map' : 'engine'
}

function send(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store' })
  res.end(text)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => { size += chunk.length; if (size > MAX_BODY) { reject(new Error('That is too much to send here')); req.destroy() } else chunks.push(chunk) })
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch { reject(new Error('The body is not JSON')) } })
    req.on('error', reject)
  })
}

/**
 * Pairing a phone, for the person at this computer: GET says whether the door is open and where,
 * POST `{ name }` makes a pairing code for one more phone, opens the door if it was closed, and gives
 * back the link for the phone's camera. The code in the link pairs one phone, once, within ten
 * minutes, and until then it lets a phone in, so the link is only ever sent to this computer.
 */
async function pairing(req, res, door) {
  if (req.method === 'GET') {
    const settings = readDoor(doorFile())
    return send(res, 200, {
      open: Boolean(door?.isOpen()), port: Number(process.env.BOTYARD_PHONE_PORT) || Number(settings.BOTYARD_PHONE_PORT) || DOOR_PORT,
      addresses: localAddresses(), phones: readDevices(devicesFile()).devices.length, why: door?.why() || '',
      tailnet: tailnetAddress(), tailnetName: await tailnetName(),
    })
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'Use GET or POST' })
  if (!door) return send(res, 409, { error: 'This Botyard has no phone door: it was started without one' })
  const body = await readBody(req)
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 40) : ''
  const host = typeof body.host === 'string' && /^[\w.:-]{1,100}$/.test(body.host) ? body.host : ''
  const paired = pairPhone({ name: name || 'My phone', host, port: Number(process.env.BOTYARD_PHONE_PORT) || 0 })
  const opened = await door.open()
  return send(res, 200, { ...paired, open: opened.open, why: opened.why })
}

/**
 * Whether a call made by a bot's run is refused here. Always, except on a test server that a test
 * starts in a temp yard with BOTYARD_REFUSE_BOTS=off: the crew's own bots run the tests, so a test's
 * own calls come from a bot's run. Turning it off changes only that server, never the live one.
 * The demo is the same: a made-up yard in a throwaway home, which a bot that works on Botyard's page
 * starts and clicks through.
 */
const refuseBots = () => process.env.BOTYARD_REFUSE_BOTS !== 'off' && process.env.BOTYARD_DEMO !== '1'
/** A call that only reads. */
const reads = (req) => ['GET', 'HEAD', 'OPTIONS'].includes(String(req.method).toUpperCase())

/**
 * Setup, the timetable, pairing and the PC load, for the person at this computer, and never for a bot:
 * a call with a bot's pass or a script's key, or one made by a process that runs for a bot, is refused.
 */
async function mine(req, res, url, door) {
  if (!fromThisComputer(req)) return send(res, 403, { error: 'Setup and the timetable are for the person at this computer' })
  if (req.headers.authorization || req.headers['x-botyard-script'] || refuseBots() && botBehind(req)) return send(res, 403, { error: 'This is the owner\'s, not a bot\'s' })
  if (url.pathname === TOOLS_PATH || url.pathname.startsWith(`${TOOLS_PATH}/`)) {
    // A run is started only by the page this service served: a call that changes something says where it came from
    // (`Origin`), and that must be this computer, as for every other order the page gives (lib/page-guard.mjs).
    if (!fromOwnPage(req)) return send(res, 403, { error: 'Botyard only answers its own page on this machine' })
    const { toolsRequest } = await import('./lib/tools.mjs')
    if (await toolsRequest(req, res, url, { base: TOOLS_PATH, by: 'owner (page)', send, readBody })) return undefined
    return send(res, 404, { error: 'Unknown endpoint' })
  }
  if (url.pathname === '/api/studio/models/check') {
    // The Models panel's Check now: starts the crew's free-check helper through the timetable and answers at once.
    if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' })
    if (!fromOwnPage(req)) return send(res, 403, { error: 'Botyard only answers its own page on this machine' })
    const { startFreeCheck } = await import('./lib/models.mjs')
    const [status, body] = await startFreeCheck({ act: timetableAct })
    return send(res, status, body)
  }
  if (url.pathname === '/api/studio/running/stop') {
    // The Running list's Stop button: ends a heavy job whose run is over (lib/heavy-stop.mjs). It stops programs, so
    // it is asked only by the page this service served, like a tool's run.
    if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' })
    if (!fromOwnPage(req)) return send(res, 403, { error: 'Botyard only answers its own page on this machine' })
    try {
      const [{ stopHeavyJob }, { call: engine }] = await Promise.all([import('./lib/heavy-stop.mjs'), import('./lib/engine.mjs')])
      const [status, body] = await stopHeavyJob((await readBody(req))?.runId, { runOf: (id) => engine(`/heartbeat-runs/${id}`), log: (line) => console.log(line) })
      return send(res, status, body)
    } catch (err) { return send(res, 400, { error: String(err?.message || err).slice(0, 200) }) }
  }
  if (url.pathname === '/api/studio/throttle') {
    try {
      if (req.method === 'GET') return send(res, 200, await throttleState({ heldFile: heldFile(dataDir()) }))
      if (req.method !== 'POST') return send(res, 405, { error: 'Use GET or POST' })
      const [status, body] = await throttleAct(await readBody(req), { setBy: 'owner (page)', heldFile: heldFile(dataDir()) })
      return send(res, status, body)
    } catch (err) { return send(res, 400, { error: String(err?.message || err).slice(0, 200) }) }
  }
  if (url.pathname === '/api/studio/ntfy' || url.pathname === '/api/studio/ntfy/test') {
    try {
      const file = ntfyFile()
      if (url.pathname === '/api/studio/ntfy' && req.method === 'GET') return send(res, 200, ntfyView(file))
      if (req.method !== 'POST') return send(res, 405, { error: 'Use GET or POST' })
      if (url.pathname === '/api/studio/ntfy') return send(res, 200, writeNtfy(file, await readBody(req)))
      const settings = readNtfy(file)
      if (!settings.topic) return send(res, 409, { error: 'Turn pushes on first' })
      await publish(settings, testPush(settings))
      return send(res, 200, { ok: true })
    } catch (err) { return send(res, 400, { error: String(err?.message || err).slice(0, 200) }) }
  }
  if (url.pathname === '/api/studio/pair') {
    try { return await pairing(req, res, door) } catch (err) { return send(res, 400, { error: String(err?.message || err).slice(0, 200) }) }
  }
  const setup = url.pathname === '/api/studio/setup'
  try {
    if (req.method === 'GET') {
      if (setup) return send(res, 200, await setupState({ fresh: url.searchParams.get('fresh') === '1' }))
      const log = url.searchParams.get('log')
      const out = timetableState(log ? { log } : {})
      return out ? send(res, 200, out) : send(res, 404, { error: 'The timetable has no helper by that name' })
    }
    if (req.method === 'POST') {
      const [status, body] = await (setup ? setupAct : timetableAct)(await readBody(req))
      return send(res, status, body)
    }
    return send(res, 405, { error: 'Use GET or POST' })
  } catch (err) {
    return send(res, 400, { error: String(err?.message || err).slice(0, 200) })
  }
}

/**
 * Hand a call on to the engine's own listener, bytes in and bytes out, so nothing is read twice. The owner's page
 * sends no key of its own, so the owner key is added here: this port vouches for whoever calls it. It does not vouch
 * for a bot's run. A read by one is answered as before (a bot's own pass reads the same); anything else goes on with
 * only what the run itself sent, its pass or nothing, so the engine answers it as that bot or refuses it. So does the
 * one read that is the owner's alone: what a repository that waits for the yes would start. Before
 * 11 Dec 2026 a run that called this port with no key was the owner.
 */
function toEngine(req, res, engineUrl, keys = keysDir()) {
  const target = new URL(engineUrl)
  const vouch = (reads(req) && !isRepositoryPage(req.url)) || !(refuseBots() && botBehind(req))
  const headers = { ...req.headers, host: target.host }
  if (vouch) Object.assign(headers, ownerKeyHeaders(keys))
  const onward = http.request({ host: target.hostname, port: target.port, method: req.method, path: req.url, headers }, (answer) => {
    res.writeHead(answer.statusCode || 502, answer.headers)
    answer.pipe(res)
  })
  onward.on('error', () => { if (!res.headersSent) send(res, 503, { error: 'Botyard\'s engine is not answering' }); else res.destroy() })
  req.pipe(onward)
}

const portFree = (port, host = '127.0.0.1') => new Promise((resolve) => {
  const probe = net.createServer()
  probe.once('error', () => resolve(false))
  probe.listen(port, host, () => probe.close(() => resolve(true)))
})
const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer()
  probe.once('error', reject)
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)) })
})
const listen = (server, port, host) => new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(port, host, () => { server.off('error', reject); resolve() })
})
const inUse = (what, port, name) => new Error(`Port ${port} is in use, so ${what} cannot start. Botyard may already be running on this computer; to start a second one, set ${name} to a free port.`)
const alive = (pid) => { try { process.kill(pid, 0); return true } catch (err) { return err.code === 'EPERM' } }

/**
 * One store, one engine. Two engines over the same store would each start the same bot's run.
 * Returns '' when this process may run bots, else why not.
 */
function anotherEngine(data, enginePort) {
  const lock = path.join(data, 'engine.lock')
  try {
    const held = JSON.parse(fs.readFileSync(lock, 'utf8'))
    if (held.pid !== process.pid && alive(held.pid)) return `another Botyard (process ${held.pid}) already runs the bots of this yard`
  } catch { /* no lock, or one left by a process that is gone */ }
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, port: enginePort, at: new Date().toISOString() }))
  return ''
}

/**
 * Start the parts of Botyard that are not the page: the engine, the phone's door and the timetable,
 * and give back the middleware that answers /api. `startStudio` adds the built page on a port;
 * `npm run dev` hangs the same middleware on Vite's server.
 *
 * @param {object} [options]
 * @param {boolean} [options.demo]       the sample yard in a throwaway home: the engine answers, no bot is started
 * @param {boolean} [options.engine]     false: no engine in this process (the map alone)
 * @param {boolean} [options.phone]      false: no phone's door
 * @param {boolean} [options.timetable]  false: no helper scripts
 * @param {boolean} [options.lenient]    a part that cannot start is said and left out, in place of stopping
 */
export async function createStudio({ env = process.env, demo = false, engine = true, phone = true, timetable = true, lenient = false, log = console.log } = {}) {
  const closers = []
  const close = async () => { for (const closer of closers.reverse()) await closer().catch((err) => log(`[botyard] while stopping: ${err.message}`)) }
  const part = async (name, start) => {
    try { return await start() } catch (err) {
      if (!lenient) { await close(); throw err }
      log(`[botyard] ${name} was not started: ${err.message}`)
      return null
    }
  }

  // The map's modules read these once, when they load: set before `api.mjs` is imported.
  if (demo) {
    // A home of its own, gone when the demo stops: the demo never reads or writes a real yard.
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-demo-'))
    closers.push(async () => fs.rmSync(home, { recursive: true, force: true }))
    Object.assign(env, { BOTYARD_DEMO: '1', BOTYARD_HOME: home, BOTYARD_ENGINE_RUNS: 'off' })
    for (const own of ['BOTYARD_ID', 'BOTYARD_DATA', 'BOTYARD_API_URL', 'BOTYARD_BRAIN_DIR', 'BOTYARD_CREW_FOLDER', 'BOTYARD_KEYS', 'BOTYARD_GUARD_DIR', 'BOTYARD_DEVICES_FILE', 'BOTYARD_EDGE_FILE', 'BOTYARD_AWAY_FILE', 'BOTYARD_PREVIEW_ROOT']) delete env[own]
    // Its engine takes any free port, so the demo runs beside a Botyard that is already going.
    env.BOTYARD_ENGINE_PORT ||= String(await freePort())
    // Made-up readers, so the Status page has sample progress to show.
    env.BOTYARD_STATUS_READERS = fileURLToPath(new URL('../tools/sample-status', import.meta.url))
    phone = false
  }
  // Every other folder is asked of lib/home.mjs by the module that needs it.
  const config = configDir(env)

  let engineUrl = ''
  let running = null
  if (engine) {
    running = await part('The engine', async () => {
      const enginePort = Number(env.BOTYARD_ENGINE_PORT) || 3210
      if (!(await portFree(enginePort))) throw inUse('the engine', enginePort, 'BOTYARD_ENGINE_PORT')
      const { startEngine } = await import('./engine/main.mjs')
      const data = dataDir(env)
      const why = env.BOTYARD_ENGINE_RUNS === 'off' ? 'BOTYARD_ENGINE_RUNS is off' : anotherEngine(data, enginePort)
      if (why) log(`[botyard] The engine answers calls but starts no bot: ${why}.`)
      // The demo starts no bot, but its sample trip (a script and a gate) moves; a second engine moves nothing.
      const started = await startEngine({ dataDir: data, port: enginePort, runs: !why, tracks: !why || demo, log, keysDir: keysDir(env) })
      closers.push(async () => {
        await started.stop()
        if (!why) fs.rmSync(path.join(data, 'engine.lock'), { force: true })
      })
      return started
    })
    if (running && demo) {
      const { fillSampleYard } = await import('../tools/sample-yard.mjs')
      const made = await fillSampleYard(running, { dataDir: dataDir(env) })
      log(`[botyard] The sample yard: ${made.studio.name}, ${Object.keys(made.bots).length} bots, ${Object.keys(made.jobs).length} jobs. Nothing here is real, and no bot is started. It is kept in ${dataDir(env)} until you stop the demo.`)
    }
    if (running) {
      engineUrl = running.apiUrl
      // One name says where the engine is: the map's client, the timetable's helpers and every run read it.
      env.BOTYARD_API_URL = engineUrl
      // The map and the phone's door are in this process too: they ask the engine without its port (engine/direct.mjs).
      const [{ useEngine }, { directAsk }] = await Promise.all([import('./lib/engine.mjs'), import('./engine/direct.mjs')])
      useEngine({ url: engineUrl, ask: directAsk(running, { keysDir: keysDir(env), log }) })
      closers.push(async () => useEngine(null))
    }
  }

  const { apiMiddleware } = await import('./api.mjs')
  // A tool the owner started from the Tools page is stopped with the service (lib/tools.mjs).
  closers.push(async () => (await import('./lib/tools.mjs')).closeTools())

  let door = null
  let doorServer = null
  let doorWhy = ''
  /** Open the phone's door, once its settings exist: at the start, and again after a first pairing from the map. */
  const openDoor = async () => {
    if (doorServer) return { open: true, why: '' }
    const file = path.join(config, 'phone.env')
    const own = { ...readDoor(file), ...env }
    if (!own.BOTYARD_PHONE_TOKEN) {
      doorWhy = 'No phone has been paired with this yard yet.'
      return { open: false, why: doorWhy }
    }
    const phonePort = Number(own.BOTYARD_PHONE_PORT) || DOOR_PORT
    if (!(await portFree(phonePort, own.BOTYARD_PHONE_HOST || '127.0.0.1'))) {
      doorWhy = inUse('the phone\'s door', phonePort, 'BOTYARD_PHONE_PORT').message
      return { open: false, why: doorWhy }
    }
    const { startPhoneDoor } = await import('./phone.mjs')
    const server = startPhoneDoor(own)
    // Open means listening: a phone that pairs and calls at once must find the door there.
    try {
      if (!server.listening) await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject) })
    } catch (err) {
      doorWhy = err.message
      return { open: false, why: doorWhy }
    }
    doorServer = server
    doorServer.on('error', (err) => { log(`[botyard] the phone's door stopped: ${err.message}`); doorWhy = err.message; doorServer = null })
    doorWhy = ''
    return { open: true, why: '' }
  }
  if (phone) {
    door = { open: openDoor, isOpen: () => Boolean(doorServer), why: () => doorWhy }
    closers.push(() => new Promise((resolve) => { if (!doorServer) return resolve(); doorServer.close(resolve); doorServer.closeAllConnections?.() }))
    await part('The phone\'s door', async () => {
      const opened = await openDoor()
      if (!opened.open) {
        if (!lenient && doorWhy.startsWith('Port ')) throw new Error(doorWhy)
        log(`[botyard] The phone's door is closed: ${opened.why}`)
      }
    })
  }

  if (timetable) {
    await part('The timetable', async () => {
      // A helper's notice is listed under "Needs you" (lib/engine.mjs reads it from the timetable's state):
      // the kept list is dropped so the map shows it on its next look, not after the next job moves.
      const onNotice = () => import('./lib/flow.mjs').then((flow) => flow.dropFlow()).catch(() => {})
      // The crew's script links are looked at before the first helper runs and every few seconds after: a link a job's
      // folder took is put back, and the helpers that fell over it are tried again at once (lib/crew-links.mjs).
      const links = () => {
        try { if (keepCrewLinks({ log }).healed.length) { const again = timetableRetryFailed(); if (again.length) log(`[crew-links] tried again: ${again.join(', ')}`) } } catch (err) { log(`[crew-links] ${err.message}`) }
      }
      if (!demo) {
        links()
        const every = setInterval(links, CREW_LINKS_MS)
        every.unref?.()
        closers.push(async () => clearInterval(every))
        // The yard as a whole is looked at every few minutes (lib/standing-still.mjs). When it has stood still for an
        // hour it is listed under "Needs you" at once, and the helpers that failures stopped are tried again.
        const still = async () => {
          try {
            const seen = await lookAtYard({ log })
            if (seen.began || seen.ended) onNotice()
            if (seen.began) { const again = timetableRetryFailed(); if (again.length) log(`[standing-still] tried again: ${again.join(', ')}`) }
          } catch (err) { log(`[standing-still] ${err.message}`) }
        }
        const first = setTimeout(still, 20_000)
        first.unref?.()
        const looks = setInterval(still, STILL_EVERY_MS)
        looks.unref?.()
        closers.push(async () => { clearTimeout(first); clearInterval(looks) })
      }
      startTimetable({ ...(demo ? { locked: 'This is the sample yard: its helpers are listed with made-up times, and none of them runs here.' } : {}), env: engineUrl ? { BOTYARD_API_URL: engineUrl } : {}, log, onNotice })
      closers.push(stopTimetable)
    })
  }

  // Off this computer the map needs a sign-in (lib/map-signin.mjs); on it, nothing changes.
  const gate = createGate({ file: signInFile(env), log })

  /**
   * The sign-in, for Settings. GET, for whoever has the map open: whether the map listens past this computer, whether a
   * pass phrase is set, how many devices are signed in, and whether this device is one of them. POST `{ action: 'new' }`,
   * for the person at this computer and never a bot: a new pass phrase, given back this once; every device is signed out.
   */
  async function mapPass(req, res) {
    const file = signInFile(env)
    const here = fromThisComputer(req)
    if (req.method === 'GET') {
      if (!here && !req.signedInToMap) return send(res, 403, { error: 'Botyard only answers its own page' })
      return send(res, 200, { open: !loopbackOnly(env.BOTYARD_HOST), ...signInState(file), signedIn: Boolean(req.signedInToMap), here })
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'Use GET or POST' })
    if (!here) return send(res, 403, { error: 'The pass phrase is set on the computer Botyard runs on' })
    if (req.headers.authorization || req.headers['x-botyard-script'] || refuseBots() && botBehind(req)) return send(res, 403, { error: 'This is the owner\'s, not a bot\'s' })
    try {
      const body = await readBody(req)
      if (body.action !== 'new') return send(res, 400, { error: 'Unknown action' })
      const phrase = madePhrase()
      await setPhrase(phrase, { file })
      return send(res, 200, { phrase, ...signInState(file) })
    } catch (err) { return send(res, err.status || 400, { error: String(err?.message || err).slice(0, 200) }) }
  }

  /** Everything under /api; anything else is `next()`'s. A request from another device passes the sign-in first, the page's files too. */
  const middleware = (req, res, next) => {
    if (gate(req, res)) return undefined
    const url = new URL(req.url, 'http://x')
    if (url.pathname.slice(0, 5) !== '/api/') return next ? next() : send(res, 404, { error: 'Nothing is here' })
    if (url.pathname === '/api/studio/map-pass') return mapPass(req, res)
    const owner = whose(url.pathname)
    if (owner === 'mine') return mine(req, res, url, door)
    if (owner === 'map') {
      // The map's own API acts with the owner's powers for whoever calls it: the page has no sign-in. A change asked
      // for by a program that runs for a bot is refused (it could answer its own card, or change its own limits).
      // The one thing a bot does call here is a connector, with its own pass in the path. Reads stay open.
      if (!reads(req) && !GATEWAY_PATH.test(url.pathname) && refuseBots() && botBehind(req)) return send(res, 403, { error: 'This is the owner\'s, not a bot\'s' })
      return apiMiddleware(req, res, next)
    }
    // The engine speaks to this computer only. Anyone else is told nothing is here.
    if (!engineUrl || !fromThisComputer(req)) return send(res, 404, { error: 'Not found' })
    return toEngine(req, res, engineUrl, keysDir(env))
  }

  return { middleware, engine: running, engineUrl, get phone() { return doorServer }, door, close }
}

/** The whole service on its ports. Resolves once the page answers. */
export async function startStudio({ env = process.env, log = console.log, ...options } = {}) {
  const demo = options.demo === true
  const port = Number(env.PORT) || (demo ? 5275 : 5274)
  const host = env.BOTYARD_HOST || '127.0.0.1'
  // The people port first: if Botyard is already running here, stop before anything else is touched.
  if (!(await portFree(port, host))) throw inUse('Botyard', port, 'PORT')
  const studio = await createStudio({ env, log, ...options })
  const server = http.createServer((req, res) => studio.middleware(req, res, () => page(req, res)))
  try { await listen(server, port, host) } catch (err) { await studio.close(); throw err.code === 'EADDRINUSE' ? inUse('Botyard', port, 'PORT') : err }
  const url = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${server.address().port}`
  log(`Botyard → ${url}${demo ? ' (the demo: a made-up yard, gone when you stop it)' : ''}`)
  // Listening past this computer: anyone on that network can reach the port, so they sign in.
  if (!loopbackOnly(host)) {
    const made = await ensurePhrase({ file: signInFile(env) })
    log(`The map also answers other devices on the network (BOTYARD_HOST=${host}). They sign in with a pass phrase; this computer needs none.`)
    if (made) log(`The pass phrase, shown this once:  ${made}\nIt is kept only as a hash. To set your own, run \`npm run map-pass\` in the studio folder.`)
    else log('The pass phrase is the one already set. `npm run map-pass` in the studio folder sets a new one.')
  }
  return {
    ...studio, server, url,
    close: async () => {
      await new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.() })
      await studio.close()
    },
  }
}

/** Build the page when this folder has never been built: the first `npm start` after a clone. */
function buildIfMissing(log) {
  if (fs.existsSync(path.join(BUILT, 'index.html'))) return
  log('Building the map: this happens once, on the first start.')
  const built = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], { cwd: studioRoot(), stdio: 'inherit', shell: process.platform === 'win32' })
  if (built.status !== 0 || !fs.existsSync(path.join(BUILT, 'index.html'))) throw new Error('The map could not be built. Run `npm install`, then `npm run build`, and read what it says.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const has = (flag) => process.argv.includes(flag)
  try {
    // A launch with no terminal behind it (a desktop shortcut) writes its log to a folder instead.
    if (process.env.BOTYARD_LOG_DIR) {
      fs.mkdirSync(process.env.BOTYARD_LOG_DIR, { recursive: true })
      globalThis.console = new Console({
        stdout: fs.createWriteStream(path.join(process.env.BOTYARD_LOG_DIR, 'server.log'), { flags: 'a' }),
        stderr: fs.createWriteStream(path.join(process.env.BOTYARD_LOG_DIR, 'server-error.log'), { flags: 'a' }),
      })
      process.on('warning', (warning) => console.warn(warning.message))
    }
    const [major, minor] = process.versions.node.split('.').map(Number)
    if (major < 22 || (major === 22 && minor < 13)) throw new Error(`Botyard needs Node.js 22.13 or newer, and this is ${process.versions.node}. Get a newer one from https://nodejs.org (24 is recommended), then start again.`)
    buildIfMissing(console.log)
    const studio = await startStudio({ demo: has('--demo') })
    let stopping = false
    for (const signal of ['SIGTERM', 'SIGINT']) {
      process.on(signal, async () => {
        if (stopping) return
        stopping = true
        // Runs in progress go on under their keepers; everything this process holds is closed.
        await Promise.race([studio.close(), new Promise((resolve) => setTimeout(resolve, 8000))])
        process.exit(0)
      })
    }
  } catch (err) {
    console.error(err.message)
    // The log is a stream that would not be written before the exit: the reason goes in at once, so the
    // desktop app can show it (a Windows start once failed with an empty log and no reason).
    if (process.env.BOTYARD_LOG_DIR) {
      try { fs.appendFileSync(path.join(process.env.BOTYARD_LOG_DIR, 'server-error.log'), `${err.stack || err.message}\n`) } catch { /* nowhere to write */ }
    }
    process.exit(1)
  }
}
