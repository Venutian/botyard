/**
 * The line of waiting runs, as the owner reads it: for every wake that has not started, why it waits, its place
 * among the ones waiting for the same thing, and what stands ahead of it.
 *
 * `tick()` (runner.mjs) starts the queued wakes in this order: the owner's chats first, then by `startOrder` (the
 * job's priority, one step better for each half hour waited), oldest first among equals. Nothing here starts,
 * holds or writes anything: it asks the same `hold()` the tick asks, in the same order, and says the answer in
 * words. The page, the phone and the MCP server read this; none of them works the order out again.
 *
 * A turn of the tick starts one wake after another, and each start takes a place (the bot's own room, the crew's
 * limit). The same is counted here, so with three jobs waiting for a bot with room for one, the first reads
 * "starts now" and the other two read second and third in its line.
 */
import fs from 'node:fs'
import { hold, limitOf, startOrder, WAIT_LIFTS_MS } from './runner.mjs'
import { maxRunsOf, runSettings } from './boundary.mjs'
import { stoppedFile } from './pace.mjs'
import { heldFile as memoryHeldFile } from './memory.mjs'
import { displayOf } from './codes.mjs'

export const PRIORITIES = ['critical', 'high', 'medium', 'low']
const rankOf = (priority) => (PRIORITIES.includes(priority) ? PRIORITIES.indexOf(priority) : PRIORITIES.indexOf('medium'))
const NO_ROOM = 'The bot has no room for another run'
const GOING = 'A run is already going on this job'
const MOST_AHEAD = 3
const iso = (ms) => new Date(ms).toISOString()
const short = (text, most = 100) => { const t = String(text || '').replace(/\s+/g, ' ').trim(); return t.length > most ? `${t.slice(0, most - 1)}…` : t }

/** The order the tick starts waiting wakes in. `tick()` keeps its own copy of this line; a test holds the two together. */
export const byStart = (now) => (a, b) => Number(Boolean(b.job?.conversationAgentId)) - Number(Boolean(a.job?.conversationAgentId)) || startOrder(a, now) - startOrder(b, now)

/** "35 min", "2 h 10 min", "3 d". */
export function waitedWords(ms) {
  const minutes = Math.max(0, Math.round(ms / 60_000))
  if (minutes < 1) return 'under a minute'
  if (minutes < 60) return `${minutes} min`
  if (minutes < 48 * 60) return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`
  return `${Math.round(minutes / 1440)} d`
}

/** What a priority counts as after its wait: one step up per half hour, critical at best. */
export function standing(priority, waitedMs) {
  const lifted = Math.floor(Math.max(0, waitedMs) / WAIT_LIFTS_MS)
  const rank = rankOf(priority)
  return { priority: PRIORITIES[rank], lifted: Math.min(lifted, rank), countsAs: PRIORITIES[Math.max(0, rank - lifted)], nextLiftInMs: rank - lifted > 0 ? WAIT_LIFTS_MS - (Math.max(0, waitedMs) % WAIT_LIFTS_MS) : null }
}

/** Why `a` starts before `b`, in a few words. Both are entries of the line, `a` earlier in it. */
function aheadWhy(a, b) {
  if (a.chat && !b.chat) return 'Your chat with a bot goes first'
  const cap = (word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`
  const lifted = a.lifted ? `${cap(a.priority)}, counts as ${a.countsAs} after waiting ${waitedWords(a.waitedMs)}` : ''
  if (a.order < b.order) return lifted ? `${lifted}${a.countsAs === b.countsAs ? '; it has waited longer' : ''}` : `${cap(a.priority)} priority`
  return lifted ? `${lifted}; it was asked for earlier` : 'Same priority, asked for earlier'
}

/**
 * The line now.
 * @returns {{ at: string, liftsEveryMs: number, stopped: boolean, most: number, running: number, leaving: number,
 *   counts: { next: number, bot: number, crew: number, pace: number, held: number, after: number },
 *   waiting: Array<{ wakeId, jobId, ref, title, botId, bot, chat, priority, countsAs, lifted, nextLiftInMs, askedAt, waitedMs,
 *     state: 'next'|'bot'|'crew'|'pace'|'held'|'after', why: string, place: number|null, of: number|null,
 *     ahead: Array<{ jobId, ref, title, why }>, moreAhead: number, busy: Array<{ jobId, ref, title, since }>, waitsOn: Array<{ id, ref, title, status }>,
 *     head: string, note: string, rankNote: string }> }}  `head`, `note` and `rankNote` are `lineWords` of the entry,
 *   so no reader words them again.
 *   `state`: 'next' starts on the engine's next turn; 'bot' waits for room on its bot; 'crew' waits for the whole
 *   crew's limit; 'pace' is kept by Stop; 'held' waits for a reason of its own (`why`); 'after' follows a run that
 *   is going, or is about to start, on the same job. `place` is its place among the
 *   wakes waiting for the same room (1 is first), `leaving` the queued wakes that will never start (a closed job).
 */
export function startLine(store, { dataDir = '', now = Date.now() } = {}) {
  const settings = runSettings(dataDir)
  const most = maxRunsOf(settings)
  let stopped = false
  try { stopped = Boolean(dataDir) && fs.existsSync(stoppedFile(dataDir)) } catch { /* read as not stopped */ }
  // The engine holds new runs while the computer is short of memory (memory.mjs): its file says so, and why.
  let noMemory = ''
  try { const held = dataDir ? JSON.parse(fs.readFileSync(memoryHeldFile(dataDir), 'utf8')) : null; noMemory = held?.since ? String(held.why || 'memory is short') : '' } catch { /* no hold on record */ }
  const running = store.row("SELECT COUNT(*) AS n FROM runs WHERE status IN ('running', 'queued')").n
  const names = new Map(store.rows('SELECT id, name FROM agents').map((a) => [a.id, a.name]))
  const codes = new Map()
  const refOf = (job) => displayOf(store, job?.identifier, codes) || job?.identifier || ''
  const queued = store.objects("SELECT raw FROM wakes WHERE status = 'queued' ORDER BY requested_at")
    .map((wake) => ({ wake, job: store.object('SELECT raw FROM jobs WHERE id = ?', wake.payload?.issueId || '') }))
    .sort(byStart(now))

  const waiting = []
  let leaving = 0
  let starting = 0                 // wakes ahead that take a place on this same turn
  const startingOn = new Map()     // the same, per bot
  const startingJobs = new Set()
  for (const { wake, job } of queued) {
    const agent = store.object('SELECT raw FROM agents WHERE id = ?', wake.agentId)
    const held = hold(store, wake, agent, job, { dataDir, settings, now, look: true })
    if (held.skip || held.spin) { leaving += 1; continue }
    const chat = Boolean(job.conversationAgentId)
    const waitedMs = Math.max(0, now - (Date.parse(wake.requestedAt || '') || now))
    const entry = {
      wakeId: wake.id, jobId: job.id, ref: refOf(job), title: short(job.title, 140), botId: agent.id, bot: agent.name || '', chat,
      ...standing(job.priority, waitedMs), order: startOrder({ wake, job }, now), askedAt: wake.requestedAt || '', waitedMs,
      state: 'next', why: 'Nothing holds it: it starts on the engine\'s next turn.', place: null, of: null, ahead: [], moreAhead: 0, busy: [], waitsOn: [],
    }
    const room = limitOf(agent)
    const onBot = startingOn.get(agent.id) || 0
    if (held.wait === NO_ROOM || (!held.wait && !chat && onBot >= room)) {
      entry.state = 'bot'
      entry.busy = store.objects("SELECT raw FROM runs WHERE status IN ('running', 'queued') AND agent_id = ? ORDER BY started_at", agent.id)
        .map((run) => ({ run, on: store.object('SELECT raw FROM jobs WHERE id = ?', run.issueId || '') }))
        .filter(({ on }) => on && !on.conversationAgentId)
        .map(({ run, on }) => ({ jobId: on.id, ref: refOf(on), title: short(on.title), since: run.startedAt || '' }))
      // The room is taken by what runs now, and by what starts ahead of it on this same turn.
      const taken = [entry.busy.length ? `is on ${entry.busy.map((b) => b.ref).join(', ')}` : '', onBot ? `${onBot} start${onBot === 1 ? 's' : ''} before it` : ''].filter(Boolean)
      entry.why = `${agent.name || 'Its bot'} runs ${room === 1 ? 'one job' : `${room} jobs`} at a time${taken.length ? `${entry.busy.length ? ' and ' : ', and '}${taken.join(', and ')}` : ''}.`
    } else if (held.wait === GOING) {
      // Asked for while a run on the same job is going: not a job waiting to start, it follows that run.
      entry.state = 'after'
      entry.why = 'A run is going on this job; this one starts when it ends.'
    } else if (held.wait || (wake.paceHold?.since && !wake.paceHold.until)) {
      // `paceHold` is written on a wake the tick itself holds back (a free bot's pace gate); it reads as its own reason.
      const said = held.wait || wake.paceHold.why || 'Held by the pace of the free models'
      entry.state = 'held'
      entry.why = /[.!?]$/.test(said) ? said : `${said}.`
      if ((job.blockedBy || []).length) {
        entry.waitsOn = job.blockedBy.map((b) => ({ id: b.id, ref: displayOf(store, b.identifier, codes) || b.identifier || '', title: short(b.title), status: b.status || '' }))
        const refs = entry.waitsOn.map((b) => b.ref).filter(Boolean)
        if (refs.length) entry.why = `It waits on ${refs.slice(0, 3).join(', ')}${refs.length > 3 ? ` and ${refs.length - 3} more` : ''} to finish.`
      }
    } else if (startingJobs.has(job.id)) {
      entry.state = 'after'
      entry.why = 'Another run asked for on this job starts first; this one starts when it ends.'
    } else if (stopped && !chat) {
      entry.state = 'pace'
      entry.why = 'Pace is at Stop: no new run starts until it is lifted.'
    } else if (most > 0 && !chat && running + starting >= most) {
      entry.state = 'crew'
      entry.why = `The whole crew runs ${most} at a time, and ${running + starting} ${running + starting === 1 ? 'is' : 'are'} going.`
    } else if (noMemory && !chat) {
      entry.state = 'held'
      entry.why = `This computer is short of memory (${noMemory}). It starts by itself when there is room.`
    } else {
      starting += 1
      startingJobs.add(job.id)
      if (!chat) startingOn.set(agent.id, onBot + 1)
    }
    waiting.push(entry)
  }
  // A place is among the wakes waiting for the same room: the bot's own, or the whole crew's.
  const lineOf = (entry) => (entry.state === 'bot' ? waiting.filter((w) => w.botId === entry.botId && (w.state === 'bot' || w.state === 'next') && !w.chat)
    : entry.state === 'crew' ? waiting.filter((w) => w.state === 'crew') : [])
  for (const entry of waiting) {
    const line = lineOf(entry)
    if (!line.length) continue
    const ahead = line.slice(0, line.indexOf(entry))
    const waitingAhead = ahead.filter((w) => w.state === entry.state)
    entry.place = waitingAhead.length + 1
    entry.of = line.filter((w) => w.state === entry.state).length
    entry.ahead = ahead.slice(0, MOST_AHEAD).map((w) => ({ jobId: w.jobId, ref: w.ref, title: w.title, why: w.state === 'next' ? `Starts now. ${aheadWhy(w, entry)}` : aheadWhy(w, entry) }))
    entry.moreAhead = Math.max(0, ahead.length - MOST_AHEAD)
  }
  const counts = { next: 0, bot: 0, crew: 0, pace: 0, held: 0, after: 0 }
  for (const entry of waiting) {
    counts[entry.state] += 1
    delete entry.order
    const words = lineWords(entry)
    entry.head = words.head
    entry.note = words.note
    entry.rankNote = words.rank
  }
  return { at: iso(now), liftsEveryMs: WAIT_LIFTS_MS, stopped, most, running, leaving, counts, waiting }
}

/**
 * One job's place in the line, in a sentence the owner reads on the job, the list and the phone. `entry` is the
 * job's row of `startLine().waiting`, or null when no run is asked for on it.
 * @returns {{ head: string, why: string, note: string, rank: string }} `head` a few words, `why` the sentence under
 *   it on the job, `note` the two as the one line a list has room for, `rank` what its wait has done to its priority.
 */
export function lineWords(entry) {
  if (!entry) return { head: 'Not in line', why: 'No run is asked for on this job.', note: 'No run is asked for', rank: '' }
  const nth = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`
  const why = entry.why
  const bare = String(why || '').replace(/\.$/, '')
  const waited = waitedWords(entry.waitedMs || 0)
  const rank = entry.chat ? '' : entry.lifted ? `It has waited ${waited}, so it counts as ${entry.countsAs}.`
    : entry.nextLiftInMs != null ? `It has waited ${waited}. In ${waitedWords(entry.nextLiftInMs)} it counts one step higher.` : `It has waited ${waited}.`
  if (entry.state === 'next') return { head: 'Starts now', why, note: 'Starts now', rank }
  if (entry.state === 'bot') {
    const head = entry.place === 1 ? `Next for ${entry.bot || 'its bot'}` : `${nth(entry.place)} in line for ${entry.bot || 'its bot'}`
    return { head, why, note: (entry.busy || []).length ? `${head}, who is on ${entry.busy.map((b) => b.ref).join(', ')}` : head, rank }
  }
  if (entry.state === 'crew') {
    const head = entry.place === 1 ? 'Next when a run ends' : `${nth(entry.place)} in line for a free run`
    return { head, why, note: `${head}: ${bare.charAt(0).toLowerCase()}${bare.slice(1)}`, rank }
  }
  if (entry.state === 'pace') return { head: 'Kept by Stop', why, note: 'Kept by Stop until the pace is lifted', rank }
  if (entry.state === 'after') return { head: 'After this run', why, note: 'Another run follows when this one ends', rank: '' }
  return { head: 'Waits', why, note: bare, rank }
}
