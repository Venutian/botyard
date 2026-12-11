/**
 * The service's own load (server/lib/load.mjs), its row on the health page, and the tool that replays a
 * recorded mix (tools/replay-mix.mjs): paths are kept by shape, the hour is counted by the minute, and the
 * mix the meter gives is one the tool can replay.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { askWords, createLoad, pageCaller, shapeOf, useLoad, watch, whoOf } from '../server/lib/load.mjs'
import { LOAD_HIGH, createHealth, loadProbe } from '../server/lib/health.mjs'
import { answer } from '../server/engine/api.mjs'
import { openStore } from '../server/engine/store.mjs'
import { fill, firstAt, gapOf, headersFor, options, plan, table } from '../tools/replay-mix.mjs'

const ID = 'a0000000-0000-4000-8000-000000000001'
const OTHER = 'b0000000-0000-4000-8000-000000000002'
const START = Date.parse('2026-12-11T18:00:00Z')

/** A meter on a clock and a processor the test moves by hand. */
function metered({ keepMinutes = 60, mostAsks } = {}) {
  const clock = { at: START, cpuMs: 0 }
  const meter = createLoad({ now: () => clock.at, cpu: () => ({ user: clock.cpuMs * 1000, system: 0 }), keepMinutes, ...(mostAsks ? { mostAsks } : {}) })
  /** `seconds` pass, the process busy for `busy` of them (0 to 1), read every ten seconds as the service does. */
  const pass = (seconds, busy = 0) => {
    for (let s = 0; s < seconds; s += 10) { clock.at += 10_000; clock.cpuMs += 10_000 * busy; meter.sample() }
  }
  return { clock, meter, pass }
}

test('a path is kept by its shape: ids, codes, times and somebody\'s words are names', () => {
  assert.equal(shapeOf(`/api/companies/${ID}/issues?limit=100000`), '/api/companies/:company/issues?limit=100000')
  assert.equal(shapeOf(`/api/issues/${OTHER}/comments`), '/api/issues/:job/comments')
  assert.equal(shapeOf('/api/issues/LH-326/comments'), '/api/issues/:job/comments', 'a job named by its code is the same ask')
  assert.equal(shapeOf(`/api/execution-workspaces/${OTHER}`), '/api/execution-workspaces/:workspace')
  assert.equal(shapeOf(`/api/companies/${ID}/heartbeat-runs?agentId=${OTHER}&limit=10`), '/api/companies/:company/heartbeat-runs?agentId=:bot&limit=10')
  assert.equal(shapeOf(`/api/companies/${ID}/issues?assigneeAgentId=${OTHER}&status=todo,in_progress`), '/api/companies/:company/issues?assigneeAgentId=:bot&status=todo,in_progress')
  assert.equal(shapeOf(`/api/companies/${ID}/job-counts?since=2026-12-11T00%3A00%3A00.000Z`), '/api/companies/:company/job-counts?since=:time')
  assert.equal(shapeOf(`/api/companies/${ID}/issues?q=the%20owner%27s%20own%20words&projectId=${OTHER}`), '/api/companies/:company/issues?q=:v&projectId=:project')
  assert.equal(shapeOf('/api/studio/work?tab=running&period=week&limit=40'), '/api/studio/work?tab=running&period=week&limit=40')
  assert.equal(shapeOf(`/v1/jobs/${OTHER}/more`), '/v1/jobs/:job/more')
  assert.equal(shapeOf('/api/mcp/github/3f9c2b7a51e84d0c9a6b'), '/api/mcp/github/:pass', 'a run\'s pass is never kept')
  assert.equal(shapeOf('/v1/library/thumb?path=private/plan.png&token=abc'), '/v1/library/thumb?path=:v&token=:v')
  assert.equal(shapeOf('/preview/lighthouse/assets/index-4f2a.js'), '/preview/lighthouse/:file', 'the files of a folder are one ask')
  assert.equal(shapeOf('/api/health'), '/api/health')
  assert.ok(shapeOf(`/api/x?${'a=1&'.repeat(200)}`).length <= 200)
})

test('who asked the engine is the service itself, the owner, a script by its name, or a bot', () => {
  assert.equal(whoOf({ kind: 'owner' }), 'owner')
  assert.equal(whoOf({ kind: 'owner', inside: true }), 'inside')
  assert.equal(whoOf({ kind: 'script', script: 'tidy' }), 'script:tidy')
  assert.equal(whoOf({ kind: 'bot' }), 'bot')
  assert.equal(whoOf({ kind: 'none' }), 'no key')
  assert.equal(whoOf(null), '')
  assert.equal(pageCaller({ headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64)' } }), 'page')
  assert.equal(pageCaller({ headers: { 'user-agent': 'Python-urllib/3.12' } }), 'program')
})

test('the hour is the processor\'s share by the minute and the asks that held the engine longest', () => {
  const { meter, pass } = metered()
  meter.sample()
  pass(60, 0.2)
  for (let i = 0; i < 30; i++) meter.note('engine', 'GET', `/api/companies/${ID}/issues?limit=100000`, 110, { who: 'script:tidy' })
  for (let i = 0; i < 400; i++) meter.note('engine', 'GET', `/api/issues/${OTHER}/comments`, 0.5, { who: 'script:tidy' })
  meter.note('engine', 'GET', `/api/issues/${ID}/comments`, 3, { status: 404, who: 'bot' })
  meter.note('page', 'GET', '/api/studio/work?tab=running', 1100, { who: 'page' })
  pass(60, 0.8)
  pass(60, 0.5)
  const view = meter.view()
  assert.equal(view.minutes, 3)
  assert.deepEqual(view.cpu, { share: 50, lastMinute: 50, peak: { share: 80, at: '2026-12-11T18:01:00.000Z' } })
  assert.deepEqual(view.engine.map((a) => [a.path, a.asks, a.ms, a.failed]), [
    ['/api/companies/:company/issues?limit=100000', 30, 3300, 0],
    ['/api/issues/:job/comments', 401, 203, 1],
  ], 'most time held first, the same path counted together whoever asked')
  assert.equal(view.engine[0].avgMs, 110)
  assert.equal(view.engine[0].maxMs, 110)
  assert.deepEqual(view.page.map((a) => [a.path, a.ms]), [['/api/studio/work?tab=running', 1100]])
  assert.deepEqual(view.phone, [])
  assert.equal(askWords(view.engine[0]), '/api/companies/:company/issues?limit=100000 3.3 s in 30 asks')
  assert.equal(askWords({ method: 'POST', path: '/api/x', ms: 41_200, asks: 1 }), 'POST /api/x 41 s in 1 ask')
})

test('only the last hour is kept, and a minute holds only so many different asks', () => {
  const { meter, pass } = metered({ keepMinutes: 5, mostAsks: 3 })
  meter.note('engine', 'GET', '/api/old', 900)
  pass(10 * 60, 0.1)
  assert.deepEqual(meter.view().engine, [], 'an ask of ten minutes ago is gone')
  assert.equal(meter.view().minutes, 5)
  for (const name of ['a', 'b', 'c', 'd', 'e']) meter.note('engine', 'GET', `/api/${name}`, 10)
  const paths = meter.view().engine.map((a) => [a.path, a.asks])
  assert.deepEqual(paths.sort(), [['/api/a', 1], ['/api/b', 1], ['/api/c', 1], ['other', 2]])
})

test('the recorded hour is a mix the replay tool takes: outside asks only, at their real rate, a stream held', () => {
  const { meter, pass } = metered()
  meter.sample()
  for (let minute = 0; minute < 30; minute++) {
    for (let i = 0; i < 12; i++) meter.note('page', 'GET', '/api/studio', 40, { who: 'page' })
    meter.note('engine', 'GET', `/api/companies/${ID}/issues?limit=100000`, 110, { who: 'script:tidy' })
    meter.note('engine', 'GET', `/api/companies/${ID}/issues?limit=100000`, 110, { who: 'inside' })
    pass(60, 0.3)
  }
  meter.note('phone', 'GET', '/v1/live', 0, { who: 'phone', hold: true })
  meter.note('engine', 'POST', `/api/issues/${OTHER}/comments`, 4, { who: 'bot' })
  const mix = meter.mix()
  assert.equal(mix.minutes, 30)
  assert.deepEqual(mix.asks, [
    { door: 'page', method: 'GET', path: '/api/studio', who: 'page', perHour: 720 },
    { door: 'engine', method: 'GET', path: '/api/companies/:company/issues?limit=100000', who: 'script:tidy', perHour: 60 },
    { door: 'phone', method: 'GET', path: '/v1/live', who: 'phone', hold: true },
    { door: 'engine', method: 'POST', path: '/api/issues/:job/comments', who: 'bot', perHour: 2 },
  ], 'what the service asked of its own engine is not in it')
  const { asks, left } = plan(mix)
  assert.equal(asks.length, 3)
  assert.equal(left.length, 1, 'the write is left out')
  assert.match(left[0].why, /changes something/)
  assert.equal(plan(mix, { writes: true }).asks.length, 4)
  assert.equal(fill(asks[1].path, { company: ID }), `/api/companies/${ID}/issues?limit=100000`)
})

test('a stream open longer than the kept hour is still in the mix, until it ends', () => {
  const { meter, pass } = metered({ keepMinutes: 5 })
  const ended = meter.hold('phone', 'GET', '/v1/live', { who: 'phone' })
  const other = meter.hold('phone', 'GET', '/v1/live', { who: 'phone' })
  assert.deepEqual(meter.view().phone.map((a) => [a.path, a.asks, a.hold]), [['/v1/live', 2, true]], 'booked as it opens')
  pass(10 * 60, 0.1)
  assert.deepEqual(meter.view().phone, [], 'the opening is older than what is kept')
  assert.deepEqual(meter.mix().asks, [{ door: 'phone', method: 'GET', path: '/v1/live', who: 'phone', hold: true }], 'and it is still listening')
  ended()
  ended()
  assert.equal(meter.mix().asks.length, 1, 'one of two phones went: one is still listening')
  other()
  assert.deepEqual(meter.mix().asks, [])
})

test('every answer of the engine is booked, a refused one as failed', () => {
  const meter = createLoad({ now: () => START, cpu: () => ({ user: 0, system: 0 }) })
  useLoad(meter)
  try {
    const store = openStore(':memory:')
    store.put('company', { id: ID, name: 'The Yard', issuePrefix: 'LH', issueCounter: 1 })
    assert.equal(answer(store, { url: `/api/companies/${ID}/agents` }, { caller: { kind: 'script', script: 'tidy' } }).status, 200)
    assert.equal(answer(store, { url: `/api/companies/${ID}/agents` }, { caller: { kind: 'owner', inside: true } }).status, 200)
    assert.equal(answer(store, { url: `/api/issues/${OTHER}` }, { caller: { kind: 'owner' } }).status, 404)
    assert.deepEqual(meter.view().engine.map((a) => [a.path, a.asks, a.failed]).sort(), [['/api/companies/:company/agents', 2, 0], ['/api/issues/:job', 1, 1]])
    assert.deepEqual(meter.mix().asks.map((a) => [a.path, a.who]).sort(), [['/api/companies/:company/agents', 'script:tidy'], ['/api/issues/:job', 'owner']])
    store.close()
  } finally { useLoad(null) }
})

test('an answer of the page or the phone is booked when it is sent; a stream is counted, not timed', () => {
  const meter = createLoad({ now: () => START, cpu: () => ({ user: 0, system: 0 }) })
  useLoad(meter)
  try {
    const sent = (type, status = 200) => Object.assign(new EventEmitter(), { statusCode: status, getHeader: () => type })
    const plain = sent('application/json', 500)
    watch('page', { method: 'GET', url: '/api/studio/needs', headers: {} }, plain, { who: 'page' })
    assert.deepEqual(meter.view().page, [], 'nothing until it is sent')
    plain.emit('close')
    const line = sent('text/event-stream')
    watch('phone', { method: 'GET', url: '/v1/live', headers: {} }, line, { who: 'phone' })
    line.emit('close')
    const view = meter.view()
    assert.deepEqual(view.page.map((a) => [a.path, a.asks, a.failed]), [['/api/studio/needs', 1, 1]])
    assert.deepEqual(view.phone.map((a) => [a.path, a.asks, a.ms, a.hold]), [['/v1/live', 1, 0, true]])
  } finally { useLoad(null) }
})

test('the health page has a row for the service\'s own load: ready, too busy, or not measured yet', async () => {
  const quiet = { minutes: 60, cpu: { share: 27.2, lastMinute: 25, peak: { share: 48, at: '2026-12-11T18:02:00.000Z' } }, page: [{ method: 'GET', path: '/api/studio/work?tab=running', asks: 360, ms: 21_000 }], phone: [],
    engine: [{ method: 'GET', path: '/api/companies/:company/issues?limit=100000', asks: 230, ms: 41_000 }, { method: 'GET', path: '/api/health', asks: 60, ms: 20 }] }
  const rows = async (view, kept = () => ({ asked: 0, kept: 0 })) => (await createHealth({ probes: [loadProbe({ view: () => view, kept })] }).rows()).rows
  const [ready] = await rows(quiet, () => ({ asked: 200, kept: 150 }))
  assert.equal(ready.id, 'load')
  assert.equal(ready.state, 'ready')
  assert.equal(ready.fix, '')
  assert.equal(ready.detail, '27.2% of one processor over the last hour, 48% in its busiest minute. Held the engine longest: /api/companies/:company/issues?limit=100000 41 s in 230 asks. Slowest on the page: /api/studio/work?tab=running 21 s in 360 asks. 75% of repeated lists answered from the kept text.')
  const [busy] = await rows({ ...quiet, minutes: 12, cpu: { ...quiet.cpu, share: LOAD_HIGH } })
  assert.equal(busy.state, 'needs_setup')
  assert.ok(busy.detail.startsWith(`${LOAD_HIGH}% of one processor over the last 12 minutes`))
  assert.match(busy.fix, /replay-mix/)
  const [starting] = await rows({ minutes: 0, cpu: { share: 95, lastMinute: null, peak: null }, engine: [], page: [], phone: [] })
  assert.equal(starting.state, 'ready', 'the start itself is busy, and is not a fault')
  assert.equal(starting.detail, '95% of one processor over its first minute.')
  const [early] = await rows({ minutes: 0, cpu: null, engine: [], page: [], phone: [] })
  assert.equal(early.state, 'not_checked')
  assert.equal(early.checkedAt, null)
})

test('the replay tool reads its options, a mix\'s gaps and names, and prints the most time held first', () => {
  const opts = options(['--mix', 'm.json', '--seconds', '30', '--speed', '2', '--page', 'http://127.0.0.1:5374/', '--writes', '--pid', '42'])
  assert.deepEqual([opts.mix, opts.seconds, opts.speed, opts.doors.page, opts.doors.engine, opts.writes, opts.pid], ['m.json', 30, 2, 'http://127.0.0.1:5374', 'http://127.0.0.1:3210', true, 42])
  assert.throws(() => options([]), /Name a mix/)
  assert.throws(() => options(['--mix', 'm.json', '--fast']), /Unknown option/)
  assert.throws(() => options(['--mix', 'm.json', '--seconds', '0']), /above zero/)
  assert.throws(() => options(['--from', 'http://127.0.0.1:5274/']), /yard in use/, 'a yard is not asked its own hour again by mistake')
  assert.equal(options(['--from', 'http://127.0.0.1:5274', '--here']).here, true)
  assert.equal(options(['--from', 'http://127.0.0.1:5274', '--page', 'http://127.0.0.1:5374']).from, 'http://127.0.0.1:5274')
  assert.equal(gapOf({ every: 5 }), 5)
  assert.equal(gapOf({ perHour: 720 }), 5)
  assert.equal(gapOf({}), 0)
  const { asks, left } = plan({ asks: [{ path: '/api/a', every: 5 }, { door: 'page', path: '/api/b', perHour: 60 }, { door: 'cellar', path: '/x', every: 1 }, { path: 'no-slash', every: 1 }, { path: '/api/c' }, { door: 'phone', path: '/v1/live', hold: true }] })
  assert.deepEqual(asks.map((a) => [a.door, a.method, a.path]), [['engine', 'GET', '/api/a'], ['page', 'GET', '/api/b'], ['phone', 'GET', '/v1/live']])
  assert.deepEqual(left.map((l) => l.why.split(' ').slice(0, 3).join(' ')), ['no door called', 'no path', 'it does not'])
  assert.equal(fill('/api/companies/:company/agents/:bot?since=:time&x=:nothing', { company: 'c 1', bot: 'b', time: '' }), '/api/companies/c%201/agents/b?since=:time&x=:nothing', 'a name the yard has nothing for stays')
  // Who the engine is told is calling: a script by its name; the owner's and the bots' asks with the owner's key where a file holds it, else as a script too.
  const keys = { owner: 'owner-key', scripts: 'scripts-key' }
  assert.deepEqual(headersFor({ door: 'engine', who: 'script:Night Check' }, {}, keys), { 'X-Botyard-Key': 'scripts-key', 'X-Botyard-Script': 'night-check' })
  assert.deepEqual(headersFor({ door: 'engine', who: 'bot' }, {}, keys), { 'X-Botyard-Key': 'owner-key' })
  assert.deepEqual(headersFor({ door: 'engine', who: 'owner' }, {}, { owner: '', scripts: 'scripts-key' }), { 'X-Botyard-Key': 'scripts-key', 'X-Botyard-Script': 'replay' })
  assert.deepEqual(headersFor({ door: 'engine', who: 'owner' }, {}, { owner: '', scripts: '' }), {})
  assert.deepEqual(headersFor({ door: 'phone' }, { phoneToken: 'token' }, keys), { Authorization: 'Bearer token' })
  assert.deepEqual(headersFor({ door: 'page' }, {}, keys), {})
  assert.equal(firstAt({ every: 60 }, 0), 0)
  assert.ok(firstAt({ every: 60 }, 3) < 30 && firstAt({ every: 60 }, 3) > 0, 'asks do not all start in the same instant')
  assert.equal(firstAt({ every: 60 }, 3), firstAt({ every: 60 }, 3), 'and a replay is the same twice')
  const printed = table([{ door: 'page', method: 'GET', path: '/api/small', who: 'page', n: 10, failed: 0, ms: 100, max: 20, bytes: 1000 }, { door: 'engine', method: 'POST', path: '/api/big', who: 'bot', n: 2, failed: 1, ms: 900, max: 800, bytes: 2e6 }], 60).split('\n')
  assert.match(printed[1], /90%.*POST \/api\/big$/)
  assert.match(printed[2], /10%.*\/api\/small$/)
})
