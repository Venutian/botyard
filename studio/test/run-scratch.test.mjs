// A run's temp folder (botyard-run-*) is removed when the run is over, kept while it or a job it detached still runs,
// and a sweep removes what a crash left, past an age whatever it is; folders made before the sweep's mark are left.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { LEFT_FOR_MS, MOST_AGE_MS, foldersOver, isRunFolder, removeRunFolder, scratchOfRun, scratchSweeper, sweepMark } from '../server/engine/scratch.mjs'

function yard() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'run-scratch-test-'))
  const tmp = path.join(root, 'tmp')
  const dataDir = path.join(root, 'data')
  fs.mkdirSync(tmp)
  const runs = new Map()
  /** A run as startRun leaves it: its folder in tmp, its spec naming that folder as TMPDIR. */
  const run = (id, status) => {
    const dir = fs.mkdtempSync(path.join(tmp, `botyard-run-job-${id}-`))
    fs.mkdirSync(path.join(dir, 'files', 'deep'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'files', 'deep', 'big.bin'), Buffer.alloc(4096))
    fs.mkdirSync(path.join(dataDir, 'runs', id), { recursive: true })
    fs.writeFileSync(path.join(dataDir, 'runs', id, 'spec.json'), JSON.stringify({ env: { TMPDIR: dir } }))
    runs.set(id, status)
    return dir
  }
  const store = { rows: (sql) => [...runs].filter(([, s]) => sql.includes('created_at') || s === 'running' || s === 'queued').map(([id]) => ({ id })) }
  const end = (id, status = 'succeeded') => runs.set(id, status)
  return { root, tmp, dataDir, run, end, store, done: () => fs.rmSync(root, { recursive: true, force: true }) }
}

test('only folders named like a run, directly in the temp folder, may be removed', () => {
  assert.equal(isRunFolder('/tmp/botyard-run-nge-1-abc', '/tmp'), true)
  assert.equal(isRunFolder('/tmp/botyard-run-', '/tmp'), false)
  assert.equal(isRunFolder('/tmp/x/botyard-run-a', '/tmp'), false)
  assert.equal(isRunFolder('/tmp/botyard-run-a/../home', '/tmp'), false)
  assert.equal(isRunFolder('/tmp/other', '/tmp'), false)
  assert.equal(isRunFolder('botyard-run-a', '/tmp'), false)
})

test('a run that ends (any way) loses its folder on the turn it is booked; a live one keeps it', async () => {
  const y = yard()
  try {
    const sweep = scratchSweeper()
    const ok = y.run('r1', 'running'), failed = y.run('r2', 'running'), lost = y.run('r3', 'running'), going = y.run('r4', 'running')
    assert.equal(scratchOfRun(y.dataDir, 'r1', y.tmp), ok)
    y.end('r1', 'succeeded'); y.end('r2', 'failed'); y.end('r3', 'timed_out')
    const report = await sweep(y.store, { dataDir: y.dataDir, tmp: y.tmp, ended: ['r1', 'r2', 'r3'], since: 0 })
    assert.deepEqual(report.removed.sort(), [ok, failed, lost].sort())
    for (const dir of [ok, failed, lost]) assert.equal(fs.existsSync(dir), false)
    assert.equal(fs.existsSync(going), true, 'a run still going keeps its folder')
  } finally { y.done() }
})

test('a folder waits while a job the run detached still runs, then the sweep takes it', async () => {
  const y = yard()
  try {
    const sweep = scratchSweeper({ every: 0 })
    const dir = y.run('r1', 'running')
    y.end('r1')
    let jobs = [{ unit: 'botyard-detached-r1-1.scope', runId: 'r1' }]
    const now = Date.now() + LEFT_FOR_MS + 1000
    await sweep(y.store, { dataDir: y.dataDir, tmp: y.tmp, ended: ['r1'], detached: async () => jobs, now, since: 0 })
    assert.equal(fs.existsSync(dir), true, 'the detached job still uses it')
    jobs = []
    const report = await sweep(y.store, { dataDir: y.dataDir, tmp: y.tmp, detached: async () => jobs, now, since: 0 })
    assert.deepEqual(report.removed, [dir])
  } finally { y.done() }
})

test("the sweep removes this yard's folders whose run is over, another engine's only past the age limit", () => {
  const now = Date.now()
  const tmp = '/tmp'
  const fresh = { dir: '/tmp/botyard-run-a-1', born: now - 1000 }
  const ownOver = { dir: '/tmp/botyard-run-b-1', born: now - LEFT_FOR_MS - 1 }
  const otherEngine = { dir: '/tmp/botyard-run-f-1', born: now - LEFT_FOR_MS - 1 }
  const liveYoung = { dir: '/tmp/botyard-run-c-1', born: now - MOST_AGE_MS + 60_000 }
  const liveOld = { dir: '/tmp/botyard-run-d-1', born: now - MOST_AGE_MS - 1 }
  const strayOld = { dir: '/tmp/botyard-run-g-1', born: now - MOST_AGE_MS - 1 }
  const beforeMark = { dir: '/tmp/botyard-run-e-1', born: now - 3 * MOST_AGE_MS }
  const live = new Set([liveYoung.dir, liveOld.dir])
  const ours = new Set([fresh.dir, ownOver.dir, liveYoung.dir, liveOld.dir, beforeMark.dir])
  const over = foldersOver({ folders: [fresh, ownOver, otherEngine, liveYoung, liveOld, strayOld, beforeMark], live, ours, now, since: now - 2.5 * MOST_AGE_MS, tmp })
  assert.deepEqual(over.sort(), [ownOver.dir, liveOld.dir, strayOld.dir].sort())
  assert.ok(foldersOver({ folders: [beforeMark], live: new Set(), now, since: 0, tmp }).includes(beforeMark.dir), 'with no mark, every old folder goes')
})

test('a crash between booking and removing is caught by the scan', async () => {
  const y = yard()
  try {
    const dir = y.run('r1', 'running')
    y.end('r1')
    const report = await scratchSweeper({ every: 0 })(y.store, { dataDir: y.dataDir, tmp: y.tmp, now: Date.now() + LEFT_FOR_MS + 1000, since: 0 })
    assert.deepEqual(report.removed, [dir])
  } finally { y.done() }
})

test("the sweep's mark is kept: folders made before it are left for the owner", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-scratch-mark-'))
  try {
    assert.equal(sweepMark(dir, 1000), 1000)
    assert.equal(sweepMark(dir, 5000), 1000)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('read-only folders inside (a Go module cache) are removed too', async () => {
  const y = yard()
  try {
    const dir = y.run('r1', 'running')
    const ro = path.join(dir, 'gomod', 'pkg')
    fs.mkdirSync(ro, { recursive: true })
    fs.writeFileSync(path.join(ro, 'a.go'), 'package a')
    fs.chmodSync(ro, 0o555)
    fs.chmodSync(path.dirname(ro), 0o555)
    assert.equal(await removeRunFolder(dir, { tmp: y.tmp }), true)
    assert.equal(fs.existsSync(dir), false)
  } finally { y.done() }
})

test('a folder outside the temp folder is never removed', async () => {
  const y = yard()
  try {
    const elsewhere = fs.mkdtempSync(path.join(y.root, 'botyard-run-x-'))
    assert.equal(await removeRunFolder(elsewhere, { tmp: y.tmp }), false)
    assert.equal(fs.existsSync(elsewhere), true)
  } finally { y.done() }
})
