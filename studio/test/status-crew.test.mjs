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
import { drawBlock, drawBlocks } from '../src/ui/view-blocks.js'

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
const timers = { last: { notes: { lastOk: true }, sync: { lastOk: false, failing: 3, lastError: 'Exit code 1 in /home/someone/x', lastStart: NOW - 600e3 } }, notices: [{ timer: 'sync', kind: 'switched-off', text: 'sync failed 10 times' }] }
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
  assert.equal(plain('see /home/someone/x and a@b.com 1234567'), 'see a folder and an address …')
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

test('the PC draws the whole page once: projects where marked, each section once, and the old page\'s rows still there', () => {
  const blocks = [{ kind: 'hero', label: 'Botyard now', value: 'Working: 1 run', tone: 'good' }, { kind: 'projects' }, { kind: 'heading', text: 'Does everything work' }, { kind: 'rows', items: [{ title: 'Disk', detail: '<b>full</b>', tone: 'bad' }] }]
  const html = statusScreen({ ...view, blocks })
  assert.ok(html.indexOf('Botyard now') < html.indexOf('Projects') && html.indexOf('Projects') < html.indexOf('Does everything work'))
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
