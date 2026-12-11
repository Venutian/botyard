/**
 * The job list as a feed (engine/job-feed.mjs) and the list kept from it (lib/jobs-kept.mjs): a reader that
 * follows the feed holds the same rows, in the same order, as one that asks for every job, and after the first
 * read is sent only the jobs that changed.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { answer } from '../server/engine/api.mjs'
import { FEED_PAGE, ROWS_READ_MS, jobChangesText } from '../server/engine/job-feed.mjs'
import { openStore } from '../server/engine/store.mjs'
import { EngineError } from '../server/lib/engine.mjs'
import { inListOrder, keptJobs } from '../server/lib/jobs-kept.mjs'

const NOW = Date.parse('2026-12-11T12:00:00Z')
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString()
const PRIORITIES = ['critical', 'high', 'medium', 'low', null]
const STATUSES = ['todo', 'in_progress', 'done', 'blocked', 'cancelled', 'backlog']

/** A store with two projects (one with its own letters) and `count` jobs, plus a chat, a hidden job and a harness job that no list shows. */
function yard(count = 12) {
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: count + 3, createdAt: ago(99_999) })
  store.put('agents', { id: 'lead', companyId: 'co', name: 'Lead', role: 'ceo', status: 'idle', adapterType: 'claude_local', adapterConfig: {}, createdAt: ago(9000) })
  store.put('projects', { id: 'p1', companyId: 'co', name: 'Lighthouse' }, { position: 0 })
  store.put('projects', { id: 'p2', companyId: 'co', name: 'Tide Tables', code: 'TT' }, { position: 1 })
  for (let n = 1; n <= count; n++) put(store, n)
  store.put('jobs', { id: 'chat', companyId: 'co', identifier: `LH-${count + 1}`, title: 'A chat', status: 'todo', conversationAgentId: 'lead', createdAt: ago(5), updatedAt: ago(5) })
  store.put('jobs', { id: 'hidden', companyId: 'co', identifier: `LH-${count + 2}`, title: 'Hidden', status: 'todo', hiddenAt: ago(4), createdAt: ago(5), updatedAt: ago(4) })
  store.put('jobs', { id: 'harness', companyId: 'co', identifier: `LH-${count + 3}`, title: 'A harness job', status: 'todo', harnessKind: 'probe', createdAt: ago(5), updatedAt: ago(4) })
  return store
}

const jobId = (n) => `job-${String(n).padStart(4, '0')}`
function put(store, n, more = {}) {
  const at = ago(1000 - (n % 7) * 90)
  store.put('jobs', {
    id: jobId(n), companyId: 'co', identifier: `LH-${n}`, issueNumber: n, title: `Job ${n}`, description: `What job ${n} is for.`, status: STATUSES[n % STATUSES.length],
    priority: PRIORITIES[n % PRIORITIES.length], projectId: n % 3 ? 'p1' : 'p2', assigneeAgentId: 'lead', createdAt: ago(2000), updatedAt: at, ...more,
  })
}

const ask = (store, url) => answer(store, { url: `/api${url}` }, { now: NOW, caller: { kind: 'owner' } })
const feed = (store, query = '') => {
  const out = ask(store, `/companies/co/job-changes${query}`)
  assert.equal(out.status, 200, JSON.stringify(out.body))
  assert.equal(typeof out.text, 'string', 'the feed is answered as text, each row the text the store keeps')
  return JSON.parse(out.text)
}
const wholeList = (store) => ask(store, '/companies/co/issues?limit=100000').body

/** A caller's own engine: every ask answered from the store, counted by path. */
function engineOf(store, { feedStatus = 0 } = {}) {
  const asks = []
  const fetcher = async (url, init = {}) => {
    const at = new URL(url)
    asks.push(at.pathname.replace('/api', '') + at.search)
    if (feedStatus && at.pathname.endsWith('/job-changes')) return new Response(JSON.stringify({ error: 'no' }), { status: feedStatus })
    const out = answer(fetcher.store, { method: init.method || 'GET', url: at.pathname + at.search, body: init.body ? JSON.parse(init.body) : undefined }, { now: NOW, caller: { kind: 'owner' } })
    return new Response(typeof out.text === 'string' ? out.text : JSON.stringify(out.body), { status: out.status })
  }
  fetcher.store = store
  return { fetcher, asks }
}

test('the first read of the feed gives every listed job, a page at a time, as the rows the job list gives', () => {
  const store = yard(12)
  const list = wholeList(store)
  assert.equal(list.length, 12, 'the chat, the hidden job and the harness job are in no list')
  const got = []
  let place = ''
  let pages = 0
  for (;;) {
    const page = feed(store, `?limit=5${place ? `&after=${place}` : ''}`)
    pages += 1
    assert.equal(page.total, 12)
    assert.equal(page.reset, false)
    assert.deepEqual(page.gone, [])
    assert.ok(page.jobs.length <= 5)
    got.push(...page.jobs)
    place = page.place
    if (!page.more) break
  }
  assert.equal(pages, 3)
  assert.deepEqual(got.sort(inListOrder), list, 'the same rows, and put in the list\'s order they are the list')
  assert.ok(list.some((job) => job.displayIdentifier?.startsWith('TT-')), 'a project with its own letters shows them')
  // Nothing written since: nothing to send, and the caller stands where it stood.
  assert.deepEqual(feed(store, `?after=${place}`), { place, more: false, reset: false, total: 12, gone: [], jobs: [] })
  // Without a limit a page is a thousand jobs.
  assert.equal(feed(store).jobs.length, 12)
  assert.equal(FEED_PAGE, 1000)
  store.close()
})

test('after the first read the feed sends only what changed: a changed job, a new one, and the id of one that left the list', () => {
  const store = yard(12)
  const { place: start } = feed(store)
  // A write that changes no job (a bot's state) sends nothing.
  store.put('agents', { id: 'lead', companyId: 'co', name: 'Lead', role: 'ceo', status: 'running', adapterType: 'claude_local', adapterConfig: {}, createdAt: ago(9000) })
  const quiet = feed(store, `?after=${start}`)
  assert.deepEqual([quiet.jobs, quiet.gone, quiet.place], [[], [], start])
  // One job moves, one is made, one is hidden.
  put(store, 4, { status: 'done', completedAt: ago(1), updatedAt: ago(1) })
  put(store, 13)
  put(store, 7, { hiddenAt: ago(1) })
  const changed = feed(store, `?after=${start}`)
  assert.deepEqual(changed.jobs.map((job) => job.id).sort(), [jobId(4), jobId(13)].sort())
  assert.deepEqual(changed.gone, [jobId(7)])
  assert.equal(changed.total, 12)
  assert.equal(changed.reset, false)
  const list = wholeList(store)
  for (const job of changed.jobs) assert.deepEqual(job, list.find((row) => row.id === job.id), 'each is the row the list now gives')
  assert.equal(changed.jobs.find((job) => job.id === jobId(4)).status, 'done')
  // From the new place there is nothing more; from the old place the same change is told again.
  assert.deepEqual(feed(store, `?after=${changed.place}`).jobs, [])
  assert.deepEqual(feed(store, `?after=${start}`).jobs.map((job) => job.id).sort(), [jobId(4), jobId(13)].sort())
  // A job that comes back to the list is sent as a job again.
  put(store, 7)
  assert.deepEqual(feed(store, `?after=${changed.place}`).jobs.map((job) => job.id), [jobId(7)])
  // A job turned into a chat leaves the list.
  put(store, 2, { conversationAgentId: 'lead' })
  assert.deepEqual(feed(store, `?after=${changed.place}`).gone, [jobId(2)])
  store.close()
})

test('a mark written on a job with none of its times moved is told too, within the time rows are read again', () => {
  const store = yard(12)
  const at = (now, after) => JSON.parse(jobChangesText(store, 'co', after ? { after } : {}, { now }))
  const row = (n) => wholeList(store).find((job) => job.id === jobId(n))
  const first = at(NOW)
  assert.equal(first.jobs.length, 12)
  // The engine holds a job for its budget: the row changes, its state and its times do not.
  const plain = row(4)
  put(store, 4, { budgetHold: { kind: 'day', why: 'over the day', at: ago(0) } })
  assert.equal(row(4).updatedAt, plain.updatedAt)
  const held = at(NOW + 1000, first.place)
  assert.deepEqual(held.jobs, [row(4)], 'the first write after the feed began is looked at right away')
  assert.deepEqual(held.jobs[0].budgetHold.kind, 'day')
  // The hold is lifted a moment later, and a job's state changes: the state is told at once, the mark when rows are read again.
  put(store, 4)
  put(store, 5, { status: 'blocked', updatedAt: ago(-1) })
  const soon = at(NOW + 2000, held.place)
  assert.deepEqual(soon.jobs.map((job) => job.id), [jobId(5)])
  assert.deepEqual(at(NOW + ROWS_READ_MS, soon.place).jobs, [], 'not before its time')
  const later = at(NOW + 1000 + ROWS_READ_MS, soon.place)
  assert.deepEqual(later.jobs, [row(4)])
  assert.equal(later.jobs[0].budgetHold, undefined)
  // Nothing written since: the rows are not read again, and nothing is told twice.
  assert.deepEqual(at(NOW + 10 * ROWS_READ_MS, later.place).jobs, [])
  // A mark on a job whose state moved in the same write is told once.
  put(store, 6, { status: 'done', updatedAt: ago(-2), overlapWait: { since: ago(0) } })
  const both = at(NOW + 20 * ROWS_READ_MS, later.place)
  assert.deepEqual(both.jobs, [row(6)])
  assert.deepEqual(at(NOW + 30 * ROWS_READ_MS, both.place).jobs, [])
  store.close()
})

test('a project\'s new letters send its jobs again, with the code they are now shown with', () => {
  const store = yard(9)
  const { place } = feed(store)
  store.put('projects', { id: 'p1', companyId: 'co', name: 'Lighthouse', code: 'LW' }, { position: 0 })
  const after = feed(store, `?after=${place}`)
  const list = wholeList(store)
  assert.deepEqual(after.jobs.sort(inListOrder), list, 'every job is sent again: the letters are part of each shown code')
  assert.ok(after.jobs.filter((job) => job.projectId === 'p1').every((job) => job.displayIdentifier.startsWith('LW-')))
  store.close()
})

test('a place that is not this feed\'s starts the caller again, and a limit that is no number is refused', () => {
  const store = yard(6)
  const first = feed(store)
  for (const place of ['f0123456789abcdef-3', `${first.place.split('-')[0]}-999999`, 'nonsense']) {
    const again = feed(store, `?after=${place}`)
    assert.equal(again.reset, true, place)
    assert.equal(again.jobs.length, 6, 'everything is sent, from nothing')
    assert.deepEqual(again.gone, [])
  }
  // Another store's feed has another name: its places are not taken here.
  const other = yard(6)
  assert.notEqual(feed(other).place.split('-')[0], first.place.split('-')[0])
  assert.equal(feed(other, `?after=${first.place}`).reset, true)
  for (const limit of ['0', 'ten', '-1', '1.5']) assert.equal(ask(store, `/companies/co/job-changes?limit=${limit}`).status, 400, limit)
  assert.equal(feed(store, '?limit=99999').jobs.length, 6, 'more than a page is a page')
  assert.equal(ask(store, '/companies/none/job-changes').status, 404)
  store.close()
  other.close()
})

test('the kept list is the whole job list, in its order, through every kind of change', async () => {
  const store = yard(40)
  const { fetcher, asks } = engineOf(store)
  const same = async (why) => {
    const kept = await keptJobs({ fetcher })
    assert.deepEqual(kept.list, wholeList(store), why)
    assert.equal(kept.byId.size, kept.list.length)
    for (const job of kept.list) assert.equal(kept.byCode.get(job.identifier), job)
    return kept
  }
  const first = await same('the first read')
  assert.ok(first.list.every(Object.isFrozen), 'under the test runner a kept job cannot be changed by a reader')
  assert.equal(await keptJobs({ fetcher }), first, 'nothing changed: the same list, not made again')
  assert.ok(!asks.some((path) => path.includes('/issues')), 'the whole list is never asked for')
  // A seeded walk of changes: status, priority, the time, new jobs, hidden jobs.
  let seed = 7
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
  let made = 40
  for (let step = 1; step <= 60; step++) {
    const pick = rnd(10)
    if (pick < 6) { const n = 1 + rnd(made); put(store, n, { status: STATUSES[rnd(STATUSES.length)], priority: PRIORITIES[rnd(PRIORITIES.length)], updatedAt: ago(-step), lastActivityAt: rnd(2) ? ago(-step) : ago(rnd(3000)) }) }
    else if (pick < 8) put(store, ++made, { updatedAt: ago(-step) })
    else put(store, 1 + rnd(made), { hiddenAt: ago(-step) })
    if (step % 3 === 0) await same(`after change ${step}`)
  }
  const before = await same('after the walk')
  put(store, 3, { status: 'in_progress', updatedAt: ago(-100) })
  const after = await same('one job changed')
  assert.notEqual(after, before)
  assert.equal(after.home, before.home, 'one home for every reading of one engine\'s list')
  assert.ok(after.seq > before.seq)
  assert.equal(after.changedAt.get(jobId(3)), after.seq, 'the changed job says when it changed')
  assert.ok(after.changedAt.get(jobId(5)) === undefined || after.changedAt.get(jobId(5)) < after.seq)
  assert.equal(before.byId.get(jobId(3)).status === 'in_progress' && before.byId.get(jobId(3)).updatedAt === ago(-100), false, 'what a reader already holds is not changed under it')
  store.close()
})

test('a reader is sent only the changed jobs, and two readers at once are each up to date', async () => {
  const store = yard(30)
  const { fetcher, asks } = engineOf(store)
  await keptJobs({ fetcher })
  asks.length = 0
  put(store, 9, { status: 'done', updatedAt: ago(-1) })
  const [a, b] = await Promise.all([keptJobs({ fetcher }), keptJobs({ fetcher })])
  assert.equal(a, b)
  assert.equal(a.byId.get(jobId(9)).status, 'done')
  assert.deepEqual(asks.map((path) => path.split('?')[0]), ['/companies', '/companies', '/companies/co/job-changes', '/companies/co/job-changes'])
  // A caller that knows the company does not ask for it.
  asks.length = 0
  await keptJobs({ fetcher }, 'co')
  assert.equal(asks.length, 1)
  assert.match(asks[0], /^\/companies\/co\/job-changes\?after=f[0-9a-f]{16}-\d+$/)
  store.close()
})

test('an engine that restarted is read again from nothing', async () => {
  const store = yard(8)
  const { fetcher } = engineOf(store)
  const before = await keptJobs({ fetcher })
  assert.equal(before.list.length, 8)
  // The same door, another engine behind it: fewer jobs, other ids.
  const next = yard(0)
  for (const n of [101, 102, 103]) put(next, n)
  fetcher.store = next
  const after = await keptJobs({ fetcher })
  assert.deepEqual(after.list, wholeList(next))
  assert.equal(after.list.length, 3)
  assert.equal(after.byId.has(jobId(1)), false, 'what the old engine held is dropped')
  store.close()
  next.close()
})

test('an engine with no feed gives no kept list, and is not asked for one again for a minute; another fault is the caller\'s to hear', async () => {
  const store = yard(5)
  for (const status of [404, 405]) {
    const { fetcher, asks } = engineOf(store, { feedStatus: status })
    assert.equal(await keptJobs({ fetcher }), null)
    assert.equal(await keptJobs({ fetcher }), null)
    assert.equal(asks.filter((path) => path.includes('job-changes')).length, 1, 'asked once')
  }
  // An answer that is not the feed's (a stand-in that answers every path with a list).
  const lists = async () => new Response('[]', { status: 200 })
  assert.equal(await keptJobs({ fetcher: lists }, 'co'), null)
  const down = engineOf(store, { feedStatus: 500 })
  await assert.rejects(keptJobs({ fetcher: down.fetcher }), (err) => err instanceof EngineError && err.status === 500)
  // An empty yard is an empty list, the same one until a job comes.
  const empty = openStore(':memory:')
  empty.put('company', { id: 'co', name: 'New', issuePrefix: 'NW', issueCounter: 0, createdAt: ago(10) })
  const none = engineOf(empty)
  const first = await keptJobs({ fetcher: none.fetcher })
  assert.deepEqual(first.list, [])
  assert.equal(await keptJobs({ fetcher: none.fetcher }), first)
  store.close()
  empty.close()
})
