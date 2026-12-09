import test from 'node:test'
import assert from 'node:assert/strict'
import { buildManager } from '../server/lib/manager.mjs'
import { DONE_PERIODS, WORK_PAGE, WORK_TABS, workView } from '../server/lib/work-list.mjs'
import { workRowsHtml, workShell, workTabsHtml, WORK_TABS as PAGE_TABS } from '../src/ui/studio-work.js'

const NOW = Date.parse('2026-12-09T12:00:00Z')
const HOUR = 3600_000
const ago = (hours) => new Date(NOW - hours * HOUR).toISOString()
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const HARBOUR = id(901)
const TIDES = id(902)
const BUILDER = id(801)
const CHECKER = id(802)
const LEAD = id(803)

let number = 0
/** One job of the engine, as the crew names it. */
const job = (title, status, more = {}) => {
  number += 1
  const at = more.at || ago(2)
  return { id: id(number), identifier: `LH-${number}`, issueNumber: number, title, status, projectId: HARBOUR, assigneeAgentId: BUILDER, priority: 'medium', createdAt: at, updatedAt: at, lastActivityAt: at, startedAt: at, completedAt: status === 'done' ? at : null, cancelledAt: status === 'cancelled' ? at : null, ...more }
}

/** A made-up yard: pieces of work in every state, with their checks, fixes and a ruling. */
function yard() {
  number = 0
  const search = job('Search: find a product by any word', 'done', { at: ago(5) })
  const searchCheck = job(`Check ${search.identifier}: Search: find a product by any word`, 'in_progress', { assigneeAgentId: CHECKER, at: ago(1) })
  const checkout = job('Checkout: one page instead of three', 'in_progress', { at: ago(3) })
  const receipts = job('Receipts: send one by email', 'blocked', { at: ago(4) })
  const widget = job('Home screen widget', 'todo', { projectId: TIDES, at: ago(6) })
  const colours = job('Colours: a night set', 'backlog', { projectId: TIDES, at: ago(30) })
  const asked = job('How should a buyer pay?', 'in_review', { at: ago(7) })
  // Three rounds of one piece of work: the build, and two fixes after failed checks. One row.
  const history = job('Order history: a page of past orders', 'done', { at: ago(60) })
  const historyCheck = job(`Check ${history.identifier}: Order history: a page of past orders`, 'done', { assigneeAgentId: CHECKER, at: ago(58) })
  const historyFix = job('Fix 1 of Order history: a page of past orders', 'done', { at: ago(50) })
  const historyFixCheck = job(`Check ${historyFix.identifier}: Order history: a page of past orders`, 'done', { assigneeAgentId: CHECKER, at: ago(48) })
  const old = job('Tide tables for last year', 'done', { projectId: TIDES, at: ago(24 * 20) })
  const dropped = job('Receipts as a PDF', 'cancelled', { at: ago(24 * 3) })
  const ruling = job('Ruling: may search ship before the reviewer reads it?', 'done', { assigneeAgentId: LEAD, at: ago(26) })
  const orphan = job('Check LH-999: a job that is gone', 'todo', { assigneeAgentId: CHECKER, at: ago(9) })
  const issues = [search, searchCheck, checkout, receipts, widget, colours, asked, history, historyCheck, historyFix, historyFixCheck, old, dropped, ruling, orphan]
  const agents = [
    { id: BUILDER, name: 'Builder', role: 'engineer', title: 'Builds', status: 'idle', adapterType: 'opencode_local', adapterConfig: {} },
    { id: CHECKER, name: 'Checker', role: 'qa', title: 'Checks', status: 'idle', adapterType: 'opencode_local', adapterConfig: {} },
    { id: LEAD, name: 'Lead', role: 'ceo', title: 'Leads', status: 'idle', adapterType: 'opencode_local', adapterConfig: {} },
  ]
  const projects = [{ id: HARBOUR, name: 'Harbour Shop' }, { id: TIDES, name: 'Tide Tables' }]
  const files = { merges: [], stopped: [], switches: [], pace: {}, thinker: {}, freeOut: {}, freeOk: {}, notInMain: {}, ownerNotes: [], rested: [] }
  const live = [{ agentId: CHECKER, issueId: searchCheck.id }, { agentId: BUILDER, issueId: checkout.id }]
  const verdicts = new Map([[historyCheck.id, 'blocking'], [historyFixCheck.id, 'pass']])
  const manager = buildManager({ agents, issues, projects, live, files, verdicts, now: NOW })
  return { manager, lines: manager.allLines, jobs: { search, searchCheck, checkout, receipts, widget, colours, asked, history, historyCheck, historyFix, historyFixCheck, old, dropped, ruling, orphan } }
}

const refs = (view) => view.rows.map((r) => r.ref)

test('one unit: a build with its checks and fixes is one row, and a job with no piece of work is a row of its own', () => {
  const { lines, jobs } = yard()
  // 15 jobs, 11 pieces of work: search (+ its check), checkout, receipts, widget, colours, the question,
  // order history (build, check, fix, check: four jobs, one row), last year's tables, the cancelled one, the ruling, the orphan check.
  assert.equal(lines.length, 11)
  const history = lines.filter((l) => l.title.startsWith('Order history'))
  assert.equal(history.length, 1, 'four jobs of one piece of work are one row')
  assert.equal(history[0].fixes, 1, 'which says how many fixes it took')
  assert.deepEqual([...history[0].jobIds].sort(), [jobs.history.id, jobs.historyCheck.id, jobs.historyFix.id, jobs.historyFixCheck.id].sort())
  const search = lines.find((l) => l.title.startsWith('Search'))
  assert.equal(search.stage, 'check', 'the row says which step it is on')
  assert.match(search.note, /Checker is checking it/, 'and who is on it')
  assert.ok(lines.some((l) => l.id === jobs.ruling.id && /may search ship/.test(l.title)), 'a ruling is a row of its own')
  assert.ok(lines.some((l) => l.id === jobs.orphan.id), 'and so is a check whose work is gone')
  // Every row stands in exactly one tab.
  for (const line of lines) assert.ok(['running', 'next', 'blocked', 'backlog', 'done', 'cancelled'].includes(line.tab), `${line.ref} ${line.tab}`)
})

test('each row stands in the tab its state says', () => {
  const { lines, jobs } = yard()
  const tabOfJob = (job) => lines.find((l) => l.jobIds.includes(job.id)).tab
  assert.equal(tabOfJob(jobs.search), 'running', 'its check has a run going')
  assert.equal(tabOfJob(jobs.checkout), 'running')
  assert.equal(tabOfJob(jobs.receipts), 'blocked')
  assert.equal(tabOfJob(jobs.asked), 'blocked', 'a job put to the owner on a card waits on the owner')
  assert.equal(lines.find((l) => l.id === jobs.asked.id).pill, 'waits')
  assert.equal(lines.find((l) => l.id === jobs.asked.id).note, 'Waiting for your answer')
  assert.equal(tabOfJob(jobs.widget), 'next')
  assert.equal(tabOfJob(jobs.orphan), 'next')
  assert.equal(tabOfJob(jobs.colours), 'backlog')
  assert.equal(tabOfJob(jobs.history), 'done')
  assert.equal(tabOfJob(jobs.old), 'done')
  assert.equal(tabOfJob(jobs.ruling), 'done')
  assert.equal(tabOfJob(jobs.dropped), 'cancelled')
})

test('each tab\'s count is the number of rows it shows, and All is every row', () => {
  const { lines } = yard()
  const all = workView(lines, { tab: 'all', period: 'ever', limit: 100, now: NOW })
  assert.equal(all.rows.length, lines.length)
  assert.equal(all.counts.all, lines.length)
  for (const [tab] of WORK_TABS) {
    for (const [period] of DONE_PERIODS) {
      const view = workView(lines, { tab, period, limit: 100, now: NOW })
      assert.equal(view.counts[tab], view.rows.length, `${tab} (${period}) says ${view.counts[tab]} and shows ${view.rows.length}`)
      assert.equal(view.total, view.rows.length)
      assert.equal(view.more, false)
    }
  }
  const view = workView(lines, { tab: 'running', now: NOW })
  assert.deepEqual(view.counts, { running: 2, next: 2, blocked: 2, backlog: 1, done: 2, cancelled: 1, all: 11 })
  // The board's own count of open work is in the same unit: running, up next and blocked.
  assert.equal(yard().manager.work.open, 6)
  assert.deepEqual(Object.keys(view.rows[0]).filter((k) => ['recent', 'jobIds', 'botIds'].includes(k)), [], 'the marks the list keeps to itself are not sent')
})

test('Done looks back as far as asked: today, 7 days, or all time', () => {
  const { lines } = yard()
  const done = (period) => workView(lines, { tab: 'done', period, limit: 100, now: NOW })
  assert.deepEqual(done('ever').periods, { today: 0, week: 2, ever: 3 })
  assert.equal(done('today').rows.length, 0)
  assert.equal(done('week').rows.length, 2)
  assert.equal(done('ever').rows.length, 3)
  assert.equal(done('ever').counts.done, 3, 'the tab counts the period it shows')
  assert.equal(done('nonsense').period, 'week', 'a period it does not know is 7 days')
  assert.equal(workView(lines, { tab: 'nonsense', now: NOW }).tab, 'running')
})

test('the project filter narrows the rows and the counts together', () => {
  const { lines } = yard()
  const tides = workView(lines, { tab: 'all', project: TIDES, period: 'ever', limit: 100, now: NOW })
  assert.deepEqual(refs(tides).length, 3)
  assert.ok(tides.rows.every((r) => r.projectId === TIDES))
  assert.deepEqual(tides.counts, { running: 0, next: 1, blocked: 0, backlog: 1, done: 1, cancelled: 0, all: 3 })
})

test('the bot filter finds the work a bot built, checked or ruled on', () => {
  const { lines, jobs } = yard()
  const checker = workView(lines, { tab: 'all', bot: CHECKER, period: 'ever', limit: 100, now: NOW })
  // Search (it checks it now), order history (it checked both rounds) and the orphan check.
  assert.equal(checker.rows.length, 3)
  assert.ok(checker.rows.some((r) => r.id === jobs.orphan.id))
  assert.equal(checker.counts.all, 3)
  const lead = workView(lines, { tab: 'done', bot: LEAD, period: 'ever', now: NOW })
  assert.equal(lead.rows.length, 1)
})

test('a search finds a piece of work by any of its jobs, and says the words it found', () => {
  const { lines, jobs } = yard()
  // The words were in a check's comment: the row is the piece of work the check belongs to.
  const found = new Map([[jobs.historyFixCheck.id, 'the totals are right-aligned now'], [id(77777), 'a chat, not a job']])
  const view = workView(lines, { tab: 'all', found, period: 'ever', limit: 100, now: NOW })
  assert.equal(view.rows.length, 1)
  assert.equal(view.rows[0].title, 'Order history: a page of past orders')
  assert.equal(view.rows[0].snippet, 'the totals are right-aligned now')
  assert.deepEqual(view.counts, { running: 0, next: 0, blocked: 0, backlog: 0, done: 1, cancelled: 0, all: 1 })
  assert.equal(workView(lines, { tab: 'all', found: new Map(), now: NOW }).rows.length, 0, 'a search that matched nothing shows nothing')
  // Filters add up: a search inside one project.
  assert.equal(workView(lines, { tab: 'all', found, project: TIDES, period: 'ever', now: NOW }).rows.length, 0)
})

test('a long list is sent a page at a time and says there is more', () => {
  const many = Array.from({ length: 95 }, (_, n) => ({ id: id(n + 1), ref: `LH-${n + 1}`, title: `Job ${n + 1}`, tab: 'cancelled', stage: 'stopped', pill: 'stopped', at: NOW - n * HOUR, projectId: HARBOUR, botIds: [], jobIds: [id(n + 1)] }))
  const first = workView(many, { tab: 'cancelled', now: NOW })
  assert.equal(first.rows.length, WORK_PAGE)
  assert.equal(first.total, 95)
  assert.equal(first.more, true)
  assert.equal(first.counts.cancelled, 95, 'the count is of every row, not of the page')
  assert.equal(first.rows[0].ref, 'LH-1', 'newest first')
  const all = workView(many, { tab: 'cancelled', limit: 200, now: NOW })
  assert.equal(all.rows.length, 95)
  assert.equal(all.more, false)
})

test('the page draws one list: tabs with their counts, the three filters, the same row in every tab', () => {
  const { lines } = yard()
  assert.deepEqual(PAGE_TABS.map(([tab]) => tab), WORK_TABS.map(([tab]) => tab), 'the page and the server name the same tabs')
  const view = workView(lines, { tab: 'blocked', now: NOW })
  const tabs = workTabsHtml(view, { tab: 'blocked' })
  for (const [tab, name] of WORK_TABS) assert.match(tabs, new RegExp(`data-work-tab="${tab}"><span>${name}</span><b>${view.counts[tab]}</b>`))
  assert.match(tabs, /class="pill has-bad" aria-pressed="true"[^>]*data-work-tab="blocked"/, 'Blocked stands out when it holds anything')
  assert.doesNotMatch(workTabsHtml({ counts: { ...view.counts, blocked: 0 } }, { tab: 'running' }), /has-bad/)
  const shell = workShell({ project: TIDES }, { projects: [{ id: TIDES, name: 'Tide Tables' }], bots: [{ id: BUILDER, name: 'Builder' }] })
  assert.match(shell, /data-work="project"[\s\S]*<option value="[^"]+" selected>Tide Tables<\/option>/)
  assert.match(shell, /data-work="bot"/)
  assert.match(shell, /data-part="work-filter"[\s\S]*type="search" name="q"/)
  const rows = workRowsHtml(view, { tab: 'blocked' }, { now: NOW })
  assert.equal((rows.match(/class="line work/g) || []).length, view.rows.length)
  assert.match(rows, /Waits for you/)
  assert.match(rows, /data-line="[0-9a-f-]{36}"/, 'a row opens its job')
  assert.match(rows, /<span class="where">Harbour Shop<\/span><time title="Last touched">\d+ h<\/time>/)
  // What the list says when it is being read, could not be read, or holds nothing.
  assert.match(workRowsHtml(null, {}), /class="skeleton"/)
  assert.match(workRowsHtml(null, { error: 'the service did not answer' }), /could not be read: the service did not answer[\s\S]*data-act="work-retry"/)
  assert.match(workRowsHtml(workView([], { tab: 'next', now: NOW }), { tab: 'next' }), /Nothing waits to start\./)
  assert.match(workRowsHtml(workView([], { tab: 'all', now: NOW }), { tab: 'all', q: 'lamp' }), /No work matches these filters\.[\s\S]*data-act="work-clear-filters"/)
  const more = workRowsHtml({ ...view, more: true, shown: 40, total: 95 }, { tab: 'blocked' }, { now: NOW })
  assert.match(more, /Showing 40 of 95[\s\S]*data-act="work-more">Show 40 more/)
  const done = workRowsHtml(workView(lines, { tab: 'done', period: 'week', now: NOW }), { tab: 'done', period: 'week' }, { now: NOW })
  assert.match(done, /data-act="work-period" data-period="today">Today<b>0<\/b>[\s\S]*aria-pressed="true" data-act="work-period" data-period="week">7 days<b>2<\/b>/)
})
