/**
 * The phone door: a second, separate server for the Botyard app.
 *
 * The office API answers only its own page on this machine and that does not change. This door
 * is what may be reachable from another device, so it holds a short list of named actions and
 * nothing else: there is no way through it to a path, a command, a thread or the engine's own API.
 *
 * It refuses to start without BOTYARD_PHONE_TOKEN, and it refuses any request that carries an
 * Origin header, because the app sends none and every browser does. That closes the door on a web
 * page reaching it from a browser on the same network, whatever token that page might guess.
 *
 * A phone gets in with its own key, sent as a bearer token, or, on a way that is not HTTPS, with a
 * request signed with that key (lib/signed.mjs), so the key itself does not cross the network. Two
 * paths need neither: `POST /v1/pair`, where a pairing code is the proof (lib/pair-codes.mjs), and
 * `POST /v1/hooks/<token>`, where an outside service sends an event to a routine's webhook and the
 * token in the address is the proof (lib/webhooks.mjs). Both sit behind the same lockout as wrong keys.
 */
import { markCards, readCards, withCardState } from './lib/cards.mjs'
import http from 'node:http'
import { sendJson } from './lib/page-guard.mjs'
import { dataDir } from './lib/home.mjs'
import path from 'node:path'
import { createHash, timingSafeEqual } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { awayFile, noteArrival, readAway } from './lib/away.mjs'
import { changeCounts, changeDetail } from './lib/changes.mjs'
import { cameThroughEdge, edgeFile, readEdge, signPlay } from './lib/edge.mjs'
import { addDevice, deviceView, devicesFile, findDevice, readDevices, retireShared, revokeDevice, touchDevice } from './lib/devices.mjs'
import { guardFolder, readGuard, writeGuard } from './lib/guard.mjs'
import { companySettings } from './lib/company.mjs'
import { crewFaces, readFace } from './lib/studio.mjs'
import { ConnectorError, connectorList, loadTools, setAccess, settleHeld } from './lib/connectors.mjs'
import { settleFound } from './lib/find-projects.mjs'
import { acceptSmallFixes, decideImprovement, leadOf } from './lib/improvement-actions.mjs'
import { activityPage, botList, botPage, improvementsView, instructionsOf, moneyView, todaySpend, restoreInstructions, runDetail, runList, saveInstructions } from './lib/crew.mjs'
import { throttleAct, throttleState } from './lib/throttle.mjs'
import { heldFile } from './engine/hold-runs.mjs'
import { tracksPage, tripAct, tripPage } from './lib/tracks.mjs'
import { traceView } from './lib/trace-view.mjs'
import { reviewAct, reviewBlocks, reviewOf } from './lib/diff-review.mjs'
import { projectIssues, switchIssues } from './lib/github-issues.mjs'
import { channelAct, launchView, setReleaseTo, startRelease, tellState } from './lib/launch.mjs'
import { botBehind } from './engine/caller.mjs'
import { addBot, addProject, addStarterCrew, archiveProject, botSettings, firstRun, firstRunMark, helperAct, helperTimetable, moveProject, nameStudio, newBotChoices, removeBot, removeVariable, renameProject, saveBot, setVariable, setupAct, setupState } from './lib/shape.mjs'
import { readTimers } from './lib/library.mjs'
import { crewFlow } from './lib/flow.mjs'
import { managerSummary } from './lib/manager.mjs'
import { crewFolder, readModels } from './lib/models.mjs'
import { readPlans } from './lib/plans.mjs'
import {
  EngineError, acceptQuestion, addComment, addJob, addRoutine, editRoutine, agentModels, answerQuestion, cancelJob, chatList, chatThread, decideApproval,
  jobDetail, jobWorkspace, pauseBot, pauseRoutine, proofImage, rejectQuestion, removeRoutine, reopenJob, retryJob, resumeBot, resumeRoutine,
  routineList, runRoutine, sendChat, settleConnectCard, stopJob, studioSummary, companyId, crewOf,
  MAX_ATTACH_BYTES, PROOF_TYPES, uploadChatPicture,
} from './lib/engine.mjs'
import { PREVIEW_PORT, listPreviews, previewRoot, startPreviews } from './lib/previews.mjs'
import { artifactList, documentRevisions, editJob, jobList, jobPage, projectPage, restoreDocument, routinePage, saveGoal, setRoutineSchedule } from './lib/work.mjs'
import { locate as locateProjectFile, readSlice, readThumb, rangeOf, projectFiles } from './lib/project-files.mjs'
import { liveSessions as readLiveSessions } from './lib/sessions.mjs'
import { OWN_PATH, ownPages, ownPagesRequest } from './lib/own-pages.mjs'
import { statusView } from './lib/status.mjs'
import { crewStatus, statusPhone } from './lib/status-crew.mjs'
import { reviewRecord, reviewSources, sendMarks } from './lib/marks.mjs'
import { dropItem, holdItem, readTray, sendTray, waitingQuestions } from './lib/tray.mjs'
import { digestView, takeBackDefault } from './lib/digest.mjs'
import { answerAlways, removeRule, rulesView, tryRule } from './lib/card-rules.mjs'
import { snoozeCard, storeCardKey } from './lib/card-acts.mjs'
import { brainRoute } from './lib/brain.mjs'
import { workList } from './lib/work-list.mjs'
import { liveHub, serveLive } from './lib/live.mjs'
import { crewNow } from './lib/now.mjs'
import { ntfyFile, ntfyView, ntfyWatch, publish, readNtfy, testPush, writeNtfy } from './lib/ntfy.mjs'
import { readTailnet } from './lib/tailnet.mjs'
import { screenView } from './lib/screen.mjs'
// The phone link: one-time pairing codes, signed requests, and the versions each side tells the other.
import { codesFile, redeemCode } from './lib/pair-codes.mjs'
import { checkSigned, isSigned, nonceStore, signedBody } from './lib/signed.mjs'
import { FEATURES, appTooOld, serviceVersion } from './lib/app-versions.mjs'
import { acceptRepository, repositoryPage } from './lib/repository-yes.mjs'
import { addWebhook, removeWebhook, setWebhook, takeEvent } from './lib/webhooks.mjs'
import { watch } from './lib/load.mjs'

const MIN_TOKEN = 32
const MAX_BODY = 16 * 1024
/** A bot's instructions are a long text: the two paths that carry one take this much. */
const MAX_LONG_BODY = 512 * 1024
const MAX_FAILURES = 10
const FAILURE_WINDOW_MS = 5 * 60 * 1000
const SHOWN_SESSIONS = 12
const JOB_ACTIONS = { stop: stopJob, cancel: cancelJob, reopen: reopenJob, retry: retryJob }
const BOT_ACTIONS = { pause: pauseBot, resume: resumeBot }
const ROUTINE_ACTIONS = { run: runRoutine, pause: pauseRoutine, resume: resumeRoutine, remove: removeRoutine }
const SEEN_EVERY_MS = 60 * 1000
const SESSIONS_TTL_MS = 60 * 1000
const SESSIONS_WAIT_MS = 700
const MANAGER_FRESH_MS = 4_000
/** What a phone screen shows of a long text: a job's document. */
const PHONE_DOC_CHARS = 12_000
const SHOWN_BOT_REVISIONS = 5

const digest = (value) => createHash('sha256').update(String(value)).digest()
const waitUpTo = (ms) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms)
  timer.unref?.()
})

export function tokenMatches(header, token) {
  const given = /^Bearer (.+)$/.exec(header || '')?.[1]
  return Boolean(given) && timingSafeEqual(digest(given), digest(token))
}

const send = sendJson

function sendImage(res, { type, bytes }) {
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': bytes.length,
    'Cache-Control': 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(bytes)
}

/** A file of a project folder, read in place: the route checked the path before anything was opened. */
const projectFile = (root, rel) => ({ ...locateProjectFile({ root, path: rel }), download: true })

/** The small picture for the library's grid: made here when it is a PNG, the file itself otherwise. */
const projectThumb = (root, rel) => readThumb(locateProjectFile({ root, path: rel }))

/** A file's bytes, the whole of it or the slice a `Range` header asked for (audio and video seek). */
function sendFile(res, file, download, req) {
  const head = { 'Content-Type': file.type, 'Cache-Control': 'max-age=300', 'X-Content-Type-Options': 'nosniff' }
  if (download) head['Content-Disposition'] = 'attachment'
  const asked = rangeOf(req?.headers?.range, file.size)
  if (!asked) {
    res.writeHead(416, { 'Content-Range': `bytes */${file.size}`, ...head })
    return res.end()
  }
  const bytes = readSlice(file, asked)
  res.writeHead(asked.whole ? 200 : 206, { ...head, 'Content-Length': bytes.length, ...(asked.whole ? {} : { 'Content-Range': `bytes ${asked.start}-${asked.end}/${file.size}`, 'Accept-Ranges': 'bytes' }) })
  return res.end(bytes)
}

/** The address the app reached this PC on, so links it gets back work from wherever it is. */
const hostOf = (req) => {
  const host = (req.headers.host || '').replace(/:\d+$/, '')
  return /^[\w.-]+$/.test(host) ? host : '127.0.0.1'
}

/** Build links for an app that came through Cloudflare: signed, on the play address. */
const playLink = (cloud) => (cloud ? (key) => `https://${cloud.play}/open/${key}?g=${signPlay(cloud.gate, key)}` : undefined)

/** The Status page as the phone draws it: the same sections as the map's (lib/status-crew.mjs). */
async function statusForPhone({ force = false, quick = false } = {}) {
  // `quick` is the first answer: the crew's part and the project rows last read, without waiting for a reader.
  const [view, blocks] = await Promise.all([statusView({ force, quick }), crewStatus()])
  // With the runs waiting to start and what bots were refused, as on the map (lib/line.mjs).
  return statusPhone(view, await (await import('./lib/line.mjs')).withYardBlocks(blocks))
}

/** A file's own bytes, as the app sends a picture: no JSON around it. */
async function readBytes(req, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new EngineError(413, 'Pictures are limited to 10 MB')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function readBody(req, limit = MAX_BODY) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new EngineError(413, 'That is too long')
    chunks.push(chunk)
  }
  if (!size) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new EngineError(400, 'That was not JSON')
  }
}

/** The coding sessions live on this computer right now, including those the engine did not start. */
const liveSessions = async () => (await readLiveSessions({ limit: SHOWN_SESSIONS })).map(({ title, harness, project }) => ({ title, harness, project }))

const clip = (text, max) => {
  const s = String(text ?? '')
  return s.length > max ? { text: s.slice(0, max), trimmed: true } : { text: s, trimmed: false }
}

/** The crew list for a phone: state, engine and why, tokens, and the waste flag, without the org chart. */
const phoneBots = ({ bots, wasteAt, wasteStale, at }) => ({
  bots: bots.map((b) => ({
    id: b.id, name: b.name, title: b.title, status: b.status, state: b.state, resting: Boolean(b.resting), limit: Boolean(b.limit),
    engine: b.engine, model: b.model, why: b.why, tokensToday: b.tokensToday, tokensWeek: b.tokensWeek,
    waste: b.waste ? { runs: b.waste.runs, wasted: b.waste.wasted, share: b.waste.share, flagged: b.waste.flagged, causes: b.waste.causes } : null,
  })),
  wasteAt, wasteStale, at,
})

/** One bot for a phone: its page without the instructions' text (up to 200 KB) and with its last few settings changes. */
const phoneBot = ({ instructions, revisions, ...page }) => ({
  ...page,
  revisions: revisions.slice(0, SHOWN_BOT_REVISIONS),
  instructions: instructions ? { file: instructions.file, managed: Boolean(instructions.managed) } : null,
})

/** What a job's page adds on a phone: what it hangs off and waits on, its documents (cut short), files, runs and cost. */
const phoneJobMore = (page) => ({
  // What was done and where it stands, for the top of the phone's job screen (lib/job-summary.mjs).
  summary: page.summary,
  // Its priority, and its place in the line of waiting runs in the engine's words (lib/line.mjs): null when it runs or is closed.
  priority: page.priority || 'medium',
  start: page.start ? {
    state: page.start.state, head: page.start.head, why: page.start.why, rankNote: page.start.rankNote || '', bot: page.start.bot || '',
    busy: (page.start.busy || []).map(({ jobId, ref, title }) => ({ jobId, ref, title })),
    ahead: (page.start.ahead || []).map(({ jobId, ref, title, why }) => ({ jobId, ref, title, why })), moreAhead: page.start.moreAhead || 0,
  } : null,
  parent: page.parent, children: page.children, blockedBy: page.blockedBy, blocks: page.blocks,
  documents: page.documents.map(({ key, title, body, trimmed, revision, by, at }) => {
    const cut = clip(body, PHONE_DOC_CHARS)
    return { key, title, body: cut.text, trimmed: trimmed || cut.trimmed, revision, by, at }
  }),
  files: page.files.map(({ id, name, kind, size }) => ({ id, name, kind, size })),
  products: page.products.filter((w) => w.url).map(({ id, title, url, summary }) => ({ id, title, url, summary })),
  runs: page.runs,
  cost: page.cost,
})

/** Projects in the owner's ranking: named ones first in that order, the rest after in their own (as the map's rank.js). */
function rankProjects(projects, ranked) {
  const at = new Map(ranked.map((name, i) => [name, i]))
  return projects
    .map((p, i) => ({ p, i, r: at.has(p.name) ? at.get(p.name) : ranked.length + i }))
    .sort((a, b) => a.r - b.r)
    .map((x) => x.p)
}

/** The company for a phone, read only: who is in it and the open invites. No email addresses, secrets or switches. */
const phoneCompany = ({ name, about, code, members, invites }) => ({
  name, about, code,
  members: members.map(({ id, name: who, role, active, since }) => ({ id, name: who, role, active, since })),
  invites: invites.map(({ id, role, expires }) => ({ id, role, expires })),
})

export function phoneHandler({ token, faces = {}, connectors = {}, engine = {}, sessions = liveSessions, previews = previewRoot(), previewPort = PREVIEW_PORT, devices = devicesFile(), guard = guardFolder(), firstRunFile = path.join(process.env.BOTYARD_DATA || dataDir(), 'first-run.json'), shape = {}, away = awayFile(), edge = edgeFile(), port = 5288, crew = crewFolder(), plans = readPlans, timers = readTimers, throttle = { heldFile: heldFile(process.env.BOTYARD_DATA || dataDir()) }, screen = screenView(), ntfy = null, tailnet = () => readTailnet({ port }), fetcher = fetch, tools: toolYard = null }) {
  const failures = new Map()
  const seen = new Map()
  const watched = new Map()
  const nonces = nonceStore()
  const codes = codesFile(devices)
  // Read and archived marks are added as each answer goes out, so a mark shows at once though the
  // summary itself is cached.
  const cards = path.join(guard, 'cards.json')
  const sorted = (view) => (view && Array.isArray(view.needsYou) ? { ...view, needsYou: withCardState(view.needsYou, readCards(cards)) } : view)
  const options = engine.fetcher ? { fetcher: engine.fetcher } : undefined

  // The office-wide thread scan walks every transcript on this PC, and here that is hundreds of
  // files: many seconds. The phone's first screen only needs the dozen sessions
  // that are running, so the door keeps the last answer and refreshes it behind the request. No
  // /v1/ answer ever waits for the scan.
  const scans = { at: 0, list: null, running: null }
  const scanSessions = () => {
    if (scans.running) return scans.running
    scans.running = Promise.resolve()
      .then(() => sessions())
      .then((list) => {
        scans.at = Date.now()
        scans.list = list
      })
      .catch(() => undefined)
      .finally(() => {
        scans.running = null
      })
    return scans.running
  }
  const recentSessions = async () => {
    const current = scans.list && Date.now() - scans.at < SESSIONS_TTL_MS
    const running = current ? null : scanSessions()
    if (scans.list) return scans.list
    if (running) await Promise.race([running, waitUpTo(SESSIONS_WAIT_MS)])
    return scans.list || []
  }
  // Warm it, so the first summary after a door restart does not go without the list.
  scanSessions()

  // The summary and the chat list are the phone's first screen. The engine can take a second or
  // more to answer them, so the door keeps the last answer and serves it at once, refreshing it
  // behind the request. The last good answer is never thrown away, and a door that has no answer
  // yet waits for the engine rather than sending an empty studio.
  const summaryCache = { at: 0, value: null, error: null, running: null }
  const chatsCache = { at: 0, value: null, error: null, running: null }
  const managerCache = { at: 0, value: null, error: null, running: null }

  const buildSummary = async (options) => {
    const [summary, live, plans] = await Promise.all([studioSummary(options), recentSessions(), readPlans()])
    const limits = readGuard(guard)
    const tunnel = readAway(away)
    const notices = [
      ...(limits.tripped ? [{ kind: 'blocked', id: '', title: 'Claude bots are paused', detail: 'The token guard stopped them at your limit. Raise it or turn it off in Botyard.' }] : []),
      ...(tunnel?.changed ? [{ kind: 'blocked', id: '', title: 'Your home internet address changed', detail: `Away access needs it. In the WireGuard app, edit this studio's tunnel and set Endpoint to ${tunnel.endpoint}:${tunnel.port}.` }] : []),
    ]
    const next = { ...summary, needsYou: [...notices, ...summary.needsYou], sessions: live, guard: limits, plans }
    return next
  }

  /**
   * Builds the phone's first screen and keeps the last good answer. A build that fails keeps that
   * answer and says what went wrong, so the phone can tell "nothing is happening" from "the engine
   * is down" instead of being shown an empty studio.
   */
  const refreshSummary = (options) => {
    if (summaryCache.running) return summaryCache.running
    summaryCache.running = buildSummary(options)
      .then((next) => {
        summaryCache.value = next
        summaryCache.at = Date.now()
        summaryCache.error = null
        return next
      })
      .catch((err) => {
        summaryCache.error = err?.message || 'The crew\'s engine is not running on this computer'
        throw err
      })
      .finally(() => { summaryCache.running = null })
    return summaryCache.running
  }

  const refreshChats = (options) => {
    if (chatsCache.running) return chatsCache.running
    chatsCache.running = chatList(options)
      .then((bots) => {
        chatsCache.value = { bots }
        chatsCache.at = Date.now()
        chatsCache.error = null
        return chatsCache.value
      })
      .catch((err) => {
        chatsCache.error = err?.message || 'The crew\'s engine is not running on this computer'
        throw err
      })
      .finally(() => { chatsCache.running = null })
    return chatsCache.running
  }

  /**
   * The summary, at once when the door has an answer, and after the engine answers when it has
   * not: an empty studio is worse than a slow one. A door with no answer yet and an engine that
   * is down answers with the error, as the door always did.
   */
  const summarySoon = async (options) => {
    const seen = summaryCache
    if (seen.value) {
      refreshSummary(options).catch(() => undefined)
      return seen.error ? { ...seen.value, error: seen.error } : seen.value
    }
    return refreshSummary(options)
  }

  /**
   * The manager's view (who is on what, where each piece of work stands, what happened today),
   * kept the same way. Both the phone's Home and the 3D map ask for it every few seconds, so an
   * answer younger than MANAGER_FRESH_MS is not rebuilt.
   */
  const refreshManager = (options) => {
    if (managerCache.running) return managerCache.running
    managerCache.running = Promise.all([managerSummary({ folder: crew, ...options }), summarySoon(options).catch(() => null)])
      .then(([manager, summary]) => {
        managerCache.value = { ...manager, needsYou: summary?.needsYou || [] }
        managerCache.at = Date.now()
        managerCache.error = null
        return managerCache.value
      })
      .catch((err) => {
        managerCache.error = err?.message || 'The crew\'s engine is not running on this computer'
        throw err
      })
      .finally(() => { managerCache.running = null })
    return managerCache.running
  }
  // The live line the phone's foreground service listens to (lib/live.mjs): one reader for every phone.
  const live = liveHub({
    // Its own build each round with a fresh attention feed, so a question card is on the line within one round
    // and not after the 20 s cache; the screens get the same answer.
    summary: async () => {
      const next = await buildSummary({ ...options, fresh: true })
      Object.assign(summaryCache, { value: next, at: Date.now(), error: null })
      return sorted(next)
    },
    questionsOf: (job) => waitingQuestions({ job }, options),
    pace: async () => (await throttleState(throttle)).now || '',
    spend: () => todaySpend(options),
  })
  // Pushes through ntfy (lib/ntfy.mjs) hang off the same line, so one reader serves the phones and the pushes.
  const pushes = ntfy ? ntfyWatch({ file: ntfy, join: live.join, fetcher, log: (text) => console.log(text) }) : null

  const managerSoon = async (options) => {
    const seen = managerCache
    if (!seen.value) return refreshManager(options)
    if (Date.now() - seen.at > MANAGER_FRESH_MS) refreshManager(options).catch(() => undefined)
    return seen.error ? { ...seen.value, error: seen.error } : seen.value
  }

  /** The chat list, the same way: at once when there is one, the error when there is not. */
  const chatsSoon = async (options) => {
    const seen = chatsCache
    if (seen.value) {
      refreshChats(options).catch(() => undefined)
      return seen.error ? { ...seen.value, error: seen.error } : seen.value
    }
    return refreshChats(options)
  }

  // Warm the phone's first screen, the way the session scan is warmed, so the first request after
  // a restart is answered from cache instead of waiting for the engine.
  const warmed = Promise.all([
    refreshSummary(options).catch(() => undefined),
    refreshChats(options).catch(() => undefined),
  ])

  const lockedOut = (ip) => {
    const entry = failures.get(ip)
    if (!entry) return false
    if (Date.now() - entry.since > FAILURE_WINDOW_MS) {
      failures.delete(ip)
      return false
    }
    return entry.count >= MAX_FAILURES
  }
  const failed = (ip) => {
    const entry = failures.get(ip) || { count: 0, since: Date.now() }
    entry.count += 1
    failures.set(ip, entry)
  }

  const handler = async (req, res) => {
    // Through Cloudflare every request comes from this PC's tunnel, so wrong keys count against the
    // phone's own address, which the Worker passes on.
    const viaEdge = cameThroughEdge(req)
    const ip = viaEdge ? `edge:${String(req.headers['x-botyard-client'] || '')}` : req.socket?.remoteAddress || ''
    // A provider sending the owner back to a page of their own (a bank's sign-in): no device key on that request, so the
    // page answers only its own started state, and the browser gets a fixed page with nothing of the studio in it.
    const back = /^\/v1\/callback\/([a-z0-9][a-z0-9-]{0,31})(?:\?|$)/.exec(req.url || '')
    if (back) {
      if (req.method !== 'GET') return send(res, 405, { error: 'Use GET' })
      const { ownCallback } = await import('./lib/own-pages.mjs')
      const got = await ownCallback(back[1], new URL(req.url, 'http://phone').searchParams)
      if (!got.found) return send(res, 404, { error: 'Not found' })
      const words = got.ok ? ['Connected', 'You can close this.'] : ['Not connected', 'That did not work. Open the page in Botyard and try again.']
      const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${words[0]}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:30rem;margin:15vh auto;padding:0 20px}</style><h1>${words[0]}</h1><p>${words[1]}</p>`
      res.writeHead(got.ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' })
      return res.end(html)
    }
    if (req.headers.origin) return send(res, 403, { error: 'The phone door does not answer web pages' })
    // An event from outside for a routine's webhook (lib/webhooks.mjs). The token in the address is the proof, so no
    // key is asked for, and the sender is no Botyard app, so it is never told to update one. Wrong tokens and wrong
    // signatures count against the sender like wrong keys, and a sender that is locked out is not listened to.
    const hookAt = /^\/v1\/hooks(?:\/([^?]*))?(?:\?|$)/.exec(req.url || '')
    if (hookAt) {
      if (lockedOut(ip)) return send(res, 429, { error: 'Too many wrong tries. Try again later' })
      return takeEvent(req, res, hookAt[1] || '', { failed: () => failed(ip), options })
    }
    // An app older than the door can serve is told so before anything else, so it can say "update".
    const old = appTooOld(req.headers['x-botyard-app'])
    if (old) return send(res, 426, old)
    if (lockedOut(ip)) return send(res, 429, { error: 'Too many wrong tokens. Try again later' })
    // A pairing code handed in for a key: the code is the proof, so this comes before any key is asked
    // for. A wrong, used or run-out code counts as a wrong key does.
    if (/^\/v1\/pair(?:\?|$)/.test(req.url || '')) {
      if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' })
      let asked
      try { asked = await readBody(req) } catch (err) { return send(res, err.status || 400, { error: err.message }) }
      const answer = redeemCode(codes, asked, { devices })
      if (answer.wrong) failed(ip)
      else failures.delete(ip)
      return send(res, answer.status, answer.wrong ? answer.body : { ...answer.body, version: serviceVersion(), features: FEATURES })
    }
    const key = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1]
    // A signed request carries no key: the device is the one whose kept hash made the signature.
    const signed = !key && isSigned(req) ? checkSigned(req, { devices, nonces }) : null
    if (signed?.refused) {
      if (signed.counts) failed(ip)
      return send(res, signed.refused.status, signed.refused.body)
    }
    if (signed) {
      const whole = await signedBody(req, signed.bodyHash, /^\/v1\/chats\/[^/]+\/pictures(?:\?|$)/.test(req.url || '') ? MAX_ATTACH_BYTES : MAX_LONG_BODY)
      if (whole.refused) {
        if (whole.counts) failed(ip)
        return send(res, whole.refused.status, whole.refused.body)
      }
      req = whole.req
    }
    const device = signed ? signed.device : key ? findDevice(devices, key) : null
    if (!device && (readDevices(devices).sharedRetired || !tokenMatches(req.headers.authorization, token))) {
      failed(ip)
      return send(res, 401, { error: 'Wrong or missing token' })
    }
    failures.delete(ip)
    if (device && Date.now() - (seen.get(device.id) || 0) > SEEN_EVERY_MS) {
      seen.set(device.id, Date.now())
      touchDevice(devices, device.id)
    }
    try {
      noteArrival(away, ip)
    } catch (err) {
      console.error('Could not note a visit through the tunnel:', err.message)
    }

    const { pathname, searchParams } = new URL(req.url, 'http://phone')
    const job = /^\/v1\/jobs\/([^/]+)$/.exec(pathname)
    const comment = /^\/v1\/jobs\/([^/]+)\/comments$/.exec(pathname)
    const changes = /^\/v1\/jobs\/([^/]+)\/changes$/.exec(pathname)
    const proof = /^\/v1\/proof\/([^/]+)$/.exec(pathname)
    const face = /^\/v1\/faces\/([\w.-]+)$/.exec(pathname)
    const jobAction = /^\/v1\/jobs\/([^/]+)\/(stop|cancel|reopen|retry)$/.exec(pathname)
    const jobPriority = /^\/v1\/jobs\/([^/]+)\/priority$/.exec(pathname)
    const question = /^\/v1\/jobs\/([^/]+)\/questions\/([^/]+)\/(respond|accept|reject|snooze|key)$/.exec(pathname)
    const routineAction = /^\/v1\/routines\/([^/]+)\/(run|pause|resume|remove)$/.exec(pathname)
    const trip = /^\/v1\/trips\/([^/]+)$/.exec(pathname)
    const tripDo = /^\/v1\/trips\/([^/]+)\/(approve|back|context|rerun|pause|resume|stop)$/.exec(pathname)
    const tripReview = /^\/v1\/trips\/([^/]+)\/review$/.exec(pathname)
    const projectGithub = /^\/v1\/projects\/([\w-]+)\/github$/.exec(pathname)
    const connectorAct = /^\/v1\/connectors\/([a-z0-9-]+)\/(access|check)$/.exec(pathname)
    const connectCard = /^\/v1\/connect-cards\/([^/]+)$/.exec(pathname)
    const deviceRevoke = /^\/v1\/devices\/([^/]+)\/revoke$/.exec(pathname)
    const botAction = /^\/v1\/bots\/([^/]+)\/(pause|resume)$/.exec(pathname)
    const decision = /^\/v1\/approvals\/([^/]+)\/(approve|reject)$/.exec(pathname)
    const chat = /^\/v1\/chats\/([^/]+)$/.exec(pathname)
    const chatMessage = /^\/v1\/chats\/([^/]+)\/messages$/.exec(pathname)
    const chatPicture = /^\/v1\/chats\/([^/]+)\/pictures$/.exec(pathname)
    const jobMore = /^\/v1\/jobs\/([^/]+)\/more$/.exec(pathname)
    const bot = /^\/v1\/bots\/([^/]+)$/.exec(pathname)
    const run = /^\/v1\/runs\/([^/]+)$/.exec(pathname)
    const project = /^\/v1\/projects\/([^/]+)$/.exec(pathname)
    const q = (name) => searchParams.get(name) || ''
    const page = () => Math.max(0, Math.floor(Number(q('page')) || 0))
    try {
      // The app knocks here on each address it knows, and keeps the one that answers first.
      if (pathname === '/v1/hello' && req.method === 'GET') {
        const tunnel = readAway(away)
        const cloud = readEdge(edge)
        return send(res, 200, {
          away: tunnel ? `${tunnel.address}:${port}` : null,
          tailnet: tailnet()?.address || null,
          edge: cloud ? { host: `https://${cloud.studio}`, gate: cloud.gate } : null,
          version: serviceVersion(),
          features: FEATURES,
        })
      }
      // ── shaping the studio: the crew editor, setup, the first run, projects, routines, documents ──
      const get = req.method === 'GET'
      const post = req.method === 'POST'
      const botPart = /^\/v1\/bots\/([^/]+)\/(settings|remove|variables|variables\/remove|instructions|instructions\/restore)$/.exec(pathname)
      const projectAct = /^\/v1\/projects\/([^/]+)\/(rename|move|archive|restore)$/.exec(pathname)
      const repository = /^\/v1\/projects\/([^/]+)\/repositories\/([^/]+)$/.exec(pathname)
      const routinePart = /^\/v1\/routines\/([^/]+)\/(schedule|edit)$/.exec(pathname)
      const routineOne = /^\/v1\/routines\/([^/]+)$/.exec(pathname)
      const routineHook = /^\/v1\/routines\/([^/]+)\/hooks(?:\/([^/]+))?$/.exec(pathname)
      const docPart = /^\/v1\/jobs\/([^/]+)\/documents\/([^/]+)\/(revisions|restore)$/.exec(pathname)
      const shaping = { ...options, ...shape }
      const first = { file: firstRunFile, devices, ...shaping }
      if (pathname === '/v1/bots/new' && get) return send(res, 200, await newBotChoices(shaping))
      if (pathname === '/v1/bots' && post) return send(res, 201, await addBot(await readBody(req, MAX_LONG_BODY), shaping))
      if (pathname === '/v1/bots/starter' && post) return send(res, 201, await addStarterCrew(shaping))
      if (botPart) {
        const [, id, what] = botPart
        if (what === 'settings' && get) {
          const crew = connectors.crew ?? (await crewOf(await companyId(options), options)).map((a) => ({ id: a.id, name: a.name }))
          return send(res, 200, await botSettings(id, { connectors: connectorList({ crew, ...connectors.options }).connectors, ...shaping }))
        }
        if (what === 'instructions' && get) return send(res, 200, (await instructionsOf(id, options)) || { file: '', managed: false, content: '', revisionId: null, history: [] })
        if (post) {
          const body = await readBody(req, what === 'instructions' ? MAX_LONG_BODY : MAX_BODY)
          if (what === 'settings') return send(res, 200, await saveBot(id, body, shaping))
          if (what === 'remove') return send(res, 200, await removeBot(id, shaping))
          // A variable's value goes straight on to the engine; no answer carries it.
          if (what === 'variables') return send(res, 200, await setVariable(id, body.name, body.value, shaping))
          if (what === 'variables/remove') return send(res, 200, await removeVariable(id, String(body.name || ''), shaping))
          if (what === 'instructions') return send(res, 200, await saveInstructions(id, { content: body.content, baseRevisionId: body.base ?? null }, options))
          if (what === 'instructions/restore') return send(res, 200, await restoreInstructions(id, { revisionId: String(body.revision || ''), baseRevisionId: body.base ?? null }, options))
        }
      }
      // A sign-in opens on the computer Botyard runs on, so the phone is shown the line to run there; a key can be pasted from here.
      if (pathname === '/v1/setup' && get) return send(res, 200, await setupState({ fresh: searchParams.get('fresh') === '1', remote: true }))
      if (pathname === '/v1/setup' && post) return send(res, 200, await setupAct(await readBody(req), { remote: true, viaEdge }))
      if (pathname === '/v1/helpers' && get) return send(res, 200, await helperTimetable())
      // What works and what needs setting up, from real probes (lib/health.mjs): read only from the phone.
      if (pathname === '/v1/health' && get) return send(res, 200, await (await import('./lib/health.mjs')).health().rows())
      // The PC load, as the owner: the phone's key is the owner's, and the change is logged as made from the phone.
      if (pathname === '/v1/throttle' && process.env.BOTYARD_REFUSE_BOTS !== 'off' && botBehind(req)) return send(res, 403, { error: 'This is the owner\'s, not a bot\'s' })
      if (pathname === '/v1/throttle' && get) return send(res, 200, await throttleState(throttle))
      if (pathname === '/v1/throttle' && post) {
        const [status, body] = await throttleAct(await readBody(req), { ...throttle, setBy: 'owner (phone)' })
        return send(res, status, body)
      }
      if (pathname === '/v1/helpers' && post) return send(res, 200, await helperAct(await readBody(req)))
      // Tools (lib/tools.mjs, docs/tools.md): the cards, a run, its output and results, as on the page. The owner's
      // alone: the phone's key is the owner's, a bot's run is refused, and a run is written down as started from the phone.
      if (pathname === '/v1/tools' || pathname.startsWith('/v1/tools/')) {
        if (process.env.BOTYARD_REFUSE_BOTS !== 'off' && botBehind(req)) return send(res, 403, { error: 'This is the owner\'s, not a bot\'s' })
        const { toolsRequest, tools } = await import('./lib/tools.mjs')
        if (await toolsRequest(req, res, new URL(req.url, 'http://phone'), { base: '/v1/tools', by: 'owner (phone)', send, readBody, yard: toolYard || tools() })) return undefined
      }
      if (pathname === '/v1/first-run' && get) return send(res, 200, await firstRun(first))
      if (pathname === '/v1/first-run' && post) {
        const body = await readBody(req)
        if (body.action === 'name') { await nameStudio(body.name, first); return send(res, 200, await firstRun(first)) }
        return send(res, 200, await firstRunMark(body, first))
      }
      // A repository a run may have made: what its settings name, then the owner's yes. The one place the phone is
      // told where a project's folder is, since that is what the yes is about.
      if (repository && (get || post)) {
        if (process.env.BOTYARD_REFUSE_BOTS !== 'off' && botBehind(req)) return send(res, 403, { error: 'This is the owner\'s, not a bot\'s' })
        if (get) return send(res, 200, await repositoryPage(repository[1], repository[2], options))
        const body = await readBody(req)
        if (body.accept !== true) return send(res, 400, { error: 'Say accept: true' })
        return send(res, 200, await acceptRepository(repository[1], repository[2], body.seen, options))
      }
      // Adding or moving a project says whose folder it is, and a repository the owner adds is not asked about.
      if ((pathname === '/v1/projects' || projectAct) && post && process.env.BOTYARD_REFUSE_BOTS !== 'off' && botBehind(req)) return send(res, 403, { error: 'This is the owner\'s, not a bot\'s' })
      if (pathname === '/v1/projects' && post) return send(res, 201, await addProject(await readBody(req), shaping))
      if (projectAct && post) {
        const body = await readBody(req)
        if (projectAct[2] === 'rename') return send(res, 200, await renameProject(projectAct[1], body.name, shaping))
        if (projectAct[2] === 'move') return send(res, 200, await moveProject(projectAct[1], body.folder, { init: body.init === true, ...shaping }))
        return send(res, 200, await archiveProject(projectAct[1], projectAct[2] === 'archive', shaping))
      }
      if (routinePart && post) {
        const body = await readBody(req)
        if (routinePart[2] === 'schedule') return send(res, 200, await setRoutineSchedule(routinePart[1], body.plan ?? body.schedule, body.timezone ?? null, options))
        return send(res, 200, await editRoutine(routinePart[1], body, options))
      }
      if (routineOne && get) return send(res, 200, await routinePage(routineOne[1], { ...options, hookDoor: { open: true, outside: Boolean(readEdge(edge)) } }))
      // A routine's webhooks: one added (its address is in this answer and no later one), switched on or off, removed.
      if (routineHook && post) {
        if (process.env.BOTYARD_REFUSE_BOTS !== 'off' && botBehind(req)) return send(res, 403, { error: 'This is the owner\'s, not a bot\'s' })
        const body = await readBody(req)
        const [, routineId, hookId] = routineHook
        if (!hookId) return send(res, 201, await addWebhook(routineId, { name: typeof body.name === 'string' ? body.name : '', sign: body.sign === true, only: body.only }, options, { edge: readEdge(edge), port, door: { BOTYARD_PHONE_TOKEN: 'set' } }))
        if (body.remove === true) return send(res, 200, await removeWebhook(routineId, hookId, options))
        return send(res, 200, await setWebhook(routineId, hookId, { on: body.on, name: body.name, only: body.only }, options))
      }
      if (docPart && docPart[3] === 'revisions' && get) return send(res, 200, { revisions: await documentRevisions(docPart[1], decodeURIComponent(docPart[2]), options) })
      if (docPart && docPart[3] === 'restore' && post) return send(res, 200, await restoreDocument(docPart[1], decodeURIComponent(docPart[2]), String((await readBody(req)).revision || ''), options))
      if (pathname === '/v1/live' && req.method === 'GET') return serveLive(req, res, live)
      // The PC's screen, one picture at a time, view only (lib/screen.mjs). Each phone that looks is logged, once a minute.
      if (pathname === '/v1/screen' && req.method === 'GET') {
        if (!screen.on) return send(res, 404, { error: 'The screen view is off on this PC' })
        if (process.env.BOTYARD_REFUSE_BOTS !== 'off' && botBehind(req)) return send(res, 403, { error: 'This is the owner\'s, not a bot\'s' })
        const who = device ? device.name : 'the shared key'
        if (Date.now() - (watched.get(who) || 0) > SEEN_EVERY_MS) {
          watched.set(who, Date.now())
          console.log(`Screen view: ${who} is looking at this PC's screen${viaEdge ? ' through Cloudflare' : ''}`)
        }
        const jpeg = await screen.frame()
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': jpeg.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
        return res.end(jpeg)
      }
      // What each working bot is doing this minute, from its run's log (lib/now.mjs).
      if (pathname === '/v1/now' && req.method === 'GET') return send(res, 200, await crewNow(options))
      if (pathname === '/v1/summary' && req.method === 'GET') return send(res, 200, sorted(await summarySoon(options)))
      // The crew map's tree for the phone: who leads, who answers to whom, and the lines between them. The same
      // Needs-you list as the summary, so the owner node's number is the badge's.
      if (pathname === '/v1/flow' && req.method === 'GET') return send(res, 200, await crewFlow({ window: ['now', '24h', '7d'].includes(q('window')) ? q('window') : '24h', needs: async () => sorted({ needsYou: (await summarySoon(options)).needsYou }).needsYou, ...options }))
      if (pathname === '/v1/manager' && req.method === 'GET') return send(res, 200, sorted(await managerSoon(options)))
      // The owner's goal for a project, from the phone: written where the lead reads it, and said to him.
      const goal = /^\/v1\/projects\/([^/]+)\/goal$/.exec(pathname)
      if (goal && req.method === 'POST') {
        const body = await readBody(req)
        return send(res, 200, await saveGoal(goal[1], body, { tell: body.tell !== false, ...options }))
      }
      if (pathname === '/v1/cards' && req.method === 'POST') {
        const body = await readBody(req)
        const flag = (v) => (typeof v === 'boolean' ? v : undefined)
        markCards(body.keys, { read: flag(body.read), archived: flag(body.archived) }, { file: cards })
        return send(res, 200, { ok: true })
      }
      if (pathname === '/v1/jobs' && req.method === 'POST') {
        return send(res, 201, await addJob(await readBody(req), options))
      }
      if (job && req.method === 'GET') {
        const [detail, workspace, builds] = await Promise.all([
          jobDetail(job[1], options),
          jobWorkspace(job[1], options),
          listPreviews(job[1], { root: previews, host: hostOf(req), port: previewPort, link: viaEdge ? playLink(readEdge(edge)) : undefined }),
        ])
        return send(res, 200, { ...detail, changes: await changeCounts(workspace ?? undefined), previews: builds })
      }
      if (changes && req.method === 'GET') {
        const detail = await changeDetail((await jobWorkspace(changes[1], options)) ?? undefined)
        return detail ? send(res, 200, detail) : send(res, 404, { error: 'This job has no branch to read' })
      }
      if (proof && req.method === 'GET') return sendImage(res, await proofImage(proof[1], options))
      // The bots' portraits in the home folder's faces folder: the same pictures the map shows.
      if (pathname === '/v1/faces' && req.method === 'GET') {
        const bots = (await crewOf(await companyId(options), options)).map((a) => ({ id: a.id, name: a.name }))
        const found = await crewFaces(bots, faces)
        return send(res, 200, { faces: Object.fromEntries(Object.entries(found).map(([id, url]) => [id, new URL(url, 'http://x').searchParams.get('name')])) })
      }
      if (face && req.method === 'GET') {
        const picture = await readFace(face[1], faces)
        if (!picture) return send(res, 404, { error: 'No such picture' })
        return sendImage(res, { type: picture.type, bytes: picture.data })
      }
      if (comment && req.method === 'POST') {
        const body = await readBody(req)
        return send(res, 201, await addComment(comment[1], body.text, options))
      }
      if (pathname === '/v1/routines' && req.method === 'GET') return send(res, 200, { routines: await routineList(options) })
      // Tracks: the requests and their trips; the owner answers a gate or sends work back from the phone as from the page.
      if (pathname === '/v1/tracks' && req.method === 'GET') return send(res, 200, await tracksPage(options))
      // Launch: the same board as the page; the owner may ask for a fresh check or say where an unreadable channel stands.
      if (pathname === '/v1/launch' && req.method === 'GET') return send(res, 200, await launchView())
      if (pathname === '/v1/launch' && req.method === 'POST') {
        const b = await readBody(req)
        if (b.action === 'release') await startRelease(String(b.product || ''), { ...options, ask: b.ask })
        if (b.action === 'tell') tellState({ product: String(b.product || ''), channel: String(b.channel || ''), state: String(b.state || ''), tone: String(b.tone || ''), next: String(b.next || '') })
        // Where a release goes, and the product's channel list, are the plan's own data (docs/launch.md).
        if (b.action === 'release-to') setReleaseTo({ product: String(b.product || ''), releaseTo: b.releaseTo })
        if (b.action === 'channel') channelAct({ op: String(b.op || ''), product: String(b.product || ''), channel: String(b.channel || ''), ids: b.ids })
        return send(res, 200, await launchView({ force: b.action === 'check' }))
      }
      if (trip && req.method === 'GET') return send(res, 200, await tripPage(decodeURIComponent(trip[1]), options))
      // A project's GitHub switches: its labelled issues become jobs; its work ends as pull requests. Both off until set.
      if (projectGithub && req.method === 'GET') return send(res, 200, await projectIssues(projectGithub[1], options))
      if (projectGithub && req.method === 'POST') return send(res, 200, await switchIssues(projectGithub[1], await readBody(req), options))
      // The look at the whole change before it lands: the same review as the map's, drawn from view blocks.
      if (tripReview && req.method === 'GET') { const review = await reviewOf(decodeURIComponent(tripReview[1]), options); return send(res, 200, { review: { tripId: review.tripId, title: review.title, job: review.job, commit: review.commit, main: review.main, gate: review.gate, can: review.can, totals: review.totals }, view: reviewBlocks(review) }) }
      if (tripReview && req.method === 'POST') { const b = await readBody(req, 256 * 1024); await reviewAct(decodeURIComponent(tripReview[1]), { action: String(b.action || ''), note: String(b.note || ''), comments: b.comments }, options); return send(res, 200, { ok: true }) }
      if (tripDo && req.method === 'POST') { const b = await readBody(req); return send(res, 200, await tripAct(decodeURIComponent(tripDo[1]), { action: tripDo[2], step: String(b.step || ''), to: String(b.to || ''), note: String(b.note || '') }, options)) }
      if (pathname === '/v1/routines' && req.method === 'POST') return send(res, 201, await addRoutine(await readBody(req), options))
      if (routineAction && req.method === 'POST') return send(res, 200, await ROUTINE_ACTIONS[routineAction[2]](routineAction[1], options))
      if (pathname === '/v1/guard' && req.method === 'POST') return send(res, 200, writeGuard(guard, await readBody(req)))
      if (pathname === '/v1/devices' && req.method === 'GET') {
        const state = readDevices(devices)
        const tunnel = readAway(away)
        return send(res, 200, {
          sharedActive: !state.sharedRetired,
          current: device?.id || null,
          devices: state.devices.map(deviceView),
          away: tunnel && { address: tunnel.address, up: tunnel.up, changed: tunnel.changed },
          tailnet: tailnet(),
        })
      }
      // Pushes through ntfy: the settings (never the access token) and a test push. The owner's only.
      if (pathname === '/v1/ntfy' || pathname === '/v1/ntfy/test') {
        if (!ntfy) return send(res, 404, { error: 'This door sends no pushes' })
        if (process.env.BOTYARD_REFUSE_BOTS !== 'off' && botBehind(req)) return send(res, 403, { error: 'This is the owner\'s, not a bot\'s' })
        if (pathname === '/v1/ntfy' && req.method === 'GET') return send(res, 200, ntfyView(ntfy))
        if (pathname === '/v1/ntfy' && req.method === 'POST') {
          try {
            const view = writeNtfy(ntfy, await readBody(req))
            pushes?.check()
            return send(res, 200, view)
          } catch (err) { return send(res, 400, { error: err.message }) }
        }
        if (pathname === '/v1/ntfy/test' && req.method === 'POST') {
          const settings = readNtfy(ntfy)
          if (!settings.topic) return send(res, 409, { error: 'Turn pushes on first' })
          try { await publish(settings, testPush(settings), { fetcher }) } catch (err) { return send(res, 502, { error: err.message }) }
          return send(res, 200, { ok: true })
        }
        return send(res, 405, { error: 'Use GET or POST' })
      }
      if (pathname === '/v1/devices' && req.method === 'POST') return send(res, 201, addDevice(devices, (await readBody(req)).name))
      if (pathname === '/v1/devices/retire-shared' && req.method === 'POST') {
        if (!device) return send(res, 409, { error: 'Update this device to its own key first' })
        retireShared(devices)
        return send(res, 200, { ok: true })
      }
      if (deviceRevoke && req.method === 'POST') {
        if (device?.id === deviceRevoke[1]) return send(res, 409, { error: 'That is the device you are using' })
        revokeDevice(devices, deviceRevoke[1])
        return send(res, 200, { ok: true })
      }
      // Reviews: what can be marked on a job or in a chat, the send (the owner's only), and the kept record (lib/marks.mjs).
      if (pathname === '/v1/marks/sources' && req.method === 'GET') return send(res, 200, await reviewSources({ job: q('job'), bot: q('bot') }, { picture: (id) => `/v1/proof/${id}`, ...options }))
      if (pathname === '/v1/marks' && req.method === 'GET') return send(res, 200, await reviewRecord({ job: q('job'), project: q('project'), id: q('id') }, options))
      // The decision digest at the top of the home screen, the same one the map shows (lib/digest.mjs).
      if (pathname === '/v1/digest' && req.method === 'GET') return send(res, 200, await digestView(options))
      if (pathname === '/v1/digest' && req.method === 'POST') {
        if (process.env.BOTYARD_REFUSE_BOTS !== 'off' && botBehind(req)) return send(res, 403, { error: 'This is the owner\'s, not a bot\'s' })
        const body = await readBody(req)
        if (body.action === 'take-back') return send(res, 200, await takeBackDefault({ jobId: body.jobId, cardId: body.cardId }, options))
        return send(res, 400, { error: 'Take back' })
      }
      // Standing rules for cards, the same ones the map lists (lib/card-rules.mjs): the list, a rule tried on the
      // last 30 days before it is saved (nothing is written), and a rule removed.
      if (pathname === '/v1/card-rules' && req.method === 'GET') return send(res, 200, await rulesView(options))
      if (pathname === '/v1/card-rules' && req.method === 'POST') {
        if (process.env.BOTYARD_REFUSE_BOTS !== 'off' && botBehind(req)) return send(res, 403, { error: 'This is the owner\'s, not a bot\'s' })
        const body = await readBody(req)
        if (body.action === 'try') return send(res, 200, await tryRule({ jobId: body.jobId, cardId: body.cardId, verb: body.verb, answers: body.answers, reason: body.reason, always: body.always }, options))
        if (body.action === 'remove') return send(res, 200, await removeRule(String(body.id || ''), options))
        return send(res, 400, { error: 'Try or remove' })
      }
      // The answer tray beside Needs you, the same one the map holds (lib/tray.mjs).
      if (pathname === '/v1/tray' && req.method === 'GET') return send(res, 200, { items: readTray() })
      if (pathname === '/v1/tray/questions' && req.method === 'GET') return send(res, 200, await waitingQuestions({ job: q('job'), bot: q('bot') }, options))
      if (pathname === '/v1/tray' && req.method === 'POST') {
        if (process.env.BOTYARD_REFUSE_BOTS !== 'off' && botBehind(req)) return send(res, 403, { error: 'This is the owner\'s, not a bot\'s' })
        const body = await readBody(req, MAX_LONG_BODY)
        if (body.action === 'hold') return send(res, 200, holdItem(body.item || {}))
        if (body.action === 'drop') return send(res, 200, dropItem(String(body.key || '')))
        if (body.action === 'send') return send(res, 200, await sendTray({ keys: Array.isArray(body.keys) ? body.keys.map(String) : null, settle: (id, verb, extra) => settleHeld(id, verb, { ...extra, ...connectors.options }).catch(() => null), ...options }))
        return send(res, 400, { error: 'Hold, drop or send' })
      }
      if (pathname === '/v1/marks' && req.method === 'POST') {
        if (process.env.BOTYARD_REFUSE_BOTS !== 'off' && botBehind(req)) return send(res, 403, { error: 'This is the owner\'s, not a bot\'s' })
        return send(res, 201, await sendMarks(await readBody(req, MAX_LONG_BODY), options))
      }
      if (jobAction && req.method === 'POST') return send(res, 200, await JOB_ACTIONS[jobAction[2]](jobAction[1], options))
      // A job's priority, the one thing about a job the phone changes: it decides which waiting run starts first.
      if (jobPriority && req.method === 'POST') return send(res, 200, await editJob(jobPriority[1], { priority: String((await readBody(req)).priority || '') }, options))
      if (botAction && req.method === 'POST') return send(res, 200, await BOT_ACTIONS[botAction[2]](botAction[1], options))
      if (question && req.method === 'POST') {
        const [, jobId, questionId, verb] = question
        const body = await readBody(req)
        // "Always for this kind": the answer is given and saved as a standing rule in one step (lib/card-rules.mjs).
        if (body.always) {
          if (process.env.BOTYARD_REFUSE_BOTS !== 'off' && botBehind(req)) return send(res, 403, { error: 'This is the owner\'s, not a bot\'s' })
          return send(res, 200, await answerAlways({ jobId, cardId: questionId, verb, answers: body.answers, reason: body.reason, always: body.always }, options))
        }
        if (verb === 'respond') return send(res, 200, await answerQuestion(jobId, questionId, body.answers, options))
        // Set aside until later, or brought back; and a key pasted on its card (lib/card-acts.mjs).
        if ((verb === 'snooze' || verb === 'key') && process.env.BOTYARD_REFUSE_BOTS !== 'off' && botBehind(req)) return send(res, 403, { error: 'This is the owner\'s, not a bot\'s' })
        if (verb === 'snooze') return send(res, 200, await snoozeCard({ jobId, cardId: questionId, choice: String(body.choice || '') }, options))
        if (verb === 'key') return send(res, 200, await storeCardKey({ jobId, cardId: questionId, key: body.key }, { viaEdge }, options))
        // A card that held a bot's call on the owner's own account: the yes sends it, the no tells the bot.
        if (verb === 'accept') { const out = await acceptQuestion(jobId, questionId, options); await settleHeld(questionId, 'accept', connectors.options).catch(() => null); settleFound(questionId); return send(res, 200, out) }
        const out = await rejectQuestion(jobId, questionId, body.reason, options)
        await settleHeld(questionId, 'reject', { reason: body.reason || '', ...connectors.options }).catch(() => null)
        settleFound(questionId)
        return send(res, 200, out)
      }
      if (decision && req.method === 'POST') {
        const body = await readBody(req)
        return send(res, 200, await decideApproval(decision[1], decision[2], body.note, options))
      }
      if (pathname === '/v1/chats' && req.method === 'GET') return send(res, 200, await chatsSoon(options))
      // Status: Botyard now, every project, the crew's sections and what own pages add (lib/status-crew.mjs).
      // Trace: a run's timeline, a trip's steps, and where the week went, as a view the app draws (lib/trace-view.mjs).
      if (pathname === '/v1/trace' && req.method === 'GET') return send(res, 200, await traceView({ run: q('run'), trip: q('trip'), back: q('back') }, options))
      if (pathname === '/v1/status' && req.method === 'GET') return send(res, 200, await statusForPhone({ force: q('force') === '1', quick: q('quick') === '1' }))
      if (pathname === '/v1/models' && req.method === 'GET') {
        // Which model every bot runs on, the free models' health and the subscriptions: files and the engine only.
        return send(res, 200, await readModels({ folder: crew, agents: () => agentModels(options), plans: await plans(), phone: true }))
      }
      // Check now on the Models screen: starts the crew's free-check helper through the timetable, answers at once.
      if (pathname === '/v1/models/check' && req.method === 'POST') {
        const [{ startFreeCheck }, { timetableAct }] = await Promise.all([import('./lib/models.mjs'), import('./lib/timetable.mjs')])
        const [status, body] = await startFreeCheck({ folder: crew, act: timetableAct })
        return send(res, status, body)
      }
      // The map's sections, read the same way the map reads them and cut down for a phone.
      // The Work list, the same one the map shows: pieces of work by tab, with project, bot and search (lib/work-list.mjs).
      // `/v1/jobs` below stays for an app that still asks for piles.
      if (pathname === '/v1/work' && req.method === 'GET') {
        return send(res, 200, await workList({ tab: q('tab') || undefined, project: q('project'), bot: q('bot'), q: q('q'), period: q('period') || undefined, limit: Number(q('limit')) || undefined, ...options }))
      }
      if (pathname === '/v1/jobs' && req.method === 'GET') {
        // 'all' is every pile; a phone that names none gets the older Active pile, as it always did.
        return send(res, 200, await jobList({ pile: q('pile') === 'all' ? '' : q('pile') || 'active', project: q('project'), bot: q('bot'), q: q('q'), page: page(), ...options }))
      }
      if (jobMore && req.method === 'GET') {
        return send(res, 200, phoneJobMore(await jobPage(jobMore[1], { previews, previewHost: hostOf(req), previewPort, ...options })))
      }
      if (pathname === '/v1/bots' && req.method === 'GET') return send(res, 200, phoneBots(await botList({ folder: crew, ...options })))
      if (bot && req.method === 'GET') return send(res, 200, phoneBot(await botPage(bot[1], { folder: crew, ...options })))
      if (pathname === '/v1/runs' && req.method === 'GET') return send(res, 200, await runList({ bot: q('bot'), status: q('status'), page: page(), ...options }))
      if (run && req.method === 'GET') return send(res, 200, await runDetail(run[1], options))
      if (pathname === '/v1/activity' && req.method === 'GET') return send(res, 200, await activityPage({ page: page(), bot: q('bot'), ...options }))
      // The owner's notes, read-only (lib/brain.mjs); the door's key is already checked, a bot's run is refused.
      if (await brainRoute(req, res, { pathname, query: searchParams, base: '/v1/brain', send, readBody, local: false, botBehind })) return
      if (pathname === '/v1/spend' && req.method === 'GET') return send(res, 200, await moneyView({ folder: crew, ...options }))
      if (pathname === '/v1/improvements' && req.method === 'GET') {
        await acceptSmallFixes({ folder: crew, engine: options }).catch(() => [])
        return send(res, 200, improvementsView({ folder: crew, lead: (await leadOf(options).catch(() => null))?.name || '' }))
      }
      const finding = pathname.match(/^\/v1\/improvements\/(IMP-\d{1,6})$/)
      if (finding && req.method === 'POST') {
        const body = await readBody(req)
        return send(res, 200, await decideImprovement(finding[1], { action: String(body.action || ''), reason: body.reason }, { folder: crew, engine: options }))
      }
      if (pathname === '/v1/projects' && req.method === 'GET') {
        // The ranking is saved through /v1/guard, as the map saves it: { ranked } and { shelved }.
        const [manager, limits] = [await managerSoon(options), readGuard(guard)]
        const shelf = new Set(limits.shelved)
        return send(res, 200, {
          projects: rankProjects(manager.projects, limits.ranked).map((p) => ({ ...p, shelved: shelf.has(p.name) })),
          ranked: limits.ranked,
          shelved: limits.shelved,
        })
      }
      if (project && req.method === 'GET') {
        const [info, manager] = await Promise.all([projectPage(project[1], options), managerSoon(options)])
        const counts = manager.projects.find((p) => p.id === project[1]) || null
        const here = new Set(counts?.bots || [])
        const { folders, ...rest } = info
        return send(res, 200, {
          ...rest,
          counts,
          shelved: readGuard(guard).shelved.includes(info.name),
          bots: manager.bots.filter((b) => here.has(b.name)).map(({ id, name, status, model, why, job }) => ({ id, name, status, model, why, job })),
          lines: manager.lines.filter((l) => l.projectId === project[1] || l.project === info.name),
        })
      }
      if (pathname === '/v1/timers' && req.method === 'GET') return send(res, 200, { timers: await timers() })
      if (pathname === '/v1/library' && req.method === 'GET') return send(res, 200, await artifactList({ cursor: q('cursor'), kind: q('kind') || 'all', ...options }))
      // The projects' own files: the art, voice and sound folders, read in place through a path-checked
      // route (lib/project-files.mjs). The phone plays them straight off the disk, a range at a time.
      if (pathname === '/v1/library/files' && req.method === 'GET') return send(res, 200, projectFiles({ cursor: q('cursor'), kind: q('kind') || 'all', q: q('q'), project: q('project'), refresh: q('refresh') }))
      if (pathname === '/v1/library/file' && req.method === 'GET') return sendFile(res, projectFile(q('root'), q('path')), q('download'), req)
      if (pathname === '/v1/library/thumb' && req.method === 'GET') return sendFile(res, projectThumb(q('root'), q('path')), '', req)
      // Connectors: what is connected and who may use it. Adding one and signing in happen on the PC,
      // where the service sends the owner back to.
      if (pathname === '/v1/connectors' && req.method === 'GET') {
        const crew = connectors.crew ?? (await crewOf(await companyId(options), options)).map((a) => ({ id: a.id, name: a.name }))
        return send(res, 200, connectorList({ crew, ...connectors.options }))
      }
      if (connectorAct && req.method === 'POST') {
        const crew = connectors.crew ?? (await crewOf(await companyId(options), options)).map((a) => ({ id: a.id, name: a.name }))
        const body = await readBody(req)
        if (connectorAct[2] === 'access') return send(res, 200, await setAccess(connectorAct[1], { bots: body.bots, writes: body.writes, owner: body.owner }, { crew, ...connectors.options }))
        await loadTools(connectorAct[1], connectors.options)
        return send(res, 200, connectorList({ crew, ...connectors.options }).connectors.find((c) => c.id === connectorAct[1]) || {})
      }
      if (connectCard && req.method === 'POST') {
        const body = await readBody(req)
        return send(res, 200, await settleConnectCard(connectCard[1], { connected: body.connected === true, service: body.service }, options))
      }
      if (pathname === '/v1/company' && req.method === 'GET') return send(res, 200, phoneCompany(await companySettings(options)))
      // A page of the owner's own (lib/own-pages.mjs): the list, and the page's own calls to its server file.
      // A phone has no use for a page's scripts and styles, so its files are not passed on.
      const own = /^\/v1\/own(\/([a-z0-9][a-z0-9-]{0,31})\/api(\/.*)?)?$/.exec(pathname)
      // A page that adds to the Status page has no view of its own: its old address answers the Status page.
      if (own?.[2] && get && (own[3] || '/').startsWith('/phone') && process.env.BOTYARD_DEMO !== '1' && ownPages().pages.some((p) => p.name === own[2] && p.status)) {
        return send(res, 200, await statusForPhone())
      }
      if (own && (get || post)) {
        const inner = new URL(`${OWN_PATH}${own[1] || ''}${req.url.slice(req.url.indexOf('?') >= 0 ? req.url.indexOf('?') : req.url.length)}`, 'http://localhost')
        const runHelper = async (name) => {
          const { timetableAct } = await import('./lib/timetable.mjs')
          return timetableAct({ action: 'run', name: String(name) })[0] === 200
        }
        return await ownPagesRequest(req, res, inner, { demo: process.env.BOTYARD_DEMO === '1', runHelper })
      }
      if (chat && req.method === 'GET') return send(res, 200, await chatThread(chat[1], options))
      if (chatMessage && req.method === 'POST') {
        const body = await readBody(req)
        return send(res, 201, await sendChat(chatMessage[1], body.text, body.requestId, { ...options, pictures: body.pictures }))
      }
      // A picture for a chat message: its bytes, with its type and name, before the message names it.
      if (chatPicture && req.method === 'POST') {
        const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
        if (!PROOF_TYPES.has(type)) return send(res, 415, { error: 'Send a picture: PNG, JPEG, WebP or GIF' })
        const declared = Number(req.headers['content-length'])
        if (declared > MAX_ATTACH_BYTES) return send(res, 413, { error: 'Pictures are limited to 10 MB' })
        const bytes = await readBytes(req, MAX_ATTACH_BYTES)
        return send(res, 201, await uploadChatPicture(chatPicture[1], { name: q('name'), type, bytes }, options))
      }
      return send(res, 404, { error: 'Unknown endpoint' })
    } catch (err) {
      const status = err instanceof EngineError || err instanceof ConnectorError ? err.status : 500
      return send(res, status >= 400 && status < 600 ? status : 502, { error: err.message || 'Something went wrong', ...(err.canInit ? { canInit: true } : {}) })
    }
  }
  // The warm-up of the first screen, so a caller can wait for the door to be ready.
  handler.warmed = warmed
  handler.stop = () => pushes?.stop()
  return handler
}

/** The door's server for a handler: every answer is booked by the service's own meter (lib/load.mjs); the live line is counted, not timed. */
export const doorServer = (handler) => http.createServer((req, res) => { watch('phone', req, res, { who: 'phone' }); return handler(req, res) })

export function startPhoneDoor(env = process.env) {
  const token = env.BOTYARD_PHONE_TOKEN || ''
  if (token.length < MIN_TOKEN) {
    throw new Error(`Set BOTYARD_PHONE_TOKEN to at least ${MIN_TOKEN} characters to open the phone door`)
  }
  const host = env.BOTYARD_PHONE_HOST || '127.0.0.1'
  const port = Number(env.BOTYARD_PHONE_PORT) || 5288
  const previews = previewRoot(env)
  const previewPort = Number(env.BOTYARD_PREVIEW_PORT) || PREVIEW_PORT
  const server = doorServer(phoneHandler({ token, previews, previewPort, away: awayFile(env), edge: edgeFile(env), port, ntfy: ntfyFile(env) }))
  server.listen(port, host, () => console.log(`Botyard phone door → http://${host}:${port}`))
  startPreviews({ root: previews, host, port: previewPort })
  return server
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    startPhoneDoor()
  } catch (err) {
    console.error(err.message)
    process.exitCode = 1
  }
}
