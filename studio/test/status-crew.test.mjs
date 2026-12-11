/**
 * The Status page's crew sections (lib/status-crew.mjs): from a small made-up store, the numbers now, does everything
 * work, the bots, what nobody watched, the week and the timers, in page order with the projects marked; what own
 * pages add; the phone's version with the projects as bars; the PC draws it all with the projects in their place.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { crewStatus, healthBlocks, ownBlocks, ownStatusBlocks, plain, projectBlocks, startedBy, statusPhone, switchedOff, timerBlocks, unwatched, waited } from '../server/lib/status-crew.mjs'
import { statusScreen } from '../src/ui/studio-status.js'
import { drawBlock, drawBlocks, scaleTop } from '../src/ui/view-blocks.js'

const NOW = Date.parse('2026-12-01T17:00:00Z')
const iso = (minAgo) => new Date(NOW - minAgo * 60e3).toISOString()

function store() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'status-crew-'))
  const file = path.join(dir, 'studio.db')
  const db = new DatabaseSync(file)
  db.exec(`create table jobs (id, identifier, title, status, assignee_agent_id, project_id, hidden_at, completed_at);
    create table cards (id, job_id, status); create table agents (id, name, status);
    create table runs (id, agent_id, job_id, status, error_code, created_at, started_at, finished_at);
    create table activity (action, actor_type, actor_id, created_at, entity_id, entity_type);
    create table card_rules (raw, removed_at, created_at);`)
  db.prepare('insert into agents values (?,?,?)').run('b', 'Builder Bot', 'idle')
  db.prepare('insert into agents values (?,?,?)').run('c', 'Checker Bot', 'paused')
  const job = db.prepare('insert into jobs values (?,?,?,?,?,?,?,?)')
  job.run('j1', 'LH-1', 'Save files load', 'in_progress', 'b', 'p', null, null)
  job.run('j2', 'LH-2', 'Map crash', 'blocked', 'c', 'p', null, null)
  job.run('j3', 'LH-3', 'Store text', 'todo', 'b', 'p', null, null)
  job.run('j4', 'LH-4', 'Old', 'done', null, 'p', null, iso(90))
  const run = db.prepare('insert into runs values (?,?,?,?,?,?,?,?)')
  run.run('r1', 'b', 'j1', 'running', null, iso(13), iso(13), null)
  run.run('r2', 'b', 'j4', 'succeeded', null, iso(120), iso(120), iso(90))
  run.run('r3', 'c', 'j2', 'failed', null, iso(200), iso(200), iso(199))
  // Runs the bot did not fail (engine/names.mjs KEPT_CODES): held by the pace, off the network, no free model answered.
  for (const [n, code] of ['pace_hold', 'offline', 'no_free_model'].entries()) run.run(`k${n}`, 'b', 'j3', 'failed', code, iso(300 + n), iso(300 + n), iso(299 + n))
  db.prepare('insert into cards values (?,?,?)').run('k1', 'j2', 'pending')
  db.prepare('insert into cards values (?,?,?)').run('k2', 'j4', 'pending')
  const act = db.prepare('insert into activity values (?,?,?,?,?,?)')
  act.run('run.started', 'agent', 'b', iso(13), 'j1', 'issue')
  act.run('issue.created', 'system', 'engine', iso(30), 'j3', 'issue')
  act.run('issue.updated', 'user', 'local-board', iso(31), 'j3', 'issue')
  db.prepare('insert into card_rules values (?,?,?)').run(JSON.stringify({ kind: 'merge', answer: { type: 'option', label: 'Merge it' }, uses: 3 }), null, iso(500))
  db.close()
  return { dir, file }
}

const health = { rows: [{ id: 'engine', title: 'The engine', state: 'ready' }, { id: 'away', title: 'Away from home', state: 'not_checked', detail: 'Not checked yet', fix: 'Open Setup' }] }
const timers = { last: { notes: { lastOk: true }, sync: { lastOk: false, failing: 3, lastError: 'Exit code 1 in /home/user/x', lastStart: NOW - 600e3 } }, notices: [{ timer: 'sync', kind: 'switched-off', text: 'sync failed 10 times' }] }
const kinds = (blocks) => blocks.map((b) => (b.kind === 'heading' ? `# ${b.text}` : b.kind))

test('the crew sections come in page order, with the projects marked after the numbers and own pages\' sections after them', async () => {
  const { file } = store()
  const own = [{ kind: 'heading', text: 'Mine' }, { kind: 'text', text: 'from my page' }]
  const blocks = await crewStatus({ db: file, now: NOW, health: async () => health, timers: () => timers, own: async () => own })
  assert.deepEqual(kinds(blocks), ['hero', 'tiles', 'projects', '# Mine', 'text', '# Does everything work', 'tiles', 'rows', '# The crew', 'rows', 'table',
    '# While nobody was watching, 24 hours', 'tiles', 'rows', 'fold', '# The last seven days', 'tiles', 'chart', 'chart', '# Timers', 'alerts', 'fold'])
  assert.deepEqual(blocks[0], { kind: 'hero', label: 'Botyard now', value: 'Working: 1 run', tone: 'good', note: 'Builder' })
  const tiles = Object.fromEntries(blocks[1].items.map((t) => [t.label, t.value]))
  assert.deepEqual(tiles, { 'Running now': '1', 'Waiting to start': '1', Blocked: '1', 'Waiting for you': '1', 'Last finished run': '1 h ago' })
  const table = blocks.find((b) => b.kind === 'table')
  assert.deepEqual(table.rows.map((r) => [r.label, ...r.cells]), [['Builder Bot', 'working', '13 min ago', '1', '0', '1'], ['Checker Bot', 'paused', '3 h ago', '0', '1', '0']])
  const watched = blocks[blocks.findIndex((b) => b.text === 'While nobody was watching, 24 hours') + 1]
  assert.deepEqual(watched.items.map((t) => t.value), ['1', '0', '1', '1'])
  assert.doesNotMatch(JSON.stringify(blocks), /\/home\//)
})

test('a fresh yard with no store, no checks and no timers gets a calm page, not an error', async () => {
  const blocks = await crewStatus({ db: path.join(os.tmpdir(), 'no-such-dir', 'studio.db'), now: NOW, health: async () => null, timers: () => null, own: async () => [] })
  assert.equal(blocks[0].value, 'Standing still')
  assert.ok(blocks.some((b) => b.kind === 'projects'))
  assert.match(JSON.stringify(blocks), /The health checks did not answer/)
  assert.equal(blocks.some((b) => b.text === 'Timers'), false)
})

test('what needs a fix leads the page, and nothing nobody checked is called working', () => {
  const got = healthBlocks({ rows: [{ title: 'Disk', state: 'needs_setup', detail: 'full', fix: 'free some room' }, { title: 'Phone', state: 'not_checked' }, { title: 'Engine', state: 'ready' }] }, NOW)
  assert.deepEqual(got[0].items.map((t) => [t.label, t.value]), [['Works', '1'], ['Needs a fix', '1'], ['Not checked', '1']])
  assert.deepEqual(got[1].items.map((r) => [r.title, r.tone]), [['Disk', 'bad'], ['Phone', 'warn']])
})

test('what the owner started is left out of what nobody watched; the rest is counted by what started it', () => {
  assert.equal(startedBy({ actor_type: 'user', actor_id: 'local-board' }), 'owner')
  assert.equal(startedBy({ actor_type: 'agent', actor_id: 'b' }), 'bot')
  assert.equal(startedBy({ actor_id: 'helper:sync' }), 'helper')
  const got = unwatched([{ action: 'run.started', actor_type: 'agent', who: 'Builder', created_at: iso(5), ref: 'LH-1', title: 'Saves' }, { action: 'x', actor_type: 'user', actor_id: 'owner' }], NOW)
  assert.deepEqual(got.count, { bot: 1, script: 0, helper: 0, engine: 0 })
  assert.equal(got.lines[0].title, 'Builder: started a run')
})

test('a timer switched off is named while it still fails; no timers, no section', () => {
  assert.deepEqual(switchedOff(timers).map((n) => n.timer), ['sync'])
  assert.deepEqual(switchedOff({ ...timers, last: { sync: { failing: 0 } } }), [])
  assert.deepEqual(timerBlocks({}, NOW), [])
  assert.match(timerBlocks(timers, NOW)[2].title, /1 of 2 failed/)
})

test('words for the screen hide paths, addresses and long numbers; waits read short', () => {
  assert.equal(plain('see /home/user/x and a@b.com 1234567'), 'see a folder and an address …')
  assert.equal(waited(NOW - 35 * 60e3, NOW), '35 min')
  assert.equal(waited(NOW - 52 * 3600e3, NOW), '2 d 4 h')
})

test('an own page\'s sections are taken as blocks; one that fails says so and the page goes on', async () => {
  assert.deepEqual(ownBlocks({ blocks: [{ kind: 'text', text: 'a' }, null, { kind: 'projects' }, 'x'] }), [{ kind: 'text', text: 'a' }])
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'status-own-'))
  const page = (name, server) => {
    fs.mkdirSync(path.join(home, 'pages', name), { recursive: true })
    fs.writeFileSync(path.join(home, 'pages', name, 'page.json'), JSON.stringify({ title: name, server: 'server.mjs', status: true }))
    fs.writeFileSync(path.join(home, 'pages', name, 'server.mjs'), server)
  }
  page('alpha', "export default async ({ path }) => (path === '/status' ? { body: { blocks: [{ kind: 'heading', text: 'Alpha' }] } } : null)")
  page('beta', "export default async () => { throw new Error('it broke') }")
  const got = await ownStatusBlocks({ env: { BOTYARD_HOME: home } })
  assert.deepEqual(got[0], { kind: 'heading', text: 'Alpha' })
  assert.match(got[1].text, /The page "beta" added nothing: it broke/)
})

const view = {
  checkedAt: NOW - 3 * 60e3, readers: '/opt/readers', noReader: ['Shed'],
  rows: [
    { name: 'Lamp', percent: 88, percentHow: '133 of 152 rows', headline: '19 rows not met', done: ['loads'], left: [{ what: 'rows not met', number: 19 }], nextStep: 'Fix the rows', waits: 'crew', updated: '' },
    { name: 'Shed', percent: null, why: 'no reader', headline: '', done: [], left: [], nextStep: '', waits: '', updated: '' },
  ],
}

test('the phone gets the same page, the projects as bars with each one folded under them', () => {
  const got = statusPhone(view, [{ kind: 'hero', label: 'Botyard now', value: 'x' }, { kind: 'projects' }, { kind: 'heading', text: 'Does everything work' }], { now: NOW })
  assert.equal(got.title, 'Status')
  assert.equal(got.note, 'Projects read 3 min ago')
  assert.deepEqual(kinds(got.blocks), ['hero', '# Projects', 'bars', 'fold', 'fold', '# Does everything work'])
  assert.deepEqual(got.blocks[2].items.map((b) => [b.label, b.value, b.shown, b.note]), [['Lamp', 88, '88%', 'No ship date'], ['Shed', 0, 'not measured', 'No ship date']])
  assert.match(JSON.stringify(got.blocks[3]), /Next: Fix the rows, waits for the crew/)
  assert.match(JSON.stringify(got.blocks[4]), /Goal not measured: no reader/)
  assert.deepEqual(projectBlocks({ rows: [] }).map((b) => b.kind), ['heading', 'text'])
})

test('the phone\'s quick first answer says the projects are being read, and never that there are none', () => {
  const blocks = [{ kind: 'hero', label: 'Botyard now', value: 'x' }, { kind: 'projects' }]
  const cold = statusPhone({ rows: [], mix: null, noReader: [], checkedAt: 0, reading: true }, blocks, { now: NOW })
  assert.equal(cold.reading, true)
  assert.equal(cold.note, 'Reading every project…')
  assert.doesNotMatch(JSON.stringify(cold.blocks), /No project yet/)
  assert.match(JSON.stringify(cold.blocks), /Reading every project/)
  const kept = statusPhone({ ...view, reading: true }, blocks, { now: NOW })
  assert.equal(kept.note, 'Projects read 3 min ago, reading again')
  assert.deepEqual(kinds(kept.blocks).slice(0, 3), ['hero', '# Projects', 'bars'])
  assert.equal('reading' in statusPhone(view, blocks, { now: NOW }), false)
})

test('the PC draws the whole page once: projects where marked, each section once, and the old page\'s rows still there', () => {
  const blocks = [{ kind: 'hero', label: 'Botyard now', value: 'Working: 1 run', tone: 'good' }, { kind: 'projects' }, { kind: 'heading', text: 'Does everything work' }, { kind: 'rows', items: [{ title: 'Disk', detail: '<b>full</b>', tone: 'bad' }] }]
  const html = statusScreen({ ...view, blocks })
  // The crew's opening line is the page's first banner: what it says comes before the projects.
  assert.ok(html.indexOf('Working: 1 run') > 0 && html.indexOf('Working: 1 run') < html.indexOf('Projects') && html.indexOf('Projects') < html.indexOf('Does everything work'))
  assert.equal(html.match(/data-act="status-check"/g).length, 1)
  assert.equal(html.match(/>Projects</g).length, 1)
  assert.match(html, /rows not met <b>19<\/b>/)
  assert.match(html, /&lt;b&gt;full&lt;\/b&gt;/, 'what a page sent is never markup')
  // An older server with no blocks still shows its projects.
  assert.match(statusScreen(view), /Lamp/)
})

test('the PC draws every read-only block kind and nothing for the phone\'s buttons and forms', () => {
  for (const b of [{ kind: 'text', text: 't' }, { kind: 'tiles', items: [{ label: 'l', value: '1' }] }, { kind: 'chart', items: [{ label: 'Mon', value: 2, on: true }] },
    { kind: 'bars', items: [{ label: 'a', value: 5, shown: '5' }] }, { kind: 'table', columns: ['A'], rows: [{ label: 'r', cells: ['1'] }] }, { kind: 'list', items: ['x'] },
    { kind: 'alerts', items: [{ title: 'a', text: 'b', tone: 'bad' }] }, { kind: 'fold', title: 'f', blocks: [{ kind: 'text', text: 'in' }] }]) assert.ok(drawBlock(b).length > 10, b.kind)
  for (const kind of ['actions', 'form', 'choose', 'search', 'nope']) assert.equal(drawBlock({ kind }), '')
  assert.match(drawBlocks([{ kind: 'rows', items: [] }, { kind: 'list', items: [] }]), /vb-grid/)
})

test('the page opens on what needs a fix, with the way to Setup, or on one quiet line; what waits for the owner opens Needs you', () => {
  const rows = { kind: 'rows', items: [{ title: 'Disk', detail: 'Nearly full.', note: 'Free some space.', tone: 'bad' }, { title: 'Keys', detail: 'Not tested.', tone: 'warn' }] }
  const tiles = (n) => ({ kind: 'tiles', items: [{ label: 'Waiting for you', value: String(n), tone: n ? 'warn' : 'good' }, { label: 'Blocked', value: '0' }] })
  const bad = statusScreen({ ...view, blocks: [{ kind: 'hero', label: 'Botyard now', value: '1 thing needs a fix', tone: 'bad', note: 'Disk' }, tiles(2), { kind: 'projects' }, rows] })
  // The banner names the thing and says what to do, from the checklist's own row; its button opens Setup.
  assert.match(bad, /class="banner bad st-health"[^]*?Needs a fix: Disk<\/b><p>Nearly full\. Free some space\.<\/p>[^]*?data-act="status-go" data-go="setup">Open Setup</)
  assert.ok(bad.indexOf('st-health') < bad.indexOf('st-now') && bad.indexOf('st-now') < bad.indexOf('status-check'), 'the banner, the figures, then the projects')
  assert.match(bad, /<button type="button" class="tile yours" data-act="status-go" data-go="needs"/)
  // Two things to fix: the count, then each by name.
  const two = statusScreen({ ...view, blocks: [{ kind: 'hero', value: '2 things need a fix', tone: 'bad', note: 'Disk' }, { kind: 'projects' }, { kind: 'rows', items: [...rows.items, { title: 'Door', detail: 'Shut.', tone: 'bad' }] }] })
  assert.match(two, /<b>2 things need a fix<\/b><ul><li><b>Disk<\/b> Nearly full\.<\/li><li><b>Door<\/b> Shut\.<\/li><\/ul>/)
  // Nothing to fix: one quiet line, and no way on that leads nowhere.
  const good = statusScreen({ ...view, blocks: [{ kind: 'hero', value: 'Working: 2 runs', tone: 'good', note: 'Lead, Builder' }, tiles(0), { kind: 'projects' }] })
  assert.match(good, /class="banner good st-health"/)
  assert.doesNotMatch(good, /status-go/)
})

test('while the page reads again the last answer stays, and a read that failed says why and keeps it', () => {
  const reading = statusScreen(view, { reading: true })
  assert.match(reading, /Reading every project…/)
  assert.match(reading, /data-act="status-check" disabled/)
  assert.match(reading, /Lamp/)
  // The first answer comes before the readers have run: no rows yet is not "no project", and the crew's part shows.
  const first = statusScreen({ rows: [], mix: null, noReader: [], checkedAt: 0, reading: true, blocks: [{ kind: 'hero', value: 'Working: 2 runs', tone: 'good', note: 'Lead' }, { kind: 'projects' }] }, { reading: true })
  assert.match(first, /Reading every project…/)
  assert.match(first, /st-health/)
  assert.doesNotMatch(first, /No project yet/)
  assert.match(statusScreen({ rows: [], blocks: [] }), /No project yet/)
  const failed = statusScreen(view, { failed: 'no answer' })
  assert.match(failed, /Could not read again: no answer\./)
  assert.match(failed, /Lamp/)
  assert.equal(failed.match(/data-act="status-check"/g).length, 1)
})

test('the work mix is one bar cut in its shares, with the limit on upkeep marked and each share named', () => {
  const html = statusScreen({ ...view, mix: { days: 7, limit: 0.1, work: 60, hunt: 10, upkeep: 30, total: 100, over: true, top: [{ what: 'Doctor', n: 14 }] } })
  assert.match(html, /role="img" aria-label="60% project work, 10% money hunting, 30% crew upkeep"/)
  assert.match(html, /<i class="work" style="flex-grow:60"><\/i><i class="hunt" style="flex-grow:10"><\/i><i class="upkeep over" style="flex-grow:30"><\/i><u style="right:10%"/)
  assert.match(html, /<b>30%<\/b><small>30 jobs, over its 10% limit<\/small>/)
  assert.match(html, /Most of the upkeep: Doctor \(14\)/)
  // No limit set, nothing hunted: two shares and no mark.
  const plain = statusScreen({ ...view, mix: { days: 7, limit: 1, work: 3, hunt: 0, upkeep: 1, total: 4, over: false, top: [] } })
  assert.doesNotMatch(plain, /Money hunting|<u style/)
  assert.match(plain, /<b>25%<\/b><small>1 job<\/small>/)
})

test('a chart stands on a round scale that carries the values\' own unit, and no bar is taller than it', () => {
  assert.equal(scaleTop(11, true), 12)
  assert.equal(scaleTop(1, true), 2)
  assert.equal(scaleTop(0.7), 0.8)
  assert.equal(scaleTop(2400000), 2400000)
  const runs = drawBlock({ kind: 'chart', title: 'Runs', mark: 5, items: [{ label: 'Mon', value: 3, shown: '3' }, { label: 'Tue', value: 11, shown: '11', on: true }] })
  assert.match(runs, /<span>12<\/span><span>6<\/span><span>0<\/span>/)
  assert.match(runs, /class="vb-col vb-on" style="--v:0.9167"/)
  assert.match(runs, /class="vb-mark" style="--v:0.4167"/)
  assert.match(drawBlock({ kind: 'chart', items: [{ label: 'a', value: 120, shown: '$120' }, { label: 'b', value: 1340, shown: '$1,340' }] }), /<span>\$1\.6k<\/span><span>\$800<\/span><span>\$0<\/span>/)
  // A value shown in other words than its number gets the lines of a scale, and no numbers that would mislead.
  assert.match(drawBlock({ kind: 'chart', items: [{ label: 'a', value: 180, shown: '3 h' }] }), /<div class="vb-axis" aria-hidden="true"><span><\/span><span><\/span><span><\/span><\/div>/)
  // Many bars: every bar keeps its place, and only some carry their name.
  const many = drawBlock({ kind: 'chart', items: [...Array(30)].map((_, i) => ({ label: `d${i + 1}`, value: i })) })
  assert.equal(many.match(/class="vb-col[ "]/g).length, 30)
  assert.ok(many.includes('>d30</span>') && !many.includes('>d29</span>'))
})
