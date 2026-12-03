/**
 * The tolerant reader: a newer door may add fields, kinds and states this app has never heard of.
 * The app's readers (src/read.ts, src/ownView.ts) ignore what they do not know and never throw.
 */
import assert from 'node:assert/strict'
import { MANAGER_LISTS, SUMMARY_LISTS, known, readChat, readHello, readNeeds, withLists } from '../src/read.ts'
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
}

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
