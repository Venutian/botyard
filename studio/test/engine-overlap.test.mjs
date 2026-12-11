/**
 * Two jobs that will change the same file (server/engine/overlap.mjs), end to end with a stand-in for the bot's
 * tool on a real git repository: the later job waits for the one under way to be in main and then starts from the
 * new main; jobs on different files, critical jobs, landing steps and jobs whose brief names nothing are never
 * held; the limit lets a job go; and the order of the jobs that may start is kept.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../server/engine/store.mjs'
import { realIo, tick } from '../server/engine/runner.mjs'
import { createJob, patchJob } from '../server/engine/write.mjs'
import { OVERLAP, addSeen, filesNamed, kindOfFile, kindOfJob, noteChanged, overlapNumbers, overlapOf, overlapSettings, predict, sameWork, waitShown } from '../server/engine/overlap.mjs'

const COMPANY = 'co-1'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ID = ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t']

/** The tool: waits, changes the file it was told to (or nothing), commits, and ends as a good run. */
const tool = (seconds) => `cat > /dev/null
sleep ${seconds}
if [ -n "$CHANGE" ]; then echo "// $BOTYARD_RUN_ID" >> "$CHANGE"; git add -A; git -c user.email=t@example.invalid -c user.name=t commit -q -m "work"; fi
echo '{"type":"result","subtype":"success","result":"Done.","usage":{}}'`

/** A studio with one project (a real git repository with three files) and three bots, the rule set as given. */
function studio({ seconds = 1, overlap = { on: true, recheckSec: 0 }, limit = 1 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-overlap-'))
  const repo = path.join(dir, 'game')
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' }).toString().trim()
  git('init', '-q', '-b', 'main')
  for (const name of ['map.js', 'menu.js', 'sound.js']) fs.writeFileSync(path.join(repo, 'src', name), `// ${name}\n`)
  git('add', '.')
  git(...ID, 'commit', '-q', '-m', 'first')
  const store = openStore(':memory:')
  store.put('company', { id: COMPANY, name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 0 })
  store.put('projects', { id: 'p-game', companyId: COMPANY, name: 'Game', primaryWorkspace: { cwd: repo } }, { position: 0 })
  // Each bot's tool changes one file of the repository (CHANGE), so a test says what a job really changed by who gets it.
  const bot = (id, name, change) => {
    const file = path.join(dir, `${id}.sh`)
    fs.writeFileSync(file, `#!/bin/sh\nCHANGE="${change}"\n${tool(seconds)}\n`)
    fs.chmodSync(file, 0o755)
    store.put('agents', { id, companyId: COMPANY, name, title: 'Builds', status: 'idle', adapterType: 'claude_local',
      adapterConfig: { command: file, model: 'test-model', timeoutSec: 60, graceSec: 1 }, runtimeConfig: { heartbeat: { maxConcurrentRuns: limit } } })
  }
  bot('bot-map', 'Mapper', 'src/map.js')
  bot('bot-menu', 'Menus', 'src/menu.js')
  bot('bot-idle', 'Reader', '')
  fs.mkdirSync(path.join(dir, 'data', 'config'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'data', 'config', 'runs.json'), JSON.stringify({ sandbox: { on: false }, ...(overlap ? { overlap } : {}) }))
  const s = { dir, repo, store, git, dataDir: path.join(dir, 'data'), opts: (now = Date.now()) => ({ dataDir: path.join(dir, 'data'), apiUrl: 'http://127.0.0.1:3210', now }) }
  s.job = (title, description, bot1, more = {}) => createJob(store, COMPANY, { title, description, projectId: 'p-game', assigneeAgentId: bot1, ...more })
  s.fresh = (job) => store.object('SELECT raw FROM jobs WHERE id = ?', job.id)
  s.runsOf = (job) => store.objects('SELECT raw FROM runs WHERE job_id = ? ORDER BY created_at', job.id)
  s.said = (action) => store.objects('SELECT raw FROM activity WHERE action = ? ORDER BY created_at', action)
  return s
}

async function until(s, check, ms = 20000) {
  const end = Date.now() + ms
  for (;;) {
    const report = await tick(s.store, s.opts())
    const found = check(report)
    if (found) return found
    if (Date.now() > end) throw new Error('it did not happen in time')
    await sleep(80)
  }
}
const ended = (s, job) => () => { const runs = s.runsOf(job); return runs.length && runs.every((r) => !['queued', 'running'].includes(r.status)) }

test('two jobs whose briefs name the same file do not run together; the later one starts from the new main when the first is in main', async () => {
  const s = studio()
  const first = s.job('Fix the map crash', 'WHERE: `src/map.js`, the loader.', 'bot-map')
  const later = s.job('Map shows the harbour', 'Change `src/map.js` so the harbour is drawn.', 'bot-menu')
  const report = await tick(s.store, s.opts())
  assert.deepEqual(report.started.map((r) => r.issueId), [first.id], 'only the first starts')
  assert.deepEqual(report.overlap.map((o) => o.why), ['Waits for LH-1: both change `src/map.js`'])
  // The reason is on the job; it is not a run and not a failure, and the job has not moved.
  const held = s.fresh(later)
  assert.equal(held.overlapWait.why, 'Waits for LH-1: both change `src/map.js`')
  assert.equal(held.status, 'todo')
  assert.equal(s.runsOf(later).length, 0)
  assert.equal(s.store.rows("SELECT id FROM wakes WHERE status = 'queued'").length, 1, 'its wake still waits')
  assert.deepEqual(waitShown(held).on, 'LH-1')
  assert.equal(s.said('job.waits_for_job').length, 1)

  // The first one's run ends with its work on its branch: not in main yet, so the later one still waits.
  await until(s, ended(s, first))
  await tick(s.store, s.opts())
  assert.equal(s.runsOf(later).length, 0, 'built and not landed is still under way')
  assert.equal(s.said('job.waits_for_job').length, 1, 'the same wait is written once')

  // It lands. The later job starts by itself, from a main that has the first one's work in it.
  const branch = s.store.object('SELECT raw FROM workspaces WHERE id = ?', s.fresh(first).executionWorkspaceId).branchName
  s.git(...ID, 'merge', '-q', '--no-ff', '-m', 'Merge: Fix the map crash', branch)
  const started = await until(s, (r) => r.started.find((run) => run.issueId === later.id))
  assert.ok(started)
  const space = s.store.object('SELECT raw FROM workspaces WHERE id = ?', s.fresh(later).executionWorkspaceId)
  assert.equal(execFileSync('git', ['-C', space.cwd, 'merge-base', '--is-ancestor', branch, 'HEAD']).toString(), '', 'its folder was cut from the new main')
  const after = s.fresh(later)
  assert.equal(after.overlapWait.ended, 'in main')
  assert.equal(waitShown(after), null, 'a job that started shows no wait')
  assert.equal(s.said('job.wait_ended')[0].details.how, 'in main')
  await until(s, ended(s, later))
  assert.deepEqual(s.runsOf(later).map((r) => r.status), ['succeeded'], 'one run, and it was kept')
})

test('jobs on different files run together, and so does a job whose brief names no file', async () => {
  const s = studio({ seconds: 2 })
  const map = s.job('Fix the map crash', 'WHERE: `src/map.js`', 'bot-map')
  const menu = s.job('Menu opens faster', 'WHERE: `src/menu.js`', 'bot-menu')
  const vague = s.job('Make the map nicer', 'The map should look better. Run `npm test` and read `the log`.', 'bot-idle')
  const report = await tick(s.store, s.opts())
  assert.deepEqual(report.started.map((r) => r.issueId).sort(), [map.id, menu.id, vague.id].sort())
  assert.equal(report.overlap, undefined)
  assert.equal(s.fresh(vague).touches, undefined, 'nothing was guessed for a brief that names nothing')
  assert.equal(s.fresh(menu).touches.files[0].path, 'src/menu.js')
})

test('a critical job and a landing step are never held', async () => {
  const s = studio({ seconds: 2 })
  const first = s.job('Fix the map crash', 'WHERE: `src/map.js`', 'bot-map')
  assert.equal((await tick(s.store, s.opts())).started.length, 1)
  const critical = s.job('The map is down', 'Fix `src/map.js` now.', 'bot-menu', { priority: 'critical' })
  const landing = s.job('Land Game: the map fix', 'Merge the work on `src/map.js` into main.', 'bot-idle')
  const report = await tick(s.store, s.opts())
  assert.deepEqual(report.started.map((r) => r.issueId).sort(), [critical.id, landing.id].sort())
  assert.equal(s.fresh(critical).overlapWait, undefined)
  assert.equal(s.fresh(landing).overlapWait, undefined)
  await until(s, () => [first, critical, landing].every((j) => ended(s, j)()))
})

test('the limit lets a waiting job go, and it is not held a second time', async () => {
  const s = studio({ seconds: 4, overlap: { on: true, recheckSec: 0, waitMinutes: 0.02 } })
  const first = s.job('Fix the map crash', 'WHERE: `src/map.js`', 'bot-map')
  const later = s.job('Map shows the harbour', 'WHERE: `src/map.js`', 'bot-menu')
  assert.deepEqual((await tick(s.store, s.opts())).started.map((r) => r.issueId), [first.id])
  assert.ok(s.fresh(later).overlapWait.since)
  await sleep(1500)
  const report = await tick(s.store, s.opts())
  assert.deepEqual(report.started.map((r) => r.issueId), [later.id], 'past its limit it starts beside the first')
  assert.equal(s.runsOf(first)[0].status, 'running')
  assert.equal(s.fresh(later).overlapWait.ended, 'limit')
  assert.equal(s.said('job.wait_ended')[0].details.how, 'limit')
  await until(s, () => ended(s, first)() && ended(s, later)())
})

test('the order of the jobs that may start is kept: a held job takes no place, and those behind it go by priority', async () => {
  const s = studio({ seconds: 3 })
  const first = s.job('Fix the map crash', 'WHERE: `src/map.js`', 'bot-map')
  assert.equal((await tick(s.store, s.opts())).started.length, 1)
  // Three jobs wait for one bot: the high one is held by the rule, so the medium one goes before the low one asked first.
  const low = s.job('Tidy the notes', 'No file named.', 'bot-menu', { priority: 'low' })
  const high = s.job('Map shows the harbour', 'WHERE: `src/map.js`', 'bot-menu', { priority: 'high' })
  const medium = s.job('Menu opens faster', 'WHERE: `src/menu.js`', 'bot-menu', { priority: 'medium' })
  const report = await tick(s.store, s.opts())
  assert.deepEqual(report.started.map((r) => r.issueId), [medium.id])
  assert.match(s.fresh(high).overlapWait.why, /^Waits for LH-1: both change `src\/map\.js`$/)
  await until(s, (r) => r.started.find((run) => run.issueId === low.id))
  assert.equal(s.runsOf(high).length, 0, 'the held job still waits while the first is under way')
  await until(s, () => [first, low, medium].every((j) => ended(s, j)()))
})

test('watching only (the default): nothing is held, and what would have been is written down once', async () => {
  const s = studio({ seconds: 2, overlap: null })
  const first = s.job('Fix the map crash', 'WHERE: `src/map.js`', 'bot-map')
  assert.equal((await tick(s.store, s.opts())).started.length, 1)
  const later = s.job('Map shows the harbour', 'WHERE: `src/map.js`', 'bot-menu')
  const report = await tick(s.store, s.opts())
  assert.deepEqual(report.started.map((r) => r.issueId), [later.id], 'it starts')
  assert.equal(OVERLAP.on, false)
  assert.deepEqual([s.fresh(later).overlapWait.would, s.fresh(later).overlapWait.on], [true, 'LH-1'])
  assert.equal(waitShown(s.fresh(later)), null)
  assert.equal(s.said('job.would_wait').length, 1)
  assert.equal(s.said('job.waits_for_job').length, 0)
  await until(s, () => ended(s, first)() && ended(s, later)())

  // Switched off altogether, nothing is asked or written.
  const off = studio({ seconds: 1, overlap: { on: false, watch: false } })
  off.job('Fix the map crash', 'WHERE: `src/map.js`', 'bot-map')
  const second = off.job('Map shows the harbour', 'WHERE: `src/map.js`', 'bot-menu')
  assert.equal((await tick(off.store, off.opts())).started.length, 2)
  assert.equal(off.fresh(second).touches, undefined)
  // Off for one project by name.
  const named = studio({ seconds: 1, overlap: { on: true, recheckSec: 0, off: ['Game'] } })
  named.job('Fix the map crash', 'WHERE: `src/map.js`', 'bot-map')
  named.job('Map shows the harbour', 'WHERE: `src/map.js`', 'bot-menu')
  assert.equal((await tick(named.store, named.opts())).started.length, 2)
  await until(off, () => !off.store.rows("SELECT id FROM runs WHERE status IN ('queued', 'running')").length)
  await until(named, () => !named.store.rows("SELECT id FROM runs WHERE status IN ('queued', 'running')").length)
})

test('a check of the job under way is never held by it, and a job waits on what the other has changed, not only on its brief', async () => {
  const s = studio({ seconds: 3 })
  // The first job's brief names nothing; its tool changes src/map.js. The later job is held once that change is in its folder.
  const first = s.job('Make the map nicer', 'The map should look better.', 'bot-map')
  assert.equal((await tick(s.store, s.opts())).started.length, 1)
  const check = s.job('Check LH-1: Make the map nicer', 'Read `src/map.js` and say whether the map is nicer.', 'bot-idle')
  assert.deepEqual((await tick(s.store, s.opts())).started.map((r) => r.issueId), [check.id], 'the same work is not waited for')
  await until(s, ended(s, first))
  const later = s.job('Map shows the harbour', 'WHERE: `src/map.js`', 'bot-menu')
  const report = await tick(s.store, s.opts())
  assert.deepEqual(report.started, [])
  assert.deepEqual([s.fresh(later).overlapWait.on, s.fresh(later).overlapWait.path], ['LH-1', 'src/map.js'], 'held by what the other job changed: its brief named nothing')
  // The first job's branch is removed without landing: there is nothing left to wait for.
  const space = s.store.object('SELECT raw FROM workspaces WHERE id = ?', s.fresh(first).executionWorkspaceId)
  s.git('worktree', 'remove', '--force', space.cwd)
  s.git('branch', '-D', space.branchName)
  await until(s, (r) => r.started.find((run) => run.issueId === later.id))
  await until(s, () => ended(s, later)() && ended(s, check)())
})

test('what a finished job really changed is written on it and the guess is scored', async () => {
  const s = studio({ seconds: 1, overlap: { on: true, recheckSec: 0 } })
  // Guessed two files; its tool changes one of them.
  const job = s.job('Fix the map crash', 'WHERE: `src/map.js` and `src/sound.js`', 'bot-map')
  await tick(s.store, s.opts())
  await until(s, ended(s, job))
  patchJob(s.store, job.id, { status: 'done' })
  assert.equal(await noteChanged(s.store, { io: realIo, now: Date.now() + 1000 }), 1)
  const done = s.fresh(job)
  assert.deepEqual(done.changed.files, ['src/map.js'])
  assert.deepEqual([done.touches.files.length, done.touches.right], [2, 1])
  const noted = s.said('job.files_noted')[0].details
  assert.deepEqual([noted.changed, noted.guessed, noted.right], [1, 2, 1])
  // The repository has now seen what a job of this kind changes.
  const seen = JSON.parse(s.store.meta(`overlap:seen:${s.repo}`))
  assert.equal(seen.kinds[kindOfJob('Fix the map crash')].files['src/map.js'], 1)
  // The health row's numbers come from the same record.
  const n = overlapNumbers((sql, ...args) => s.store.rows(sql, ...args), { now: Date.now() + 2000 })
  assert.deepEqual([n.jobsScored, n.guessed, n.right, n.waiting], [1, 2, 1, 0])
})

test('the files a brief names: paths in backticks and on a FILES line, not commands, bare words, scratch files or files to leave alone', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'overlap-brief-'))
  fs.mkdirSync(path.join(root, 'src', 'ui'), { recursive: true })
  fs.mkdirSync(path.join(root, 'tmp'))
  for (const f of ['src/map.js', 'src/ui/menu.css', 'README.md', 'commit']) fs.writeFileSync(path.join(root, f), '')
  const brief = [
    'OUTCOME: the map loads. Change `src/map.js` (see `src/map.js:42`) and add `src/ui/harbour.css`.',
    'Run `npm test` and `node tools/check.mjs --all`, then `commit`. Write the report to `tmp/report.md`.',
    'Do not change `README.md`.',
    'FILES: src/ui/menu.css, src/nowhere/x.js',
    `Also \`${root}/.botyard/worktrees/LH-9-x/src/map.js\` in your folder, and \`https://example.invalid/a.js\`.`,
  ].join('\n')
  assert.deepEqual(filesNamed(brief, { root }), ['src/map.js', 'src/ui/harbour.css', 'src/ui/menu.css'])
  assert.deepEqual(filesNamed('Nothing named here.', { root }), [])
  // With no repository to ask, only what reads as a path with an ending.
  assert.deepEqual(filesNamed('`src/a.js`, `notes`, `a.js`'), ['src/a.js'])
})

test('the guess, its confidence, the kind of a job and of a file, and which two jobs are the same work', () => {
  assert.equal(kindOfJob('Check LH-12: Fix the map crash'), kindOfJob('Check LH-40: Menus open faster'))
  assert.equal(kindOfJob('Game: the map loads · Build (round 2)'), kindOfJob('Game: menus open · Build (round 5)'))
  assert.notEqual(kindOfJob('Game: the map loads · Build'), kindOfJob('Game: the map loads · Check'))
  assert.equal(kindOfFile('package-lock.json'), 'lock file')
  assert.equal(kindOfFile('docs/DECISIONS.md') === kindOfFile('src/map.js'), false)

  // Named in the brief: likely. What jobs of its kind changed before: maybe, and only from four such jobs on.
  const seen = { all: { n: 0, none: 0, files: {} }, kinds: {} }
  const kind = kindOfJob('Game: tune the map · Build')
  for (let i = 0; i < 3; i += 1) addSeen(seen, kind, ['data/map.json'])
  assert.deepEqual(predict({ title: 'Game: tune the map · Build', description: 'Tune it.' }, { seen }).files, [])
  addSeen(seen, kind, ['data/map.json', 'src/other.js'])
  assert.deepEqual(predict({ title: 'Game: tune the map · Build', description: 'Tune `src/map/tune.js`.' }, { seen }).files.map((f) => [f.path, f.sure, f.from]),
    [['src/map/tune.js', 'likely', 'brief'], ['data/map.json', 'maybe', 'alike']])
  // A kind of job that changes nothing (a check) is given no guess, whatever its brief names.
  const checks = kindOfJob('Check LH-1: the map')
  for (let i = 0; i < 5; i += 1) addSeen(seen, checks, [])
  assert.deepEqual(predict({ title: 'Check LH-7: the menu', description: 'Read `src/menu/open.js`.' }, { seen }).files, [])

  const mine = [{ path: 'a.js', sure: 'maybe' }, { path: 'b.js', sure: 'likely' }]
  assert.equal(overlapOf(mine, [{ path: 'a.js', sure: 'sure' }], 'likely'), null, 'a guess below the confidence the settings name holds nothing')
  assert.deepEqual(overlapOf(mine, [{ path: 'a.js', sure: 'sure' }], 'maybe').path, 'a.js')
  assert.deepEqual(overlapOf(mine, [{ path: 'b.js', sure: 'likely' }], 'likely').path, 'b.js')
  assert.equal(overlapOf(mine, [{ path: 'c.js', sure: 'sure' }], 'maybe'), null)

  assert.equal(sameWork({ id: '1', identifier: 'LH-1', title: 'Build' }, { id: '2', identifier: 'LH-2', title: 'Check LH-1: Build' }), true)
  assert.equal(sameWork({ id: '1', identifier: 'LH-1', title: 'Build', parentId: 'p' }, { id: '2', identifier: 'LH-2', title: 'Check', parentId: 'p' }), true)
  assert.equal(sameWork({ id: '1', identifier: 'LH-1', title: 'Build' }, { id: '2', identifier: 'LH-12', title: 'Other', description: 'After LH-11.' }), false)

  const set = overlapSettings({ overlap: { on: true, waitMinutes: 10, confidence: 'nonsense', never: '(' } })
  assert.deepEqual([set.on, set.watch, set.waitMinutes, set.confidence, set.landMinutes], [true, true, 10, 'likely', OVERLAP.landMinutes])
  assert.ok(set.never.test('Land Game: x'), 'a pattern that cannot be read falls back to the default')
  assert.deepEqual([overlapSettings({}).on, overlapSettings({}).watch], [false, true])
})

test('the wait is shown: on the job, on Status, and as a health row with how many waited, how long and how right', async () => {
  const { jobScreen, overlapWait } = await import('../src/ui/studio-work.js')
  const { overlapBlocks } = await import('../server/lib/status-crew.mjs')
  const { overlapProbe, overlapSeen, defaultProbes } = await import('../server/lib/health.mjs')
  const now = Date.parse('2026-12-11T12:00:00Z')
  const at = (minutes) => new Date(now - minutes * 60_000).toISOString()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlap-shown-'))
  const store = openStore(path.join(dir, 'studio.db'))
  store.put('company', { id: COMPANY, name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 0 })
  const waiting = createJob(store, COMPANY, { title: 'Map shows the harbour' }, { now: now - 20 * 60_000 })
  store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', waiting.id), overlapWait: { since: at(12), before: 0, on: 'LH-7', onId: 'job-7', path: 'src/ui/screens/harbour-map-with-a-long-name.js', sure: 'likely', why: 'Waits for LH-7: both change `src/ui/screens/harbour-map-with-a-long-name.js`', limit: 45 } })
  const started = createJob(store, COMPANY, { title: 'Started since' }, { now })
  store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', started.id), executionWorkspaceId: 'w-1', overlapWait: { since: at(50), until: at(20), ended: 'in main', before: 30 * 60_000, on: 'LH-7', path: 'src/map.js' } })

  // On the job: its own row, with the other job as a link, the file, how long, and when it starts.
  const shown = waitShown(store.object('SELECT raw FROM jobs WHERE id = ?', waiting.id), now)
  assert.deepEqual([shown.on, shown.minutes, shown.limit], ['LH-7', 12, 45])
  const bare = { status: 'todo', priority: 'medium', comments: [], questions: [], files: [], products: [], documents: [], runs: [], children: [], summary: {} }
  const page = jobScreen({ ...bare, id: waiting.id, ref: 'LH-1', title: 'Map shows the harbour', waitsForJob: shown }, { line: null, steps: [], crew: [], projects: [] })
  assert.match(page, /Waits for/)
  assert.ok(page.includes(overlapWait(shown)))
  assert.match(overlapWait(shown), /data-act="open-job" data-id="job-7">LH-7<\/button>: both change <code>src\/ui\/screens\/harbour-map-with-a-long-name\.js<\/code>/)
  assert.match(overlapWait(shown), /12 min so far\. It starts by itself, from the new main, when LH-7 is in main, or after 45 min at most\./)
  assert.doesNotMatch(jobScreen({ ...bare, id: 'x', ref: 'LH-2', title: 'Free' }, { line: null, steps: [], crew: [], projects: [] }), /Waits for/)

  // On Status: one row a waiting job, none for a job that started or when nothing waits.
  const q = (sql, ...args) => store.rows(sql, ...args)
  const blocks = overlapBlocks(q, now)
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].title, 'Waiting for another job')
  assert.deepEqual(blocks[0].items.map((i) => [i.title, i.detail, i.right]), [['LH-1 Map shows the harbour', 'Waits for LH-7: both change src/ui/screens/harbour-map-with-a-long-name.js', '12 min']])
  assert.deepEqual(overlapBlocks(() => [], now), [])

  // The health row. Nothing to count yet, watching only (the default): ready, and it says no job is held.
  const said = (action, details, minutes) => store.put('activity', { id: `${action}-${minutes}`, action, entityType: 'issue', entityId: waiting.id, actorType: 'user', actorId: 'engine:overlap', details, createdAt: at(minutes) })
  const probe = (settings) => overlapProbe({ seen: () => overlapNumbers(q, { now }), settings: () => settings }).run()
  const watching = await probe({})
  assert.equal(watching.state, 'ready')
  assert.match(watching.detail, /Watching only: no job is held\. In seven days the rule would have held 0 jobs\./)
  said('job.would_wait', { on: 'LH-7', path: 'src/map.js' }, 300)
  said('job.files_noted', { changed: 3, guessed: 4, right: 1, waited: true, held: false, waitRight: false }, 200)
  assert.match((await probe({})).detail, /would have held 1 job\. Of 1 that finished, 0 did change a file in common with the job they would have waited for\. The guess of what a job would change: 1 of 4 \(25%\) guessed files were changed, over 1 finished job\./)
  // Switched on: who waits now, the waits that ended and how, and how many were right.
  said('job.wait_ended', { on: 'LH-7', path: 'src/map.js', minutes: 30, how: 'in main' }, 100)
  said('job.wait_ended', { on: 'LH-8', path: 'src/menu.js', minutes: 45, how: 'limit' }, 90)
  said('job.wait_ended', { on: 'LH-8', path: 'src/menu.js', minutes: 0, how: 'started' }, 80)
  said('job.files_noted', { changed: 2, guessed: 1, right: 1, waited: true, held: true, waitRight: true }, 70)
  const on = await probe({ overlap: { on: true } })
  assert.equal(on.state, 'ready')
  assert.match(on.detail, /^1 job waits for another now \(the longest 12 min\)\. In seven days 2 waits ended, 75 min in all, the longest 45 min: 1 when the other job was in main, 1 at the limit of 45 min\. 1 of 1 \(100%\) waits were between jobs that did change a file in common\. The guess of what a job would change: 2 of 5 \(40%\) guessed files were changed, over 2 finished jobs\.$/)
  // Most waits for nothing asks for a fix, and so does a job that waits past its limit.
  for (let i = 0; i < 8; i += 1) said('job.files_noted', { changed: 1, guessed: 1, right: 0, waited: true, held: true, waitRight: false }, 60 - i)
  const wasted = await probe({ overlap: { on: true } })
  assert.equal(wasted.state, 'needs_setup')
  assert.match(wasted.detail, /Most waits were for nothing/)
  assert.match(wasted.fix, /"on": false/)
  assert.match((await probe({ overlap: { on: true, waitMinutes: 1 } })).detail, /A job has waited longer than the limit of 1 min\./)
  assert.equal((await probe({ overlap: { on: false, watch: false } })).state, 'not_checked')
  // Read from the store's own file, read-only, and listed on the Health page.
  store.close?.()
  assert.equal((await overlapSeen(path.join(dir, 'studio.db'), now)).waiting, 1)
  assert.equal(await overlapSeen(path.join(dir, 'none.db'), now), null)
  assert.ok(defaultProbes().some((p) => p.id === 'overlap'))
})
