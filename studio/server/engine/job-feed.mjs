/**
 * The job list as a feed: which jobs changed since a caller last asked.
 *
 * The map's server kept its view of the yard by asking for every job the yard has ever had, 17 MB of them on
 * 11 December 2026, after every write to the store. Of 7,900 jobs about 35 were open and a write changes one.
 * A caller of this feed reads the whole list once, a thousand jobs at a time, and after that only the jobs that
 * changed, each as the same row the job list gives (`GET /companies/:id/issues`): the same jobs, no chats,
 * nothing hidden.
 *
 *   GET /companies/:id/job-changes[?after=<place>&limit=<n>]
 *   → { place, more, reset, total, gone: [ids], jobs: [rows] }
 *
 * `place` is where the caller now stands: it sends it back as `after` and gets what changed since. `more` says
 * another page waits (ask again with the new place). `gone` names jobs that left the list (hidden, or turned
 * into a chat). `reset` says the place sent was not this engine's (it restarted) or is too old to follow: the
 * answer then starts from nothing, and the caller drops what it held.
 *
 * How a change is found: when the store has been written (`storeStamp`), every listed job's columns that say it
 * moved (its state, priority, times, project, bot and parent) are read through the list's index, with no job's
 * text, and each row whose columns moved gets the next number. The shown code of a job comes from its project's
 * letters, so those are part of it.
 *
 * The engine also writes a few marks on a job without moving its times (the workspace of its run, a budget hold,
 * an overlap wait, the breaker's mark). Those are in the row too, and the columns do not show them: so every
 * `ROWS_READ_MS`, if the store was written, each row's own text is read and held to a print of the text that was
 * last told. A mark written that way reaches a caller within that time; every other change at its next ask.
 *
 * Nothing is written to the store, and nothing is kept on disk: a restart starts a new feed.
 */
import { randomBytes } from 'node:crypto'
import { displayInText } from './codes.mjs'
import { JOBS_LISTED_SQL, Refused, storeStamp } from './read.mjs'

/** Jobs sent at a time unless the caller asks for fewer. */
export const FEED_PAGE = 1000
/** How many jobs that left the list are remembered: a caller further behind than that starts again. */
const MOST_GONE = 2000
/**
 * How often, at most, every row's text is read for a change its columns do not show. With 7,900 jobs that
 * reading takes about a tenth of a second, the columns about a hundredth: so the columns are read after every
 * write, and the texts once a minute.
 */
export const ROWS_READ_MS = 60_000
/** Rows asked for by id at a time. */
const TEXTS_AT_A_TIME = 500

// Every column here is in the job list's index, so the read never touches a job's text.
const PRINT_SQL = `SELECT id, COALESCE(status, '') || '|' || COALESCE(priority, '') || '|' || COALESCE(last_activity_at, '') || '|' || COALESCE(updated_at, '') || '|' || COALESCE(project_id, '')
  || '|' || COALESCE(assignee_agent_id, '') || '|' || COALESCE(parent_id, '') || '|' || COALESCE(completed_at, '') || '|' || COALESCE(cancelled_at, '') AS print
  FROM jobs WHERE ${JOBS_LISTED_SQL}`

const feeds = new WeakMap()

function feedOf(store, companyId) {
  let byCompany = feeds.get(store)
  if (!byCompany) feeds.set(store, byCompany = new Map())
  let feed = byCompany.get(companyId)
  // The name has a digit and no dash, so a place (`name-number`) reads back in one way only.
  if (!feed) byCompany.set(companyId, feed = { name: `f${randomBytes(8).toString('hex')}`, seq: 0, stamp: null, letters: null, rows: new Map(), gone: [], goneFloor: 0, textsStamp: null, textsAt: -Infinity })
  return feed
}

/** A print of a row's text: its length and a hash of its letters. Two texts with one print are taken to be one text. */
function printOf(text) {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return text.length * 0x100000000 + (hash >>> 0)
}

/** Bring the feed up to the store as it is now. Does nothing while the store has not been written. */
function follow(store, companyId, feed, now) {
  const stamp = storeStamp(store)
  if (feed.stamp !== stamp) followColumns(store, companyId, feed, stamp)
  if (feed.textsStamp !== stamp && now - feed.textsAt >= ROWS_READ_MS) followTexts(store, companyId, feed, stamp, now)
}

/** The rows whose columns moved, through the list's index; each gets the next number, and the print of its text as it is now. */
function followColumns(store, companyId, feed, stamp) {
  // A project's letters are part of every one of its jobs' shown codes.
  const letters = JSON.stringify([store.object('SELECT raw FROM company LIMIT 1')?.issuePrefix || '', store.rows('SELECT id, raw FROM projects ORDER BY id').map((row) => [row.id, JSON.parse(row.raw).code || null])])
  if (feed.letters !== null && feed.letters !== letters) feed.rows.clear()
  feed.letters = letters
  const seen = new Set()
  const moved = []
  for (const row of store.rows(PRINT_SQL, companyId)) {
    seen.add(row.id)
    const had = feed.rows.get(row.id)
    if (had && had.print === row.print) continue
    feed.rows.set(row.id, { print: row.print, seq: ++feed.seq, text: 0 })
    moved.push(row.id)
  }
  for (let from = 0; from < moved.length; from += TEXTS_AT_A_TIME) {
    for (const row of store.rows('SELECT id, list_raw FROM jobs WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(moved.slice(from, from + TEXTS_AT_A_TIME)))) feed.rows.get(row.id).text = printOf(row.list_raw)
  }
  // The first reading has every row's text in it: nothing more to look for until the store is written again.
  if (moved.length === feed.rows.size) feed.textsStamp = stamp
  if (seen.size !== feed.rows.size) {
    for (const id of [...feed.rows.keys()]) {
      if (seen.has(id)) continue
      feed.rows.delete(id)
      feed.gone.push({ id, seq: ++feed.seq })
    }
    while (feed.gone.length > MOST_GONE) feed.goneFloor = feed.gone.shift().seq
  }
  feed.stamp = stamp
}

/** The rows whose text changed with no column moved: each row's text is read and held to the print last told. */
function followTexts(store, companyId, feed, stamp, now) {
  for (const row of store.rows(`SELECT id, list_raw FROM jobs WHERE ${JOBS_LISTED_SQL}`, companyId)) {
    const had = feed.rows.get(row.id)
    const text = printOf(row.list_raw)
    if (!had || had.text === text) continue
    had.text = text
    had.seq = ++feed.seq
  }
  feed.textsStamp = stamp
  feed.textsAt = now
}

/** Where a caller stands, from what it sent: the feed's name and a number, or nothing. */
function placeOf(after, feed) {
  const found = /^(f[0-9a-f]{16})-(\d{1,15})$/.exec(String(after ?? ''))
  if (!found) return { at: 0, reset: Boolean(after) }
  const at = Number(found[2])
  // Another engine's place, a number this feed has not reached, or one older than the jobs it remembers leaving.
  if (found[1] !== feed.name || at > feed.seq || at < feed.goneFloor) return { at: 0, reset: true }
  return { at, reset: false }
}

/** GET /companies/:id/job-changes, as the JSON text to send: each job's row is the text the store keeps, as in the job list. */
export function jobChangesText(store, companyId, query = {}, { now = Date.now() } = {}) {
  const asked = query.limit === undefined ? FEED_PAGE : /^\d+$/.test(String(query.limit)) ? Number(query.limit) : 0
  if (!(asked > 0)) throw new Refused(400, `limit must be a positive integer up to ${FEED_PAGE}`)
  const limit = Math.min(asked, FEED_PAGE)
  const feed = feedOf(store, companyId)
  follow(store, companyId, feed, now)
  const { at, reset } = placeOf(query.after, feed)
  const head = (place, more, gone, jobs) => `{"place":${JSON.stringify(`${feed.name}-${place}`)},"more":${more},"reset":${reset},"total":${feed.rows.size},"gone":${JSON.stringify(gone)},"jobs":[${jobs.join(',')}]}`
  if (at === feed.seq) return head(feed.seq, false, [], [])
  const changed = []
  for (const [id, row] of feed.rows) if (row.seq > at) changed.push([row.seq, id])
  changed.sort((a, b) => a[0] - b[0])
  const more = changed.length > limit
  const page = more ? changed.slice(0, limit) : changed
  // With more to come the caller stands at the last job sent; the jobs that left after it come with a later page.
  const upTo = more ? page[page.length - 1][0] : feed.seq
  const gone = at === 0 ? [] : feed.gone.filter((g) => g.seq > at && g.seq <= upTo).map((g) => g.id)
  const shown = displayInText(store)
  const texts = store.rows('SELECT list_raw, identifier, project_id FROM jobs WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(page.map(([, id]) => id)))
    .map((row) => shown(row.list_raw, row.identifier, row.project_id))
  return head(upTo, more, gone, texts)
}
