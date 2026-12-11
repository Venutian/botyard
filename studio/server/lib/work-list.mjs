/**
 * The Work list: every piece of work the crew has had, as one list that is filtered in place.
 *
 * One unit everywhere: a piece of work. A build with its checks, fixes and ruling is one row that says which
 * step it is on and who is on it (lib/manager.mjs makes the rows); a job with no piece of work to belong to is
 * a row of its own. Each row stands in exactly one tab, so a tab's count is the number of rows it shows, and the
 * project, bot and search filters narrow the rows and the counts together.
 *
 * `workView` is plain data in, plain data out, so it is tested without a yard; `workList` reads a yard for it.
 */
import { EngineError, call, companyId, orElse, withRefs } from './engine.mjs'
import { managerWithRecords } from './manager.mjs'

/** The tabs, in the order they are shown, with the words on each. */
export const WORK_TABS = [
  ['running', 'Running now'], ['next', 'Up next'], ['blocked', 'Blocked'], ['backlog', 'Backlog'],
  ['done', 'Done'], ['cancelled', 'Cancelled'], ['all', 'All'],
]
/** How far back the Done tab looks. */
export const DONE_PERIODS = [['today', 'Today'], ['week', '7 days'], ['ever', 'All time']]
/** Rows sent at a time; the list asks for more. */
export const WORK_PAGE = 40
const MOST_ROWS = 2000
const MAX_QUERY = 120
const FOUND_LIMIT = 400
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DAY_MS = 24 * 60 * 60 * 1000

/** Midnight this morning on this computer's clock. */
const startOfDay = (now) => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime() }

/** Does a done row fall inside the period? Only the Done tab asks. */
const inPeriod = (line, period, now) => period === 'ever' || (line.at || 0) >= (period === 'today' ? startOfDay(now) : now - 7 * DAY_MS)

/**
 * The list for one choice of tab and filters.
 * @param {Array<object>} lines every piece of work (the manager's `allLines`)
 * @param {object} [pick]
 * @param {string} [pick.tab] one of WORK_TABS; an unknown one is Running now
 * @param {string} [pick.project] a project's id
 * @param {string} [pick.bot] a bot's id: work it built, checked or ruled on
 * @param {Map<string,string>|null} [pick.found] job ids a search matched, each with the words round the match; null for no search
 * @param {string} [pick.period] how far back Done looks: today, week or ever
 * @param {number} [pick.limit] how many rows to send
 * @returns {{ tab: string, period: string, rows: object[], shown: number, total: number, more: boolean,
 *   counts: Record<string, number>, periods: Record<string, number> }}
 */
export function workView(lines, { tab = 'running', project = '', bot = '', found = null, period = 'week', limit = WORK_PAGE, now = Date.now() } = {}) {
  const at = WORK_TABS.some(([id]) => id === tab) ? tab : 'running'
  const span = DONE_PERIODS.some(([id]) => id === period) ? period : 'week'
  const wanted = Math.min(MOST_ROWS, Math.max(1, Math.floor(Number(limit) || WORK_PAGE)))
  const kept = lines.filter((l) => (!project || l.projectId === project) && (!bot || (l.botIds || []).includes(bot)) && (!found || (l.jobIds || [l.id]).some((id) => found.has(id))))
  const counts = { running: 0, next: 0, blocked: 0, backlog: 0, done: 0, cancelled: 0, all: kept.length }
  const periods = { today: 0, week: 0, ever: 0 }
  for (const line of kept) {
    if (line.tab === 'done') {
      for (const [id] of DONE_PERIODS) if (inPeriod(line, id, now)) periods[id] += 1
    } else if (Object.hasOwn(counts, line.tab)) counts[line.tab] += 1
  }
  counts.done = periods[span]
  const mine = kept.filter((l) => at === 'all' || (l.tab === at && (at !== 'done' || inPeriod(l, span, now))))
  // Newest step first. All keeps the board's order: what is moving, then what is held up, what waits, what is done.
  const order = { running: 0, blocked: 1, next: 2, backlog: 3, done: 4, cancelled: 5 }
  // Next is in the order the engine starts runs in (lib/line.mjs): what starts first is first; work with no run asked for follows.
  const nth = (l) => (at === 'next' && l.queue && l.queue.nth != null ? l.queue.nth : Infinity)
  mine.sort((a, b) => (at === 'all' ? order[a.tab] - order[b.tab] : 0) || (nth(a) === nth(b) ? 0 : nth(a) - nth(b)) || (b.at || 0) - (a.at || 0))
  const rows = mine.slice(0, wanted).map(({ recent, jobIds, botIds, ...line }) => {
    // What the search found, when it was not the title itself: the words round the match, from whichever job of the work had them.
    const hit = found && (jobIds || [line.id]).map((id) => found.get(id)).find((words) => words && words !== line.title)
    return hit ? { ...line, snippet: hit } : line
  })
  return { tab: at, period: span, rows, shown: rows.length, total: mine.length, more: mine.length > rows.length, counts, periods }
}

/** The jobs a search matches (titles, details and comments), each with the words round the match. */
async function searchJobs(words, options) {
  const id = await companyId(options)
  const ask = new URLSearchParams({ q: words, scope: 'issues', limit: String(FOUND_LIMIT) })
  const answer = await orElse(call(`/companies/${id}/search?${ask}`, options), null)
  const found = new Map()
  for (const r of answer?.results || []) {
    if (r.type !== 'issue' || !r.issue?.id) continue
    const snippet = String(r.snippet || '').replace(/\s+/g, ' ').trim()
    found.set(r.issue.id, snippet && snippet !== r.issue.title ? withRefs(snippet).slice(0, 200) : '')
  }
  return found
}

/**
 * The Work list of this yard, read fresh.
 * @returns the view of `workView`, with the projects and bots the filters offer
 */
export async function workList({ tab = 'running', project = '', bot = '', q = '', period = 'week', limit = WORK_PAGE, now = Date.now(), ...options } = {}) {
  if (project && !ID.test(project)) throw new EngineError(400, 'That is not a project id')
  if (bot && !ID.test(bot)) throw new EngineError(400, 'That is not a bot id')
  const words = String(q || '').trim().slice(0, MAX_QUERY)
  const [{ manager, records }, found] = await Promise.all([managerWithRecords({ now, ...options }), words ? searchJobs(words, options) : null])
  return {
    ...workView(manager.allLines || [], { tab, project, bot, found, period, limit, now }),
    q: words,
    projects: records.projects.map((p) => ({ id: p.id, name: p.name })).sort((a, b) => a.name.localeCompare(b.name)),
    bots: manager.bots.map((b) => ({ id: b.id, name: b.name })),
  }
}
