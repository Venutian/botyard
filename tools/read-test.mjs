/**
 * The tolerant reader: a newer door may add fields, kinds and states this app has never heard of.
 * The app's readers (src/read.ts, src/ownView.ts) ignore what they do not know and never throw.
 */
import assert from 'node:assert/strict'
import { MANAGER_LISTS, SUMMARY_LISTS, known, readChat, readFeed, readHello, readJobMore, readJobSummary, readManager, readNeeds, readRun, readWork, withLists } from '../src/read.ts'
import { readView } from '../src/ownView.ts'

// Anything at all, where an answer should be: a reader gives its empty shape, never an error.
const ODD = [null, undefined, 0, 7, '', 'text', true, [], [1, 2], { nested: { deep: [null] } }]
for (const odd of ODD) {
  assert.doesNotThrow(() => readHello(odd))
  assert.doesNotThrow(() => readNeeds(odd))
  assert.doesNotThrow(() => withLists(odd, SUMMARY_LISTS))
  assert.doesNotThrow(() => withLists(odd, MANAGER_LISTS))
  assert.doesNotThrow(() => readChat(odd))
  assert.doesNotThrow(() => readView(odd))
  assert.doesNotThrow(() => readFeed(odd))
  assert.doesNotThrow(() => readRun(odd))
  assert.doesNotThrow(() => readJobSummary(odd))
  assert.doesNotThrow(() => readJobMore(odd))
}

// A run from an older door has no steps and never says it is live: the screen shows its plain log, and reads it once.
const oldRun = readRun({ id: 'u1', bot: 'Builder', status: 'running', log: [{ kind: 'said', text: 'Reading.' }, 'junk'] })
assert.equal(oldRun.feed, null)
assert.equal(oldRun.live, false)
assert.equal(oldRun.feedTrimmed, false)
assert.deepEqual(oldRun.log, [{ kind: 'said', text: 'Reading.' }])
assert.equal(oldRun.bot, 'Builder', 'what the reader does not touch is kept')
// A run with steps: each has every field a screen reads, whatever the door left out or added.
const newRun = readRun({ id: 'u2', live: true, feedTrimmed: 1, feed: [
  { kind: 'said', text: 'Found it.' },
  { kind: 'tool', id: 7, name: 'Bash', summary: 'npm test', input: 'npm test', output: null, state: 'running', depth: 1.8, cost: 3 },
  { kind: 'tool', name: 'Read', state: 'paused', depth: -2 },
  { kind: 'hologram', text: 'A step of a kind this app has no word for.' },
  { kind: 'hologram' },
  'junk', null, 4,
] })
assert.equal(newRun.live, true)
assert.equal(newRun.feedTrimmed, false, 'only a plain true counts')
assert.deepEqual(newRun.feed, [
  { kind: 'said', text: 'Found it.', name: '', summary: '', input: '', output: '', state: '', depth: 0, id: '' },
  { kind: 'tool', text: '', name: 'Bash', summary: 'npm test', input: 'npm test', output: '', state: 'running', depth: 1, id: '7' },
  { kind: 'tool', text: '', name: 'Read', summary: '', input: '', output: '', state: '', depth: 0, id: '' },
  { kind: 'note', text: 'A step of a kind this app has no word for.', name: '', summary: '', input: '', output: '', state: '', depth: 0, id: '' },
])
assert.deepEqual(readFeed([]), [], 'a run that wrote nothing has an empty feed, not none')
assert.equal(readFeed(undefined), null)
assert.equal(readFeed({ 0: { kind: 'said' } }), null)

// A job's summary: null from an older door, and otherwise every field there with a known outcome or none.
assert.equal(readJobMore({ runs: [{ id: 'u1' }] }).summary, null)
assert.deepEqual(readJobMore({}).runs, [], 'the lists a screen walks are always there')
assert.deepEqual(readJobMore({ children: 'none', documents: null }).children, [])
// A job's place in line: null from an older door, read whole from a newer one, and never a throw on an odd one.
assert.equal(readJobMore({}).start, null)
assert.equal(readJobMore({}).priority, '')
assert.equal(readJobMore({ priority: 'urgent' }).priority, '', 'a priority the app has no word for draws no control')
assert.equal(readJobMore({ start: { why: 'no head' } }).start, null)
assert.deepEqual(readJobMore({ priority: 'low', start: { state: 'bot', head: '2nd in line for Builder', why: 'Builder runs one job at a time and is on LH-1.', rankNote: 'It has waited 35 min.', bot: 'Builder', busy: [{ jobId: 'j1', ref: 'LH-1', title: 'Base work' }], ahead: [{ jobId: 'j2', ref: 'LH-2', title: 'Pay button', why: 'Critical priority' }, { ref: 'no id' }, 7], moreAhead: 2, wakeId: 'kept out' } }).start,
  { state: 'bot', head: '2nd in line for Builder', why: 'Builder runs one job at a time and is on LH-1.', rankNote: 'It has waited 35 min.', bot: 'Builder', busy: [{ jobId: 'j1', ref: 'LH-1', title: 'Base work', why: '' }], ahead: [{ jobId: 'j2', ref: 'LH-2', title: 'Pay button', why: 'Critical priority' }], moreAhead: 2 })
assert.deepEqual(
  readJobSummary({ text: '  The fix is in.  ', from: 'Builder', at: '2026-01-05T10:00:00Z', written: true, outcome: 'met', waiting: '', score: 9 }),
  { text: 'The fix is in.', from: 'Builder', at: '2026-01-05T10:00:00Z', written: true, outcome: 'met', waiting: '' },
)
assert.deepEqual(
  readJobSummary({ text: null, at: 12, written: 'yes', outcome: 'glorious', waiting: 'Waiting on your answer: which size?' }),
  { text: '', from: '', at: null, written: false, outcome: '', waiting: 'Waiting on your answer: which size?' },
)
for (const outcome of ['met', 'not met', 'report only', 'pass', 'fail']) assert.equal(readJobSummary({ outcome }).outcome, outcome)

// The Work list: whatever is missing, the screen gets every tab's count, a known tab and period, and rows it can draw.
for (const odd of ODD) assert.doesNotThrow(() => readWork(odd))
const noWork = readWork(null)
assert.equal(noWork.tab, 'running')
assert.equal(noWork.period, 'week')
assert.deepEqual(noWork.rows, [])
assert.deepEqual(noWork.counts, { running: 0, next: 0, blocked: 0, backlog: 0, done: 0, cancelled: 0, all: 0 })
assert.deepEqual(noWork.periods, { today: 0, week: 0, ever: 0 })
assert.deepEqual([noWork.shown, noWork.total, noWork.more, noWork.q], [0, 0, false, ''])
assert.deepEqual([noWork.projects, noWork.bots], [[], []])
const someWork = readWork({
  tab: 'done', period: 'ever', total: 5, more: true, q: 'cache', lane: 'fast',
  rows: [
    { id: 'j1', ref: 'LH-31', title: 'Fix the map', project: 'Lighthouse', projectId: 'p1', bot: 'Builder', stage: 'build', note: 'Builder is building it', steps: ['done', 'now', 7], fixes: 2, since: 5, late: true, at: 1700000000000, tab: 'running', snippet: 'in the tile cache', mood: 'good' },
    { id: 'j2', tab: 'archive', at: 'yesterday', late: 'yes', fixes: -1 },
    { ref: 'LH-33', title: 'A row with nothing to open' },
    'junk', null,
  ],
  counts: { running: 2, next: '3', blocked: 1.9, done: -4, parked: 6 },
  periods: { today: 1, week: 2 },
  projects: [{ id: 'p1', name: 'Lighthouse' }, { name: 'No id' }, 4],
  bots: [{ id: 'b1' }],
})
assert.equal(someWork.tab, 'done')
assert.equal(someWork.period, 'ever')
assert.deepEqual(someWork.rows, [
  { id: 'j1', ref: 'LH-31', title: 'Fix the map', project: 'Lighthouse', projectId: 'p1', bot: 'Builder', stage: 'build', pill: '', note: 'Builder is building it', steps: ['done', 'now'], fixes: 2, since: 5, late: true, at: 1700000000000, tab: 'running', snippet: 'in the tile cache', priority: '' },
  { id: 'j2', ref: '', title: '', project: '', projectId: '', bot: '', stage: '', pill: '', note: '', steps: [], fixes: 0, since: 0, late: false, at: 0, tab: '', snippet: '', priority: '' },
])
assert.deepEqual(someWork.counts, { running: 2, next: 0, blocked: 1, backlog: 0, done: 0, cancelled: 0, all: 0 }, 'a count is a whole number the door sent, never a guess')
assert.deepEqual(someWork.periods, { today: 1, week: 2, ever: 0 })
assert.deepEqual([someWork.shown, someWork.total, someWork.more, someWork.q], [2, 5, true, 'cache'])
assert.equal(readWork({ rows: [{ id: 'j1' }], total: 1, more: true }).more, false, 'there is no more when every row is here')
// A row's priority: the one the door sent while the work is open, nothing for closed work or a word the app does not know.
assert.deepEqual(readWork({ rows: [{ id: 'a', priority: 'critical', open: true }, { id: 'b', priority: 'high', open: false }, { id: 'c', priority: 'soon' }] }).rows.map((r) => r.priority), ['critical', '', ''])
assert.deepEqual(someWork.projects, [{ id: 'p1', name: 'Lighthouse' }])
assert.deepEqual(someWork.bots, [{ id: 'b1', name: 'b1' }])
assert.equal(readWork({ tab: 'parked', period: 'decade' }).tab, 'running')
assert.equal(readWork({ tab: 'parked', period: 'decade' }).period, 'week')

// The manager's counts of work: null from an older door, so Home shows what it showed before.
for (const odd of ODD) assert.doesNotThrow(() => readManager(odd))
assert.equal(readManager({ lines: [] }).work, null)
assert.deepEqual(readManager({}).lines, [])
assert.deepEqual(readManager({ work: { running: 2, next: 1, blocked: 0, backlog: 4, done: 30, cancelled: 2, open: 3, all: 39, paused: 1 } }).work, { running: 2, next: 1, blocked: 0, backlog: 4, done: 30, cancelled: 2, open: 3, all: 39 })
assert.deepEqual(readManager({ work: { running: 'two' } }).work, { running: 0, next: 0, blocked: 0, backlog: 0, done: 0, cancelled: 0, open: 0, all: 0 })

// hello: an older door sends two fields, a newer one more than this app knows.
assert.deepEqual(readHello({ away: null }), { away: null, tailnet: null, edge: null, version: '', features: [] })
assert.deepEqual(
  readHello({ away: '10.88.0.1:5288', edge: { host: 'https://studio.example.org', gate: 'c'.repeat(64), region: 'north' }, version: '9.9.9', features: ['pair-code', 42, null, 'teleport'], motd: 'hi', ways: [{ kind: 'pigeon' }] }),
  { away: '10.88.0.1:5288', tailnet: null, edge: { host: 'https://studio.example.org', gate: 'c'.repeat(64) }, version: '9.9.9', features: ['pair-code', 'teleport'] },
)
assert.deepEqual(readHello({ away: 7, edge: 'https://x', version: 3, features: 'all' }), { away: null, tailnet: null, edge: null, version: '3', features: [] })
assert.equal(readHello({ tailnet: '100.90.1.2:5288' }).tailnet, '100.90.1.2:5288')

// A kind the app has no word for is `other`.
assert.equal(known('approval', ['approval', 'question']), 'approval')
for (const odd of ['teleport', '', null, undefined, 7, {}, ['approval']]) assert.equal(known(odd, ['approval', 'question']), 'other')

// Needs you: every card is kept with what it came with; an unknown kind is `other`, not an error.
const needs = readNeeds([
  { kind: 'approval', id: 'a1', title: 'Add a builder', detail: 'Lead asks', key: 'approval:a1' },
  { kind: 'vote', id: 'v1', title: 'A new kind of card', detail: 'From a newer door', key: 'vote:v1', weight: 3, read: true },
  { id: 7, title: null },
  'not a card', null, 4,
  { kind: 'question', id: 'q1', title: 'Two asks', detail: '', asks: [{ id: 'x', title: 'One' }, 'junk', null], botId: 'b1' },
])
assert.deepEqual(needs.map((n) => n.kind), ['approval', 'other', 'other', 'question'])
assert.deepEqual([needs[1].title, needs[1].key, needs[1].weight, needs[1].read], ['A new kind of card', 'vote:v1', 3, true], 'what came with a card stays on it')
assert.deepEqual([needs[2].id, needs[2].title, needs[2].detail], ['7', '', ''])
assert.deepEqual(needs[3].asks, [{ id: 'x', title: 'One' }])
assert.equal(needs[0].asks, undefined)

// The summary: lists a screen walks are always lists; what the app does not know rides along untouched.
const summary = withLists({ company: 'Lighthouse Yard', bots: [{ id: 'b', name: 'Builder', status: 'hovering', mood: 'fine' }], needsYou: [{ kind: 'duel', id: 'd' }], running: 'none', weather: { sky: 'clear' }, at: 5 }, SUMMARY_LISTS)
assert.deepEqual([summary.company, summary.at, summary.weather], ['Lighthouse Yard', 5, { sky: 'clear' }])
assert.deepEqual(summary.bots, [{ id: 'b', name: 'Builder', status: 'hovering', mood: 'fine' }], 'a status the app has no word for is kept as it came, to be shown as text')
for (const name of SUMMARY_LISTS) assert.ok(Array.isArray(summary[name]), name)
assert.equal(summary.needsYou[0].kind, 'other')
const manager = withLists({ state: 'busy', lines: null, needsYou: [{ kind: 'failed', id: 'r' }, { kind: 'haunted', id: 'h' }] }, MANAGER_LISTS)
for (const name of MANAGER_LISTS) assert.ok(Array.isArray(manager[name]), name)
assert.deepEqual(manager.needsYou.map((n) => n.kind), ['failed', 'other'])
assert.deepEqual(withLists(null, ['bots']), { bots: [] })

// A conversation: a card of an unknown kind is `other`; one in an unknown state is never one to answer.
const chat = readChat({
  bot: { id: 'b', name: 'Builder', title: 'Builds', aura: 'blue' },
  working: 'yes',
  messages: [{ id: 'm1', from: 'Builder', mine: false, text: 'Hi', at: '2026-01-01', reactions: ['+1'] }, null, 'junk'],
  cards: [
    { id: 'c1', kind: 'choice', state: 'pending', title: 'Pick' },
    { id: 'c2', kind: 'poll', state: 'pending', title: 'New kind' },
    { id: 'c3', kind: 'confirm', state: 'snoozed', title: 'New state' },
    7,
  ],
  pinned: [{ id: 'p' }],
})
assert.equal(chat.working, false)
assert.deepEqual(chat.messages.map((m) => m.id), ['m1'])
assert.deepEqual(chat.messages[0].reactions, ['+1'])
assert.deepEqual(chat.cards.map((c) => [c.id, c.kind, c.state]), [['c1', 'choice', 'pending'], ['c2', 'other', 'pending'], ['c3', 'confirm', 'done']])
assert.deepEqual(chat.pinned, [{ id: 'p' }])
// An older door sends no cards at all: the app can still tell that from an empty list.
assert.equal(readChat({ messages: [] }).cards, undefined)
assert.deepEqual(readChat({ messages: 'none', cards: 'none' }), { messages: [], working: false, cards: [] })

// An own page's view: a block of an unknown kind is left out, and unknown fields on a known block are dropped.
const view = readView({
  title: 'Shop', note: 'This month', layout: 'grid', version: 9,
  blocks: [
    { kind: 'heading', text: 'October', colour: 'red', level: 2 },
    { kind: 'hologram', text: 'From a newer page' },
    { kind: 'tiles', items: [{ label: 'Sold', value: '12', tone: 'sparkly', trend: [1, 2, 3] }], columns: 3 },
    { kind: 'rows', items: [{ title: 'Order 7', tone: 'good', badge: { text: 'new' } }, { title: 'Order 8', tone: 'urgent' }] },
    { kind: 'form', call: '/save', fields: [{ name: 'amount', label: 'Amount', kind: 'slider' }, { name: 'when', label: 'When', kind: 'choice', options: [] }] },
    { kind: 'actions', items: [{ label: 'Go', call: '/go', kind: 'glowing' }] },
    { kind: 7 }, { kind: null }, {}, null, 'text', [],
  ],
})
assert.deepEqual(Object.keys(view).sort(), ['blocks', 'note', 'title'])
assert.deepEqual(view.blocks.map((b) => b.kind), ['heading', 'tiles', 'rows', 'form', 'actions'])
assert.deepEqual(view.blocks[0], { kind: 'heading', text: 'October' })
assert.deepEqual(view.blocks[1].items, [{ label: 'Sold', value: '12', note: '', tone: '', open: null }], 'an unknown tone is no tone')
assert.deepEqual(view.blocks[2].items.map((i) => i.tone), ['good', ''])
assert.deepEqual(view.blocks[3].fields.map((f) => [f.name, f.kind]), [['amount', 'text']], 'a field of an unknown kind is a text field; a choice with nothing to choose is left out')
assert.equal(view.blocks[4].items[0].kind, 'primary')

console.log('tolerant readers: ok')
