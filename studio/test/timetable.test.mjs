/**
 * The timetable runs the crew's helpers inside the service. These pin the rules every job gets:
 * its times, never two of itself at once, a time limit, a log that is kept short, a failure that is
 * shown, and that a yard's own helpers are laid over the ones that came with Botyard.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_OFF_AFTER, RETRY_FIRST_MS, RETRY_MAX_MS, createTimetable, findCommand, helperNeeds, nextAt, retryAt, parseAt, parseSpan, readEnvFile, readTimetable, spanWords, timetableAct, timetableState, trimLog, withOwn } from '../server/lib/timetable.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'studio-timetable-'))
const until = async (check, ms = 8000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (check()) return true; await new Promise((resolve) => setTimeout(resolve, 20)) }
  return false
}

/** A timetable over small Node scripts in a temp folder. */
function make(jobs, options = {}) {
  const dir = options.dir || temp()
  const file = path.join(dir, 'timetable.json')
  fs.writeFileSync(file, JSON.stringify({ jobs }))
  const lines = []
  const table = createTimetable({
    file, stateFile: path.join(dir, 'state.json'), logDir: path.join(dir, 'logs'), tickMs: 25,
    vars: { node: process.execPath, scripts: dir, repo: dir }, log: (line) => lines.push(line), ...options,
  })
  return { dir, table, lines, job: (name) => table.state().jobs.find((job) => job.name === name) }
}
const script = (dir, name, body) => { fs.writeFileSync(path.join(dir, name), body); return `{scripts}/${name}` }

test('lengths of time and times of day are read as written', () => {
  assert.equal(parseSpan('30s'), 30_000)
  assert.equal(parseSpan('5m'), 300_000)
  assert.equal(parseSpan('1h'), 3_600_000)
  assert.throws(() => parseSpan('soon'), /not a length of time/)
  assert.throws(() => parseSpan('0m'), /not a length of time/)
  assert.equal(spanWords(60_000), '1 minute')
  assert.equal(spanWords(5_400_000), '90 minutes')
  assert.deepEqual(parseAt('Mon 08:00'), { day: 1, hour: 8, minutes: [0] })
  assert.deepEqual(parseAt('04:30'), { day: null, hour: 4, minutes: [30] })
  assert.deepEqual(parseAt('*:35,05'), { day: null, hour: null, minutes: [5, 35] })
  assert.throws(() => parseAt('25:00'), /not a time of day/)
  assert.throws(() => parseAt('noon'), /not a time/)
})

test('the next time comes round by this computer\'s clock', () => {
  const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime()
  // 12 November 2026 is a Thursday.
  assert.equal(nextAt(parseAt('04:30'), at(2026, 11, 12, 4, 29)), at(2026, 11, 12, 4, 30))
  assert.equal(nextAt(parseAt('04:30'), at(2026, 11, 12, 4, 30)), at(2026, 11, 13, 4, 30))
  assert.equal(nextAt(parseAt('*:05,35'), at(2026, 11, 12, 22, 6)), at(2026, 11, 12, 22, 35))
  assert.equal(nextAt(parseAt('*:05,35'), at(2026, 11, 12, 23, 40)), at(2026, 11, 13, 0, 5))
  assert.equal(nextAt(parseAt('Mon 08:00'), at(2026, 11, 12, 9, 0)), at(2026, 11, 16, 8, 0))
  assert.equal(nextAt(parseAt('Mon 08:00'), at(2026, 11, 16, 8, 0)), at(2026, 11, 23, 8, 0))
})

test('a mistake in the data file is said with the job\'s name', () => {
  const dir = temp()
  const write = (jobs) => { fs.writeFileSync(path.join(dir, 't.json'), JSON.stringify({ jobs })); return path.join(dir, 't.json') }
  assert.throws(() => readTimetable(write([{ name: 'Bad Name', command: ['x'], every: '1m' }])), /name must be lower-case/)
  assert.throws(() => readTimetable(write([{ name: 'a', command: ['x'], every: '1m' }, { name: 'a', command: ['x'], every: '1m' }])), /job a: the name is used twice/)
  assert.throws(() => readTimetable(write([{ name: 'a', command: 'x', every: '1m' }])), /job a: "command" must be a list/)
  assert.throws(() => readTimetable(write([{ name: 'a', command: ['x'] }])), /job a: needs one of "every" or "at"/)
  assert.throws(() => readTimetable(write([{ name: 'a', command: ['x'], every: '1m', at: '04:30' }])), /needs one of/)
  assert.throws(() => readTimetable(write([{ name: 'a', command: ['x'], every: 'often' }])), /job a: "often" is not a length of time/)
  assert.equal(readTimetable(write([{ name: 'k', kind: 'keeper', command: ['x'] }]))[0].restartMs, 5000)
})

test('the timetable that comes with Botyard is valid, and every script it names is in the tree', () => {
  const jobs = readTimetable(path.join(repo, 'crew', 'timetable.json'))
  assert.ok(jobs.length > 0)
  assert.ok(jobs.some((job) => job.kind === 'timer'))
  for (const job of jobs) {
    assert.ok(job.what.length > 10, `${job.name} says what it is for`)
    // A new yard has no other copy of a script than the tree's, and nothing of one yard's own is in it.
    for (const part of job.command) {
      assert.doesNotMatch(part, /^\{own\}/, `${job.name} names a yard's own folder`)
      const named = /^\{(scripts|repo)\}\/(.+)$/.exec(part)
      if (named) assert.ok(fs.existsSync(path.join(repo, named[1] === 'scripts' ? 'crew' : '', named[2])), `${job.name}: ${part} is not in the tree`)
    }
  }
  // No path of one computer is written into it.
  assert.doesNotMatch(fs.readFileSync(path.join(repo, 'crew', 'timetable.json'), 'utf8'), /\/home\/|%h/)
})

test('a job run by hand leaves its output in its log and its result in the state', async () => {
  const dir = temp()
  const { table, job } = make([{ name: 'hello', what: 'Says hello', command: ['{node}', script(dir, 'hello.mjs', 'console.log("hello from the job", process.env.BOTYARD_API_URL)')], every: '1h' }], { dir, env: { BOTYARD_API_URL: 'http://127.0.0.1:1/api' } })
  assert.deepEqual(table.act({ action: 'run', name: 'hello' })[0], 200)
  assert.equal(job('hello').running, true)
  assert.ok(await until(() => !job('hello').running))
  const seen = job('hello')
  assert.equal(seen.lastOk, true)
  assert.equal(seen.lastError, '')
  assert.equal(seen.runs, 1)
  assert.equal(seen.when, 'every hour')
  assert.match(table.logOf('hello').log, /started\nhello from the job http:\/\/127\.0\.0\.1:1\/api\n--- .* finished/)
  assert.equal(fs.existsSync(path.join(dir, 'logs', 'hello.pid')), false)
})

test('a failure is shown with the run\'s last line, and written to the service\'s log', async () => {
  const dir = temp()
  const { table, job, lines } = make([{ name: 'broken', command: ['{node}', script(dir, 'broken.mjs', 'console.error("the engine did not answer"); process.exit(3)')], every: '1h' }], { dir })
  table.act({ action: 'run', name: 'broken' })
  assert.ok(await until(() => !job('broken').running))
  assert.equal(job('broken').lastOk, false)
  assert.equal(job('broken').lastError, 'Exit code 3: the engine did not answer')
  assert.equal(job('broken').failures, 1)
  assert.ok(lines.some((line) => line.includes('broken failed: Exit code 3')))
})

test('a job never overlaps itself', async () => {
  const dir = temp()
  const { table, job } = make([{ name: 'slow', command: ['{node}', script(dir, 'slow.mjs', 'setTimeout(() => {}, 600)')], every: '1s', first: '1s' }], { dir, force: 'on' })
  assert.equal(table.act({ action: 'run', name: 'slow' })[0], 200)
  const [status, body] = table.act({ action: 'run', name: 'slow' })
  assert.equal(status, 409)
  assert.match(body.error, /already running/)
  table.tick()
  assert.equal(job('slow').runs, 1)
  assert.ok(await until(() => !job('slow').running))
})

test('a run still going from before a restart is the run: a second is not started beside it', async () => {
  const dir = temp()
  // The run ends when the test says so, not after a fixed time: on a loaded PC a short fixed wait
  // could be over before the second timetable looked, and there would be no run left to find.
  const release = path.join(dir, 'release')
  const jobs = [{ name: 'long', command: ['{node}', script(dir, 'long.mjs', `import fs from 'node:fs'; const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(release)})) clearInterval(t) }, 50)`)], every: '1h' }]
  const first = make(jobs, { dir })
  first.table.act({ action: 'run', name: 'long' })
  // The service is restarted: a new timetable over the same folders, the old run left going.
  const second = make(jobs, { dir })
  const [status, body] = second.table.act({ action: 'run', name: 'long' })
  assert.equal(status, 409)
  assert.match(body.error, /still running from before the service restarted/)
  assert.equal(second.job('long').running, true)
  fs.writeFileSync(release, 'go')
  assert.ok(await until(() => !first.job('long').running, 30000))
  second.table.tick()
  assert.equal(second.job('long').running, false)
})

test('a run over its time limit is stopped and says so', async () => {
  const dir = temp()
  const { table, job } = make([{ name: 'stuck', command: ['{node}', script(dir, 'stuck.mjs', 'setTimeout(() => {}, 60000)')], every: '1h', limit: '1s' }], { dir })
  table.act({ action: 'run', name: 'stuck' })
  assert.ok(await until(() => !job('stuck').running, 6000))
  assert.equal(job('stuck').lastOk, false)
  assert.equal(job('stuck').lastError, 'Stopped after 1 second: over its time limit')
})

test('timers run on their times while the timetable is on, and not while it is off', async () => {
  const dir = temp()
  const counter = path.join(dir, 'count')
  const jobs = [{ name: 'tick', command: ['{node}', script(dir, 'tick.mjs', `import fs from 'node:fs'; fs.appendFileSync(${JSON.stringify(counter)}, 'x')`)], every: '1s', first: '1s' }]
  const { table, job } = make(jobs, { dir })
  assert.equal(table.state().state, 'on')
  table.start()
  assert.ok(job('tick').nextAt > Date.now())
  assert.ok(await until(() => fs.existsSync(counter) && fs.readFileSync(counter, 'utf8').length >= 2, 6000), 'ran twice')
  assert.equal(table.act({ action: 'off' })[1].state, 'off')
  await until(() => !job('tick').running)
  const before = fs.readFileSync(counter, 'utf8').length
  await new Promise((resolve) => setTimeout(resolve, 1300))
  assert.equal(fs.readFileSync(counter, 'utf8').length, before)
  await table.stop()
  // The choice is kept: the next start of the service finds it off.
  assert.equal(make(jobs, { dir }).table.state().state, 'off')
})

test('a yard\'s own jobs are laid over the tree\'s: the same name replaces, a new name is added', () => {
  const tree = [{ name: 'health', what: 'tree' }, { name: 'fetch', what: 'tree' }]
  const own = [{ name: 'report', what: 'mine' }, { name: 'fetch', what: 'mine' }]
  assert.deepEqual(withOwn(tree, own), [
    { name: 'health', what: 'tree', own: false }, { name: 'fetch', what: 'mine', own: true }, { name: 'report', what: 'mine', own: true },
  ])
  assert.deepEqual(withOwn(tree, []).map((job) => job.own), [false, false])
})

test('own helpers run from the yard\'s own folder, and are shown as its own', async () => {
  const dir = temp()
  const ownDir = path.join(dir, 'own')
  fs.mkdirSync(ownDir)
  fs.writeFileSync(path.join(ownDir, 'mine.mjs'), 'console.log("from my own folder")')
  fs.writeFileSync(path.join(ownDir, 'timetable.json'), JSON.stringify({ jobs: [
    { name: 'mine', what: 'A helper of this yard alone', command: ['{node}', '{own}/mine.mjs'], every: '1h' },
    { name: 'shared', what: 'This yard does it another way', command: ['{node}', '-e', 'console.log("own way")'], every: '2h' },
  ] }))
  const { table, job } = make([{ name: 'shared', what: 'The way that came with Botyard', command: ['{node}', '-e', '0'], every: '1h' }, { name: 'plain', command: ['{node}', '-e', '0'], every: '1h' }],
    { dir, ownFile: path.join(ownDir, 'timetable.json'), vars: { node: process.execPath, scripts: dir, repo: dir, own: ownDir } })
  assert.deepEqual(table.state().jobs.map((j) => [j.name, j.own]), [['shared', true], ['plain', false], ['mine', true]])
  assert.equal(job('shared').when, 'every 2 hours')
  assert.equal(job('mine').ready, true)
  table.act({ action: 'run', name: 'mine' })
  assert.ok(await until(() => !job('mine').running))
  assert.match(table.logOf('mine').log, /from my own folder/)
  fs.rmSync(path.join(ownDir, 'mine.mjs'))
  assert.equal(job('mine').notReady, 'mine.mjs is not there')
})

test('one mistake in a yard\'s own timetable leaves out that helper alone, and it is said where the owner looks', () => {
  const dir = temp()
  const ownFile = path.join(dir, 'own.json')
  const command = ['{node}', '-e', '0']
  fs.writeFileSync(ownFile, JSON.stringify({ jobs: [{ name: 'before', command, every: '1h' }, { name: 'restore', command, at: ':20' }, { name: 'after', command, at: '*:20' }] }))
  const { table } = make([{ name: 'plain', command, every: '1h' }], { dir, ownFile })
  const state = table.state()
  assert.equal(state.state, 'on')
  assert.deepEqual(state.jobs.map((j) => j.name), ['plain', 'before', 'after'])
  assert.match(state.ownProblem, /^1 helper of your own timetable .* is left out .* the others run\. Timetable job restore: ":20" is not a time/)
  assert.deepEqual(table.needs().map((n) => n.title), ['Your own helpers\' timetable has a mistake'])
})

test('an own timetable that cannot be read at all is said, and the helpers that came with Botyard still run', () => {
  const dir = temp()
  const ownFile = path.join(dir, 'own.json')
  fs.writeFileSync(ownFile, '{ "jobs": [')
  const { table } = make([{ name: 'plain', command: ['{node}', '-e', '0'], every: '1h' }], { dir, ownFile })
  assert.equal(table.state().state, 'on')
  assert.match(table.state().why, /Your own timetable .* could not be read, so only the helpers that came with Botyard are listed: /)
  assert.deepEqual(table.state().jobs.map((j) => j.name), ['plain'])
  // No own file at all is the usual case and nothing to say.
  assert.equal(make([{ name: 'plain', command: ['{node}', '-e', '0'], every: '1h' }], { dir: temp(), ownFile: path.join(dir, 'none.json') }).table.state().why, '')
  // The service's own flag beats the saved state of the whole timetable.
  assert.equal(make([{ name: 'plain', command: ['{node}', '-e', '0'], every: '1h' }], { dir: temp(), force: 'off' }).table.state().state, 'off')
})

test('one job can be turned off and on, and that is kept', () => {
  const dir = temp()
  const jobs = [{ name: 'a', command: ['{node}', '-e', '0'], every: '1m' }, { name: 'b', command: ['{node}', '-e', '0'], every: '1m', on: false }]
  const { table, job } = make(jobs, { dir })
  assert.equal(job('a').on, true)
  assert.equal(job('b').on, false)
  table.act({ action: 'off', name: 'a' })
  table.act({ action: 'on', name: 'b' })
  const again = make(jobs, { dir })
  assert.equal(again.job('a').on, false)
  assert.equal(again.job('b').on, true)
  assert.equal(table.act({ action: 'on', name: 'nobody' })[0], 404)
  assert.equal(table.act({ action: 'dance' })[0], 400)
  assert.equal(table.act({ action: 'run' })[0], 400)
})

test('a job whose script is not on this computer is shown as not ready and is not started', () => {
  const dir = temp()
  const { table, job } = make([
    { name: 'gone', command: ['{node}', '{scripts}/nowhere.py'], every: '1m' },
    { name: 'no-tool', command: ['a-tool-nobody-has', 'run'], every: '1m' },
    { name: 'no-keys', kind: 'keeper', command: ['{node}', '-e', '0'], envFile: '{repo}/tunnel.env' },
  ], { dir })
  assert.equal(job('gone').ready, false)
  assert.equal(job('gone').notReady, 'nowhere.py is not there')
  assert.equal(job('no-tool').notReady, 'a-tool-nobody-has is not installed')
  assert.equal(job('no-keys').notReady, 'Not set up on this computer yet')
  const [status, body] = table.act({ action: 'run', name: 'gone' })
  assert.equal(status, 409)
  assert.match(body.error, /gone was not started\. nowhere\.py is not there/)
})

test('a keeper is kept running: started again when it stops, and stopped with the service', async () => {
  const dir = temp()
  const starts = path.join(dir, 'starts')
  const { table, job } = make([{ name: 'server', kind: 'keeper', restart: '1s', command: ['{node}', script(dir, 'server.mjs', `import fs from 'node:fs'; fs.appendFileSync(${JSON.stringify(starts)}, 'x'); setTimeout(() => process.exit(fs.readFileSync(${JSON.stringify(starts)}, 'utf8').length === 1 ? 2 : 0), fs.readFileSync(${JSON.stringify(starts)}, 'utf8').length === 1 ? 50 : 60000)`)] }], { dir })
  table.start()
  assert.equal(job('server').when, 'always on')
  assert.ok(await until(() => fs.existsSync(starts) && fs.readFileSync(starts, 'utf8').length === 2, 8000), 'started again after it stopped')
  assert.equal(job('server').running, true)
  assert.equal(job('server').failures, 1)
  await table.stop()
  assert.equal(job('server').running, false)
  assert.equal(job('server').lastOk, true)
})

test('a time of day missed while the service was off is run at the next start, where the job asks', async () => {
  const dir = temp()
  const ran = path.join(dir, 'ran')
  const body = `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(ran)}, 'x')`
  const jobs = [
    { name: 'weekly', command: ['{node}', script(dir, 'weekly.mjs', body)], at: 'Mon 08:00', catchUp: true },
    { name: 'plain', command: ['{node}', script(dir, 'plain.mjs', 'process.exit(1)')], at: 'Mon 08:00' },
  ]
  const longAgo = Date.now() - 15 * 86_400_000
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ last: { weekly: { lastStart: longAgo }, plain: { lastStart: longAgo } } }))
  const { table, job } = make(jobs, { dir })
  table.start()
  assert.ok(await until(() => fs.existsSync(ran)), 'the missed run was made')
  assert.equal(job('plain').runs, 0)
  assert.ok(job('plain').nextAt > Date.now())
  await table.stop()
})

test('a log is kept short, cut at a line', () => {
  const file = path.join(temp(), 'a.log')
  fs.writeFileSync(file, Array.from({ length: 2000 }, (_, i) => `line ${i}`).join('\n') + '\n')
  trimLog(file, 4000, 1000)
  const text = fs.readFileSync(file, 'utf8')
  assert.ok(text.length <= 1100)
  assert.match(text, /^\(earlier output trimmed\)\nline \d+\n/)
  assert.match(text, /line 1999\n$/)
})

test('an environment file gives names and values, and a command is found the way a shell finds it', () => {
  const file = path.join(temp(), 'x.env')
  fs.writeFileSync(file, '# a note\nTUNNEL_TOKEN=abc=def\nexport NAME="two words"\n\nbad line\n')
  assert.deepEqual(readEnvFile(file), { TUNNEL_TOKEN: 'abc=def', NAME: 'two words' })
  assert.equal(findCommand(process.execPath), process.execPath)
  assert.equal(findCommand('a-tool-nobody-has'), null)
  assert.ok(findCommand('node', { PATH: path.dirname(process.execPath) }))
})

test('with no timetable in this process, the page is told so', () => {
  assert.equal(timetableState().state, 'off')
  assert.deepEqual(timetableState().jobs, [])
  assert.equal(timetableAct({ action: 'on' })[0], 409)
})

// ── a timer that fails tells once, then stops ──────────────────────────────────────

/** Run a job by hand and wait for its end. */
const runOnce = async (table, job, name) => {
  assert.equal(table.act({ action: 'run', name })[0], 200)
  assert.ok(await until(() => !job(name).running))
}

test('a failing timer tells once, is switched off after its failures in a row, and that is kept', async () => {
  const dir = temp()
  const notices = []
  const jobs = [{ name: 'broken', command: ['{node}', script(dir, 'broken.mjs', 'console.error("the store is locked"); process.exit(2)')], every: '1h', offAfter: 3 }]
  const { table, job, lines } = make(jobs, { dir, onNotice: (n) => notices.push(n) })
  await runOnce(table, job, 'broken')
  assert.equal(job('broken').failing, 1)
  assert.deepEqual(notices.map((n) => [n.timer, n.kind]), [['broken', 'first-failure']])
  assert.match(notices[0].text, /broken failed: Exit code 2: the store is locked/)
  assert.ok(lines.some((line) => line.includes('[timetable] notice: The helper broken failed')))
  await runOnce(table, job, 'broken')
  assert.equal(notices.length, 1, 'the second failure in a row says nothing new')
  assert.equal(job('broken').on, true)
  await runOnce(table, job, 'broken')
  const off = job('broken')
  assert.equal(off.failing, 3)
  assert.equal(off.on, false)
  assert.equal(off.offBy, 'failures')
  assert.ok(off.offSince > Date.now() - 60_000)
  assert.equal(off.offWhy, 'Exit code 2: the store is locked')
  assert.equal(off.nextAt, null)
  assert.deepEqual(notices.map((n) => n.kind), ['first-failure', 'switched-off'])
  assert.match(notices[1].text, /failed 3 times in a row and is switched off\. Last error: Exit code 2: the store is locked/)
  // Switched off means not run: the clock comes round and nothing starts.
  table.tick()
  assert.equal(job('broken').running, false)
  // Kept across a restart of the service, with the notices for other programs to read.
  const again = make(jobs, { dir })
  assert.equal(again.job('broken').on, false)
  assert.equal(again.job('broken').offBy, 'failures')
  assert.equal(again.job('broken').failing, 3)
  assert.deepEqual(again.table.state().notices.map((n) => [n.timer, n.kind]), [['broken', 'first-failure'], ['broken', 'switched-off']])
  // Turned on again: the count starts over, and the next failure tells again.
  again.table.act({ action: 'on', name: 'broken' })
  assert.equal(again.job('broken').on, true)
  assert.equal(again.job('broken').failing, 0)
  assert.equal(again.job('broken').offBy, '')
  const told = []
  const third = make(jobs, { dir, onNotice: (n) => told.push(n.kind) })
  await runOnce(third.table, third.job, 'broken')
  assert.deepEqual(told, ['first-failure'])
})

test('a timer switched off by its failures is tried again an hour later, then longer, and a good try turns it back on', async () => {
  const dir = temp()
  let clock = Date.now()
  const notices = []
  const flag = path.join(dir, 'broken.flag')
  fs.writeFileSync(flag, 'x')
  const body = `import fs from 'node:fs'; if (fs.existsSync(${JSON.stringify(flag)})) { console.error('still broken'); process.exit(2) }`
  const { table, job } = make([{ name: 'lands', command: ['{node}', script(dir, 'lands.mjs', body)], every: '1h', offAfter: 2 }], { dir, now: () => clock, onNotice: (n) => notices.push(n.kind) })
  await runOnce(table, job, 'lands')
  await runOnce(table, job, 'lands')
  assert.equal(job('lands').offBy, 'failures')
  // Not before the hour is up.
  clock += RETRY_FIRST_MS - 1000
  table.tick()
  assert.equal(job('lands').running, false)
  // An hour after: one try, still failing, so it stays off and waits two hours, saying nothing new.
  clock += 2000
  table.tick()
  assert.equal(job('lands').running, true)
  assert.ok(await until(() => !job('lands').running))
  assert.equal(job('lands').offBy, 'failures')
  assert.deepEqual(notices, ['first-failure', 'switched-off'])
  clock += RETRY_FIRST_MS + 1000
  table.tick()
  assert.equal(job('lands').running, false, 'the second try waits two hours')
  // Fixed meanwhile: the next try works and the timer is back on, with a notice.
  fs.rmSync(flag)
  clock += RETRY_FIRST_MS
  table.tick()
  assert.equal(job('lands').running, true)
  assert.ok(await until(() => !job('lands').running))
  assert.equal(job('lands').on, true)
  assert.equal(job('lands').offBy, '')
  assert.equal(job('lands').failing, 0)
  assert.deepEqual(notices, ['first-failure', 'switched-off', 'healed'])
  assert.deepEqual(helperNeeds({ stateFile: path.join(dir, 'state.json') }), [], 'nothing is left on Needs you')
  await table.stop()
})

test('helpers that failures stopped are tried at once when asked, without waiting the hour: a good try turns them back on', async () => {
  const dir = temp()
  let clock = Date.now()
  const notices = []
  const flag = path.join(dir, 'broken.flag')
  fs.writeFileSync(flag, 'x')
  const body = `import fs from 'node:fs'; if (fs.existsSync(${JSON.stringify(flag)})) { console.error('still broken'); process.exit(2) }`
  const jobs = [
    { name: 'lands', command: ['{node}', script(dir, 'lands.mjs', body)], every: '1h', offAfter: 2 },
    { name: 'fine', command: ['{node}', script(dir, 'fine.mjs', '')], every: '1h' },
  ]
  const { table, job } = make(jobs, { dir, now: () => clock, onNotice: (n) => notices.push(n.kind) })
  await runOnce(table, job, 'lands')
  await runOnce(table, job, 'lands')
  assert.equal(job('lands').offBy, 'failures')
  // What broke it is still there: asked to try, it is tried now, fails, and waits its two hours as before.
  assert.deepEqual(table.retryFailed(), ['lands'], 'only what failures stopped')
  table.tick()
  assert.equal(job('lands').running, true)
  assert.ok(await until(() => !job('lands').running))
  assert.equal(job('lands').offBy, 'failures')
  table.tick()
  assert.equal(job('lands').running, false, 'one try for one asking')
  clock += RETRY_FIRST_MS + 1000
  table.tick()
  assert.equal(job('lands').running, false, 'the next try by itself waits two hours')
  // Put right: asked again, it runs at once and is back on.
  fs.rmSync(flag)
  assert.deepEqual(table.retryFailed(), ['lands'])
  table.tick()
  assert.equal(job('lands').running, true)
  assert.ok(await until(() => !job('lands').running))
  assert.equal(job('lands').on, true)
  assert.equal(job('lands').offBy, '')
  assert.deepEqual(notices, ['first-failure', 'switched-off', 'healed'])
  assert.deepEqual(table.retryFailed(), [], 'nothing is stopped now')
  await table.stop()
})

test('a run that stops on a guard\'s 429 is told to wait, not a failure, so it is never switched off for it', async () => {
  const dir = temp()
  const notices = []
  const body = 'console.error("urllib.error.HTTPError: HTTP Error 429: Too Many Requests"); process.exit(1)'
  const { table, job } = make([{ name: 'digest', command: ['{node}', script(dir, 'digest.mjs', body)], every: '1h', offAfter: 2 }], { dir, onNotice: (n) => notices.push(n.kind) })
  await runOnce(table, job, 'digest')
  await runOnce(table, job, 'digest')
  assert.equal(job('digest').failing, 0)
  assert.equal(job('digest').on, true)
  assert.deepEqual(notices, [])
  await table.stop()
})

test('the wait before a switched-off timer is tried doubles, and stops at eight hours', () => {
  assert.equal(retryAt({ since: 0 }), RETRY_FIRST_MS)
  assert.equal(retryAt({ since: 0, tries: 1 }), 2 * RETRY_FIRST_MS)
  assert.equal(retryAt({ since: 0, tries: 2 }), 4 * RETRY_FIRST_MS)
  assert.equal(retryAt({ since: 0, tries: 9 }), RETRY_MAX_MS)
})

test('a check that finds something is not a failing timer: it tells once, keeps running, and is never switched off', async () => {
  const dir = temp()
  const notices = []
  const flag = path.join(dir, 'fault')
  fs.writeFileSync(flag, 'x')
  const body = `import fs from 'node:fs'; if (fs.existsSync(${JSON.stringify(flag)})) { console.log('folders: 2 fault(s)'); process.exit(1) } if (fs.existsSync(${JSON.stringify(flag + '-crash')})) { console.error('it broke'); process.exit(2) }`
  const jobs = [{ name: 'looks', command: ['{node}', script(dir, 'looks.mjs', body)], every: '1h', offAfter: 2, check: true }]
  const { table, job } = make(jobs, { dir, onNotice: (n) => notices.push(n) })
  for (let i = 0; i < 4; i++) await runOnce(table, job, 'looks')
  const found = job('looks')
  assert.equal(found.check, true)
  assert.equal(found.found, 'folders: 2 fault(s)')
  assert.equal(found.lastOk, true, 'the check ran')
  assert.equal(found.failing, 0)
  assert.equal(found.on, true, 'four findings in a row, off after 2: still on')
  assert.deepEqual(notices.map((n) => [n.timer, n.kind]), [['looks', 'found']], 'told once, not every hour')
  assert.match(notices[0].text, /The check looks found something: folders: 2 fault\(s\)/)
  // Kept across a restart, so the same finding is not told again.
  const again = make(jobs, { dir, onNotice: (n) => notices.push(n) })
  assert.equal(again.job('looks').found, 'folders: 2 fault(s)')
  await runOnce(again.table, again.job, 'looks')
  assert.equal(notices.length, 1)
  // Clean again: nothing found; a new finding after that tells again.
  fs.rmSync(flag)
  await runOnce(again.table, again.job, 'looks')
  assert.equal(again.job('looks').found, '')
  fs.writeFileSync(flag, 'x')
  await runOnce(again.table, again.job, 'looks')
  assert.deepEqual(notices.map((n) => n.kind), ['found', 'found'])
  // Any other exit is the check itself not working: that is a failure, counted and switched off as any timer's.
  fs.rmSync(flag)
  fs.writeFileSync(flag + '-crash', 'x')
  await runOnce(again.table, again.job, 'looks')
  await runOnce(again.table, again.job, 'looks')
  assert.equal(again.job('looks').on, false)
  assert.equal(again.job('looks').offBy, 'failures')
})

test('a check that crashes with exit code 1 is a failure, not a finding', async () => {
  const dir = temp()
  const notices = []
  const body = `console.error('Traceback (most recent call last):\\n  File "x.py", line 3\\nKeyError: 1'); process.exit(1)`
  const { table, job } = make([{ name: 'looks', command: ['{node}', script(dir, 'looks.mjs', body)], every: '1h', check: true }], { dir, onNotice: (n) => notices.push(n.kind) })
  await runOnce(table, job, 'looks')
  assert.equal(job('looks').lastOk, false)
  assert.equal(job('looks').found, '')
  assert.equal(job('looks').failing, 1)
  assert.deepEqual(notices, ['first-failure'])
})

test('"check" is read from the data file: timers only, off unless said', () => {
  const dir = temp()
  const write = (jobs) => { const f = path.join(dir, `t${Math.random()}.json`); fs.writeFileSync(f, JSON.stringify({ jobs })); return f }
  assert.equal(readTimetable(write([{ name: 'a', command: ['x'], every: '1m' }]))[0].check, false)
  assert.equal(readTimetable(write([{ name: 'a', command: ['x'], every: '1m', check: true }]))[0].check, true)
  assert.throws(() => readTimetable(write([{ name: 'a', kind: 'keeper', command: ['x'], check: true }])), /only a timer can be a check/)
})

test('a good run starts the count over, and offAfter 0 never switches a timer off', async () => {
  const dir = temp()
  const flag = path.join(dir, 'fail')
  const notices = []
  const body = `import fs from 'node:fs'; process.exit(fs.existsSync(${JSON.stringify(flag)}) ? 1 : 0)`
  const { table, job } = make([{ name: 'flaky', command: ['{node}', script(dir, 'flaky.mjs', body)], every: '1h', offAfter: 0 }], { dir, onNotice: (n) => notices.push(n.kind) })
  fs.writeFileSync(flag, '')
  for (let n = 0; n < 4; n++) await runOnce(table, job, 'flaky')
  assert.equal(job('flaky').failing, 4)
  assert.equal(job('flaky').on, true)
  assert.equal(job('flaky').offAfter, 0)
  assert.deepEqual(notices, ['first-failure'])
  fs.rmSync(flag)
  await runOnce(table, job, 'flaky')
  assert.equal(job('flaky').failing, 0)
  fs.writeFileSync(flag, '')
  await runOnce(table, job, 'flaky')
  assert.deepEqual(notices, ['first-failure', 'first-failure'], 'the first failure after a good run tells again')
})

test('a timer turned off by hand says so, and is not taken for one switched off after failures', () => {
  const { table, job } = make([{ name: 'a', command: ['{node}', '-e', '0'], every: '1m' }, { name: 'b', command: ['{node}', '-e', '0'], every: '1m', on: false }])
  table.act({ action: 'off', name: 'a' })
  assert.equal(job('a').offBy, 'hand')
  assert.ok(job('a').offSince)
  assert.equal(job('b').offBy, 'file')
  assert.equal(job('a').offWhy, '')
})

test('offAfter is read from the data file: 10 unless said, a whole number, never on a keeper', () => {
  const dir = temp()
  const write = (jobs) => { fs.writeFileSync(path.join(dir, 't.json'), JSON.stringify({ jobs })); return path.join(dir, 't.json') }
  assert.equal(DEFAULT_OFF_AFTER, 10)
  assert.equal(readTimetable(write([{ name: 'a', command: ['x'], every: '1m' }]))[0].offAfter, 10)
  assert.equal(readTimetable(write([{ name: 'a', command: ['x'], every: '1m', offAfter: 0 }]))[0].offAfter, 0)
  assert.throws(() => readTimetable(write([{ name: 'a', command: ['x'], every: '1m', offAfter: -1 }])), /job a: "offAfter" must be a whole number/)
  assert.throws(() => readTimetable(write([{ name: 'a', command: ['x'], every: '1m', offAfter: '3' }])), /"offAfter" must be a whole number/)
  assert.equal(readTimetable(write([{ name: 'k', kind: 'keeper', command: ['x'], offAfter: 1 }]))[0].offAfter, undefined)
})

test('a keeper that keeps falling over is never switched off, and tells once', async () => {
  const dir = temp()
  let clock = Date.now()
  const notices = []
  const { table, job } = make([{ name: 'server', kind: 'keeper', restart: '1s', offAfter: 1, command: ['{node}', script(dir, 'falls.mjs', 'process.exit(4)')] }], { dir, now: () => clock, onNotice: (n) => notices.push(n) })
  table.act({ action: 'on', name: 'server' })
  for (let fall = 1; fall <= 5; fall++) {
    clock += 10 * 60_000
    table.tick()
    assert.ok(await until(() => !job('server').running), `fall ${fall}`)
    // Each fall is within a minute of its start by this clock.
    assert.equal(job('server').on, true)
  }
  assert.equal(job('server').offBy, '')
  assert.equal(job('server').offAfter, null)
  assert.equal(job('server').failing, 5)
  assert.deepEqual(notices.map((n) => n.kind), ['first-failure'])
  assert.match(notices[0].text, /server keeps stopping: it stopped 3 times in a row/)
  await table.stop()
})

test('the notices still true are listed for "Needs you", from the state file alone', async () => {
  const dir = temp()
  const stateFile = path.join(dir, 'state.json')
  assert.deepEqual(helperNeeds({ stateFile }), [], 'no state file: nothing to say')
  const jobs = [
    { name: 'broken', command: ['{node}', script(dir, 'broken.mjs', 'process.exit(1)')], every: '1h', offAfter: 2 },
    { name: 'shaky', command: ['{node}', script(dir, 'shaky.mjs', 'process.exit(1)')], every: '1h' },
  ]
  const { table, job } = make(jobs, { dir })
  await runOnce(table, job, 'broken')
  await runOnce(table, job, 'broken')
  await runOnce(table, job, 'shaky')
  const needs = helperNeeds({ stateFile })
  assert.equal(needs.length, 2)
  assert.ok(needs.every((n) => n.kind === 'failed' && n.id === ''))
  assert.match(needs[0].title, /^The helper broken was switched off at \d\d:\d\d on \d+ \w{3}$/)
  assert.match(needs[0].detail, /failed 2 times in a row and is switched off/)
  assert.match(needs[1].title, /^The helper shaky failed at /)
  // The running timetable gives the same list from what it holds.
  assert.deepEqual(table.needs(), needs)
  // Turned on again, the switched-off one is no longer news; a good run ends the other.
  table.act({ action: 'on', name: 'broken' })
  assert.deepEqual(helperNeeds({ stateFile }).map((n) => n.title.split(' ')[2]), ['shaky'])
  assert.deepEqual(table.needs().map((n) => n.title.split(' ')[2]), ['shaky'])
  // A process with no timetable of its own has nothing to add.
  assert.deepEqual(helperNeeds(), [])
})
