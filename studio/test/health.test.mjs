/**
 * Health from real probes: each row is found by asking the thing itself, nothing is green that was
 * not asked, a probe that hangs or throws costs only its own row, and the answers are kept a while.
 * Every probe here is handed fakes or a temp folder: nothing of this computer's own yard is asked.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  CORE, aiProbe, awayProbe, createHealth, defaultProbes, diskProbe, githubIssuesProbe, doorProbe, edgeProbe, engineProbe, freeProbe, instructionsProbe, memoryProbe, readMeminfo, storeProbe, swapByUnit, timetableProbe,
} from '../server/lib/health.mjs'
import { setupScreen } from '../src/ui/studio-shape.js'
import { issuesHealth, setYard } from '../server/lib/github-issues.mjs'

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'studio-health-'))
const json = (body, status = 200) => new Response(JSON.stringify(body), { status })
const probe = (id, out, extra = {}) => ({ id, title: id, run: async () => out, ...extra })
const ready = (id) => probe(id, { id, title: id, state: 'ready', detail: 'fine', fix: 'never shown' }, { core: CORE.includes(id) })
/** A small server that answers every request with one status, the way the door does without a key. */
async function answering(status) {
  const seen = []
  const server = http.createServer((req, res) => { seen.push({ url: req.url, headers: req.headers }); res.writeHead(status); res.end('{}') })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: server.address().port, seen, close: () => new Promise((resolve) => server.close(resolve)) }
}

test('a row is ready only when asked and answered; a probe that throws or hangs says so in its own row', async () => {
  const h = createHealth({ probes: [
    ready('engine'),
    probe('later', { id: 'later', title: 'Later', state: 'not_checked', detail: 'Set up, not asked yet.', fix: 'Ask it.' }),
    { id: 'boom', title: 'Boom', run: async () => { throw new Error('the disk said no') } },
    { id: 'slow', title: 'Slow', ms: 50, run: () => new Promise(() => {}) },
    probe('absent', null),
    probe('many', [{ id: 'a', title: 'A', state: 'ready', detail: '' }, { id: 'b', title: 'B', state: 'needs_setup', detail: 'Missing.', fix: 'Install B.' }]),
  ] })
  const { rows, checkedAt, ready: whole } = await h.rows()
  assert.ok(checkedAt > 0)
  assert.equal(whole, false, 'the store and the timetable were never asked')
  assert.deepEqual(rows.map((r) => [r.id, r.state]), [['engine', 'ready'], ['later', 'not_checked'], ['boom', 'needs_setup'], ['slow', 'needs_setup'], ['a', 'ready'], ['b', 'needs_setup']])
  assert.equal(rows[0].fix, '', 'nothing to do for a row that works')
  assert.equal(rows[0].checkedAt, checkedAt)
  assert.equal(rows[1].checkedAt, null, 'a row not asked has no time it was asked')
  assert.match(rows[2].detail, /The check failed: the disk said no/)
  assert.ok(rows[2].fix)
  assert.match(rows[3].detail, /No answer within 0 seconds/)
  assert.deepEqual(Object.keys(rows[5]), ['id', 'title', 'state', 'detail', 'fix', 'checkedAt'])
})

test('the rows are kept a minute, "Check again" asks every probe again, and ready needs all three core parts', async () => {
  let clock = 1_000_000
  let asked = 0
  const counted = { id: 'engine', title: 'Engine', core: true, run: async () => { asked++; return { id: 'engine', title: 'Engine', state: 'ready', detail: '' } } }
  const h = createHealth({ probes: [counted, ready('store'), ready('timetable')], now: () => clock })
  await h.rows()
  await h.rows()
  assert.equal(asked, 1)
  clock += 61_000
  await h.rows()
  assert.equal(asked, 2)
  assert.equal((await h.check()).ready, true)
  assert.equal(asked, 3)
  assert.equal(await h.ready(), true)
  const broken = createHealth({ probes: [ready('engine'), probe('store', { id: 'store', title: 'Store', state: 'needs_setup', detail: 'No store.' }, { core: true }), ready('timetable')] })
  assert.equal(await broken.ready(), false)
  // `ready` never makes a poller wait on a slow part: it answers false and keeps asking behind.
  const hung = createHealth({ probes: [{ id: 'engine', core: true, run: () => new Promise(() => {}) }, ready('store'), ready('timetable')] })
  const started = Date.now()
  assert.equal(await hung.ready({ waitMs: 50 }), false)
  assert.ok(Date.now() - started < 1000)
})

test('the engine is asked its own health question', async () => {
  const at = (answer) => engineProbe({ base: () => 'http://engine.test', fetcher: async (url) => { assert.equal(url, 'http://engine.test/api/health'); return answer() } }).run()
  assert.equal((await at(() => json({ status: 'ok', setUp: true }))).state, 'ready')
  const sick = await at(() => json({ error: 'x' }, 500))
  assert.equal(sick.state, 'needs_setup')
  assert.match(sick.detail, /answered 500/)
  const gone = await at(() => { throw new Error('refused') })
  assert.match(gone.detail, /Nothing answers at http:\/\/engine\.test/)
  assert.match(gone.fix, /Start Botyard again/)
})

test('the store is opened read only and asked a trivial question', async () => {
  const dir = temp()
  const file = path.join(dir, 'studio.db')
  assert.equal((await storeProbe({ file: () => file }).run()).state, 'needs_setup', 'no store yet')
  const db = new DatabaseSync(file)
  db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT); INSERT INTO meta VALUES ('schema_version', '7')")
  db.close()
  const good = await storeProbe({ file: () => file }).run()
  assert.equal(good.state, 'ready')
  assert.match(good.detail, /schema 7/)
  fs.writeFileSync(path.join(dir, 'broken.db'), 'this is not a database, it only has the name of one')
  const bad = await storeProbe({ file: () => path.join(dir, 'broken.db') }).run()
  assert.equal(bad.state, 'needs_setup')
  assert.match(bad.detail, /It does not answer/)
})

test('the timetable is ticking when its last tick is recent and it is on', async () => {
  const now = 10_000_000
  const at = (state) => timetableProbe({ state: async () => state, now: () => now }).run()
  assert.equal((await at({ state: 'on', tickedAt: now - 4000, tickMs: 5000, jobs: [] })).state, 'ready')
  const stalled = await at({ state: 'on', tickedAt: now - 10 * 60_000, tickMs: 5000, jobs: [] })
  assert.equal(stalled.state, 'needs_setup')
  assert.match(stalled.detail, /last tick was 10 minutes ago/)
  assert.equal((await at({ state: 'off', why: 'Turned off here.', tickedAt: now - 1000, jobs: [] })).state, 'needs_setup')
  assert.equal((await at({ state: 'off', why: 'Helpers are off in this copy.', jobs: [] })).state, 'needs_setup')
  assert.equal((await at({ state: 'off', locked: true, why: 'The sample yard.', tickedAt: now, jobs: [] })).state, 'not_checked')
  const mistake = await at({ state: 'on', ownProblem: '1 helper of your own timetable is left out.', tickedAt: now, jobs: [] })
  assert.equal(mistake.state, 'needs_setup')
  assert.match(mistake.detail, /not every helper of your own runs\. 1 helper/)
  assert.match((await at({ state: 'on', tickedAt: now, jobs: [{ name: 'backup', offBy: 'failures' }] })).detail, /Switched off after failures: backup/)
})

test('the phone\'s door is asked on this computer, and its refusal without a key is an answer', async () => {
  assert.equal((await doorProbe({ settings: () => ({}) }).run()).state, 'needs_setup', 'no phone paired')
  const door = await answering(401)
  try {
    const open = await doorProbe({ settings: () => ({ BOTYARD_PHONE_TOKEN: 'x', BOTYARD_PHONE_PORT: String(door.port) }) }).run()
    assert.equal(open.state, 'ready')
    assert.equal(door.seen[0].url, '/v1/hello')
  } finally { await door.close() }
  const shut = await doorProbe({ settings: () => ({ BOTYARD_PHONE_TOKEN: 'x', BOTYARD_PHONE_PORT: String(door.port) }) }).run()
  assert.equal(shut.state, 'needs_setup')
  assert.match(shut.detail, /Nothing answers on port/)
})

test('the Cloudflare way is checked only where edge.json is, and must reach the door\'s gate', async () => {
  const dir = temp()
  const file = path.join(dir, 'edge.json')
  assert.equal(await edgeProbe({ file: () => file }).run(), null, 'not set up: no row')
  fs.writeFileSync(file, JSON.stringify({ studio: 'https://studio.example.org' }))
  assert.equal((await edgeProbe({ file: () => file }).run()).state, 'needs_setup')
  const gate = 'a'.repeat(64)
  fs.writeFileSync(file, JSON.stringify({ studio: 'studio.example.org', play: 'play.example.org', gate }))
  const asked = []
  const at = (status) => edgeProbe({ file: () => file, fetcher: async (url, init) => { asked.push({ url, gate: init.headers['x-botyard-gate'] }); return new Response('', { status }) } }).run()
  assert.equal((await at(401)).state, 'ready')
  assert.deepEqual(asked[0], { url: 'https://studio.example.org/v1/hello', gate })
  assert.match((await at(404)).fix, /wrangler secret put GATE/)
  assert.match((await at(530)).detail, /could not reach this computer/)
})

test('the WireGuard way is checked only where it is set up: the tunnel up and the door answering on it', async () => {
  assert.equal(await awayProbe({ read: () => null }).run(), null)
  const tunnel = { address: '127.0.0.1', port: 51820, endpoint: '203.0.113.3', changed: false, up: true }
  assert.equal((await awayProbe({ read: () => ({ ...tunnel, up: false }), platform: 'linux' }).run()).state, 'needs_setup')
  assert.match((await awayProbe({ read: () => ({ ...tunnel, changed: true }), platform: 'linux' }).run()).fix, /Endpoint to 203\.0\.113\.3:51820/)
  const door = await answering(401)
  try {
    assert.equal((await awayProbe({ read: () => tunnel, port: () => door.port, platform: 'linux' }).run()).state, 'ready')
  } finally { await door.close() }
  assert.equal((await awayProbe({ read: () => tunnel, port: () => door.port, platform: 'linux' }).run()).state, 'needs_setup')
})

test('each AI tool comes from the Setup page\'s own probes; one that cannot say whether it is signed in is not checked', async () => {
  const items = [
    { id: 'opencode', name: 'OpenCode', group: 'ai', state: 'ok', detail: 'Found.' },
    { id: 'claude', name: 'Claude', group: 'ai', state: 'signed-out', detail: 'Not signed in.' },
    { id: 'codex', name: 'Codex', group: 'ai', state: 'missing', detail: 'Not installed.' },
    { id: 'antigravity', name: 'Antigravity', group: 'ai', state: 'unknown', detail: 'Cannot tell.' },
    { id: 'git', name: 'Git', group: 'needed', state: 'ok', detail: '' },
  ]
  const rows = await aiProbe({ state: async () => ({ items }) }).run()
  assert.deepEqual(rows.map((r) => [r.id, r.state]), [['ai-opencode', 'ready'], ['ai-claude', 'needs_setup'], ['ai-codex', 'needs_setup'], ['ai-antigravity', 'not_checked']])
  assert.match(rows[1].fix, /Sign in/)
})

test('free models are ready only when one answered in the last day', async () => {
  const now = 2_000_000_000
  const at = (free, extra = {}) => freeProbe({ read: async () => ({ free, ...extra }), now: () => now }).run()
  assert.equal((await at([{ state: 'answering', checkedAt: now - 600 }, { state: 'aside' }])).state, 'ready')
  assert.equal((await at([{ state: 'answering', checkedAt: now - 3 * 86_400 }])).state, 'not_checked')
  assert.equal((await at([{ state: 'unchecked' }])).state, 'not_checked')
  assert.equal((await at([{ state: 'aside' }, { state: 'aside' }])).state, 'needs_setup')
  assert.match((await at([], { freeListError: 'The free model list is not on this machine' })).detail, /not on this machine/)
})

test('disk space, memory and swap are read from the computer, and only on Linux for memory', async () => {
  const dir = temp()
  const statfs = (bavail) => () => ({ bavail, bsize: 4096, blocks: 1e8 })
  assert.equal((await diskProbe({ folder: () => dir, statfs: statfs(1e8 / 2) }).run()).state, 'ready')
  const full = await diskProbe({ folder: () => path.join(dir, 'not', 'made', 'yet'), statfs: statfs(100_000) }).run()
  assert.equal(full.state, 'needs_setup')
  assert.match(full.detail, /MB left of/)
  const info = (available, swapFree) => `MemTotal:       16000000 kB\nMemFree:  100000 kB\nMemAvailable:   ${available} kB\nSwapTotal:       8000000 kB\nSwapFree:       ${swapFree} kB\n`
  assert.equal(readMeminfo(info(1, 2)).SwapTotal, 8000000 * 1024)
  const quiet = { holders: () => [], held: () => ({}) }
  const easy = await memoryProbe({ platform: 'linux', read: () => info(8000000, 7900000), ...quiet }).run()
  assert.deepEqual(easy.map((r) => [r.id, r.state]), [['memory', 'ready'], ['swap', 'ready']])
  // Swap half used with memory to spare is pages nobody asked back (for example 11.6 of 20 GB used, 11 GB free): not a fault.
  const parked = await memoryProbe({ platform: 'linux', read: () => info(8000000, 3400000), ...quiet }).run()
  assert.deepEqual(parked.map((r) => [r.id, r.state]), [['memory', 'ready'], ['swap', 'ready']])
  const tight = await memoryProbe({ platform: 'linux', read: () => info(300000, 1000000), ...quiet }).run()
  assert.deepEqual(tight.map((r) => [r.id, r.state]), [['memory', 'needs_setup'], ['swap', 'needs_setup']])
  assert.match(tight[1].detail, /6\.7 GB of 7\.6 GB swap in use/)
  assert.deepEqual((await memoryProbe({ platform: 'darwin' }).run()).map((r) => r.state), ['not_checked', 'not_checked'])
})

test('a full swap says who holds it and what frees it; the memory row says when the engine holds new runs', async () => {
  // 14 Dec 2026: "20.0 GB of 20.0 GB swap in use. Close heavy programs". 11.1 GB of it was one desktop program's leak.
  const info = `MemTotal:       32768436 kB\nMemAvailable:    9900832 kB\nSwapTotal:      20970044 kB\nSwapFree:            508 kB\n`
  const MB = 1024 ** 2
  const processes = [
    { pid: 2066, name: 'desktop-session', swap: 11_113 * MB, rss: 2 * MB, unit: 'session-4.scope' },
    { pid: 10, name: 'browser', swap: 400 * MB, rss: 1, unit: 'app-browser-1.scope' }, { pid: 11, name: 'browser-tab', swap: 950 * MB, rss: 1, unit: 'app-browser-1.scope' },
    { pid: 20, name: 'search', swap: 988 * MB, rss: 1, unit: 'docker-ab.scope' },
    { pid: 30, name: 'node', swap: 150 * MB, rss: 1, unit: 'botyard-run-ab.scope' }, { pid: 31, name: 'node', swap: 190 * MB, rss: 1, unit: 'botyard.service' },
    { pid: 40, name: 'bus', swap: 300 * MB, rss: 1, unit: 'dbus-broker.service' },
  ]
  assert.deepEqual(swapByUnit(processes).slice(0, 2).map((g) => [g.name, g.more, g.unit, Math.round(g.swap / MB), g.yard]), [['desktop-session', 0, 'session-4.scope', 11113, false], ['browser-tab', 1, 'app-browser-1.scope', 1350, false]])
  const [memory, swap] = await memoryProbe({ platform: 'linux', read: () => info, holders: () => processes, held: () => ({}) }).run()
  assert.equal(memory.state, 'ready')
  assert.equal(swap.state, 'needs_setup')
  assert.equal(swap.detail, "20.0 GB of 20.0 GB swap in use. Most of it: desktop-session 10.9 GB, browser-tab and 1 more 1.3 GB, search 988 MB. The yard's own runs and service hold 340 MB.")
  assert.deepEqual(swap.lines, [
    'desktop-session 10.9 GB (session-4.scope): it is part of your desktop session: logging out and in again (or a restart) frees it',
    'browser-tab and 1 more 1.3 GB (app-browser-1.scope): closing that program frees it',
    'search 988 MB (docker-ab.scope): closing that program frees it',
  ])
  assert.match(swap.fix, /^desktop-session holds the most, and it is part of your desktop session: logging out and in again \(or a restart\) frees it\. The yard cannot free another program's swap/)
  // The yard's own runs on top: the old advice is the right one.
  const own = await memoryProbe({ platform: 'linux', read: () => info, holders: () => [{ pid: 1, name: 'node', swap: 9000 * MB, rss: 1, unit: 'botyard-run-x.scope' }], held: () => ({}) }).run()
  assert.match(own[1].fix, /^Close heavy programs, run fewer jobs at once/)
  // The holders cannot be read: the row still says how full it is.
  const blind = await memoryProbe({ platform: 'linux', read: () => info, holders: () => { throw new Error('no /proc') }, held: () => ({}) }).run()
  assert.equal(blind[1].detail, '20.0 GB of 20.0 GB swap in use.')
  // The engine holds new runs: the memory row says since when, why, and that they start again by themselves.
  const at = Date.parse('2026-12-14T07:20:00')
  const holding = await memoryProbe({ platform: 'linux', read: () => info, holders: () => [], held: () => ({ since: new Date(at).toISOString(), why: 'the swap is full and only 4.0 GB is available', waiting: 3 }), now: () => at + 60_000 }).run()
  assert.equal(holding[0].state, 'needs_setup')
  assert.match(holding[0].detail, /New runs are held since 07:20: the swap is full and only 4\.0 GB is available\. 3 wait and start by themselves when there is room; your chats still run\./)
  const after = await memoryProbe({ platform: 'linux', read: () => info, holders: () => [], held: () => ({ since: '', last: { from: new Date(at).toISOString(), until: new Date(at + 600_000).toISOString(), why: 'x', most: 3 } }), now: () => at + 3600_000 }).run()
  assert.equal(after[0].state, 'ready')
  assert.match(after[0].detail, /New runs were held from 07:20 to 07:30 while memory was short \(3 waited\); they started again by themselves\./)
  const longAgo = await memoryProbe({ platform: 'linux', read: () => info, holders: () => [], held: () => ({ since: '', last: { from: new Date(at).toISOString(), until: new Date(at + 600_000).toISOString(), why: 'x', most: 3 } }), now: () => at + 30 * 3600_000 }).run()
  assert.doesNotMatch(longAgo[0].detail, /were held/)
})

test('the Setup page leads with what needs a fix, then every part in one list, in three plain states', () => {
  const h = { ready: false, checkedAt: Date.now(), rows: [
    { id: 'engine', title: 'The engine', state: 'ready', detail: 'It answers.', fix: '', checkedAt: 1 },
    { id: 'door', title: 'The phone\'s door', state: 'needs_setup', detail: 'Nothing answers on port 5288.', fix: 'Restart Botyard.', checkedAt: 1 },
    { id: 'ai-x', title: 'X', state: 'not_checked', detail: 'Cannot tell.', fix: 'Run a bot on it once.', checkedAt: null },
  ] }
  const setup = { available: true, ready: true, summary: 'Ready.', rows: [{ id: 'x', name: 'X tool', kind: 'ai', needed: false, state: 'unknown', stateWords: 'Installed', what: 'Runs bots on X.', detail: 'Found.', action: null, forget: false }] }
  const page = setupScreen(setup, null, { health: h })
  // What needs a fix comes first, with what to do, and is not said again in the list under it.
  assert.match(page, /<div class="banner (bad|yours) fixes"/)
  assert.match(page, /1 thing needs a fix/)
  assert.ok(page.indexOf('class="banner') < page.indexOf('class="part-group"'), 'the fix is above the list')
  assert.equal((page.match(/Restart Botyard\./g) || []).length, 1)
  assert.match(page, /<span class="state go">Works<\/span>/)
  assert.match(page, /<span class="state warn">Needs a fix<\/span>/)
  assert.match(page, /<span class="state dim">Not checked<\/span>/)
  assert.match(page, /<small class="fix">Run a bot on it once\.<\/small>/)
  assert.match(page, /data-act="setup-check">Check again</)
  // A tool the probes and the setup rows both know is one part.
  assert.equal((page.match(/data-health="ai-x"/g) || []).length, 1)
  assert.match(page, /data-setup="x" data-health="ai-x"/)
  assert.match(page, /<h3>Your phone<\/h3>/)
  assert.doesNotMatch(setupScreen({ available: true, ready: true, summary: 'Ready.', rows: [] }, null, {}), /Works|data-health/)
  assert.match(setupScreen({ available: true, ready: true, summary: 'Ready.', rows: [] }, null, { health: { rows: [] } }), /class="banner good"/)
})

test('the instruction check is a row: its count and its three worst lines, and never green from an old result', async () => {
  const dir = temp()
  const file = path.join(dir, 'instruction-check.json')
  const now = Date.parse('2026-12-11T12:00:00Z')
  const at = (kept) => { fs.writeFileSync(file, JSON.stringify(kept)); return instructionsProbe({ file: () => file, now: () => now }).run() }
  // Never run: not checked, never green.
  assert.equal((await instructionsProbe({ file: () => path.join(dir, 'none.json'), now: () => now }).run()).state, 'not_checked')
  const clean = await at({ at: now / 1000 - 3600, count: 0, sizes: [{}, {}], worst: [], kinds: {} })
  assert.equal(clean.state, 'ready')
  assert.match(clean.detail, /nothing stale in the instructions and settings of 2 bots/)
  const lines = ['unfilled: ~/crew/a.md:3: Maker: {{x}} was never filled in', 'missing: ~/crew/a.md:9: Maker: names /nowhere', 'name: ~/crew/b.md:2: Boss: names Clerk, which is retired', 'twice: a fourth line']
  const found = await at({ at: now / 1000 - 3600, count: 7, sizes: [{}], worst: lines, kinds: { missing: 4, unfilled: 2, name: 1 } })
  assert.equal(found.state, 'needs_setup')
  assert.match(found.detail, /^7 stale lines .*\(4 missing, 2 unfilled, 1 name\)/)
  assert.deepEqual(found.lines, lines.slice(0, 3), 'the three worst, as the check ordered them')
  assert.match(found.fix, /one job, at most once a week/)
  assert.equal((await at({ at: now / 1000 - 4 * 86400, count: 0, sizes: [] })).state, 'not_checked', 'a result four days old says nothing about today')
  // The lines travel through the checklist and onto the page, escaped.
  const h = createHealth({ probes: [instructionsProbe({ file: () => file, now: () => now })] })
  fs.writeFileSync(file, JSON.stringify({ at: now / 1000, count: 2, sizes: [{}], worst: ['missing: a.md:1: <b>x</b>', 'name: b.md:2: y'], kinds: { missing: 1, name: 1 } }))
  const rows = await h.check()
  assert.deepEqual(rows.rows[0].lines, ['missing: a.md:1: <b>x</b>', 'name: b.md:2: y'])
  const page = setupScreen({ available: true, ready: true, summary: 'Ready.', rows: [] }, null, { health: rows })
  assert.match(page, /<ul class="found"><li>missing: a\.md:1: &lt;b&gt;x&lt;\/b&gt;<\/li><li>name: b\.md:2: y<\/li><\/ul>/)
  assert.equal((page.match(/class="found"/g) || []).length, 2, 'in the fix banner at the top and in its own row, where the count is')
})

test('the GitHub issues row is on the checklist, off says so plainly, and a pass that could not read a repo asks for a fix', async () => {
  assert.ok(defaultProbes().some((p) => p.id === 'github-issues'))
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'health-gh-')), 'github-issues.json')
  const probe = githubIssuesProbe({ read: () => issuesHealth({ file }) })
  const off = await probe.run()
  assert.deepEqual([off.id, off.title, off.state], ['github-issues', 'GitHub issues', 'not_checked'])
  assert.match(off.detail, /Off: no project's GitHub issues are read/)
  setYard({ every: true }, file)
  assert.equal((await probe.run()).state, 'needs_setup', 'switched on but never read')
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({ ...state, seen: { at: new Date().toISOString(), cap: 3, repos: [{ project: 'Lamp', repo: 'lh/lamp', open: 4, withJob: 3, waiting: 1, refused: 0, findings: [], stopped: [] }], off: [], noOrigin: ['Loose'], failed: [{ project: 'Kiln', repo: 'lh/kiln', why: 'gh auth login required' }] } }))
  const row = await probe.run()
  assert.equal(row.state, 'needs_setup')
  assert.match(row.detail, /^4 open issues on 1 repo, 3 with a job\. 1 wait for a free place/)
  assert.match(row.detail, /Not read: lh\/kiln \(gh auth login required\)\. No github\.com origin: Loose\./)
  assert.match(row.fix, /gh auth status/)
})
