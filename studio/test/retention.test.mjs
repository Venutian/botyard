/**
 * What Botyard keeps (crew/retention.py, engine/run-log.mjs, the Health page's "Data kept" row): a log gzipped by the
 * daily pass still opens for the run's page and its trace, an open job's log is left as it is, and the row turns red
 * at its limits. Each test works in its own temporary home.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { openStore } from '../server/engine/store.mjs'
import { runLogPiece, runLogSize, runLogText } from '../server/engine/run-log.mjs'
import { logEvents } from '../server/engine/trace.mjs'
import { defaultProbes, retentionRules, storageProbe } from '../server/lib/health.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'studio-retention-'))
const line = (text) => `${JSON.stringify({ ts: '2026-11-12T12:00:00.000Z', stream: 'stdout', chunk: `${text}\n` })}\n`
const DAY = 86_400_000

test('a gzipped log reads the same as the one that was written, whole and in pieces', () => {
  const dir = temp()
  const file = path.join(dir, 'run.ndjson')
  const text = Array.from({ length: 300 }, (_, n) => line(`{"type":"note","n":${n},"word":"ålder"}`)).join('')
  fs.writeFileSync(file, text)
  const asWritten = { size: runLogSize(file), middle: runLogPiece(file, 1000, 500).toString('utf8'), end: runLogPiece(file, runLogSize(file) - 40, 4096).toString('utf8'), events: logEvents(file).length }
  fs.writeFileSync(`${file}.gz`, zlib.gzipSync(fs.readFileSync(file)))
  fs.rmSync(file)

  assert.equal(runLogSize(file), Buffer.byteLength(text))
  assert.equal(runLogText(file), text)
  assert.deepEqual({ size: runLogSize(file), middle: runLogPiece(file, 1000, 500).toString('utf8'), end: runLogPiece(file, runLogSize(file) - 40, 4096).toString('utf8'), events: logEvents(file).length }, asWritten)
  assert.equal(asWritten.events, 300)
  assert.equal(runLogText(file, 100), null, 'a log over the reader\'s limit is not opened')
  // No log at all, under either name.
  assert.equal(runLogSize(path.join(dir, 'none.ndjson')), -1)
  assert.equal(runLogText(path.join(dir, 'none.ndjson')), null)
  assert.equal(runLogPiece(path.join(dir, 'none.ndjson'), 0, 10).length, 0)
})

test('the daily pass gzips an old log of a finished job, leaves an open job\'s, and the engine still reads both', (t) => {
  if (spawnSync('python3', ['--version']).status !== 0) return t.skip('python3 is not on this computer')
  const home = temp()
  const store = openStore(path.join(home, 'studio.db'))
  const old = Date.now() - 20 * DAY
  const put = (id, jobId, jobStatus) => {
    store.put('jobs', { id: jobId, companyId: 'co', identifier: jobId.toUpperCase(), title: jobId, status: jobStatus, createdAt: new Date(old).toISOString(), updatedAt: new Date(old).toISOString() })
    store.put('runs', { id, companyId: 'co', agentId: 'bot', issueId: jobId, status: 'succeeded', logRef: path.join('co', 'bot', `${id}.ndjson`), createdAt: new Date(old).toISOString() })
    const file = path.join(home, 'run-logs', 'co', 'bot', `${id}.ndjson`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, line(`{"type":"result","result":"${id} is done"}`).repeat(50))
    fs.utimesSync(file, new Date(old), new Date(old))
    return file
  }
  const closed = put('11111111-1111-4111-8111-111111111111', 'job-done', 'done')
  const open = put('22222222-2222-4222-8222-222222222222', 'job-open', 'in_progress')
  assert.equal(store.rows('SELECT id FROM runs WHERE job_id IS NOT NULL').length, 2, 'the pass finds each run\'s job in the store')
  store.close()
  const text = fs.readFileSync(closed, 'utf8')

  const dry = spawnSync('python3', [path.join(REPO, 'crew', 'retention.py')], { env: { ...process.env, BOTYARD_HOME: home }, encoding: 'utf8' })
  assert.match(dry.stdout, /compress 1 run logs/)
  assert.ok(fs.existsSync(closed), 'the report changes nothing')
  const pass = spawnSync('python3', [path.join(REPO, 'crew', 'retention.py'), '--apply'], { env: { ...process.env, BOTYARD_HOME: home }, encoding: 'utf8' })
  assert.equal(pass.status, 0, pass.stderr)

  assert.deepEqual(fs.readdirSync(path.dirname(closed)).sort(), [`${path.basename(closed)}.gz`, path.basename(open)])
  assert.equal(runLogText(closed), text)
  assert.equal(logEvents(closed).length, 50)
  // The store was backed up, and the copy opens.
  const [backup] = fs.readdirSync(path.join(home, 'backups', 'store'))
  const copy = path.join(home, 'copy.db')
  fs.writeFileSync(copy, zlib.gunzipSync(fs.readFileSync(path.join(home, 'backups', 'store', backup))))
  const back = openStore(copy)
  assert.equal(back.rows('SELECT id FROM runs').length, 2)
  back.close()
})

test('the Data kept row turns red when the disk or the store passes its limit, or the store has no backup', async () => {
  const home = temp()
  const statfs = (fullPercent) => () => ({ bavail: 1e6 * (100 - fullPercent), bsize: 4096, blocks: 1e8 })
  const rules = () => ({ limits: { diskFullPercent: 90, storeGb: 0.001 }, storeBackup: { keep: 3, everyHours: 20 } })
  const now = Date.now()
  const at = (percent, extra = {}) => storageProbe({ folder: () => home, statfs: statfs(percent), rules, now: () => now, ...extra }).run()

  assert.equal((await at(50)).state, 'ready', 'a home with no store yet has nothing to back up')
  fs.writeFileSync(path.join(home, 'studio.db'), 'x'.repeat(1000))
  assert.equal((await at(50)).state, 'ready')
  const fullDisk = await at(93)
  assert.equal(fullDisk.state, 'needs_setup')
  assert.match(fullDisk.detail, /93% full.*disk is over its limit of 90%/)
  assert.match(fullDisk.fix, /retention\.py/)

  fs.writeFileSync(path.join(home, 'studio.db-wal'), 'x'.repeat(2 * 1024 * 1024))
  assert.match((await at(50)).detail, /store is over its limit of 0.001 GB/)
  fs.rmSync(path.join(home, 'studio.db-wal'))

  const later = await at(50, { now: () => now + 4 * DAY })
  assert.equal(later.state, 'needs_setup')
  assert.match(later.detail, /never been backed up/)
  fs.mkdirSync(path.join(home, 'backups', 'store'), { recursive: true })
  fs.writeFileSync(path.join(home, 'backups', 'store', 'studio-20261211-035000.db.gz'), 'b')
  assert.equal((await at(50)).state, 'ready')
  assert.match((await at(50, { now: () => now + 4 * DAY })).detail, /not been backed up for three days/)
  // Backups switched off: no backup is no fault.
  assert.equal((await storageProbe({ folder: () => home, statfs: statfs(50), rules: () => ({ ...rules(), storeBackup: { keep: 0 } }), now: () => now + 9 * DAY }).run()).state, 'ready')
})

test('the limits come from the shipped rules, with the owner\'s own values over them', () => {
  const dir = temp()
  const own = path.join(dir, 'retention.json')
  const shipped = path.join(REPO, 'crew', 'retention-rules.json')
  assert.deepEqual(retentionRules({ shipped, own }).limits, { diskFullPercent: 90, storeGb: 2 })
  assert.deepEqual(retentionRules({ shipped, own }).runLogs, { compressAfterDays: 14, removeAfterDays: 90 })
  fs.writeFileSync(own, JSON.stringify({ limits: { diskFullPercent: 80, made: 1, storeGb: 'big' }, nothing: { a: 1 } }))
  assert.deepEqual(retentionRules({ shipped, own }).limits, { diskFullPercent: 80, storeGb: 2 })
  fs.writeFileSync(own, 'not json')
  assert.equal(retentionRules({ shipped, own }).limits.diskFullPercent, 90)
  assert.ok(defaultProbes().some((p) => p.id === 'storage'), 'the row is on the Health page')
})
