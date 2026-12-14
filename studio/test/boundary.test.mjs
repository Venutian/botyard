/**
 * A run's boundary: limits and hidden places are worked out as documented, the tool is started inside a scope where
 * this computer makes one, and everything the tool started is gone when the run is over, however it detached.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openStore } from '../server/engine/store.mjs'
import { ALL_SHARES, GONE_AFTER_MS, RUNS_SLICE, allLimits, bounded, browsersOver, canBound, ensureRunsSlice, sliceWords, hiddenFor, hideWords, isBrowserMain, limitsOf, maxRunsOf, runOfUnit, runSettings, unitOf, unitSweeper } from '../server/engine/boundary.mjs'

const GB = 1024 ** 3
const here = path.dirname(fileURLToPath(import.meta.url))
const keeper = path.join(here, '..', 'server', 'engine', 'run-one.mjs')

test('limits: half the memory and a little swap by default, the owner\'s file over that, the bot\'s own over both', () => {
  assert.deepEqual(limitsOf({}, {}, { totalMem: 32 * GB }), { memoryMax: 16 * GB, swapMax: 2 * GB, tasksMax: 8192, browsers: 8, endGraceSec: 30 })
  assert.equal(limitsOf({}, {}, { totalMem: 4 * GB }).memoryMax, 4 * GB, 'never under 4 GB by default')
  const got = limitsOf({ memoryGb: 10, browsers: 3 }, { memoryGb: 6, swapGb: 0 }, { totalMem: 32 * GB })
  assert.equal(got.memoryMax, 6 * GB)
  assert.equal(got.swapMax, 0, '0 is "no limit"')
  assert.equal(got.browsers, 3)
  assert.equal(limitsOf({ tasks: 'many' }, {}, { totalMem: 8 * GB }).tasksMax, 8192, 'a value that is no number is not used')
  assert.equal(maxRunsOf({}), 0)
  assert.equal(maxRunsOf({ maxRuns: 6 }), 6)
})

test('the settings file is optional and never breaks a run', () => {
  assert.deepEqual(runSettings('/nowhere'), {})
  assert.deepEqual(runSettings('/x', { read: () => 'not json' }), {})
  assert.deepEqual(runSettings('/x', { read: () => '[1]' }), {})
  assert.deepEqual(runSettings('/x', { read: () => '{"maxRuns":4}' }), { maxRuns: 4 })
})

test('hidden: every key but the scripts\' own, plus what the owner lists for all bots or one kind; missing places are left out', () => {
  const there = new Set(['/d/keys', '/h/bank', '/h/notes/private'])
  const opts = { dataDir: '/d', home: '/h', exists: (p) => there.has(p), list: () => ['engine-scripts.key', 'engine-owner.key', 'connectors.json'] }
  assert.deepEqual(hiddenFor({ ...opts, settings: {} }), ['/d/keys/connectors.json', '/d/keys/engine-owner.key'])
  const settings = { hide: ['~/bank', '~/gone', 'relative/path'], hideFrom: { opencode_local: ['~/notes/private'] } }
  assert.deepEqual(hiddenFor({ ...opts, settings, adapterType: 'claude_local' }), ['/d/keys/connectors.json', '/d/keys/engine-owner.key', '/h/bank'])
  assert.deepEqual(hiddenFor({ ...opts, settings, adapterType: 'opencode_local' }).slice(-2), ['/h/bank', '/h/notes/private'])
  assert.deepEqual(hiddenFor({ ...opts, settings: { hide: false } }), [], 'the owner can switch hiding off')
  // The settings folder is hidden with the keys: the run limits, the sandbox's own switch, the phone door's token.
  assert.deepEqual(hiddenFor({ ...opts, exists: (p) => there.has(p) || p === '/d/config', settings: {} }), ['/d/keys/connectors.json', '/d/keys/engine-owner.key', '/d/config'])
  // A place can be left open to the bots named for it: the one bot whose job needs it, and nobody else.
  const open = { ...settings, showTo: { '~/bank': ['Lead Bot'] } }
  assert.ok(!hiddenFor({ ...opts, settings: open, adapterType: 'claude_local', agentName: 'Lead Bot' }).includes('/h/bank'))
  assert.ok(hiddenFor({ ...opts, settings: open, adapterType: 'claude_local', agentName: 'Builder' }).includes('/h/bank'))
  assert.ok(hiddenFor({ ...opts, settings: open, adapterType: 'claude_local', agentName: 'Lead Bot on Codex' }).includes('/h/bank'), 'a lane on another AI is another bot')
  assert.ok(hiddenFor({ ...opts, settings: { showTo: { '/d/keys/engine-owner.key': ['Lead Bot'] } }, agentName: 'Lead Bot' }).includes('/d/keys/engine-owner.key'), 'a key is never opened this way')
  assert.deepEqual(hideWords(['/d/keys/a.key', '/h/bank'], { isDir: (p) => p === '/h/bank' }), ['--dev-bind', '/', '/', '--ro-bind', '/dev/null', '/d/keys/a.key', '--tmpfs', '/h/bank'])
})

test('the start: a scope with the limits and the hiding inside it; with no scope, the hiding alone; with neither, the command as it was', () => {
  const limits = limitsOf({}, {}, { totalMem: 32 * GB })
  const got = bounded('claude', ['-p'], { runId: 'ab-12', limits, hide: ['/d/keys/a.key'], can: { ok: true }, bwrap: '/usr/bin/bwrap', isDir: () => false })
  assert.equal(got.command, 'systemd-run')
  assert.equal(got.unit, 'botyard-run-ab-12.scope')
  assert.equal(runOfUnit(got.unit), 'ab-12')
  assert.equal(unitOf('a/b c'), 'botyard-run-abc.scope', 'only the characters a unit name may hold')
  const at = got.args.indexOf('--')
  assert.deepEqual(got.args.slice(0, at), ['--user', '--scope', '--quiet', '--collect', '--slice=botyard-runs.slice', '--unit=botyard-run-ab-12.scope', '--description=A Botyard run and everything it started', '-p', `MemoryMax=${16 * GB}`, '-p', `MemorySwapMax=${2 * GB}`, '-p', 'TasksMax=8192'])
  assert.deepEqual(got.args.slice(at + 1), ['/usr/bin/bwrap', '--dev-bind', '/', '/', '--ro-bind', '/dev/null', '/d/keys/a.key', '--', 'claude', '-p'])
  assert.deepEqual(got.hidden, ['/d/keys/a.key'])
  assert.ok(bounded('x', [], { runId: 'r', limits: { ...limits, swapMax: 0 }, can: { ok: true }, bwrap: '' }).args.includes('MemorySwapMax=infinity'))
  // With no scope the hidden places are hidden all the same, where bubblewrap is there to do it.
  assert.deepEqual(bounded('claude', ['-p'], { runId: 'r', limits, hide: ['/k'], can: { ok: false }, bwrap: '/usr/bin/bwrap', isDir: () => false }), { command: '/usr/bin/bwrap', args: ['--dev-bind', '/', '/', '--ro-bind', '/dev/null', '/k', '--', 'claude', '-p'], unit: '', hidden: ['/k'] })
  assert.deepEqual(bounded('claude', ['-p'], { runId: 'r', limits, hide: ['/k'], can: { ok: false }, bwrap: '' }), { command: 'claude', args: ['-p'], unit: '', hidden: [] })
  assert.deepEqual(bounded('claude', ['-p'], { runId: 'r', limits, hide: ['/k'], can: { ok: true }, bwrap: '' }).hidden, [], 'no bubblewrap: nothing is said to be hidden')
})

test('a scope is only promised where one can really be made', () => {
  assert.equal(canBound({ platform: 'darwin' }).ok, false)
  assert.equal(canBound({ platform: 'linux', find: () => '' }).ok, false)
  assert.equal(canBound({ platform: 'linux', find: () => '/usr/bin/x', run: () => ({ status: 1 }) }).ok, false, 'the program is there, the manager is not')
  assert.equal(canBound({ platform: 'linux', find: () => '/usr/bin/x', run: () => ({ status: 0 }) }).ok, true)
  assert.equal(canBound({ platform: 'linux', find: () => '/usr/bin/x', run: () => { throw new Error('no') } }).ok, false)
})

test('browsers past a run\'s limit: the oldest main processes, never a helper', () => {
  assert.ok(isBrowserMain(['/opt/brave.com/brave/brave', '--headless=new']))
  assert.ok(isBrowserMain(['/usr/bin/chromium-browser']))
  assert.ok(!isBrowserMain(['/opt/brave.com/brave/brave', '--type=renderer']))
  assert.ok(!isBrowserMain(['/usr/bin/node', 'chrome']))
  const p = (pid, startTicks, cmd = ['/usr/bin/chromium', '--headless']) => [pid, { pid, startTicks, cmd }]
  const all = new Map([p(1, 10), p(2, 30), p(3, 20), p(4, 5, ['/usr/bin/chromium', '--type=gpu-process']), p(5, 1, ['/usr/bin/python3'])])
  assert.deepEqual(browsersOver([1, 2, 3, 4, 5, 99], all, 2).map((b) => b.pid), [1])
  assert.deepEqual(browsersOver([1, 2, 3], all, 8), [])
  assert.deepEqual(browsersOver([1, 2, 3], all, 0), [], '0 is no limit')
})

test('the sweep ends the scope of a run that is over and closes a live run\'s extra browsers; an unknown run is left alone', async () => {
  const NOW = Date.parse('2026-11-29T12:00:00Z')
  const ago = (ms) => new Date(NOW - ms).toISOString()
  const row = (id, status, finishedAt) => ({ id, companyId: 'co', agentId: 'b', status, createdAt: ago(3_600_000), updatedAt: ago(0), finishedAt })
  const store = openStore(':memory:')
  store.put('runs', row('over', 'succeeded', ago(GONE_AFTER_MS + 1000)))
  store.put('runs', row('just', 'failed', ago(5000)))
  store.put('runs', row('live', 'running', null))
  const units = ['over', 'just', 'live', 'stranger'].map((runId) => ({ unit: unitOf(runId), runId }))
  const ended = []
  const killed = []
  const processes = new Map([[11, { pid: 11, startTicks: 1, cmd: ['/usr/bin/chromium'] }], [12, { pid: 12, startTicks: 2, cmd: ['/usr/bin/chromium'] }], [13, { pid: 13, startTicks: 3, cmd: ['/usr/bin/chromium'] }]])
  const sweep = unitSweeper({ platform: 'linux' })
  const opts = { list: async () => units, end: async (unit) => ended.push(unit), pidsOf: async () => [11, 12, 13], processes, kill: (pid, sig) => killed.push([pid, sig]), settings: { browsers: 2 } }
  const report = await sweep(store, { now: NOW, ...opts })
  assert.deepEqual(ended, [unitOf('over')])
  assert.deepEqual(report.ended, ['over'])
  assert.deepEqual(killed, [[11, 'SIGTERM']])
  assert.deepEqual(await sweep(store, { now: NOW + 1000, ...opts }), { ended: [], closed: [] }, 'at most once a minute')
  assert.deepEqual(await unitSweeper({ platform: 'win32' })(store, { now: NOW, ...opts }), { ended: [], closed: [] })
})

// ── the real thing ──────────────────────────────────────────────────────────────────

const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const until = async (ok, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (ok()) return true; await new Promise((r) => setTimeout(r, 100)) } return ok() }

/** A tool that starts a program which leaves its session and its process group, drops its environment, and outlives the tool. */
function runOnce(dir, name, extra) {
  const pidFile = path.join(dir, `${name}.left`)
  const tool = path.join(dir, `${name}-tool.sh`)
  fs.writeFileSync(tool, `#!/bin/sh\nsetsid env -i /bin/sh -c 'echo $$ > ${pidFile}; exec sleep 300' >/dev/null 2>&1 &\nsleep 0.3\necho done\n`, { mode: 0o755 })
  const spec = { runId: `test-${name}-${process.pid}`, command: tool, args: [], cwd: dir, env: { PATH: process.env.PATH, HOME: process.env.HOME, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }, logFile: path.join(dir, `${name}.log`), resultFile: path.join(dir, `${name}.result.json`), pidFile: path.join(dir, `${name}.pid.json`), timeoutSec: 60, graceSec: 2, limits: { endGraceSec: 1 }, ...extra }
  for (const key of Object.keys(spec.env)) if (spec.env[key] === undefined) delete spec.env[key]
  const specFile = path.join(dir, `${name}.spec.json`)
  fs.writeFileSync(specFile, JSON.stringify(spec))
  const child = spawn(process.execPath, [keeper, specFile], { stdio: 'ignore' })
  return { pidFile, resultFile: spec.resultFile, done: new Promise((resolve) => child.on('close', resolve)) }
}

const real = canBound()

test('with no boundary, a program that detaches outlives its run (the fault this file is about)', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boundary-'))
  const run = runOnce(dir, 'open', { bounded: false })
  await run.done
  const result = JSON.parse(fs.readFileSync(run.resultFile, 'utf8'))
  assert.equal(result.exitCode, 0)
  assert.equal(result.unit, '')
  assert.match(result.unbounded, /Switched off/)
  const pid = Number(fs.readFileSync(run.pidFile, 'utf8'))
  assert.ok(alive(pid), 'the detached program is still there')
  process.kill(pid, 'SIGKILL')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('inside its scope, a program that detaches is gone when the run is over', { skip: real.ok ? false : real.why }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boundary-'))
  const run = runOnce(dir, 'kept', {})
  await run.done
  const result = JSON.parse(fs.readFileSync(run.resultFile, 'utf8'))
  assert.equal(result.exitCode, 0)
  assert.match(result.unit, /^botyard-run-test-kept-\d+\.scope$/)
  const pid = Number(fs.readFileSync(run.pidFile, 'utf8'))
  assert.ok(await until(() => !alive(pid), 8000), 'the detached program was stopped with the scope')
  assert.equal(spawnSync('systemctl', ['--user', 'is-active', result.unit]).status !== 0, true, 'the scope is gone')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('inside its scope, a hidden file cannot be read and a hidden folder is empty', { skip: real.ok && spawnSync('bwrap', ['--version']).status === 0 ? false : 'no scope or no bubblewrap here' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boundary-'))
  fs.writeFileSync(path.join(dir, 'secret.key'), 'do-not-read')
  fs.mkdirSync(path.join(dir, 'vault'))
  fs.writeFileSync(path.join(dir, 'vault', 'note.md'), 'private')
  const out = path.join(dir, 'seen.txt')
  const tool = path.join(dir, 'look.sh')
  fs.writeFileSync(tool, `#!/bin/sh\n{ cat ${path.join(dir, 'secret.key')}; echo "|"; ls ${path.join(dir, 'vault')}; echo "|"; cat ${path.join(dir, 'open.txt')}; } > ${out} 2>&1\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(dir, 'open.txt'), 'fine')
  const spec = { runId: `test-hide-${process.pid}`, command: tool, args: [], cwd: dir, env: { PATH: process.env.PATH, HOME: process.env.HOME, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR }, logFile: path.join(dir, 'log'), resultFile: path.join(dir, 'result.json'), pidFile: path.join(dir, 'pid.json'), timeoutSec: 60, graceSec: 2, limits: { endGraceSec: 0 }, hide: [path.join(dir, 'secret.key'), path.join(dir, 'vault')] }
  fs.writeFileSync(path.join(dir, 'spec.json'), JSON.stringify(spec))
  await new Promise((resolve) => spawn(process.execPath, [keeper, path.join(dir, 'spec.json')], { stdio: 'ignore' }).on('close', resolve))
  assert.equal(JSON.parse(fs.readFileSync(spec.resultFile, 'utf8')).hidden, 2)
  const [key, vault, open] = fs.readFileSync(out, 'utf8').split('|').map((part) => part.trim())
  assert.ok(!key.includes('do-not-read'), 'the hidden file\'s words are not there (it reads as nothing, or is refused)')
  assert.equal(vault, '', 'the hidden folder is empty')
  assert.equal(open, 'fine', 'everything else is as it was')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('all runs together have a memory and a swap limit: their slice, set from the computer\'s size or the owner\'s file', () => {
  // 14 Dec 2026: each run had its own limits and nothing held for all of them: ten runs with 2 GB of swap each fill a 20 GB swap.
  assert.equal(RUNS_SLICE, 'botyard-runs.slice')
  const totals = { totalMem: 32 * GB, totalSwap: 20 * GB }
  assert.deepEqual(allLimits({}, totals), { memoryHigh: Math.round(ALL_SHARES.memory * 32 * GB), memoryMax: 24 * GB, swapMax: 10 * GB })
  assert.deepEqual(allLimits({ all: { memoryGb: 8, memoryMaxGb: 12, swapGb: 4 } }, totals), { memoryHigh: 8 * GB, memoryMax: 12 * GB, swapMax: 4 * GB })
  assert.deepEqual(allLimits({ all: { memoryGb: 16, memoryMaxGb: 8 } }, totals).memoryMax, 16 * GB, 'the hard line is never under the soft one')
  assert.deepEqual(allLimits({ all: { memoryGb: 0, memoryMaxGb: 0, swapGb: 0 } }, totals), { memoryHigh: 0, memoryMax: 0, swapMax: 0 })
  assert.equal(allLimits({}, { totalMem: 8 * GB, totalSwap: 0 }).swapMax, 0, 'a computer with no swap has none to share out')
  assert.deepEqual(sliceWords({ memoryHigh: 8 * GB, memoryMax: 12 * GB, swapMax: 0 }), ['--user', 'set-property', '--runtime', 'botyard-runs.slice', `MemoryHigh=${8 * GB}`, `MemoryMax=${12 * GB}`, 'MemorySwapMax=infinity'])
  const calls = []
  const ok = ensureRunsSlice({}, { can: { ok: true }, totals, run: (cmd, words) => { calls.push([cmd, ...words]); return { status: 0 } } })
  assert.equal(ok.ok, true)
  assert.deepEqual(calls, [['systemctl', ...sliceWords(allLimits({}, totals))]])
  assert.equal(ensureRunsSlice({}, { can: { ok: false, why: 'no systemd here' }, totals, run: () => { throw new Error('not asked') } }).why, 'no systemd here')
  assert.equal(ensureRunsSlice({}, { can: { ok: true }, totals, run: () => ({ status: 1 }) }).ok, false)
  // Every scope is started in it.
  assert.ok(bounded('x', [], { runId: 'r', limits: {}, can: { ok: true }, bwrap: '' }).args.includes('--slice=botyard-runs.slice'))
})
