/**
 * A run that is slow to get ready (a busy computer, many repositories to hold) is not a dead run. The keeper here is
 * the real one; its sandbox program is a stand-in that stays busy until the test lets it go, as the preparation does.
 * No test needs an AI tool, a key, an account or bubblewrap.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openStore } from '../server/engine/store.mjs'
import { cancelRun, finishRun, realIo, tick } from '../server/engine/runner.mjs'
import { holdRuns } from '../server/engine/hold-runs.mjs'
import { cpuOf } from '../server/engine/watch.mjs'
import { createJob } from '../server/engine/write.mjs'

const COMPANY = 'co-1'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** Longer after a run's start than the engine waits for a keeper before it calls the run lost. */
const LONG_AFTER = 60_000
const skip = process.platform === 'linux' ? false : 'the stand-in sandbox program is a Linux run\'s'

const waitFor = async (check, what, ms = 30_000) => {
  const end = Date.now() + ms
  for (;;) {
    const found = await check()
    if (found) return found
    if (Date.now() > end) throw new Error(`${what} did not happen in time`)
    await sleep(40)
  }
}

/** A yard with one job for one bot, whose tool leaves a mark when it runs. */
function yard(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'slow-start-')))
  const file = (name) => path.join(dir, name)
  // A home of its own: another test that makes a folder in a shared one changes the layout, which is then tried again.
  const home = process.env.HOME
  process.env.HOME = file('home')
  fs.mkdirSync(file('home'))
  const script = (name, body) => { fs.writeFileSync(file(name), `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return file(name) }
  const tool = script('tool.sh', `cat > /dev/null
echo ran >> "${file('tool.ran')}"
echo '{"type":"result","subtype":"success","is_error":false,"result":"Done","session_id":"0b0e7c7e-1111-4222-8333-444455556666","usage":{"input_tokens":1,"output_tokens":1}}'`)
  // Asked to try the layout (`-- true`), it says it is at it and waits for the word; the word "gone" makes it refuse
  // as bubblewrap does when a folder it was to show is not there. Asked to run the tool, it runs it.
  // It refuses, as bubblewrap does, a layout that names a folder that is not there. The other words: "vanish" removes
  // the listed folder at the first trial, "gone" removes another listed folder at every trial, "linked" cannot enter a
  // folder that is there, "killed" ends it without an answer, "refused" is a layout it cannot build.
  const bwrap = script('bwrap', `missing=""
while [ "$1" != "--" ]; do
  case "$1" in --ro-bind|--bind) [ -e "$2" ] || missing="$2";; esac
  shift
done; shift
if [ "$*" = "true" ]; then
  touch "${file('preparing')}"
  while [ ! -f "${file('go')}" ]; do sleep 0.05; done
  echo tried >> "${file('trials')}"
  if grep -q vanish "${file('go')}" && [ -d "${file('extra')}" ]; then rmdir "${file('extra')}"; missing="${file('extra')}"; fi
  if grep -q killed "${file('go')}"; then kill -9 $$; fi
  if grep -q refused "${file('go')}"; then echo "bwrap: Can't remount readonly on /newroot/home: Invalid argument" >&2; exit 1; fi
  if [ -n "$missing" ]; then echo "bwrap: Can't find source path $missing: No such file or directory" >&2; exit 1; fi
  if grep -q linked "${file('go')}"; then echo "bwrap: Can't chdir to ${file('extra')}: No such file or directory" >&2; exit 1; fi
  if grep -q gone "${file('go')}"; then
    for d in "${file('extra')}" "${file('extra2')}" "${file('extra3')}"; do
      if [ -d "$d" ]; then rmdir "$d"; echo "bwrap: Can't find source path $d: No such file or directory" >&2; exit 1; fi
    done
  fi
  exit 0
fi
exec "$@"`)
  fs.writeFileSync(file('builder.md'), 'You are a builder.\n')
  const store = openStore(':memory:')
  store.put('company', { id: COMPANY, name: 'Lighthouse Works', issuePrefix: 'LH', issueCounter: 0 })
  store.put('agents', { id: 'bot', companyId: COMPANY, name: 'Builder', title: 'Builds', status: 'idle', adapterType: 'claude_local', adapterConfig: { command: tool, model: 'test-model', timeoutSec: 60, graceSec: 1, instructionsFilePath: file('builder.md') }, runtimeConfig: {} })
  const dataDir = file('data')
  fs.mkdirSync(path.join(dataDir, 'config'), { recursive: true })
  const listed = ['extra', 'extra2', 'extra3'].map(file)
  for (const d of listed) fs.mkdirSync(d)
  fs.writeFileSync(path.join(dataDir, 'config', 'runs.json'), JSON.stringify({ sandbox: { on: true, read: listed }, bounded: false }))
  createJob(store, COMPANY, { title: 'A slow one', assigneeAgentId: 'bot' })

  const y = { dir, store, dataDir, file, keeper: 0 }
  const scratches = []
  /** The real keeper, told to use the stand-in as its sandbox program. */
  y.io = {
    ...realIo,
    startKeeper(specFile) {
      const spec = JSON.parse(fs.readFileSync(specFile, 'utf8'))
      spec.sandbox.bwrap = bwrap
      spec.hide = []
      scratches.push(spec.env.TMPDIR)
      fs.writeFileSync(specFile, JSON.stringify(spec))
      y.keeper = realIo.startKeeper(specFile)
      return y.keeper
    },
  }
  y.tick = (now = Date.now()) => tick(store, { dataDir, apiUrl: 'http://127.0.0.1:3210', io: y.io, now })
  y.runs = () => store.objects('SELECT raw FROM runs')
  y.start = async () => {
    await y.tick()
    const [run] = y.runs()
    y.run = run
    y.runDir = path.join(dataDir, 'runs', run.id)
    y.spec = JSON.parse(fs.readFileSync(path.join(y.runDir, 'spec.json'), 'utf8'))
    await waitFor(() => fs.existsSync(file('preparing')), 'the preparation')
    return run
  }
  y.go = (word = '') => fs.writeFileSync(file('go'), word)
  y.keeperEnded = () => waitFor(() => !realIo.alive(y.keeper), 'the end of the keeper')
  y.booked = () => waitFor(async () => { await y.tick(); const [run] = y.runs(); return run.status !== 'running' && run }, 'the booking')
  y.trials = () => fs.readFileSync(file('trials'), 'utf8').split('\n').filter(Boolean).length
  y.result = () => JSON.parse(fs.readFileSync(y.spec.resultFile, 'utf8'))
  y.toolRan = () => fs.existsSync(file('tool.ran'))
  y.log = () => { try { return fs.readFileSync(path.join(dataDir, 'run-logs', y.run.logRef), 'utf8') } catch { return '' } }
  t.after(() => {
    if (home === undefined) delete process.env.HOME
    else process.env.HOME = home
    y.go()
    try { if (y.keeper) process.kill(y.keeper, 'SIGKILL') } catch { /* ended */ }
    for (const d of [dir, ...scratches]) fs.rmSync(d, { recursive: true, force: true })
  })
  return y
}

test('a keeper that gets ready for longer than the engine waits is not called lost, and its run is booked once', { skip }, async (t) => {
  const y = yard(t)
  await y.start()
  const report = await y.tick(Date.now() + LONG_AFTER)
  assert.deepEqual(report.finished, [], 'still getting ready, not lost')
  assert.equal(y.runs()[0].status, 'running')
  const pids = JSON.parse(fs.readFileSync(path.join(y.runDir, 'pid.json'), 'utf8'))
  assert.equal(pids.keeper, y.keeper)
  assert.equal(pids.tool, undefined, 'no tool yet')
  // Every reader of pid.json takes a run with no tool: Stop pauses nothing, the quiet watch has no processor time.
  assert.equal(holdRuns(y.store, { dataDir: y.dataDir, stopped: true }).processes, 0)
  assert.equal(cpuOf(pids), null)
  y.go()
  const run = await y.booked()
  assert.equal(run.status, 'succeeded', run.error)
  assert.equal(y.runs().length, 1)
  assert.equal(fs.readFileSync(y.file('tool.ran'), 'utf8'), 'ran\n')
})

test('a keeper is known from its start, and one that died is still booked as lost after the same wait', { skip }, async (t) => {
  const y = yard(t)
  // A keeper that has not written anything yet: Node itself still starting on a busy computer.
  const booting = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  t.after(() => booting.kill('SIGKILL'))
  y.io.startKeeper = () => booting.pid
  await y.tick()
  const started = Date.parse(y.runs()[0].startedAt)
  assert.deepEqual((await y.tick(started + LONG_AFTER)).finished, [], 'alive, so not lost')
  const ended = new Promise((resolve) => booting.on('exit', resolve))
  booting.kill('SIGKILL')
  await ended
  assert.deepEqual((await y.tick(started + 19_000)).finished, [])
  await y.tick(started + 21_000)
  const [run] = y.runs()
  assert.equal(run.status, 'failed')
  assert.equal(run.error, 'Its keeper stopped without leaving a result')
})

test('a run the engine has closed starts no tool', { skip }, async (t) => {
  const y = yard(t)
  const run = await y.start()
  finishRun(y.store, run, { exitCode: null, lost: true }, { dataDir: y.dataDir })
  y.go()
  await y.keeperEnded()
  assert.equal(y.toolRan(), false)
  assert.match(y.log(), /the engine had already closed this run/)
})

test('a run whose temporary folder is gone stops with a plain reason and never starts without its sandbox', { skip }, async (t) => {
  const y = yard(t)
  await y.start()
  fs.rmSync(y.spec.env.TMPDIR, { recursive: true, force: true })
  y.go('gone')
  const run = await y.booked()
  assert.equal(y.toolRan(), false)
  assert.equal(run.status, 'failed')
  assert.match(run.error, /temporary folder is gone .*Start the job again/)
  assert.doesNotMatch(y.log(), /The run starts as before/)
  assert.equal(fs.existsSync(y.spec.env.TMPDIR), false, 'not made again')
})

test('a temporary folder that goes after the sandbox was tried stops the run too', { skip }, async (t) => {
  const y = yard(t)
  await y.start()
  fs.rmSync(y.spec.env.TMPDIR, { recursive: true, force: true })
  y.go()
  const run = await y.booked()
  assert.equal(y.toolRan(), false)
  assert.match(run.error, /temporary folder is gone/)
})

test('a run cancelled while it gets ready starts no tool and is booked as cancelled', { skip }, async (t) => {
  const y = yard(t)
  const run = await y.start()
  assert.equal(cancelRun(y.store, run.id, { dataDir: y.dataDir, io: y.io }), true)
  y.go()
  const booked = await y.booked()
  assert.equal(booked.status, 'cancelled', booked.error)
  assert.equal(y.toolRan(), false)
})

test('a run cancelled while its keeper is still starting up is booked as cancelled, not as lost', { skip }, async (t) => {
  const y = yard(t)
  const booting = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  t.after(() => booting.kill('SIGKILL'))
  y.io.startKeeper = () => booting.pid
  await y.tick()
  const [run] = y.runs()
  const ended = new Promise((resolve) => booting.on('exit', resolve))
  assert.equal(cancelRun(y.store, run.id, { dataDir: y.dataDir, io: y.io }), true)
  await ended
  await y.tick(Date.parse(run.startedAt) + 21_000)
  assert.equal(y.runs()[0].status, 'cancelled')
})

test('a folder that goes away while the run gets ready makes a new plan, and the run is held by it', { skip }, async (t) => {
  const y = yard(t)
  await y.start()
  y.go('vanish')
  const run = await y.booked()
  assert.equal(run.status, 'succeeded', run.error)
  assert.equal(y.trials(), 2)
  assert.match(y.result().sandbox, /^Sandboxed by bubblewrap/)
  assert.doesNotMatch(y.log(), /Not sandboxed/)
})

test('folders that keep going away stop the run after three tries', { skip }, async (t) => {
  const y = yard(t)
  await y.start()
  y.go('gone')
  const run = await y.booked()
  assert.equal(y.toolRan(), false)
  assert.equal(run.status, 'failed')
  assert.match(run.error, /kept going away .*Start the job again/)
  assert.equal(y.trials(), 3)
  assert.doesNotMatch(y.log(), /The run starts as before/)
})

test('a trial that ends without an answer is tried once more, then stops the run', { skip }, async (t) => {
  const y = yard(t)
  await y.start()
  y.go('killed')
  const run = await y.booked()
  assert.equal(y.toolRan(), false)
  assert.equal(run.status, 'failed')
  assert.match(run.error, /did not answer.*start the job again/)
  assert.equal(y.trials(), 2)
  assert.doesNotMatch(y.log(), /The run starts as before/)
})

test('a layout bubblewrap cannot build still runs as before and says why', { skip }, async (t) => {
  const y = yard(t)
  await y.start()
  y.go('refused')
  const run = await y.booked()
  assert.equal(run.status, 'succeeded', run.error)
  assert.equal(y.toolRan(), true)
  assert.equal(y.trials(), 2, 'the same layout, refused twice')
  assert.match(y.result().sandbox, /^Not sandboxed: bubblewrap cannot build/)
})

test('"No such file" about a folder that is still there is a layout it cannot build: the run runs as before', { skip }, async (t) => {
  const y = yard(t)
  await y.start()
  y.go('linked')
  const run = await y.booked()
  assert.equal(run.status, 'succeeded', run.error)
  assert.equal(y.toolRan(), true)
  assert.equal(y.trials(), 2, 'the same layout, refused twice')
  assert.match(y.result().sandbox, /^Not sandboxed: bubblewrap cannot build/)
  assert.match(y.log(), /Can't chdir to .*The run starts as before/)
})

test('a keeper signalled the moment it can be seen still books its run as cancelled', { skip }, async (t) => {
  const y = yard(t)
  // Loaded into the keeper ahead of its program: the stop signal arrives as soon as pid.json is in place, which is the
  // earliest a Cancel can reach it.
  fs.writeFileSync(y.file('stop-at-once.mjs'), `import fs from 'node:fs'
const rename = fs.renameSync
fs.renameSync = (from, to) => { rename(from, to); if (String(to).endsWith('pid.json')) { fs.renameSync = rename; process.kill(process.pid, 'SIGTERM') } }
`)
  const program = fileURLToPath(new URL('../server/engine/run-one.mjs', import.meta.url))
  y.io.startKeeper = (specFile) => {
    const child = spawn(process.execPath, ['--import', pathToFileURL(y.file('stop-at-once.mjs')).href, program, specFile], { stdio: 'ignore' })
    y.keeper = child.pid
    return child.pid
  }
  y.go()
  await y.tick()
  y.run = y.runs()[0]
  const result = path.join(y.dataDir, 'runs', y.run.id, 'result.json')
  await waitFor(() => fs.existsSync(result), 'the keeper\'s result', 15_000)
  assert.equal(JSON.parse(fs.readFileSync(result, 'utf8')).cancelled, true)
  assert.equal(y.toolRan(), false)
})
