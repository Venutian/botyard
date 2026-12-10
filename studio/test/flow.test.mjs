/**
 * The crew flow (`GET /api/studio/flow`) and the crew map that draws it: the answer's shape on the sample
 * yard, line kinds that come from roles and fields and never from names, one Needs-you number everywhere,
 * and a kept answer that is dropped as soon as anything it is made of changes.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startEngine } from '../server/engine/main.mjs'
import { fillSampleYard } from '../tools/sample-yard.mjs'
import { readRework } from '../server/lib/crew.mjs'
import { EDGE_KINDS, WINDOWS, authorOf, buildFlow, changeStamp, crewFlow, dropFlow, keptAnswer, needsList, outcomeOf, weekStartOf, withWeek } from '../server/lib/flow.mjs'
import { waitingCount as serverCount } from '../server/lib/cards.mjs'
import { studioSummary } from '../server/lib/engine.mjs'
import { waitingCount as pageCount } from '../src/ui/needs-count.js'
import { bundleEdges, crewTree, edgeSentence, flowHtml, flowList, layoutFlow, legendHtml, nameLines, nodeSentence, shapeOf, trafficOf } from '../src/ui/crew-map.js'
import { checkLayout } from '../src/ui/crew-map-check.js'

const KINDS = new Set(EDGE_KINDS.map((k) => k.kind))

async function yard() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-'))
  const engine = await startEngine({ dataDir, port: null, runs: false, log: () => {} })
  await fillSampleYard(engine, { dataDir, now: Date.now() })
  let calls = 0
  const fetcher = async (url, init = {}) => {
    calls += 1
    const out = await engine.handle({ method: init.method || 'GET', url: new URL(url).pathname + new URL(url).search, body: init.body ? JSON.parse(init.body) : undefined })
    return new Response(JSON.stringify(out.body), { status: out.status })
  }
  const get = async (url) => (await engine.handle({ method: 'GET', url })).body
  const [company] = await get('/api/companies')
  return {
    dataDir, engine, fetcher, get, company, calls: () => calls,
    stop: async () => { await engine.stop(); fs.rmSync(dataDir, { recursive: true, force: true }) },
  }
}
const read = (y) => async () => (await studioSummary({ fetcher: y.fetcher })).needsYou
const flowOf = (y, window = '24h') => crewFlow({ window, fetcher: y.fetcher, folder: path.join(y.dataDir, 'crew'), guard: { ranked: ['Tide Tables'], shelved: ['Studio Site'] }, rested: {}, needs: read(y) })

test('the flow of the sample yard: the owner, every bot, the scripts, typed lines between them, and the lanes in work order', async (t) => {
  const y = await yard()
  t.after(y.stop)
  dropFlow()
  const agents = await y.get(`/api/companies/${y.company.id}/agents`)
  for (const window of Object.keys(WINDOWS)) {
    const flow = await flowOf(y, window)
    assert.equal(flow.window, window)
    const owner = flow.nodes.find((n) => n.id === 'owner')
    assert.equal(owner.kind, 'owner')
    const bots = flow.nodes.filter((n) => n.kind === 'bot')
    assert.deepEqual(bots.map((b) => b.id).sort(), agents.map((a) => a.id).sort(), 'every bot of the crew is a node')
    for (const b of bots) {
      for (const key of ['name', 'role', 'roleName', 'under', 'model', 'engine', 'status', 'runsToday', 'met', 'notMet']) assert.ok(key in b, `${b.name} has ${key}`)
      assert.ok(['working', 'waiting', 'free', 'resting', 'paused', 'error'].includes(b.status))
      assert.ok(b.week && 'share' in b.week && typeof b.week.tokens === 'number')
      assert.ok(b.under === 'owner' || bots.some((x) => x.id === b.under), 'each bot hangs under the owner or another bot')
      if (b.job) for (const key of ['id', 'ref', 'title', 'stage', 'project']) assert.ok(key in b.job)
    }
    const ids = new Set(flow.nodes.map((n) => n.id))
    for (const e of flow.edges) {
      assert.ok(KINDS.has(e.kind), e.kind)
      assert.ok(ids.has(e.from) && ids.has(e.to), `${e.id} joins two nodes`)
      assert.notEqual(e.from, e.to)
      assert.ok(e.count >= 1 && e.messages.length >= 1 && e.messages.length <= 5)
    }
    // Lanes: the owner's order first; a shelved project is a quiet lane with no rank, after the build ones.
    assert.equal(flow.lanes[0].name, 'Tide Tables')
    const shelf = flow.lanes.find((l) => l.name === 'Studio Site')
    assert.ok(shelf.quiet && shelf.state === 'shelved' && shelf.rank === 0)
    const worked = flow.lanes.filter((l) => !l.quiet)
    assert.deepEqual(worked.map((l) => l.rank), worked.map((_, i) => i + 1))
  }
  const week = await flowOf(y, '7d')
  const kinds = new Set(week.edges.map((e) => e.kind))
  for (const kind of ['order', 'brief', 'report', 'check', 'verdict', 'ask', 'ruling', 'idea', 'approval', 'start', 'card', 'notice', 'wait']) assert.ok(kinds.has(kind), `the sample shows a ${kind} line`)
  assert.ok(week.edges.some((e) => e.failed > 0), 'a line that ended in a failure is marked')
  const scripts = week.nodes.filter((n) => n.kind === 'script').map((n) => n.name).sort()
  assert.deepEqual(scripts, ['Health check', 'Review guard', 'Wait watch'], 'signed notes come from a machine-room node each')
  // The share of the Claude week counts cached reads and adds up over the Claude bots.
  const shares = week.nodes.filter((n) => n.kind === 'bot' && typeof n.week.share === 'number').map((n) => n.week.share)
  assert.ok(Math.abs(shares.reduce((a, b) => a + b, 0) - 1) < 1e-9)
  assert.ok(week.nodes.some((n) => n.met > 0) && week.nodes.some((n) => n.notMet > 0), 'MET and NOT MET are counted')
  // "Now" holds less than the week, never more.
  const now = await flowOf(y, 'now')
  assert.ok(now.edges.reduce((s, e) => s + e.count, 0) <= week.edges.reduce((s, e) => s + e.count, 0))
})

test('a line\'s kind comes from roles and fields, never from a bot\'s name', () => {
  const at = (mins) => new Date(Date.parse('2026-11-18T12:00:00Z') - mins * 60_000).toISOString()
  const bot = (id, name, role) => ({ id, name, metadata: { role }, adapterType: 'claude_local', adapterConfig: { model: 'claude-sonnet-5-5' }, status: 'idle', createdAt: at(1000 - id.length) })
  // Every name says another role than the bot plays.
  const agents = [bot('a', 'Checker', 'lead'), bot('bb', 'Lead', 'builder'), bot('ccc', 'Builder', 'checker'), bot('dddd', 'Researcher', 'ruler'), bot('eeeee', 'Ruler', 'researcher')]
  const job = (id, title, by, to, extra = {}) => ({ id, identifier: `T-${id}`, title, createdByAgentId: by, assigneeAgentId: to, status: 'done', createdAt: at(30), updatedAt: at(10), ...extra })
  const issues = [
    job('1', 'Build the thing', 'a', 'bb'),
    job('2', 'Check T-1: Build the thing', 'a', 'ccc'),
    job('3', 'Ruling: may it skip the check?', 'a', 'dddd'),
    job('4', 'An idea worth a look', 'eeeee', 'dddd'),
    job('5', 'Start on the idea', 'a', 'bb', { parentId: '4' }),
  ]
  const said = (author, body, mins = 5) => ({ authorType: 'agent', authorAgentId: author, body, createdAt: at(mins) })
  const comments = new Map([
    ['1', [said('bb', 'Built it. OUTCOME: MET')]],
    ['2', [said('ccc', '## VERDICT: FAIL\nIt breaks the page.')]],
    ['3', [said('dddd', 'RULING: no.')]],
    ['4', [said('dddd', 'RULING: APPROVED. One small step.')]],
  ])
  const flow = buildFlow({ agents, issues, comments, window: '24h', now: Date.parse('2026-11-18T12:00:00Z') })
  const line = (kind) => flow.edges.filter((e) => e.kind === kind).map((e) => `${e.from}>${e.to}`).sort()
  assert.deepEqual(line('brief'), ['a>bb'])
  assert.deepEqual(line('check'), ['bb>ccc'], 'a check runs from the work\'s builder to its checker')
  assert.deepEqual(line('verdict'), ['ccc>bb'])
  assert.equal(flow.edges.find((e) => e.kind === 'verdict').lastFailed, true, 'a FAIL is drawn red')
  assert.deepEqual(line('ask'), ['a>dddd'])
  assert.deepEqual(line('ruling'), ['dddd>a'])
  assert.deepEqual(line('idea'), ['eeeee>dddd'])
  assert.deepEqual(line('approval'), ['dddd>eeeee'])
  assert.deepEqual(line('start'), ['a>bb'])
  assert.deepEqual(line('report'), ['bb>a'])
  // The same yard with every name swapped round draws the same lines.
  const renamed = agents.map((a, i) => ({ ...a, name: agents[(i + 2) % agents.length].name }))
  const again = buildFlow({ agents: renamed, issues, comments, window: '24h', now: Date.parse('2026-11-18T12:00:00Z') })
  assert.deepEqual(again.edges.map((e) => e.id), flow.edges.map((e) => e.id))
  // The lead's node hangs under the owner; the rest under the lead, whatever they are called.
  assert.equal(flow.nodes.find((n) => n.id === 'a').under, 'owner')
  assert.ok(flow.nodes.filter((n) => n.kind === 'bot' && n.id !== 'a').every((n) => n.under === 'a'))
})

test('a script is known by its author or its signature, and a result by its OUTCOME or VERDICT line', () => {
  assert.deepEqual(authorOf({ authorType: 'user', authorUserId: 'script:review-guard', body: 'x' }), { script: 'review-guard' })
  assert.deepEqual(authorOf({ authorType: 'user', authorUserId: 'local-board', body: 'Stuck.\n\n<!-- yard-script: Wait watch -->' }), { script: 'Wait watch' })
  assert.deepEqual(authorOf({ authorType: 'user', authorUserId: 'local-board', body: 'Please do it.' }), { owner: true })
  assert.deepEqual(authorOf({ authorType: 'agent', authorAgentId: 'x', body: '' }), { agent: 'x' })
  assert.equal(outcomeOf('## OUTCOME: NOT MET'), 'not met')
  assert.equal(outcomeOf('VERDICT: PASS'), 'met')
  assert.equal(outcomeOf('It mostly works.'), null)
})

test('one Needs-you number: the server, the flow\'s owner node, the page and the phone count the same cards', async (t) => {
  const y = await yard()
  t.after(y.stop)
  dropFlow()
  const needs = await read(y)()
  // Archived, blocked and failed cards are not in it: only approvals and questions waiting for the owner.
  const mixed = [...needs, { kind: 'failed', id: '', title: 'A run failed' }, { kind: 'blocked', id: 'x', title: 'Blocked' }, { kind: 'question', id: 'q', title: 'Old', archived: true }]
  assert.equal(serverCount(mixed), pageCount(mixed))
  assert.equal(serverCount(mixed), needs.filter((n) => n.kind === 'approval' || n.kind === 'question').length)
  const flow = await flowOf(y)
  assert.equal(flow.needs, serverCount(needs))
  assert.equal(flow.nodes.find((n) => n.id === 'owner').needs, flow.needs)
  assert.equal(flow.needs, 2, 'the sample has two cards waiting: a merge yes-or-no and a payment question')
  assert.equal(flow.edges.filter((e) => e.kind === 'card').reduce((s, e) => s + e.count, 0), flow.needs, 'one card line per waiting card')
  // The phone counts with the same rule.
  const phone = fs.readFileSync(new URL('../../src/crew.ts', import.meta.url), 'utf8')
  assert.match(phone, /isDecision[^\n]*'approval'[^\n]*'question'/)
  assert.match(phone, /waitingCount/)
})

test('the flow and the cards are kept ten seconds, and dropped when a job, a comment or a card changes', async (t) => {
  const y = await yard()
  t.after(y.stop)
  dropFlow()
  const first = await flowOf(y)
  const before = y.calls()
  const second = await flowOf(y)
  assert.equal(second, first, 'the same answer while nothing changed')
  assert.ok(y.calls() - before <= 5, `only the cheap reads that tell whether anything changed (${y.calls() - before})`)
  // A comment moves its job: the stamp changes and the flow is worked out again.
  const job = (await y.get(`/api/companies/${y.company.id}/issues?limit=1000`)).find((i) => i.status === 'in_progress' && !i.title.startsWith('Check'))
  await y.engine.handle({ method: 'POST', url: `/api/issues/${job.id}/comments`, body: { body: 'Still on it.' } })
  const third = await flowOf(y)
  assert.notEqual(third, first)
  // A write from the page drops both kept answers at once.
  const kept = await needsList({ read: read(y), fetcher: y.fetcher })
  assert.equal(await needsList({ read: read(y), fetcher: y.fetcher }), kept)
  dropFlow()
  assert.notEqual(await needsList({ read: read(y), fetcher: y.fetcher }), kept)
  assert.notEqual(await flowOf(y), third)
})

test('a kept answer: served within its time for the same stamp, made again for a new stamp or after a drop', async () => {
  const keep = keptAnswer(10_000)
  let made = 0
  const make = async () => ({ n: ++made })
  const a = await keep.get('k', 's1', make)
  assert.equal(await keep.get('k', 's1', make), a)
  assert.notEqual(await keep.get('k', 's2', make), a)
  keep.drop()
  await keep.get('k', 's2', make)
  assert.equal(made, 3)
  const quick = keptAnswer(0)
  await quick.get('k', 's', make)
  await quick.get('k', 's', make)
  assert.equal(made, 5, 'past its time it is made again')
  assert.notEqual(changeStamp({ issues: [{ id: 'a', updatedAt: '2026-11-18T10:00:00Z' }] }), changeStamp({ issues: [{ id: 'a', updatedAt: '2026-11-18T10:00:01Z' }] }))
  assert.equal(weekStartOf({ resets: Date.parse('2026-11-20T18:00:00Z') / 1000 }, Date.parse('2026-11-18T12:00:00Z')), Date.parse('2026-11-13T18:00:00Z'))
})

test('the Crew sheet takes each bot\'s week from the flow', () => {
  const list = { bots: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }
  const flow = { nodes: [{ id: 'a', kind: 'bot', week: { share: 0.75, tokens: 9 }, met: 2, notMet: 1 }] }
  const out = withWeek(list, flow)
  assert.deepEqual(out.bots[0], { id: 'a', name: 'A', claudeShare: 0.75, weekTokensAll: 9, met: 2, notMet: 1 })
  assert.deepEqual(out.bots[1], { id: 'b', name: 'B' })
})

test('the crew map draws the chain of command, cards that touch nothing, and lines of messages that cross no card', async (t) => {
  const y = await yard()
  t.after(y.stop)
  dropFlow()
  for (const window of ['now', '24h', '7d']) {
    const flow = await flowOf(y, window)
    const lines = bundleEdges(flow.edges)
    assert.equal(new Set(lines.map((l) => l.id)).size, lines.length, 'one line per way')
    assert.equal(lines.reduce((s, l) => s + l.count, 0), flow.edges.reduce((s, e) => s + e.count, 0), 'every message is on a line')
    for (const l of lines) assert.equal(l.kind, l.kinds[0].kind, 'a line is named for its main kind')
    for (const width of [760, 912, 1180, 1700]) {
      const layout = layoutFlow(flow, { width })
      assert.equal(layout.cramped, false, `the picture fits ${width}`)
      assert.deepEqual(checkLayout(layout), [], `${window} at ${width}`)
      assert.equal(layout.box.size, flow.nodes.length, 'a place for every node')
      // One line between two nodes, whichever way the messages went, and every way is on one.
      const pairs = new Set(lines.map((l) => [l.from, l.to].sort().join('|')))
      assert.equal(layout.wires.length, pairs.size, 'one line per pair')
      assert.equal(layout.wires.reduce((s, w) => s + w.lines.length, 0), lines.length, 'every way is on a line')
      const html = flowHtml(flow, layout, { window })
      assert.equal((html.match(/class="cm-edge/g) || []).length, pairs.size, 'a path for every pair')
      assert.equal((html.match(/class="cm-chip /g) || []).length, lines.length * 2, 'a count for every way, at each end of its line')
      assert.equal((html.match(/class="cm-node /g) || []).length, flow.nodes.length, 'a card for every node')
      for (const button of html.match(/<button[^>]*>/g)) assert.match(button, /aria-(label|description)="[^"]{12,}"/, 'every button is named by what it shows, and says what it opens')
    }
  }
  const flow = await flowOf(y, '7d')
  // The chain of command: the owner, the lead alone under them, the rest in groups by their work.
  const tree = crewTree(flow.nodes)
  assert.equal(tree.owner.id, 'owner')
  assert.deepEqual(tree.chain.map((n) => n.role), ['lead'])
  assert.deepEqual(tree.groups.map((g) => g.label), ['Rule and research', 'Build', 'Check and review'])
  assert.equal(tree.groups.reduce((sum, g) => sum + g.units.length, 0), flow.nodes.filter((n) => n.kind === 'bot').length - 1)
  // The List says the same: every node's sentence, every line of the owner's.
  const list = flowList(flow, { window: '7d' })
  // A row is named by what it shows: the node's name (You, for the owner), then its state in words.
  for (const n of flow.nodes) assert.ok(list.includes(n.kind === 'owner' ? '<span class="cm-you">You</span>' : `<b class="cm-name">${n.name}</b>`), `${n.name} in the list`)
  for (const e of flow.edges.filter((x) => x.from === 'owner' || x.to === 'owner')) assert.ok(list.includes(edgeSentence(e, flow.nodes, '7d').replace(/'/g, '&#39;')))
  for (const button of list.match(/<button[^>]*>/g)) assert.match(button, /(aria-label|title)="[^"]{12,}"/, 'every button in the list says what a press does')
  assert.match(legendHtml(flow), /Last one failed/)
  // A change that keeps the shape is patched, not redrawn.
  const bumped = structuredClone(flow)
  bumped.edges.find((e) => e.count === 1 && e.kind !== 'wait').count = 2
  assert.equal(shapeOf(bumped, '1x1'), shapeOf(flow, '1x1'))
})

// A made-up busy crew: nine bots with long names, some fifty lines between them, five scripts.
function busyCrew({ deep = false } = {}) {
  const bot = (id, name, role, extra = {}) => ({ id, kind: 'bot', name, role, roleName: role, look: {}, under: 'lead', model: 'Auto', status: 'free', job: null, jobs: [], runsToday: 3, week: { tokens: 1, share: 0.1 }, met: 2, notMet: 1, ...extra })
  const nodes = [
    { id: 'owner', kind: 'owner', name: 'You', role: 'owner', roleName: 'Owner', needs: 4 },
    bot('lead', 'Marlow The Planner', 'lead', { under: 'owner', status: 'working' }),
    bot('ruler', 'Juniper The Judge', 'ruler'), bot('scout', 'Kestrel', 'researcher'),
    bot('b1', 'Hammer The Hard-Working Builder', 'builder', { status: 'working' }), bot('b2', 'Bolt', 'builder', { status: 'error' }), bot('b3', 'Freelancer Number Two', 'builder', { status: 'waiting' }),
    bot('art', 'Paloma The Painter', 'general', { status: 'resting' }), bot('check', 'Tess The Tester', 'checker'), bot('critic', 'Critic', 'reviewer', { under: deep ? 'check' : 'lead' }),
    ...['Review guard', 'Wait watch', 'Health check', 'Token guard', 'Nightly watch'].map((name, i) => ({ id: `script:${i}`, kind: 'script', name, role: 'script', roleName: 'Script', notices: i + 1 })),
  ]
  const edges = []
  const add = (kind, from, to, count, failed = 0, lastFailed = false) => edges.push({ id: `${kind}:${from}>${to}`, kind, from, to, count, failed, last: edges.length + 1, lastFailed, messages: [] })
  add('order', 'owner', 'lead', 6); add('order', 'owner', 'b1', 2, 1, true); add('order', 'owner', 'art', 1); add('order', 'owner', 'scout', 2)
  add('report', 'lead', 'owner', 5); add('card', 'lead', 'owner', 2); add('card', 'b1', 'owner', 1); add('card', 'scout', 'owner', 1); add('report', 'art', 'owner', 1)
  for (const [b, n, f, bad] of [['b1', 9, 1, false], ['b2', 7, 3, true], ['b3', 5, 1, false], ['art', 2, 0, false], ['scout', 3, 0, false], ['check', 4, 0, false], ['critic', 2, 0, false]]) { add('brief', 'lead', b, n, f, bad); add('report', b, 'lead', n, b === 'b3' ? 1 : 0, b === 'b3') }
  add('ask', 'lead', 'ruler', 4); add('ruling', 'ruler', 'lead', 4)
  for (const [b, n, f] of [['b1', 6, 2], ['b2', 5, 3], ['b3', 3, 1]]) { add('check', b, 'check', n); add('verdict', 'check', b, n, f, b === 'b2') }
  add('check', 'b1', 'critic', 2); add('verdict', 'critic', 'b1', 2, 1, true); add('check', 'art', 'critic', 1); add('verdict', 'critic', 'art', 1)
  add('idea', 'scout', 'ruler', 3); add('approval', 'ruler', 'scout', 2); add('ask', 'b2', 'ruler', 1); add('ruling', 'ruler', 'b2', 1); add('ask', 'check', 'ruler', 2); add('ruling', 'ruler', 'check', 2)
  add('wait', 'b3', 'b1', 1); add('wait', 'art', 'b2', 1)
  add('notice', 'script:0', 'b2', 2); add('notice', 'script:0', 'b1', 1); add('notice', 'script:1', 'b3', 3); add('notice', 'script:2', 'lead', 4); add('notice', 'script:3', 'lead', 5); add('notice', 'script:3', 'b1', 3); add('notice', 'script:4', 'check', 6); add('notice', 'script:4', 'critic', 2)
  return { window: '24h', nodes, edges, lanes: [], kinds: EDGE_KINDS, needs: 4 }
}

test('a busy crew of nine stays a calm picture: no card on another, no line through a card, at any width', () => {
  for (const deep of [false, true]) {
    const flow = busyCrew({ deep })
    const pairs = new Set(flow.edges.map((e) => [e.from, e.to].sort().join('|')))
    assert.ok(flow.edges.length > 50 && pairs.size >= 30, 'dozens of lines')
    for (const width of [700, 760, 912, 1040, 1176, 1500, 1900]) {
      const layout = layoutFlow(flow, { width })
      assert.equal(layout.cramped, false, `fits ${width}`)
      assert.deepEqual(checkLayout(layout), [], `${deep ? 'a bot under the checker' : 'everyone under the lead'} at ${width}`)
      assert.equal(layout.box.size, flow.nodes.length)
      assert.equal(layout.wires.length, pairs.size)
      assert.ok(layout.cardW >= 200, 'a card keeps the width its words need')
      // Few hubs: the lines of one bot leave it together, so the gaps hold a handful of tracks, not thirty.
      assert.ok(new Set(layout.wires.map((w) => w.hub)).size <= 9)
    }
    // The picture draws the chain of command; the lines of messages are in it, and hidden until a bot is picked.
    const layout = layoutFlow(flow, { width: 912 })
    const html = flowHtml(flow, layout)
    assert.equal((html.match(/class="cm-tree"/g) || []).length, 1)
    assert.doesNotMatch(html, /class="cm-edge[^"]* hot/)
    // A failure is marked on the bot it is about, in words: the one handed the work, or the one who reported it not met.
    const traffic = trafficOf(flow)
    assert.deepEqual([traffic.get('b2').bad, traffic.get('b1').bad, traffic.get('b3').bad, traffic.get('lead').bad], [6, 2, 1, 0])
    assert.match(html, /data-node="b2"[\s\S]*?class="chip bad cm-trouble"[^>]*>6 failed</)
    assert.equal(traffic.get('lead').in, flow.edges.filter((e) => e.to === 'lead').reduce((s, e) => s + e.count, 0))
    // A long name wraps and its row grows; nobody's name is cut.
    const short = layoutFlow({ ...flow, nodes: flow.nodes.map((n) => ({ ...n, name: n.name.slice(0, 4) })) }, { width: 912 })
    assert.ok(layout.box.get('b1').h > short.box.get('b1').h, 'the row of a long name is taller than it would be with a short one')
    assert.deepEqual([nameLines('Bolt', 140), nameLines('Hammer The Hard-Working Builder', 140), nameLines('Hammer The Hard-Working Builder', 400)], [1, 2, 1])
  }
  // A bot under another stands under it, in its column, a step to the right.
  const deep = layoutFlow(busyCrew({ deep: true }), { width: 1176 })
  const [boss, under] = [deep.box.get('check'), deep.box.get('critic')]
  assert.ok(under.y > boss.y + boss.h && under.x > boss.x && under.x + under.w === boss.x + boss.w)
  // Too narrow for the groups side by side: the layout says so, and the page shows the List.
  assert.equal(layoutFlow(busyCrew(), { width: 520 }).cramped, true)
})

test('"Now" holds only the work in hand: jobs a bot is on, what was said on them today, and the cards and waits', async (t) => {
  const y = await yard()
  t.after(y.stop)
  dropFlow()
  const now = await flowOf(y, 'now')
  const jobs = new Map((await y.get(`/api/companies/${y.company.id}/issues?limit=1000`)).map((i) => [i.id, i]))
  for (const e of now.edges) {
    if (['card', 'wait'].includes(e.kind)) continue
    // A chat is no job: its words count for their last hour.
    for (const m of e.messages) if (m.job && jobs.has(m.job.id)) assert.equal(jobs.get(m.job.id).status, 'in_progress', `${e.id}: ${m.job.title} is in hand`)
  }
  assert.ok(now.edges.some((e) => e.kind === 'card'), 'the cards that wait are there')
})

test('merged without rework from rework.json reaches the bot on the map, its sentence and the Crew sheet', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-rework-'))
  fs.writeFileSync(path.join(dir, 'rework.json'), JSON.stringify({ days: 7, bots: { Builder: { merged: 4, firstTry: 3, reworked: 1, roundTrips: 2, share: 0.75 }, Bad: 'x' } }))
  const read = readRework(dir)
  assert.deepEqual(read, { Builder: { merged: 4, firstTry: 3, reworked: 1, roundTrips: 2, share: 0.75 } })
  assert.deepEqual(readRework(path.join(dir, 'none')), {})
  const flow = buildFlow({ agents: [{ id: 'b1', name: 'Builder', adapterType: 'opencode_local', status: 'idle', adapterConfig: { model: 'm' } }, { id: 'b2', name: 'Other', adapterType: 'opencode_local', status: 'idle', adapterConfig: {} }], rework: read, now: Date.parse('2026-11-30T12:00:00Z') })
  const node = flow.nodes.find((n) => n.id === 'b1')
  assert.deepEqual(node.firstTry, { merged: 4, first: 3 })
  assert.equal(flow.nodes.find((n) => n.id === 'b2').firstTry, undefined, 'nothing said for a bot with nothing merged')
  assert.match(nodeSentence(node, flow.nodes), /3 of 4 merged without rework\./)
  assert.deepEqual(withWeek({ bots: [{ id: 'b1', name: 'Builder' }] }, flow).bots[0].firstTry, { merged: 4, first: 3 })
})
