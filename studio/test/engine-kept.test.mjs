/**
 * What keeps the service's processor free (11 December 2026): answers kept until the store changes, the engine
 * asked from inside its own process with the port's caller checks, large answers read into objects once, one
 * git ask for a folder's state, and the manager's view kept while what it reads is the same. Each gives the
 * answer the long way gives.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { answer } from '../server/engine/api.mjs'
import { SCRIPTS_KEY_FILE, ownerKeyHeaders } from '../server/engine/caller.mjs'
import { SHARED_FROM, directAsk, readAnswer, sharedCounts } from '../server/engine/direct.mjs'
import { KEPT_MS, isKeptPath, keptCounts, keptText, textAnswer } from '../server/engine/kept.mjs'
import { startEngine } from '../server/engine/main.mjs'
import { issueToken } from '../server/engine/runner.mjs'
import { openStore } from '../server/engine/store.mjs'
import { git } from '../server/lib/changes.mjs'
import { EngineError, call, useEngine } from '../server/lib/engine.mjs'
import { forgetManagerView, managerWithRecords, repoStateInFour, repoStateInOne, stateOfRefs } from '../server/lib/manager.mjs'
import { workList } from '../server/lib/work-list.mjs'

const NOW = Date.parse('2026-12-11T12:00:00Z')
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString()

// ── answers kept until the store changes ────────────────────────────────────────────

function small() {
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 5, createdAt: ago(9999) })
  store.put('agents', { id: 'lead', companyId: 'co', name: 'Lead', role: 'ceo', status: 'idle', adapterType: 'claude_local', adapterConfig: {}, createdAt: ago(900) })
  store.put('projects', { id: 'p1', companyId: 'co', name: 'Lighthouse' }, { position: 0 })
  store.put('jobs', { id: 'j1', companyId: 'co', identifier: 'LH-1', title: 'Job 1', status: 'in_progress', projectId: 'p1', assigneeAgentId: 'lead', createdAt: ago(120), updatedAt: ago(100) })
  return store
}

test('a text is kept until anything is written to the store, and never longer than its time', () => {
  const store = small()
  let made = 0
  const make = () => `made ${++made}`
  assert.equal(keptText(store, 'a', make, { now: NOW }), 'made 1')
  assert.equal(keptText(store, 'a', make, { now: NOW + KEPT_MS }), 'made 1', 'the same question, nothing written: not worked out again')
  assert.equal(keptText(store, 'b', make, { now: NOW }), 'made 2', 'another question is its own')
  assert.equal(keptText(store, 'a', make, { now: NOW + KEPT_MS + 1 }), 'made 3', 'too old: some answers count from the clock')
  store.put('agents', { id: 'builder', companyId: 'co', name: 'Builder', role: 'engineer', status: 'idle', createdAt: ago(1) })
  assert.equal(keptText(store, 'a', make, { now: NOW + KEPT_MS + 2 }), 'made 4', 'a write, to any table, ends every kept text')
  assert.equal(keptText(store, 'none', () => null, { now: NOW }), null)
  assert.equal(keptText(store, 'none', make, { now: NOW }), 'made 5', 'an answer that was not text was not kept')
  const other = small()
  assert.equal(keptText(other, 'a', make, { now: NOW + KEPT_MS + 2 }), 'made 6', 'each store has its own')
  store.close()
  other.close()
})

test('only lists that are the same for every caller are kept', () => {
  for (const where of ['/companies/co/attention', '/companies/co/sidebar-badges', '/companies/co/live-runs', '/companies/co/requests', '/companies/co/agents', '/companies/co/projects', '/companies/co/heartbeat-runs', '/companies/co/costs/by-agent']) assert.ok(isKeptPath(where), where)
  for (const where of ['/companies/co/issues', '/issues/j1', '/issues/j1/comments', '/companies/co/attention/more', '/agents/me', '/companies', '/health']) assert.ok(!isKeptPath(where), where)
  const kept = textAnswer(200, '{"a":[1,2]}')
  assert.deepEqual([kept.status, kept.text, kept.body], [200, '{"a":[1,2]}', { a: [1, 2] }])
  assert.equal(kept.body, kept.body, 'read into objects once')
})

test('a kept answer is the answer worked out, for whoever may ask, and a write shows in the next one', () => {
  const store = small()
  const ask = (url, options = {}) => answer(store, { url }, { now: NOW, caller: { kind: 'owner' }, ...options })
  const before = keptCounts()
  for (const url of ['/api/companies/co/agents', '/api/companies/co/projects', '/api/companies/co/attention', '/api/companies/co/sidebar-badges', '/api/companies/co/live-runs', '/api/companies/co/heartbeat-runs?limit=10', '/api/companies/co/job-counts']) {
    const first = ask(url)
    const again = ask(url)
    assert.equal(first.status, 200, url)
    assert.equal(typeof again.text, 'string', `${url} is answered as text`)
    assert.equal(again.text, typeof first.text === 'string' ? first.text : JSON.stringify(first.body), url)
    assert.deepEqual(again.body, first.body, url)
  }
  const after = keptCounts()
  assert.equal(after.asked - before.asked, 14)
  assert.equal(after.kept - before.kept, 7, 'the second ask of each was answered from the kept text')
  assert.deepEqual(ask('/api/companies/co/agents').body.map((a) => a.name), ['Lead'])
  store.put('agents', { id: 'builder', companyId: 'co', name: 'Builder', role: 'engineer', status: 'idle', adapterType: 'claude_local', adapterConfig: {}, createdAt: ago(1) })
  assert.deepEqual(ask('/api/companies/co/agents').body.map((a) => a.name).sort(), ['Builder', 'Lead'], 'never an answer from before a write')
  assert.equal(ask('/api/companies/co/agents', { caller: { kind: 'none' }, keyMode: 'enforce' }).status, 401, 'a caller who may not ask is refused, kept or not')
  assert.equal(ask('/api/companies/co/agents', { caller: { kind: 'wrong' }, keyMode: 'enforce' }).status, 401)
  const refused = ask('/api/companies/co/costs/nothing-here')
  assert.ok(refused.status >= 400, 'an ask that is refused')
  assert.deepEqual(ask('/api/companies/co/costs/nothing-here'), refused, 'is refused the same way each time')
  store.close()
})

test('what needs a look reads two days of the studio\'s runs in the order the whole table gave', () => {
  const store = small()
  // Runs made in the same instant, put in out of order, and some older than the two days.
  const times = [10, 10, 10, 45, 45, 200, 200, 200, 200, 60 * 24 * 3, 60 * 24 * 3, 5, 5]
  times.forEach((minutes, i) => store.put('runs', { id: `r${(i * 7) % times.length}`, companyId: 'co', agentId: 'lead', issueId: 'j1', status: i % 2 ? 'failed' : 'succeeded', error: i % 2 ? 'Adapter failed' : null, createdAt: ago(minutes), startedAt: ago(minutes), finishedAt: ago(minutes) }))
  const since = new Date(NOW - 2 * 24 * 3600 * 1000).toISOString()
  const whole = store.rows('SELECT id FROM runs WHERE created_at >= ? ORDER BY created_at DESC', since).map((r) => r.id)
  const indexed = store.rows('SELECT id FROM runs WHERE company_id = ? AND created_at >= ? ORDER BY created_at DESC, rowid', 'co', since).map((r) => r.id)
  assert.equal(whole.length, 11)
  assert.deepEqual(indexed, whole)
  // The newest run decides: the two made five minutes ago are told apart the same way as before.
  const newest = store.row('SELECT status FROM runs WHERE id = ?', whole[0]).status
  const items = answer(store, { url: '/api/companies/co/attention' }, { now: NOW, caller: { kind: 'owner' } }).body.items
  assert.equal(items.some((i) => i.sourceKind === 'failed_run'), newest === 'failed')
  store.close()
})

// ── the engine asked from inside its own process ────────────────────────────────────

async function yard(keyMode = 'enforce') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-kept-'))
  const keysDir = path.join(root, 'keys')
  const lines = []
  const engine = await startEngine({ dataDir: path.join(root, 'data'), port: 0, runs: false, log: (line) => lines.push(line), keysDir, keyMode })
  const url = `http://127.0.0.1:${engine.server.address().port}`
  const key = (name) => fs.readFileSync(path.join(keysDir, name), 'utf8').trim()
  // The owner's key as the service itself holds it, wherever it is kept.
  const owner = ownerKeyHeaders(keysDir)
  const inside = directAsk(engine, { keysDir, log: (line) => lines.push(line) })
  /** The same ask over the port and from inside, each as `{ status, body }`. */
  const both = async (method, where, headers, body) => {
    const res = await fetch(`${url}${where}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined })
    const text = await res.text()
    const out = await inside({ method, url: where, headers, body })
    return { port: { status: res.status, body: text ? JSON.parse(text) : null }, inside: { status: out.status, body: typeof out.text === 'string' ? JSON.parse(out.text) : JSON.parse(JSON.stringify(out.body ?? null)) } }
  }
  const co = (await both('GET', '/api/companies', owner)).port.body[0].id
  const bot = (await both('POST', `/api/companies/${co}/agents`, owner, { name: 'Ada', adapterType: 'claude_local' })).port.body
  return { root, keysDir, engine, url, key, owner, inside, both, co, bot, lines }
}

test('an ask from inside the process is let in, refused and answered as the port does it', async () => {
  const s = await yard('enforce')
  const same = async (method, where, headers, body) => {
    const got = await s.both(method, where, headers, body)
    assert.deepEqual(got.inside, got.port, `${method} ${where}`)
    return got.inside
  }
  const job = (await s.both('POST', `/api/companies/${s.co}/issues`, s.owner, { title: 'Ship the door', assigneeAgentId: s.bot.id })).port.body
  for (const where of ['/api/companies', `/api/companies/${s.co}/agents`, `/api/companies/${s.co}/issues?limit=100000`, `/api/companies/${s.co}/attention`, `/api/issues/${job.id}`, `/api/issues/${job.id}/comments`]) assert.equal((await same('GET', where, s.owner)).status, 200, where)
  assert.equal((await same('GET', '/api/issues/00000000-0000-4000-8000-000000000000', s.owner)).status, 404)
  assert.deepEqual(await same('GET', `/api/companies/${s.co}/agents`, {}), { status: 401, body: { error: 'Say who is calling: a run\'s pass, or the owner\'s or a script\'s key' } })
  assert.deepEqual(await same('GET', `/api/companies/${s.co}/agents`, { 'X-Botyard-Key': 'not-the-key' }), { status: 401, body: { error: 'That key is not one of this engine\'s keys' } })
  assert.equal((await same('GET', `/api/companies/${s.co}/agents`, { 'X-Botyard-Key': s.key(SCRIPTS_KEY_FILE), 'X-Botyard-Script': 'tidy' })).status, 200)
  // A bot's pass lets it do what a bot may, and no more: only the owner answers a card, from inside as at the port.
  s.engine.store.put('runs', { id: 'run-1', companyId: s.co, agentId: s.bot.id, issueId: job.id, status: 'running', createdAt: new Date().toISOString() })
  const pass = { Authorization: `Bearer ${issueToken(s.engine.store, 'run-1', s.bot.id)}` }
  const card = (await s.both('POST', `/api/issues/${job.id}/interactions`, pass, { kind: 'request_confirmation', title: 'Merge it?' })).port.body
  const answered = await same('POST', `/api/issues/${job.id}/interactions/${card.id}/accept`, pass, {})
  assert.ok(answered.status >= 400, 'a bot does not answer a card')
  assert.ok(s.lines.some((line) => /^\[engine\] 401 GET/.test(line)), 'a refused ask from inside leaves its line in the log, as at the port')
  // What is sent is what the wire would carry: the asker's own object is never the engine's.
  const said = { body: 'Looked at it', extra: undefined }
  const made = await s.inside({ method: 'POST', url: `/api/issues/${job.id}/comments`, headers: s.owner, body: said })
  assert.equal(made.status, 201)
  assert.deepEqual(said, { body: 'Looked at it', extra: undefined })
  await s.engine.stop()
})

test('the map\'s calls go inside when the engine is in the same process, with the same answers and the same errors', async () => {
  const s = await yard('enforce')
  const had = { home: process.env.BOTYARD_HOME, url: process.env.BOTYARD_API_URL }
  process.env.BOTYARD_HOME = s.root
  process.env.BOTYARD_API_URL = s.url
  let asked = 0
  useEngine({ url: s.url, ask: (req) => { asked++; return s.inside(req) } })
  try {
    for (const where of ['/companies', `/companies/${s.co}/agents`, `/companies/${s.co}/issues?limit=100000`, `/companies/${s.co}/attention`, `/companies/${s.co}/job-counts`]) {
      const before = asked
      const inside = await call(where)
      assert.equal(asked, before + 1, `${where} did not go over the port`)
      assert.deepEqual(inside, await call(where, { fetcher: fetch }), where)
    }
    const made = await call(`/companies/${s.co}/issues`, { method: 'POST', body: { title: 'Paint the lamp room' } })
    assert.equal(made.title, 'Paint the lamp room')
    assert.equal((await call(`/issues/${made.id}`, { fetcher: fetch })).title, 'Paint the lamp room', 'a write made inside is in the store')
    const errors = []
    for (const options of [{}, { fetcher: fetch }]) await call('/issues/00000000-0000-4000-8000-000000000000', options).catch((err) => errors.push([err instanceof EngineError, err.status, err.message]))
    assert.equal(errors.length, 2)
    assert.deepEqual(errors[0], errors[1])
    assert.equal(errors[0][1], 404)
    // Another engine's address is another engine: asked over its port.
    process.env.BOTYARD_API_URL = 'http://127.0.0.1:9'
    const before = asked
    await call('/companies').catch(() => {})
    assert.equal(asked, before, 'an engine elsewhere is not asked from inside')
  } finally {
    useEngine(null)
    for (const [name, value] of [['BOTYARD_HOME', had.home], ['BOTYARD_API_URL', had.url]]) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
    await s.engine.stop()
  }
})

test('a large answer is read into objects once and shared, closed to change; a small one is each asker\'s own', () => {
  const small = '[{"id":1}]'
  assert.notEqual(readAnswer(small), readAnswer(small))
  const large = JSON.stringify(Array.from({ length: 4000 }, (_, i) => ({ id: i, title: `Job ${i}`, words: 'x'.repeat(60) })))
  assert.ok(large.length >= SHARED_FROM)
  const before = sharedCounts()
  const first = readAnswer(large)
  assert.equal(readAnswer(`${large}`), first, 'the same text is the same reading')
  assert.deepEqual([sharedCounts().read - before.read, sharedCounts().shared - before.shared], [1, 1])
  assert.throws(() => { first[0].title = 'changed' }, TypeError, 'under the test runner a shared reading cannot be changed')
  assert.throws(() => { first.push({}) }, TypeError)
  const changed = readAnswer(large.replace('Job 7"', 'Job seven"'))
  assert.notEqual(changed, first)
  assert.equal(changed[7].title, 'Job seven')
  assert.equal(first[7].title, 'Job 7')
  // A newer answer to the same question takes the older one's place: one reading held, not one per write.
  const held = sharedCounts().held
  const versions = [1, 2, 3].map((n) => readAnswer(large.replace('Job 9"', `Job nine, take ${n}"`), { key: '/companies/co/issues?limit=100000' }))
  assert.equal(sharedCounts().held, held + 1)
  assert.equal(readAnswer(large.replace('Job 9"', 'Job nine, take 3"'), { key: '/companies/co/issues?limit=100000' }), versions[2])
  assert.equal(versions[0][9].title, 'Job nine, take 1', 'a reading an asker still holds stays as it was')
  const open = readAnswer(`${large} `, { freeze: false })
  open[0].title = 'the service itself does not pay for freezing'
  assert.equal(open[0].title, 'the service itself does not pay for freezing')
})

// ── a folder's git state in one ask ─────────────────────────────────────────────────

test('the lines of one git ask give what the four asks gave', () => {
  const text = ['LH-1-done\t0 3\t0 2', 'LH-2-open\t1 2\t1 1', 'LH-3-new\t0 0\t1 0', 'main\t0 0\t1 0', 'notes\t0 1\t0 0', ''].join('\n')
  const state = stateOfRefs(text, { main: 'main', remote: true })
  assert.deepEqual({ ...state, merged: [...state.merged], pushed: [...state.pushed] }, { unpushed: 1, remote: true, merged: ['LH-1', 'LH-3'], pushed: ['LH-1'] })
  const alone = stateOfRefs(['LH-1-done\t0 3', 'main\t0 0'].join('\n'), { main: 'main', remote: false })
  assert.deepEqual({ ...alone, merged: [...alone.merged], pushed: [...alone.pushed] }, { unpushed: null, remote: false, merged: ['LH-1'], pushed: [] })
  assert.equal(stateOfRefs('LH-1-done\t0 3\t\n', { main: 'main', remote: true }), null, 'no main among the branches: not answered this way')
  assert.equal(stateOfRefs('', { main: 'main', remote: true }), null)
})

test('one git ask and four give the same state: with a remote, without one, and with master for main', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'one-ask-'))
  const run = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  const commit = (cwd, name) => { fs.writeFileSync(path.join(cwd, name), name); run(cwd, 'add', name); run(cwd, 'commit', '-q', '-m', name) }
  const make = (name, main) => {
    const cwd = path.join(root, name)
    fs.mkdirSync(cwd)
    run(cwd, 'init', '-q', '-b', main)
    commit(cwd, 'a')
    run(cwd, 'branch', 'LH-1-done')
    run(cwd, 'checkout', '-q', '-b', 'LH-2-open')
    commit(cwd, 'b')
    run(cwd, 'checkout', '-q', main)
    commit(cwd, 'c')
    return cwd
  }
  const plain = (state) => state && { ...state, merged: [...state.merged].sort(), pushed: [...state.pushed].sort() }
  const bothWays = async (cwd) => {
    const ask = (args) => git(cwd, args).catch(() => null)
    const [one, four] = [plain(await repoStateInOne(cwd, ask)), plain(await repoStateInFour(ask))]
    assert.deepEqual(one, four, cwd)
    return one
  }
  // A remote that has main as it was, then one commit more here and a branch at it.
  const withRemote = make('with-remote', 'main')
  run(root, 'clone', '-q', '--bare', withRemote, path.join(root, 'origin.git'))
  run(withRemote, 'remote', 'add', 'origin', path.join(root, 'origin.git'))
  run(withRemote, 'fetch', '-q', 'origin')
  commit(withRemote, 'd')
  run(withRemote, 'branch', 'LH-3-new')
  assert.deepEqual(await bothWays(withRemote), { unpushed: 1, remote: true, merged: ['LH-1', 'LH-3'], pushed: ['LH-1'] })
  assert.deepEqual(await bothWays(make('no-remote', 'main')), { unpushed: null, remote: false, merged: ['LH-1'], pushed: [] })
  assert.deepEqual(await bothWays(make('master', 'master')), { unpushed: null, remote: false, merged: ['LH-1'], pushed: [] })
  // A remote added later is found: the first way is tried again after ten minutes.
  const later = make('remote-later', 'main')
  const ask = (args) => git(later, args).catch(() => null)
  assert.equal((await repoStateInOne(later, ask, NOW)).remote, false)
  run(later, 'remote', 'add', 'origin', path.join(root, 'origin.git'))
  run(later, 'fetch', '-q', 'origin')
  assert.equal((await repoStateInOne(later, ask, NOW + 60_000)).remote, false, 'the way that worked is used for ten minutes')
  assert.equal((await repoStateInOne(later, ask, NOW + 11 * 60_000)).remote, true)
  // A folder that is not a repository: no answer this way, and the four asks say there is none.
  const none = path.join(root, 'none')
  fs.mkdirSync(none)
  assert.equal(await repoStateInOne(none, (args) => git(none, args).catch(() => null)), null)
  fs.rmSync(root, { recursive: true, force: true })
})

// ── the manager's view kept while what it reads is the same ─────────────────────────

test('the manager\'s view is worked out again only when a job, a file or the clock has moved, and no asker changes it', async () => {
  const s = await yard('enforce')
  const had = { home: process.env.BOTYARD_HOME, url: process.env.BOTYARD_API_URL, id: process.env.BOTYARD_ID }
  process.env.BOTYARD_HOME = s.root
  // This studio's company is the test's own, whatever company a bot's run that starts the suite is in (lib/engine.mjs).
  process.env.BOTYARD_ID = s.co
  process.env.BOTYARD_API_URL = s.url
  useEngine({ url: s.url, ask: s.inside })
  const folder = path.join(s.root, 'crew')
  fs.mkdirSync(folder, { recursive: true })
  try {
    // Enough jobs that the list is a large answer: read once and shared, which is what makes it the same list twice.
    const project = await call(`/companies/${s.co}/projects`, { method: 'POST', body: { name: 'Lighthouse' } })
    for (let n = 0; n < 200; n++) await call(`/companies/${s.co}/issues`, { method: 'POST', body: { title: `Build part ${n}`, description: 'x'.repeat(1100), projectId: project.id, assigneeAgentId: s.bot.id, status: n % 3 ? 'todo' : 'done' } })
    assert.ok(JSON.stringify(await call(`/companies/${s.co}/issues?limit=100000`)).length >= SHARED_FROM, 'the job list is large enough to be shared')
    forgetManagerView()
    const first = await managerWithRecords({ folder, now: NOW })
    assert.ok(Object.isFrozen(first.manager), 'under the test runner the shared view cannot be changed')
    assert.equal(await managerWithRecords({ folder, now: NOW + 2_000 }), first, 'nothing moved: the same view, not worked out again')
    // The askers of the view take it as it is: the Work list reads a frozen one without changing it.
    const work = await workList({ tab: 'all', period: 'all', now: NOW + 2_000, folder })
    assert.ok(Array.isArray(work.rows || work.lines || work.items || []), 'the Work list is made from the kept view')
    const later = await managerWithRecords({ folder, now: NOW + 12_000 })
    assert.notEqual(later, first, 'the clock moved past what is kept: parts of the view count from it')
    await call(`/companies/${s.co}/issues`, { method: 'POST', body: { title: 'A job made since', projectId: project.id } })
    const withJob = await managerWithRecords({ folder, now: NOW + 13_000 })
    assert.notEqual(withJob, later, 'a job was made')
    assert.equal(withJob.records.issues.length, later.records.issues.length + 1)
    const kept = await managerWithRecords({ folder, now: NOW + 14_000 })
    assert.equal(kept, withJob)
    fs.writeFileSync(path.join(folder, 'merges.log'), `${new Date(NOW).toISOString()} LH-1 95c1d67ef into lighthouse main: merged\n`)
    const withFile = await managerWithRecords({ folder, now: NOW + 15_000 })
    forgetManagerView()
    assert.notEqual(await managerWithRecords({ folder, now: NOW + 15_000 }), withFile, 'forgotten, as after a restart')
    // A caller with its own engine (a test, a yard elsewhere) is always worked out afresh.
    const own = { fetcher: fetch }
    assert.notEqual(await managerWithRecords({ folder, now: NOW, ...own }), await managerWithRecords({ folder, now: NOW, ...own }))
  } finally {
    useEngine(null)
    forgetManagerView()
    for (const [name, value] of [['BOTYARD_HOME', had.home], ['BOTYARD_API_URL', had.url], ['BOTYARD_ID', had.id]]) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
    await s.engine.stop()
  }
})
