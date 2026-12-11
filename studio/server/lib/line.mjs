/**
 * The line of waiting runs, as the page and the phone show it.
 *
 * The engine works the order out and says it in words (engine/start-line.mjs). This asks it, keeps the answer a
 * few seconds (every list on the page asks at once), and hands each reader its part: a row of a list gets one
 * line, the job's own page the whole entry, Status the line itself. Nothing here orders or counts again.
 */
import { call, companyId, orElse, studioSummary } from './engine.mjs'

const KEEP_MS = 4000
let kept = null

/** The engine's line, or null from an engine that has none (an older one, or one that does not answer). */
export async function startLine(options = {}) {
  const own = Boolean(options.fetcher)   // a test's engine, or a page answering from its own: never kept
  if (!own && kept && Date.now() - kept.at < KEEP_MS) return kept.line
  const line = await orElse(companyId(options).then((id) => call(`/companies/${id}/start-line`, options)), null)
  if (!own) kept = { at: Date.now(), line }
  return line
}
/** After a change that moves the line (a new priority), the next reader asks again. */
export const forgetLine = () => { kept = null }

/** A manager line whose note only says it waits for a bot: the line's own words are better. */
const ONLY_WAITS = /^Waiting for (?!you\b|your\b).+ to (start|take|check)\b/
const PRIORITIES = new Set(['critical', 'high', 'medium', 'low'])
/** An open job with no run going and none asked for. A comment wakes its bot, which is what asks for one. */
const NOT_IN_LINE = { head: 'Not in line', why: 'No run is asked for on this job. A comment on it asks for one.' }

/** What a row of a list carries about its place: `nth` is its place in the whole line, for sorting. */
const rowOf = (entry, nth) => ({ state: entry.state, head: entry.head, why: entry.why, place: entry.place, of: entry.of, countsAs: entry.countsAs, waitedMs: entry.waitedMs, nth })

/**
 * The manager's lines (lib/manager.mjs) with each one's priority, and for a piece of work whose run waits to
 * start, its place in line (`queue`) in place of "Waiting for Builder to start". Changes the lines given.
 */
export function withLine(lines, { issues = [], line = null } = {}) {
  const priority = new Map(issues.map((i) => [i.id, i.priority]))
  const waiting = new Map()
  ;(line?.waiting || []).forEach((entry, nth) => { if (!entry.chat && entry.state !== 'after' && !waiting.has(entry.jobId)) waiting.set(entry.jobId, rowOf(entry, nth)) })
  const notes = new Map((line?.waiting || []).map((entry) => [entry.jobId, entry.note]))
  for (const l of lines) {
    const p = priority.get(l.id)
    l.priority = PRIORITIES.has(p) ? p : 'medium'
    // Only work that waits for a bot is said to wait in line: never a card that waits for the owner, never work that runs.
    if (!line || !l.open || l.pill === 'waits') continue
    const onlyWaits = ONLY_WAITS.test(l.note || '')
    if (l.stage !== 'queued' && !onlyWaits) continue
    const jobId = (l.jobIds || [l.id]).find((id) => waiting.has(id))
    if (jobId) {
      l.queue = waiting.get(jobId)
      if (onlyWaits && notes.get(jobId)) l.note = notes.get(jobId)
    } else if (onlyWaits && l.stage === 'queued') {
      // It reads "Waiting for Builder to start", and no run is asked for: nothing will start it as it stands.
      l.queue = { state: 'none', head: NOT_IN_LINE.head, why: NOT_IN_LINE.why, place: null, of: null, nth: null }
      l.note = 'Not in line: no run is asked for'
    }
  }
  return lines
}

/**
 * A job's own part of the line, for its page: the whole entry when a run waits to start; for an open job with
 * no run going and none asked for, the words that say so; null for a job that runs or is closed.
 */
export function jobStart(line, { id, status, live = false } = {}) {
  if (!line || !id) return null
  // A run that follows one that is going is not a job waiting to start: its page says what the running one does.
  const entry = (line.waiting || []).find((w) => w.jobId === id && !w.chat && w.state !== 'after')
  if (entry) return { ...entry, liftsEveryMs: line.liftsEveryMs }
  if (live || ['done', 'cancelled', 'in_review'].includes(status)) return null
  return { state: 'none', ...NOT_IN_LINE, ahead: [], busy: [], waitsOn: [], liftsEveryMs: line.liftsEveryMs }
}

/**
 * The line for Status and the phone: the counts in words, and the jobs that wait to start, first to start first.
 * A chat's reply and a run that only follows one that is going are counted, not listed: neither is a job waiting.
 */
export function lineView(line, { most = 30 } = {}) {
  if (!line) return null
  const c = line.counts || {}
  const all = line.waiting || []
  const jobs = all.filter((w) => !w.chat && w.state !== 'after')
  const chats = all.filter((w) => w.chat).length
  const one = (n, word, words) => `${n} ${n === 1 ? word : words}`
  const count = (state) => jobs.filter((w) => w.state === state).length
  const parts = [
    count('next') ? one(count('next'), 'starts now', 'start now') : '',
    count('bot') ? one(count('bot'), 'waits for room on its bot', 'wait for room on their bot') : '',
    count('crew') ? one(count('crew'), 'waits for a free run', 'wait for a free run') : '',
    count('pace') ? one(count('pace'), 'is kept by Stop', 'are kept by Stop') : '',
    count('held') ? one(count('held'), 'is held for a reason of its own', 'are held for a reason of their own') : '',
  ].filter(Boolean)
  const also = [chats ? one(chats, 'chat reply', 'chat replies') : '', c.after ? one(c.after, 'run that follows one that is going', 'runs that follow one that is going') : ''].filter(Boolean)
  return {
    at: line.at, total: jobs.length, stopped: Boolean(line.stopped), most: line.most || 0, running: line.running || 0, counts: c,
    summary: jobs.length ? `${parts.join(', ')}.${also.length ? ` Also asked for: ${also.join(', ')}.` : ''}` : also.length ? `No job waits to start. Also asked for: ${also.join(', ')}.` : 'No job waits to start.',
    rows: jobs.slice(0, most).map((w) => ({
      jobId: w.jobId, ref: w.ref, title: w.title, bot: w.bot, priority: w.priority, countsAs: w.countsAs, waitedMs: w.waitedMs,
      state: w.state, head: w.head, why: w.why,
    })),
    more: Math.max(0, jobs.length - most),
  }
}

const PRIORITY_WORD = { critical: 'Critical', high: 'High', medium: '', low: 'Low' }

/**
 * The line as blocks of the Status page (view-blocks.js on the PC, the app's own view on the phone): a heading
 * with the count, the counts in words, and the first few to start. Nothing when no job waits.
 */
export function lineBlocks(view, { most = 4 } = {}) {
  if (!view || !view.total) return []
  const rows = view.rows.slice(0, most)
  return [
    { kind: 'heading', text: `In line to start: ${view.total}` },
    {
      kind: 'rows', wide: true,
      items: [
        ...rows.map((r) => ({
          title: `${r.ref} ${r.title}`.trim(),
          detail: `${r.head}${r.bot && !r.head.includes(r.bot) ? `, ${r.bot}` : ''}`,
          note: r.state === 'next' ? '' : r.why,
          right: PRIORITY_WORD[r.priority] || '',
          tone: r.state === 'pace' ? 'warn' : '',
        })),
        { title: view.total > rows.length ? `And ${view.total - rows.length} more, in the order they start` : 'In the order they start', detail: `${view.summary} Work, Up next has every one.` },
      ],
    },
  ]
}

/**
 * How many cards wait for the owner, counted the way the Needs you page and the bell count them (lib/cards.mjs):
 * the number the Status page says must be the number of cards the page it points at shows.
 */
async function cardsWaiting(options) {
  const [{ needsList }, { waitingCount, withCardState }] = await Promise.all([import('./flow.mjs'), import('./cards.mjs')])
  const needs = await needsList({ read: async () => (await studioSummary(options)).needsYou, ...options })
  return waitingCount(withCardState(needs))
}

/** The Work list's count in each tab (lib/manager.mjs `workCounts`), from the view the page already keeps. */
async function workTabs() {
  const { studioView } = await import('./studio.mjs')
  return (await studioView())?.manager?.work || null
}

/**
 * The Status page's crew blocks with what the engine alone knows added: the runs waiting to start after the
 * numbers, and what bots were refused after the checks. Either is left out when the engine does not say.
 * The "Waiting for you" figure is set to the Needs you page's own count (`needs`, read here when not given).
 * The work not started and the work blocked are said as the Work list says them (`work`: its tabs' counts, read
 * from the view the page keeps when not given): "Up next" and "Blocked" there and here are the same numbers.
 */
export async function withYardBlocks(blocks, { needs, work, ...options } = {}) {
  const { laneBlocks, laneView } = await import('./lane.mjs')
  const [line, lane, cards, tabs] = await Promise.all([
    startLine(options), laneView(options),
    needs === undefined ? orElse(cardsWaiting(options), null) : needs,
    work === undefined ? (options.fetcher ? null : orElse(workTabs(), null)) : work,
  ])
  const int = Number.isInteger
  const tile = (t) => {
    if (t?.label === 'Waiting for you' && int(cards)) return { ...t, value: String(cards), tone: cards ? 'warn' : 'good', note: cards ? 'cards in Needs you' : '' }
    if (t?.label === 'Waiting to start' && int(tabs?.next)) return { ...t, label: 'Up next', value: String(tabs.next), note: tabs.backlog ? `and ${tabs.backlog} in the backlog` : '' }
    if (t?.label === 'Blocked' && int(tabs?.blocked)) return { ...t, value: String(tabs.blocked), tone: tabs.blocked ? 'warn' : '' }
    return t
  }
  const out = blocks.map((b) => (b?.kind === 'tiles' && Array.isArray(b.items) ? { ...b, items: b.items.map(tile) } : b))
  const checks = out.findIndex((b) => b.kind === 'heading' && b.text === 'Does everything work')
  if (lane?.total) {
    const next = out.findIndex((b, i) => i > checks && b.kind === 'heading')
    out.splice(checks < 0 || next < 0 ? out.length : next, 0, ...laneBlocks(lane))
  }
  const tiles = out.findIndex((b) => b.kind === 'tiles')
  out.splice(tiles < 0 ? 0 : tiles + 1, 0, ...lineBlocks(lineView(line)))
  return out
}
