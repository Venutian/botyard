/**
 * The Status page (lib/status.mjs, src/ui/studio-status.js, docs/status.md): one row per project read by its
 * reader script, a row with no reader or a reader that failed says why, and the card never invents a number.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { jobsOf, restingRow, paceOf, phaseOf, rankedProjects, readerFile, readersDir, runReader, slugOf, statusRow, statusRows } from '../server/lib/status.mjs'
import { projectBlocks } from '../server/lib/status-crew.mjs'
import { statusScreen } from '../src/ui/studio-status.js'

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'status-'))

test('a project name becomes its reader\'s file name the way the engine names its address', () => {
  assert.equal(slugOf('Lamp'), 'lamp')
  assert.equal(slugOf('Garden Wall'), 'garden-wall')
  assert.equal(slugOf('ACME website'), 'acme-website')
  assert.equal(slugOf(''), 'project')
})

test('the readers folder is the yard\'s own status folder, or one named by the environment', () => {
  assert.equal(readersDir({ BOTYARD_HOME: '/tmp/yard' }), path.join('/tmp/yard', 'status'))
  assert.equal(readersDir({ BOTYARD_HOME: '/tmp/yard', BOTYARD_STATUS_READERS: '/opt/readers' }), '/opt/readers')
})

test('a reader is run and what it prints is read as JSON', async () => {
  const folder = dir()
  fs.writeFileSync(path.join(folder, 'lamp.mjs'), `process.stdout.write(JSON.stringify({ project: 'Lamp', percent: 50, percentHow: '1 of 2 checks', headline: 'half', done: ['a'], left: [{ what: 'checks', number: 1 }], nextStep: 'b', waits: 'crew', updated: '2026-12-01T09:00:00Z' }))`)
  const read = await runReader(path.join(folder, 'lamp.mjs'), { project: 'Lamp', doneWhen: 'DONE WHEN: (1) a (2) b' })
  assert.equal(read.ok, true)
  assert.equal(read.data.percent, 50)
  assert.equal(readerFile(folder, 'Lamp'), path.join(folder, 'lamp.mjs'))
  assert.equal(readerFile(folder, 'Nothing here'), '')
})

test('a reader that fails, prints nothing readable or is not a script the page can run says why', async () => {
  const folder = dir()
  fs.writeFileSync(path.join(folder, 'lamp.mjs'), 'console.error("boom"); process.exit(1)')
  assert.match((await runReader(path.join(folder, 'lamp.mjs'))).why, /stopped/)
  fs.writeFileSync(path.join(folder, 'site.mjs'), 'console.log("not json")')
  assert.equal((await runReader(path.join(folder, 'site.mjs'))).why, 'its reader printed no JSON the page can read')
  // A reader that prints JSON and exits 1 did not finish: its output is not measured progress, at any percent.
  fs.writeFileSync(path.join(folder, 'liar.mjs'), 'process.stdout.write(JSON.stringify({ percent: 100 })); process.exit(1)')
  const liar = await runReader(path.join(folder, 'liar.mjs'), { project: 'Lamp' })
  assert.equal(liar.ok, false)
  assert.match(liar.why, /stopped/)
  assert.equal(liar.data, undefined)
  fs.writeFileSync(path.join(folder, 'slow.mjs'), 'setTimeout(() => {}, 60000)')
  assert.match((await runReader(path.join(folder, 'slow.mjs'), { timeout: 300 })).why, /stopped/)
  fs.writeFileSync(path.join(folder, 'other.sh'), 'true')
  assert.match((await runReader(path.join(folder, 'other.sh'))).why, /\.mjs, \.js or \.py/)
})

test('a row keeps what its reader printed, clamps the percent, and says why a number is missing', () => {
  const row = statusRow({ name: 'Lamp', rank: 2, description: 'A lamp. GOAL: a light. DONE WHEN: a, b. FIRST: c.' }, {
    ok: true, data: { percent: 240, percentHow: '3 of 4 checks', headline: 'h', done: ['a', 'b'], left: [{ what: 'checks', number: 2 }, { what: '' }], nextStep: 'do it', waits: 'owner', updated: '2026-12-01T09:00:00Z' },
  })
  assert.equal(row.percent, 100)
  assert.equal(row.percentHow, '3 of 4 checks')
  assert.deepEqual(row.left, [{ what: 'checks', number: 2 }])
  assert.equal(row.waits, 'owner')
  assert.equal(row.goal, 'a light.')
  const noReader = statusRow({ name: 'Lamp', rank: 0 }, { ok: false, why: 'no reader' })
  assert.equal(noReader.percent, null)
  assert.equal(noReader.why, 'no reader')
  const noPercent = statusRow({ name: 'Lamp', rank: 0 }, { ok: true, data: { headline: 'h' } })
  assert.equal(noPercent.percent, null)
  assert.equal(noPercent.why, 'its reader did not say a percent')
})

test('a project held at care level keep or frozen reads done, never no reader; a failed reader is not covered', () => {
  const keep = statusRow({ name: 'Fasten', description: 'An app. DONE WHEN: none, kept. CARE: keep' }, { ok: false, why: 'no reader' })
  assert.equal(keep.percent, 100)
  assert.match(keep.headline, /Done, care: keep/)
  assert.equal(keep.why, '')
  assert.equal(keep.waits, 'nobody')
  const frozen = statusRow({ name: 'Old', description: 'A tool. DONE WHEN: parked. CARE: frozen' }, { ok: false, why: 'no reader' })
  assert.equal(frozen.percent, 100)
  assert.match(frozen.headline, /frozen/)
  const broken = statusRow({ name: 'Fasten', description: 'An app. CARE: keep' }, { ok: false, why: 'its reader stopped: boom' })
  assert.equal(broken.percent, null)
  assert.match(broken.why, /stopped/)
  const build = statusRow({ name: 'Lamp', description: 'A lamp. DONE WHEN: a. CARE: build' }, { ok: false, why: 'no reader' })
  assert.equal(build.percent, null)
  assert.equal(build.why, 'no reader')
  assert.equal(restingRow({ care: 'watch' }), null)
})

test('every project gets a row in the owner\'s ranking, and the ones with no reader are named', async () => {
  const folder = dir()
  fs.writeFileSync(path.join(folder, 'lamp.mjs'), 'process.stdout.write(JSON.stringify({ project: "Lamp", percent: 88, headline: "19 of 152 rows", left: [{ what: "rows", number: 19 }], nextStep: "fix", waits: "crew" }))')
  const rows = await statusRows([
    { name: 'Lamp', description: 'GOAL: g. DONE WHEN: d.' },
    { name: 'Shed' },
    { name: 'Archived', archivedAt: '2026-11-01T00:00:00Z' },
  ], { dir: folder })
  assert.deepEqual(rows.map((r) => r.name), ['Lamp', 'Shed'])
  assert.equal(rows[0].percent, 88)
  assert.equal(rows[1].why, 'no reader')
  assert.equal(rows[1].headline, '')
})

const NOW = Date.parse('2026-12-08T12:00:00Z')
const iso = (days) => new Date(NOW - days * 86_400_000).toISOString()
const ISSUES = [
  { id: 'a', identifier: 'L-1', projectId: 'p', title: 'Plan: next work', status: 'done', createdAt: iso(3), completedAt: iso(3) },
  { id: 'b', identifier: 'L-2', projectId: 'p', title: 'Wire the lamp', status: 'done', createdAt: iso(2), completedAt: iso(1), assigneeAgentId: 'bob' },
  { id: 'c', identifier: 'L-3', projectId: 'p', title: 'Paint the lamp', status: 'in_progress', createdAt: iso(2), assigneeAgentId: 'bob' },
  { id: 'd', identifier: 'L-4', projectId: 'p', parentId: 'c', title: 'Paint the lamp · Build', status: 'in_progress', createdAt: iso(1) },
  { id: 'e', identifier: 'L-5', projectId: 'p', title: 'Box the lamp', status: 'todo', createdAt: iso(2) },
  { id: 'f', identifier: 'L-6', projectId: 'p', parentId: 'c', title: 'Paint check', status: 'blocked', createdAt: iso(1) },
  { id: 'g', identifier: 'L-7', projectId: 'p', title: 'Old thing', status: 'done', createdAt: iso(30), completedAt: iso(20) },
  { id: 'h', identifier: 'S-1', projectId: 'other', title: 'Not mine', status: 'in_progress', createdAt: iso(1) },
]

test('a project\'s jobs: counts of top-level jobs, blocked rounds counted, the newest plan and how much of it is done', () => {
  const j = jobsOf(ISSUES, 'p', { bots: new Map([['bob', 'Bob']]), now: NOW })
  assert.equal(j.working, 1)
  assert.equal(j.waiting, 1)
  assert.equal(j.blocked, 1)
  assert.equal(j.open, 2)
  assert.equal(j.doneWeek, 2)
  assert.deepEqual(j.now.map((x) => x.ref).sort(), ['L-3', 'L-4'])
  assert.equal(j.now.find((x) => x.ref === 'L-3').bot, 'Bob')
  assert.deepEqual(j.next.map((x) => x.ref), ['L-5'])
  assert.deepEqual(j.stuck.map((x) => x.ref), ['L-6'])
  assert.equal(j.lately[0].ref, 'L-2')
  assert.deepEqual({ ...j.plan, at: undefined }, { ref: 'L-1', at: undefined, jobs: 3, done: 1 })
})

test('the pace never calls a project on track from jobs; it says late, stalled, nothing open, or moving', () => {
  assert.equal(paceOf({ open: 0 }, { daysLeft: 4, overdue: false }).word, 'nothing open')
  assert.equal(paceOf({ open: 0 }, { daysLeft: 4, overdue: false }).tone, 'bad')
  assert.equal(paceOf({ open: 3, doneWeek: 0 }, null).word, 'stalled')
  const moving = paceOf({ open: 4, doneWeek: 14 }, { daysLeft: 9, overdue: false })
  assert.equal(moving.word, 'moving')
  assert.equal(moving.days, 2)
  assert.match(moving.text, /14 finished in 7 days; at that pace the 4 open take about 2 days/)
  assert.equal(paceOf({ open: 4, doneWeek: 14 }, { daysLeft: -2, overdue: true }).word, 'late')
})

test('one word for where a project is', () => {
  assert.equal(phaseOf({ status: 'completed' }, {}, {}), 'finished')
  assert.equal(phaseOf({}, { doneWhen: 'none; completed.' }, {}), 'finished')
  assert.equal(phaseOf({}, { doneWhen: 'parked until the other game ships' }, { open: 2 }), 'parked')
  assert.equal(phaseOf({ status: 'backlog' }, {}, { open: 0, doneWeek: 0 }), 'parked')
  assert.equal(phaseOf({ status: 'backlog' }, {}, { open: 0, doneWeek: 5 }), 'idle')
  assert.equal(phaseOf({}, {}, { open: 1, blocked: 1 }), 'blocked')
  assert.equal(phaseOf({}, {}, { open: 1, waiting: 1 }), 'stalled')
  assert.equal(phaseOf({}, {}, { open: 1, working: 1 }), 'moving')
})

test('a row carries the ship date counted from now, the goal, what is in the way, and its jobs', async () => {
  const rows = await statusRows([{ id: 'p', name: 'Lamp', description: 'GOAL: a light. DONE WHEN: it glows. SHIP BY: 2026-12-10. OPEN NOW: no bulb.' }], { dir: dir(), now: NOW, issues: ISSUES })
  assert.equal(rows[0].ship.daysLeft, 3)
  assert.equal(rows[0].openNow, 'no bulb.')
  assert.equal(rows[0].phase, 'moving')
  assert.equal(rows[0].pace.word, 'moving')
  assert.equal(rows[0].jobs.working, 1)
  // With no job list the row still comes, saying nothing it did not read.
  const bare = await statusRows([{ id: 'p', name: 'Lamp' }], { dir: dir(), now: NOW })
  assert.equal(bare[0].jobs, null)
  assert.equal(bare[0].pace, null)
})

test('a project keeps its reader in its own repository, so a new project measures itself', async () => {
  const repo = dir()
  fs.mkdirSync(path.join(repo, '.botyard'))
  fs.writeFileSync(path.join(repo, '.botyard', 'status.mjs'), 'process.stdout.write(JSON.stringify({ percent: 40, percentHow: "2 of 5", here: process.cwd() }))')
  const file = readerFile(dir(), 'Lamp', repo)
  assert.equal(file, path.join(repo, '.botyard', 'status.mjs'))
  const rows = await statusRows([{ id: 'p', name: 'Lamp', codebase: { effectiveLocalFolder: repo } }], { dir: dir(), now: NOW })
  assert.equal(rows[0].percent, 40)
  // The readers folder's own file wins over the repository's.
  const folder = dir()
  fs.writeFileSync(path.join(folder, 'lamp.mjs'), '')
  assert.equal(readerFile(folder, 'Lamp', repo), path.join(folder, 'lamp.mjs'))
})

test('the card says where the project is heading, its ship date, its pace and its jobs; the parked fold away', async () => {
  const [lamp] = await statusRows([{ id: 'p', name: 'Lamp', description: 'GOAL: a light. DONE WHEN: it glows. SHIP BY: 2026-12-10. OPEN NOW: no bulb.' }], { dir: dir(), now: NOW, issues: ISSUES })
  const html = statusScreen({
    readers: '/opt/readers',
    checkedAt: NOW,
    noReader: ['Lamp'],
    rows: [
      { ...lamp, percent: 88, percentHow: '133 of 152 rows', why: undefined, headline: '19 of 152 rows not met', left: [{ what: 'rows not met', number: 19 }], nextStep: 'Fix the 19 rows', waits: 'crew', updated: '2026-11-28T09:00:00Z' },
      { name: 'Shed', rank: 1, percent: null, why: 'no reader', phase: 'idle', ship: { shipBy: '2026-12-01', daysLeft: -7, overdue: true }, goal: 'a shed', jobs: { working: 0, waiting: 0, review: 0, blocked: 0, open: 0, doneWeek: 0, now: [], stuck: [], next: [], lately: [], plan: null }, pace: { word: 'nothing open', tone: 'bad', text: 'No job is open.' }, headline: '', done: [], left: [], nextStep: '', waits: '', updated: '' },
      { name: 'Barn', rank: 2, percent: null, why: 'no reader', phase: 'parked', ship: null, goal: 'a barn', jobs: null, pace: null, headline: '', done: [], left: [], nextStep: '', waits: '', updated: '' },
    ],
  }, { now: NOW })
  assert.match(html, /Heading to<\/span> a light/)
  assert.match(html, /Ships [^<]* · 3 days left/)
  assert.match(html, /7 days late/)
  assert.match(html, /88%/)
  assert.match(html, /<i class="bar-fill" style="width:88%"><\/i>/)
  assert.match(html, /rows not met <b>19<\/b>/)
  assert.match(html, /Waits for the crew/)
  assert.match(html, /In the way<\/span> no bulb/)
  assert.match(html, /<dt>Plan<\/dt><dd[^>]*><span>L-1: <b>1 of 3<\/b> jobs done/)
  assert.match(html, /data-act="open-job" data-id="c"/)
  assert.match(html, /Goal not measured: no reader/)
  assert.match(html, /Nothing open/)
  assert.match(html, /<b>1<\/b> past their ship date/)
  assert.match(html, /Quiet: 1/)
  assert.match(html, /Read again/)
})

test('cards show the care level; keep, watch and frozen fold into Quiet with the watch check; a red check comes back up', async () => {
  const at = NOW - 2 * 3600_000
  const watch = {
    Site: { at, ok: false, red: ['links'], checks: [{ name: 'links', ok: false, at }], none: false },
    Docs: { at, ok: true, red: [], checks: [{ name: 'links', ok: true, at }, { name: 'speed', ok: true, at }], none: false },
  }
  const rows = await statusRows([
    { id: 'a', name: 'Lamp', description: 'GOAL: a light.' },
    { id: 'b', name: 'Docs', description: 'GOAL: docs. CARE: watch every 3 days' },
    { id: 'c', name: 'Shop', description: 'CARE: keep' },
    { id: 'd', name: 'Ice', description: 'CARE: frozen' },
    { id: 'e', name: 'Site', description: 'CARE: watch' },
  ], { dir: dir(), now: NOW, issues: ISSUES, watch })
  const by = Object.fromEntries(rows.map((r) => [r.name, r]))
  assert.equal(by.Lamp.care, 'build')
  assert.equal(by.Lamp.quiet, false)
  for (const n of ['Docs', 'Shop', 'Ice']) assert.equal(by[n].quiet, true, `${n} is quiet`)
  assert.equal(by.Site.quiet, false)
  assert.equal(by.Site.red, true)
  const html = statusScreen({ rows, checkedAt: NOW }, { now: NOW })
  const list = html.slice(html.indexOf('status-list'), html.indexOf('st-rest'))
  assert.ok(list.indexOf('Site') < list.indexOf('Lamp'), 'the red watch project is first')
  assert.match(list, /class="st-row [^"]*red/)
  assert.match(list, /Check red: links fails · 2 h ago/)
  assert.match(list, /st-chip care c-build/)
  assert.match(html, /Quiet: 3/)
  const fold = html.slice(html.indexOf('st-rest'))
  assert.match(fold, /c-watch[^>]*>Watch · 3 d/)
  assert.match(fold, /All 2 checks pass · 2 h ago/)
  assert.match(fold, /c-keep/)
  assert.match(fold, /c-frozen/)
  assert.match(html, /<b>1<\/b> watch check red/)

  const blocks = projectBlocks({ rows }, { now: NOW })
  const text = JSON.stringify(blocks)
  assert.match(text, /Watch check red: Site \(links\)/)
  const quiet = blocks.find((b) => b.kind === 'fold' && /^Quiet: 3$/.test(b.title))
  assert.ok(quiet)
  assert.match(JSON.stringify(quiet), /Checks pass, 2 h ago/)
  assert.deepEqual(quiet.blocks[0].items.map((i) => i.right), ['Watch', 'Keep', 'Frozen'])
  assert.equal(blocks.find((b) => b.kind === 'bars').items[0].label, 'Site')
})

test('the phone gets the same: where each project heads, its pace and jobs, and who needs the crew', async () => {
  const [lamp] = await statusRows([{ id: 'p', name: 'Lamp', description: 'GOAL: a light. SHIP BY: 2026-12-10.' }], { dir: dir(), now: NOW, issues: ISSUES })
  const blocks = projectBlocks({ rows: [lamp, { ...lamp, name: 'Shed', phase: 'idle' }, { ...lamp, name: 'Barn', phase: 'parked', quiet: true }] })
  assert.match(JSON.stringify(blocks), /Needs the crew: Shed \(nothing open\)/)
  const fold = blocks.find((b) => b.kind === 'fold' && /^Lamp/.test(b.title))
  assert.match(JSON.stringify(fold), /Heading to: a light/)
  assert.match(JSON.stringify(fold), /Working now/)
  assert.ok(blocks.some((b) => b.kind === 'fold' && /Quiet: 1/.test(b.title)))
  for (const b of blocks.filter((x) => x.kind === 'bars')) for (const i of b.items) assert.ok(i.note.length <= 80)
})

test('the demo has a sample reader for each of its sample projects, so its Status page and pictures show progress', async () => {
  const dir = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'tools', 'sample-status')
  const names = ['Harbour Shop', 'Tide Tables', 'Studio Site', 'Signal Kit']
  for (const name of names) {
    const file = readerFile(dir, name)
    assert.ok(file, `${name} has a sample reader`)
    const read = await runReader(file, { project: name })
    assert.equal(read.ok, true)
    assert.equal(typeof read.data.percent, 'number')
  }
})

test('the rows come in the owner\'s ranking, the projects it does not name after them as the engine lists them', () => {
  const projects = [{ name: 'Lamp' }, { name: 'Pond' }, { name: 'Kite' }, { name: 'Mill' }, { name: 'Reed' }]
  assert.deepEqual(rankedProjects(projects, ['Kite', 'Mill', 'Lamp']).map((p) => p.name), ['Kite', 'Mill', 'Lamp', 'Pond', 'Reed'])
  assert.deepEqual(rankedProjects(projects, []).map((p) => p.name), ['Lamp', 'Pond', 'Kite', 'Mill', 'Reed'])
  assert.deepEqual(rankedProjects(projects, undefined).map((p) => p.name), ['Lamp', 'Pond', 'Kite', 'Mill', 'Reed'])
})

test('a plan counts its own jobs, not the checks, reviews and fixes opened after it', () => {
  const at = (h) => new Date(Date.parse('2026-12-08T00:00:00Z') + h * 3600_000).toISOString()
  const issues = [
    { id: 'p', identifier: 'NGE-1', projectId: 'x', title: 'Plan: build the offer', status: 'done', createdAt: at(0) },
    { id: 'a', identifier: 'NGE-2', projectId: 'x', title: 'Offer page', status: 'done', createdAt: at(1) },
    { id: 'b', identifier: 'NGE-3', projectId: 'x', title: 'Mail list', status: 'in_progress', createdAt: at(1) },
    { id: 'c', identifier: 'NGE-4', projectId: 'x', title: 'Check NGE-2: Offer page', status: 'done', createdAt: at(2) },
    { id: 'd', identifier: 'NGE-5', projectId: 'x', title: 'Fix 2 of Offer page', status: 'done', createdAt: at(3) },
  ]
  assert.deepEqual(jobsOf(issues, 'x', { now: Date.parse(at(4)) }).plan, { ref: 'NGE-1', at: at(0), jobs: 2, done: 1 })
})
