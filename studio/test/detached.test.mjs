/**
 * Jobs a run starts to outlive it (detached.mjs). A request is read with care, the job is started in the run's own
 * sandbox in a scope of its own with a time cap, and in a real sandboxed run a job handed over with botyard-detach
 * finishes after the run has ended, where one started with setsid inside the run does not (a wait registered for such a
 * job is dead, and the job sits until a scan finds that out).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bounded, canBound, endUnit, unitSweeper } from '../server/engine/boundary.mjs'
import { DETACHED_HARD_MAX_SEC, DETACHED_MAX_SEC, DETACH_FOLDER, MOST_PER_RUN, detachedStart, detachedSweeper, detachedUnit, makeDetacher, readRequest, runOfDetached, runningSeconds, unanswered, wordsIn } from '../server/engine/detached.mjs'
import { GRACE_MS, inDetachedScope, stopLeftovers } from '../server/engine/leftovers.mjs'
import { sandboxHealth, sandboxSettings } from '../server/engine/sandbox.mjs'
import { readAll } from '../server/lib/heavy.mjs'
import { openStore } from '../server/engine/store.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const keeper = path.join(here, '..', 'server', 'engine', 'run-one.mjs')
const detachPy = path.join(here, '..', '..', 'crew', 'detach.py')

test('a request is only its shape: a list of words, a full folder, a full output path or none', () => {
  assert.deepEqual(readRequest('{"argv":["bash","-c","x"],"cwd":"/w/t/","out":"/w/t/tmp/job.log"}'), { argv: ['bash', '-c', 'x'], cwd: '/w/t', out: '/w/t/tmp/job.log' })
  assert.deepEqual(readRequest('{"argv":["make"],"cwd":"/w"}'), { argv: ['make'], cwd: '/w', out: '' })
  assert.match(readRequest('not json').why, /not JSON/)
  assert.match(readRequest('{"argv":"make","cwd":"/w"}').why, /argv/)
  assert.match(readRequest('{"argv":[],"cwd":"/w"}').why, /argv/)
  assert.match(readRequest('{"argv":["make",3],"cwd":"/w"}').why, /argv/)
  assert.match(readRequest('{"argv":["make"],"cwd":"w"}').why, /cwd/)
  assert.match(readRequest('{"argv":["make"],"cwd":"/w","out":"log.txt"}').why, /out/)
})

test('the job is started in the run\'s own sandbox, in its folder, in a scope of its own with a time cap', () => {
  assert.deepEqual(wordsIn(['--ro-bind', '/', '/', '--chdir', '/w/tree'], '/w/tree/sub'), ['--ro-bind', '/', '/', '--chdir', '/w/tree/sub'])
  assert.deepEqual(wordsIn(['--ro-bind', '/', '/'], '/w'), ['--ro-bind', '/', '/', '--chdir', '/w'])
  const plan = { words: ['--ro-bind', '/', '/', '--unshare-pid', '--chdir', '/w/tree'], hidden: [] }
  const req = { argv: ['bash', '-c', 'make; touch tmp/job.done'], cwd: '/w/tree', out: '/w/tree/tmp/job.log' }
  const got = detachedStart(req, { runId: 'r-1', n: 2, plan, limits: { memoryMax: 1024 }, can: { ok: true }, bwrap: '/usr/bin/bwrap' })
  assert.equal(got.command, 'systemd-run')
  assert.equal(got.unit, 'botyard-detached-r-1-2.scope')
  assert.ok(got.args.includes('--unit=botyard-detached-r-1-2.scope'))
  assert.equal(DETACHED_HARD_MAX_SEC, 24 * 3600)
  assert.ok(got.args.includes(`RuntimeMaxSec=${DETACHED_HARD_MAX_SEC}`), 'systemd holds only the hard cap: the queue is inside the scope')
  assert.ok(got.args.includes('MemoryMax=1024'))
  const rest = got.args.slice(got.args.indexOf('/usr/bin/bwrap'))
  assert.deepEqual(rest.slice(0, 8), ['/usr/bin/bwrap', '--ro-bind', '/', '/', '--unshare-pid', '--chdir', '/w/tree', '--'])
  // The output is opened by a shell inside the sandbox, so the job writes only where the run could.
  assert.deepEqual(rest.slice(8), ['/bin/sh', '-c', 'exec "$@" >>"$0" 2>&1', '/w/tree/tmp/job.log', 'bash', '-c', 'make; touch tmp/job.done'])
  assert.equal(detachedStart({ ...req, out: '' }, { runId: 'r', n: 1, plan, can: { ok: false }, bwrap: '/usr/bin/bwrap' }).args.at(-3), 'bash', 'no output file: the command as given')
  assert.equal(runOfDetached(detachedUnit('2b6e-77', 3)), '2b6e-77')
  assert.equal(runOfDetached('botyard-detached-4512.scope'), '', "detach.py's own older scopes are not a run's")
  assert.equal(bounded('x', [], { runId: 'r', can: { ok: true }, bwrap: '' }).unit, 'botyard-run-r.scope', 'a run keeps its own scope name')
})

test('a job that ends by itself leaves its exit code beside its request; one stopped from outside leaves none', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'detach-exit-'))
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'detach-exit-log-'))
  const spawned = []
  const spawn = (cmd, args, opts) => { spawned.push({ cmd, args, opts }); return { pid: 4100, on() {}, unref() {} } }
  const seen = []
  const d = makeDetacher({ dir, runId: 'r1', env: { PATH: '/bin' }, logDir, spawn, start: (req, n) => { seen.push(req); return { command: 'run', args: [], unit: `u${n}` } } })
  fs.writeFileSync(path.join(dir, '1.json'), JSON.stringify({ argv: ['make'], cwd: dir }))
  d.poll()
  assert.equal(seen[0].exitFile, path.join(dir, '1.exit'), 'the exit file is beside the request')
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '1.started'), 'utf8')).exitFile, path.join(dir, '1.exit'), 'and the answer names it, for the wait')
  // The words the job is started with, run for real by the shell (without the sandbox around them).
  const plan = { words: ['--chdir', dir], hidden: [] }
  const runIt = (req) => {
    const got = detachedStart(req, { runId: 'r1', n: 1, plan, can: { ok: false }, bwrap: '/usr/bin/bwrap' })
    const words = got.args.slice(got.args.indexOf('--') + 1)
    return spawnSync(words[0], words.slice(1), { cwd: dir, encoding: 'utf8' })
  }
  const out = path.join(dir, 'job.log')
  const ran = runIt({ argv: ['sh', '-c', 'echo said; exit 3'], cwd: dir, out, exitFile: path.join(dir, 'a.exit') })
  assert.equal(ran.status, 3, 'the job\'s own exit code is kept')
  assert.equal(fs.readFileSync(path.join(dir, 'a.exit'), 'utf8').trim(), '3')
  assert.equal(fs.readFileSync(out, 'utf8'), 'said\n', 'its output still goes to the caller\'s file')
  runIt({ argv: ['sh', '-c', 'echo quiet'], cwd: dir, out: '', exitFile: path.join(dir, 'b.exit') })
  assert.equal(fs.readFileSync(path.join(dir, 'b.exit'), 'utf8').trim(), '0', 'no output file: still an exit code')
  runIt({ argv: ['sh', '-c', 'kill -9 $PPID'], cwd: dir, out: '', exitFile: path.join(dir, 'c.exit') })
  assert.equal(fs.existsSync(path.join(dir, 'c.exit')), false, 'killed from outside: no exit code, so the wait says it was stopped')
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(logDir, { recursive: true, force: true })
})

test('the keeper answers each request once: started, or refused with the reason; never more than its share', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'detach-'))
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'detach-log-'))
  const put = (name, body) => fs.writeFileSync(path.join(dir, `${name}.json`), typeof body === 'string' ? body : JSON.stringify(body))
  const spawned = []
  const spawn = (cmd, args, opts) => { spawned.push({ cmd, args, opts }); return { pid: 4000 + spawned.length, on() {}, unref() {} } }
  const d = makeDetacher({ dir, runId: 'r1', env: { PATH: '/bin', BOTYARD_DETACH_DIR: dir }, logDir, spawn, start: (req, n) => ({ command: 'run', args: [String(n), ...req.argv], unit: `u${n}` }) })
  put('1', { argv: ['make'], cwd: dir })
  put('2', 'garbage')
  put('3', { argv: ['make'], cwd: path.join(dir, 'gone') })
  fs.writeFileSync(path.join(dir, '4.json.tmp'), '{}')
  const did = d.poll()
  assert.equal(did.length, 3)
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '1.started'), 'utf8')).unit, 'u1')
  assert.match(JSON.parse(fs.readFileSync(path.join(dir, '2.refused'), 'utf8')).why, /not JSON/)
  assert.match(JSON.parse(fs.readFileSync(path.join(dir, '3.refused'), 'utf8')).why, /not there/)
  assert.deepEqual(d.poll(), [], 'each request is answered once')
  assert.deepEqual(unanswered(dir), [])
  // The job gets the run's environment, marked as detached, without the way to ask for more.
  assert.equal(spawned[0].opts.env.BOTYARD_DETACHED, '1')
  assert.equal(spawned[0].opts.env.BOTYARD_DETACH_DIR, undefined)
  assert.equal(spawned[0].opts.env.BOTYARD_DETACH_STATE, path.join(dir, '1.state'), 'where it says whether it waits, beside its answer')
  assert.equal(spawned[0].opts.detached, true)
  for (let i = 0; i < MOST_PER_RUN + 1; i += 1) put(`9${i}`, { argv: ['make'], cwd: dir })
  const more = d.poll()
  assert.equal(more.filter((x) => x.refused).length, 2, `at most ${MOST_PER_RUN} a run`)
  assert.equal(d.units.length, MOST_PER_RUN)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(logDir, { recursive: true, force: true })
})

test('the leftover sweep, reading real processes from /proc, spares a detached job and stops a plain leftover', async () => {
  // A test that feeds the sweep processes with the mark already set can pass while the real /proc
  // read (lib/heavy.mjs readProcess) drops every variable but its tags, and detached jobs are stopped soon
  // after their runs end. Here both processes are real, and the sweep reads them as it does in the yard.
  if (process.platform !== 'linux') return
  const NOW = Date.now()
  const store = openStore(':memory:')
  const runId = `ended-${process.pid}-${NOW}`
  store.put('runs', { id: runId, companyId: 'co', agentId: 'b', issueId: 'j9', status: 'succeeded', createdAt: new Date(NOW - 7_200_000).toISOString(), updatedAt: new Date(NOW).toISOString(), finishedAt: new Date(NOW - GRACE_MS - 60_000).toISOString() })
  // The plain leftover carries no detached mark, even when this suite itself runs inside a detached job (whose environment has one).
  const plainEnv = { ...process.env }
  delete plainEnv.BOTYARD_DETACHED
  const start = (extra) => spawn('sleep', ['30'], { env: { ...plainEnv, BOTYARD_RUN_ID: runId, ...extra }, stdio: 'ignore' })
  const plain = start({})
  const detached = start({ BOTYARD_DETACHED: '1' })
  try {
    await new Promise((r) => setTimeout(r, 150))
    const sent = []
    // A suite run inside a detached job's own scope (botyard-detach) has that scope on its children too: leave it out of the reading.
    const ownScopes = new Set(fs.readFileSync('/proc/self/cgroup', 'utf8').split('\n').flatMap((l) => l.split('/')).filter((part) => part.endsWith('.scope')))
    const detachedScope = (pid) => inDetachedScope(pid, { read: (file) => fs.readFileSync(file, 'utf8').split('\n').filter((l) => !l.split('/').some((part) => ownScopes.has(part))).join('\n') })
    stopLeftovers(store, { processes: readAll(), now: NOW, told: new Map(), kill: (pid, sig) => sent.push([pid, sig]), self: process.pid, detachedScope })
    const mine = sent.filter(([pid]) => pid === plain.pid || pid === detached.pid)
    assert.deepEqual(mine, [[plain.pid, 'SIGTERM']], 'only the plain leftover is stopped; the detached job keeps its time')
  } finally {
    plain.kill('SIGKILL')
    detached.kill('SIGKILL')
  }
})

test('a process in a real detached scope is never stopped by the sweep, even with its environment mark gone', async (t) => {
  // The scope is the mark a job cannot drop: `env -i`, a tool that cleans its environment, or a reader that keeps only
  // some variables all lose BOTYARD_DETACHED, but systemd keeps the process in its scope.
  if (!canBound().ok) return t.skip('no systemd user manager here')
  const NOW = Date.now()
  const store = openStore(':memory:')
  const runId = `ended-scope-${process.pid}-${NOW}`
  store.put('runs', { id: runId, companyId: 'co', agentId: 'b', issueId: 'j9', status: 'succeeded', createdAt: new Date(NOW - 7_200_000).toISOString(), updatedAt: new Date(NOW).toISOString(), finishedAt: new Date(NOW - GRACE_MS - 60_000).toISOString() })
  const env = { ...process.env, BOTYARD_RUN_ID: runId }
  delete env.BOTYARD_DETACHED
  const unit = detachedUnit(`scope-test-${process.pid}-${NOW}`, 1)
  const scoped = spawn('systemd-run', ['--user', '--scope', '--quiet', '--collect', `--unit=${unit}`, '--', 'sleep', '30'], { env, stdio: 'ignore' })
  const plain = spawn('sleep', ['30'], { env, stdio: 'ignore' })
  try {
    let pid = 0
    for (let i = 0; i < 40 && !pid; i += 1) {
      await new Promise((r) => setTimeout(r, 100))
      // systemd-run --scope becomes the job itself once its scope is made: the same pid, now in the scope
      pid = readAll().get(scoped.pid)?.env.BOTYARD_RUN_ID === runId && inDetachedScope(scoped.pid) ? scoped.pid : 0
    }
    assert.ok(pid, `the job is running in ${unit}`)
    assert.equal(readAll().get(pid).env.BOTYARD_DETACHED, undefined, 'its environment carries no detached mark')
    const sent = []
    stopLeftovers(store, { processes: readAll(), now: NOW, told: new Map(), kill: (p, sig) => sent.push([p, sig]), self: process.pid })
    const mine = sent.filter(([p]) => p === pid || p === plain.pid)
    assert.deepEqual(mine, [[plain.pid, 'SIGTERM']], 'the plain leftover is stopped; the job in the detached scope is not')
  } finally {
    plain.kill('SIGKILL')
    spawnSync('systemctl', ['--user', 'kill', '--signal=SIGKILL', unit], { stdio: 'ignore' })
    scoped.kill('SIGKILL')
  }
})

test('a detached job is not a leftover until its time cap, and its scope ends once its job is closed', async () => {
  const NOW = Date.parse('2026-12-09T12:00:00Z')
  const store = openStore(':memory:')
  store.put('runs', { id: 'old', companyId: 'co', agentId: 'b', issueId: 'j1', status: 'succeeded', createdAt: new Date(NOW - 7_200_000).toISOString(), updatedAt: new Date(NOW).toISOString(), finishedAt: new Date(NOW - GRACE_MS - 60_000).toISOString() })
  const processes = new Map([
    [1, { pid: 1, cmd: ['/usr/bin/node', 'x'], env: { BOTYARD_RUN_ID: 'old' } }],
    [2, { pid: 2, cmd: ['/usr/bin/python3', '-m', 'pytest'], env: { BOTYARD_RUN_ID: 'old', BOTYARD_DETACHED: '1' } }],
  ])
  const sent = []
  stopLeftovers(store, { processes, now: NOW, told: new Map(), kill: (pid, sig) => sent.push([pid, sig]), self: 99, detachedScope: () => false })
  assert.deepEqual(sent, [[1, 'SIGTERM']], 'the run\'s own leftover is stopped, its detached job is not')
  stopLeftovers(store, { processes, now: NOW + DETACHED_MAX_SEC * 1000, told: new Map(), kill: (pid, sig) => sent.push([pid, sig]), self: 99, detachedScope: () => false })
  assert.deepEqual(sent.at(-1), [2, 'SIGTERM'], 'past its cap it is stopped too')

  store.put('jobs', { id: 'j1', companyId: 'co', identifier: 'T-1', title: 't', status: 'in_progress', createdAt: '2026-12-09T10:00:00Z', updatedAt: '2026-12-09T10:00:00Z' })
  const ended = []
  const sweep = unitSweeper({ every: 0, platform: 'linux' })
  const opts = { now: NOW, list: async () => [], detached: async () => [{ unit: detachedUnit('old', 1), runId: 'old' }], end: async (u) => ended.push(u) }
  await sweep(store, opts)
  assert.deepEqual(ended, [], 'its job is open: it keeps running')
  store.put('jobs', { id: 'j1', companyId: 'co', identifier: 'T-1', title: 't', status: 'cancelled', createdAt: '2026-12-09T10:00:00Z', updatedAt: '2026-12-09T11:00:00Z' })
  await sweep(store, { ...opts, now: NOW + 1 })
  assert.deepEqual(ended, ['botyard-detached-old-1.scope'])
})

// ── the real thing ──────────────────────────────────────────────────────────────────

const box = process.platform === 'linux' ? sandboxHealth({ run: spawnSync }) : { ok: false }
const scoped = canBound()
const python = spawnSync('python3', ['--version']).status === 0

test('in a sandboxed run, a job handed over with botyard-detach finishes after the run ends; one started with setsid does not', { skip: box.ok && scoped.ok && python ? false : 'needs bubblewrap, systemd user scopes and python3' }, async () => {
  const base = path.join(os.homedir(), '.cache')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(base, 'botyard-detach-test-')))
  const home = path.join(dir, 'home')
  const tree = path.join(dir, 'tree')
  for (const d of [home, tree, path.join(tree, 'tmp'), path.join(home, '.botyard', 'runs', 'r1')]) fs.mkdirSync(d, { recursive: true })
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'detach-run-'))
  const tool = path.join(dir, 'tool.sh')
  fs.writeFileSync(tool, `#!/bin/sh
setsid nohup sh -c 'sleep 2; touch tmp/plain.done' > /dev/null 2>&1 &
python3 ${detachPy} sh -c 'sleep 2; echo ran; touch tmp/kept.done' > tmp/job.log 2>&1
echo "detach=$?"
python3 ${detachPy} --check
`, { mode: 0o755 })
  const runId = `detach-test-${process.pid}`
  const spec = {
    runId, command: tool, args: [], cwd: tree,
    env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: home, TMPDIR: scratch, LANG: 'C.UTF-8', XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS },
    logFile: path.join(dir, 'run.log'), resultFile: path.join(home, '.botyard', 'runs', 'r1', 'result.json'), pidFile: path.join(dir, 'pid.json'),
    timeoutSec: 60, graceSec: 2, limits: { endGraceSec: 0 },
    sandbox: { ...sandboxSettings({}), adapterType: 'claude_local', dataDir: path.join(home, '.botyard') },
  }
  for (const key of Object.keys(spec.env)) if (spec.env[key] === undefined) delete spec.env[key]
  const specFile = path.join(dir, 'spec.json')
  fs.writeFileSync(specFile, JSON.stringify(spec))
  const child = spawn(process.execPath, [keeper, specFile], { stdio: 'ignore' })
  await new Promise((resolve) => child.on('close', resolve))
  const result = JSON.parse(fs.readFileSync(spec.resultFile, 'utf8'))
  assert.equal(result.exitCode, 0)
  assert.match(result.sandbox, /^Sandboxed by bubblewrap/)
  const out = fs.readFileSync(spec.logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const said = out.filter((e) => e.stream === 'stdout').map((e) => e.chunk).join('')
  assert.match(said, /detach=0/)
  assert.match(said, /^free$/m, 'inside the run, botyard-detach --check says the run\'s end leaves such a job alone')
  // The run is over and its scope is gone: the job it handed over is still working, and finishes.
  const end = Date.now() + 15_000
  while (Date.now() < end && !fs.existsSync(path.join(tree, 'tmp', 'kept.done'))) await new Promise((r) => setTimeout(r, 200))
  assert.ok(fs.existsSync(path.join(tree, 'tmp', 'kept.done')), 'the detached job wrote its done file after the run')
  assert.match(fs.readFileSync(path.join(tree, 'tmp', 'job.log'), 'utf8'), /ran/, 'its output went where the caller\'s did')
  assert.ok(!fs.existsSync(path.join(tree, 'tmp', 'plain.done')), 'the job started with setsid inside the run ended with it')
  const started = fs.readdirSync(path.join(scratch, DETACH_FOLDER)).filter((f) => f.endsWith('.started'))
  assert.equal(started.length, 1)
  assert.equal(JSON.parse(fs.readFileSync(path.join(scratch, DETACH_FOLDER, started[0]), 'utf8')).unit, detachedUnit(runId, 1))
  await endUnit(detachedUnit(runId, 1)).catch(() => 0)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(scratch, { recursive: true, force: true })
})

// ── the time limit counts running, not queueing ─────────────────────────────────────

const H = 3600
const T0 = 1_800_000_000 // the second the job started

/** A yard with one ended run whose detached job has answered; systemctl is a stand-in that says what it is told. */
function timed(t, { state = null, since = T0, active = 'active' } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'detach-time-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const dataDir = path.join(tmp, 'data')
  const scratch = path.join(tmp, 'botyard-run-LH-1-abc')
  const folder = path.join(scratch, DETACH_FOLDER)
  fs.mkdirSync(folder, { recursive: true })
  fs.mkdirSync(path.join(dataDir, 'runs', 'r1'), { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'runs', 'r1', 'spec.json'), JSON.stringify({ env: { TMPDIR: scratch } }))
  const unit = detachedUnit('r1', 1)
  fs.writeFileSync(path.join(folder, '7.started'), JSON.stringify({ unit, at: new Date(T0 * 1000).toISOString() }))
  const stateFile = path.join(folder, '7.state')
  if (state !== null) fs.writeFileSync(stateFile, state)
  const store = openStore(':memory:')
  store.put('runs', { id: 'r1', companyId: 'co', agentId: 'b', issueId: 'j1', status: 'succeeded', createdAt: new Date(T0 * 1000).toISOString(), updatedAt: new Date(T0 * 1000).toISOString() })
  const ended = []
  const run = async (cmd, words) => {
    assert.equal(cmd, 'systemctl')
    if (words.includes('list-units')) return { ok: true, out: `${unit} loaded active running A job\nbotyard-detached-other-1.scope loaded active running A job\n` }
    assert.equal(words.at(-1), unit, 'only a run this yard knows is asked about')
    return since === null ? { ok: false, out: '' } : { ok: true, out: `ActiveState=${active}\nActiveEnterTimestamp=@${since}\n` }
  }
  const sweep = (sweeper, after) => sweeper(store, { dataDir, tmp, now: (T0 + after) * 1000, run, end: async (u) => ended.push(u) })
  return { sweep, ended, unit, folder, stateFile }
}

const fresh = () => detachedSweeper({ every: 0, platform: 'linux' })

test('five hours queued and then two running is left alone', async (t) => {
  const y = timed(t, { state: `queued ${T0}\nrunning ${T0 + 5 * H}\n` })
  await y.sweep(fresh(), 7 * H)
  assert.deepEqual(y.ended, [])
  await y.sweep(fresh(), 11 * H)
  assert.deepEqual(y.ended, [y.unit], 'and ended once it has run six')
})

test('six hours of running in two pieces with a queue between is ended, once, also by a restarted engine', async (t) => {
  const y = timed(t, { state: `running ${T0}\nqueued ${T0 + 3 * H}\nrunning ${T0 + 8 * H}\n` })
  const sweeper = fresh()
  await y.sweep(sweeper, 11 * H - 1)
  assert.deepEqual(y.ended, [], 'a second short of six hours')
  await y.sweep(sweeper, 11 * H)
  await y.sweep(sweeper, 11 * H + 60)
  assert.deepEqual(y.ended, [y.unit], 'by its unit name, once')
  await y.sweep(fresh(), 11 * H + 120)
  assert.deepEqual(y.ended, [y.unit, y.unit], 'a new engine reads the same files and reaches the same answer')
})

test('no state file, or one the job deleted, counts from the start', async (t) => {
  const y = timed(t)
  await y.sweep(fresh(), 6 * H - 1)
  assert.deepEqual(y.ended, [])
  await y.sweep(fresh(), 6 * H)
  assert.deepEqual(y.ended, [y.unit])
  const gone = timed(t, { state: `queued ${T0}\n` })
  await gone.sweep(fresh(), 8 * H)
  assert.deepEqual(gone.ended, [])
  fs.rmSync(gone.folder, { recursive: true })
  await gone.sweep(fresh(), 8 * H)
  assert.deepEqual(gone.ended, [gone.unit], 'even with the keeper\'s answer gone: systemd says when it started')
})

test('the start is what systemd says, else what the keeper answered; a scope that is not running is left alone', async (t) => {
  const forged = timed(t)
  fs.writeFileSync(path.join(forged.folder, '7.started'), JSON.stringify({ unit: forged.unit, at: new Date((T0 + 20 * H) * 1000).toISOString() }))
  await forged.sweep(fresh(), 6 * H)
  assert.deepEqual(forged.ended, [forged.unit], 'a rewritten answer gains the job nothing')
  const quiet = timed(t, { since: null })
  await quiet.sweep(fresh(), 6 * H)
  assert.deepEqual(quiet.ended, [quiet.unit])
  const dead = timed(t, { active: 'inactive' })
  await dead.sweep(fresh(), 30 * H)
  assert.deepEqual(dead.ended, [])
})

test('a pipe or a link in place of the state file is not read, and does not hold the engine up', { skip: process.platform === 'win32' }, async (t) => {
  const piped = timed(t)
  assert.equal(spawnSync('mkfifo', [piped.stateFile]).status, 0)
  await piped.sweep(fresh(), 6 * H)
  assert.deepEqual(piped.ended, [piped.unit])
  const linked = timed(t)
  fs.writeFileSync(path.join(linked.folder, 'elsewhere'), `queued ${T0}\n`)
  fs.symlinkSync(path.join(linked.folder, 'elsewhere'), linked.stateFile)
  await linked.sweep(fresh(), 6 * H)
  assert.deepEqual(linked.ended, [linked.unit])
})

test('lines that cannot be read are skipped, and no time in them adds running time or takes it below nothing', () => {
  assert.equal(runningSeconds(T0, '', T0 + 100), 100)
  assert.equal(runningSeconds(T0, `junk\nqueued\nqueued soon\npaused ${T0}\nqueued ${T0 + 40}\nrunn`, T0 + 100), 40)
  assert.equal(runningSeconds(T0, `queued ${T0 + 40}\r\nrunning ${T0 + 10}\n`, T0 + 100), 100, 'going backwards: counted as the line above')
  assert.equal(runningSeconds(T0, `queued ${T0 - 500}\nrunning ${T0 + 30}\n`, T0 + 100), 70, 'before the start is the start')
  assert.equal(runningSeconds(T0, `queued ${T0 + 10}\nrunning ${T0 + 9999}\n`, T0 + 100), 10, 'the future is now')
  assert.equal(runningSeconds(T0, `queued ${T0 + 9999}\n`, T0 + 100), 100)
  assert.equal(runningSeconds(T0 + 500, `queued ${T0}\n`, T0 + 100), 0)
})

test('with no scope, the leftover sweep gives a detached job its running time, and the hard cap whatever it says', (t) => {
  const y = timed(t, { state: `queued ${T0}\nrunning ${T0 + 5 * H}\n` })
  const store = openStore(':memory:')
  store.put('runs', { id: 'r1', companyId: 'co', agentId: 'b', issueId: 'j1', status: 'succeeded', createdAt: new Date(T0 * 1000).toISOString(), updatedAt: new Date(T0 * 1000).toISOString(), finishedAt: new Date(T0 * 1000).toISOString() })
  const processes = new Map([[2, { pid: 2, cmd: ['make'], env: { BOTYARD_RUN_ID: 'r1', BOTYARD_DETACHED: '1', BOTYARD_DETACH_STATE: y.stateFile } }]])
  const stopped = (after) => stopLeftovers(store, { processes, now: (T0 + after) * 1000, told: new Map(), kill: () => {}, self: 99, detachedScope: () => false }).length
  assert.equal(stopped(7 * H), 0, 'two hours of running')
  assert.equal(stopped(11 * H), 1)
  fs.writeFileSync(y.stateFile, `queued ${T0}\n`)
  assert.equal(stopped(23 * H), 0)
  assert.equal(stopped(25 * H), 1)
})
