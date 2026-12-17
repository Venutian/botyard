/**
 * The store's file is brought up to this Botyard when it is opened (server/engine/migrate.mjs).
 *
 * The yard these tests open is built from test/fixtures/store-schema-1.sql: the store exactly as
 * Botyard 2.16.0 made it, before migrations were numbered. A yard like that is on real disks, so
 * whatever the tables in store.mjs become, that file must still open, come up to date and take a row
 * in every table. If the first test here fails after a change to a table, the change is one that adding
 * cannot do (a key, a rename, a drop) and needs a numbered migration: docs/store-migrations.md.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { SCHEMA_VERSION, TABLES, openStore } from '../server/engine/store.mjs'
import { MIGRATIONS } from '../server/engine/migrations.mjs'
import { newestOf } from '../server/engine/migrate.mjs'

const FIXTURE = new URL('./fixtures/store-schema-1.sql', import.meta.url)

/** A yard as Botyard 2.16.0 left it on disk, with `more` SQL run on it. Returns the store's path. */
function oldYard(more = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-migrations-'))
  const file = path.join(dir, 'studio.db')
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec(`BEGIN; ${fs.readFileSync(FIXTURE, 'utf8')}; ${more}; COMMIT`)
  db.close()
  return file
}
const gone = (file) => fs.rmSync(path.dirname(file), { recursive: true, force: true })
const copiesOf = (file) => fs.readdirSync(path.dirname(file)).filter((n) => n.includes('.before-schema-')).sort()
const metaIn = (file, key) => {
  const db = new DatabaseSync(file, { readOnly: true })
  try { return db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null } finally { db.close() }
}
const columnsIn = (store, table) => store.rows(`PRAGMA table_info("${table}")`).map((r) => r.name)
/** A row's object that answers every field with the same small value: enough to fill any table's key. */
const anything = new Proxy({}, { get: (_, k) => (typeof k === 'string' && k !== 'toJSON' ? '7' : undefined) })
const text = (name) => (raw) => (raw[name] === undefined || raw[name] === null ? null : String(raw[name]))

const JOB = { id: 'j1', companyId: 'co', title: 'Map', description: 'x'.repeat(1300), updatedAt: '2026-11-10T00:00:00.000Z', ancestors: [{ id: 'p' }], status: 'todo' }
const run = (id, at, before, after, usageJson) => ({ id, companyId: 'co', agentId: 'bot', status: 'succeeded', sessionIdBefore: before, sessionIdAfter: after, usageJson, createdAt: at })

/** The old yard with a job that has no list row and two runs booked as a session's running total. */
function oldYardWithWork(more = '') {
  const file = oldYard()
  const store = openStore(file, { migrations: [] })
  store.put('jobs', JOB)
  store.put('runs', run('r1', '2026-11-18T00:00:00.000Z', null, 's1', { model: 'claude-sonnet-5-5', costUsd: 2 }))
  store.put('runs', run('r2', '2026-11-18T01:00:00.000Z', 's1', 's1', { model: 'claude-sonnet-5-5', costUsd: 5 }))
  store.db.exec(`UPDATE jobs SET list_raw = NULL; ${more}`)
  store.close()
  return file
}

test('the migrations of this Botyard are a list a store can follow', () => {
  assert.equal(newestOf(MIGRATIONS), SCHEMA_VERSION)
  assert.equal(MIGRATIONS.at(-1).version, SCHEMA_VERSION)
  assert.ok(MIGRATIONS[0].version > 1, 'schema 1 is the store before numbered migrations')
  const ok = { name: 'x', run: () => {} }
  assert.throws(() => newestOf([{ ...ok, version: 3 }, { ...ok, version: 2 }]), /out of order: 2 \(x\) comes after 3/)
  assert.throws(() => newestOf([{ ...ok, version: 2 }, { ...ok, version: 2 }]), /out of order/)
  assert.throws(() => newestOf([{ ...ok, version: 1 }]), /out of order/)
  assert.throws(() => newestOf([{ version: 2, name: 'no work' }]), /migration 2 needs a name and a function/)
})

test("a yard from before migrations opens with today's tables, and every table takes a row", () => {
  const file = oldYard()
  const said = []
  const store = openStore(file, { log: (line) => said.push(line) })
  assert.equal(store.meta('schema_version'), String(SCHEMA_VERSION))
  assert.equal(store.version, SCHEMA_VERSION)
  for (const name of Object.keys(TABLES)) {
    store.put(name, anything, anything)
    assert.equal(store.count(name), 1, `${name} took no row`)
    store.put(name, anything, anything)
    assert.equal(store.count(name), 1, `${name} wrote the same row twice`)
  }
  // An empty yard has nothing a migration would change, so nothing was copied.
  assert.deepEqual(copiesOf(file), [])
  assert.ok(said.some((line) => line.includes(`the store is at schema ${SCHEMA_VERSION}`)), said.join('\n'))
  store.close()
  gone(file)
})

test('a column, an index and a table added to the tables are added to a yard that already exists', () => {
  const file = oldYardWithWork()
  const tables = {
    ...TABLES,
    jobs: { ...TABLES.jobs, cols: { ...TABLES.jobs.cols, shelf: text('shelf') }, more: [...TABLES.jobs.more, 'card_raw'], indexes: [...TABLES.jobs.indexes, ['shelf', 'status']] },
    shelves: { key: ['id'], cols: { id: text('id'), name: text('name') }, indexes: [['name']] },
  }
  const said = []
  const store = openStore(file, { tables, log: (line) => said.push(line) })
  assert.ok(columnsIn(store, 'jobs').includes('shelf'))
  assert.ok(columnsIn(store, 'jobs').includes('card_raw'))
  assert.ok(store.row("SELECT 1 AS there FROM sqlite_master WHERE type = 'index' AND name = 'jobs_by_shelf_status'"))
  assert.ok(store.row("SELECT 1 AS there FROM sqlite_master WHERE type = 'index' AND name = 'shelves_by_name'"))
  for (const line of ['added the table shelves', 'added the column jobs.shelf', 'added the column jobs.card_raw', 'added the index of jobs by shelf, status']) assert.ok(said.includes(line), `not said: ${line}\n${said.join('\n')}`)
  // The job that was there is still there, whole, and the new column is empty on it until it is written again.
  assert.deepEqual(store.object("SELECT raw FROM jobs WHERE id = 'j1'"), JOB)
  assert.equal(store.row("SELECT shelf FROM jobs WHERE id = 'j1'").shelf, null)
  store.put('jobs', { ...JOB, shelf: 'top' }, { card_raw: { short: true } })
  store.put('jobs', { id: 'j2', companyId: 'co', title: 'New', shelf: 'low' })
  store.put('shelves', { id: 's1', name: 'top' })
  assert.deepEqual(store.rows('SELECT id, shelf FROM jobs ORDER BY id').map((r) => ({ ...r })), [{ id: 'j1', shelf: 'top' }, { id: 'j2', shelf: 'low' }])
  assert.equal(store.count('shelves'), 1)
  store.close()
  // Opened again, there is nothing left to add and nothing is said.
  const again = []
  openStore(file, { tables, log: (line) => again.push(line) }).close()
  assert.deepEqual(again, [])
  gone(file)
})

test('a table whose key changed is refused by name: that takes a numbered migration', () => {
  const file = oldYard()
  const tables = { ...TABLES, comments: { ...TABLES.comments, key: ['id', 'job_id'] } }
  assert.throws(() => openStore(file, { tables, log: () => {} }), /table comments is keyed by \(id\) in the file and by \(id, job_id\) in this Botyard.*numbered migration/)
  gone(file)
})

test('migrations run once and in order, each written down in the store', () => {
  const file = oldYardWithWork()
  const ran = []
  const migrations = [
    { version: 2, name: 'first', run: (store) => { ran.push(2); store.setMeta('first_saw', store.meta('schema_version')) } },
    { version: 3, name: 'second', run: (store) => { ran.push(3); store.setMeta('second_saw', store.meta('schema_version')); return '1 thing' } },
    { version: 5, name: 'third', run: () => { ran.push(5) } },
  ]
  const said = []
  const now = () => new Date('2026-12-11T10:00:00.000Z')
  let store = openStore(file, { migrations, now, log: (line) => said.push(line) })
  assert.deepEqual(ran, [2, 3, 5])
  assert.equal(store.version, 5)
  assert.equal(store.meta('schema_version'), '5')
  // Each saw the schema the one before it left.
  assert.equal(store.meta('first_saw'), '1')
  assert.equal(store.meta('second_saw'), '2')
  const note = JSON.parse(store.meta('migration:3'))
  assert.deepEqual({ name: note.name, how: note.how, at: note.at }, { name: 'second', how: 'ran', at: '2026-12-11T10:00:00.000Z' })
  assert.equal(typeof note.ms, 'number')
  assert.ok(store.meta('schema_written_by'), 'the Botyard that moved the schema is written down')
  assert.ok(said.some((line) => /^migration 3 \(second\) ran in \d.*: 1 thing$/.test(line)), said.join('\n'))
  store.close()
  // Opened again, and again with one more: only the new one runs.
  store = openStore(file, { migrations, log: () => {} })
  store.close()
  assert.deepEqual(ran, [2, 3, 5])
  store = openStore(file, { migrations: [...migrations, { version: 6, name: 'fourth', run: () => { ran.push(6) } }], log: () => {} })
  assert.deepEqual(ran, [2, 3, 5, 6])
  assert.equal(store.meta('schema_version'), '6')
  store.close()
  gone(file)
})

test('a migration that fails is undone and named; the ones before it stay, and the store is not opened', () => {
  const file = oldYardWithWork()
  const migrations = (third) => [
    { version: 2, name: 'retitle', run: (store) => { store.db.exec("UPDATE jobs SET title = 'Renamed'") } },
    { version: 3, name: 'split the titles', run: third },
  ]
  const broken = (store) => {
    store.db.exec("UPDATE jobs SET title = 'Half done'")
    store.db.exec('ALTER TABLE jobs ADD COLUMN half TEXT')
    store.tx(() => store.setMeta('half', 'yes'))
    throw new Error('the titles would not split')
  }
  assert.throws(() => openStore(file, { migrations: migrations(broken), log: () => {} }), (err) => {
    assert.match(err.message, /The store's migration 3 \(split the titles\) failed and was undone: the titles would not split\. The store is still at schema 2\./)
    assert.equal(err.cause.message, 'the titles would not split')
    return true
  })
  const db = new DatabaseSync(file, { readOnly: true })
  assert.equal(db.prepare("SELECT title FROM jobs WHERE id = 'j1'").get().title, 'Renamed')
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value, '2')
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'half'").get(), undefined)
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'migration:3'").get(), undefined)
  assert.equal(db.prepare('PRAGMA table_info(jobs)').all().some((c) => c.name === 'half'), false)
  db.close()
  // Migration 2 changed the store, so the copy made before it is kept.
  assert.equal(copiesOf(file).length, 1)
  // With the migration mended, the store goes on from where it stopped: 2 does not run again.
  const store = openStore(file, { migrations: migrations((s) => { s.db.exec("UPDATE jobs SET title = title || ', split'") }), log: () => {} })
  assert.equal(store.row("SELECT title FROM jobs WHERE id = 'j1'").title, 'Renamed, split')
  assert.equal(store.meta('schema_version'), '3')
  store.close()
  gone(file)
})

test('a store written by a newer Botyard is refused, and the message says which one wrote it', () => {
  const file = oldYard(`UPDATE meta SET value = '${SCHEMA_VERSION + 3}' WHERE key = 'schema_version'; INSERT INTO meta (key, value) VALUES ('schema_written_by', '9.4.0')`)
  const before = fs.readFileSync(file)
  assert.throws(() => openStore(file, { log: () => {} }), new RegExp(`written by a newer Botyard \\(version 9\\.4\\.0, schema ${SCHEMA_VERSION + 3}\\)\\. This Botyard \\(\\d+\\.\\d+\\.\\d+\\) knows up to schema ${SCHEMA_VERSION} and will not open it`))
  // Nothing was written to it and nothing was copied.
  assert.deepEqual(fs.readFileSync(file), before)
  assert.deepEqual(copiesOf(file), [])
  gone(file)
})

test('work an older Botyard already did under its own key does not run again', () => {
  // The marks as the engine of 2.16.0 left them: the job list rows and the per-run usage are done.
  const file = oldYardWithWork("INSERT INTO meta (key, value) VALUES ('usage_per_run', '2026-11-20T22:22:49.141Z')")
  const said = []
  const store = openStore(file, { log: (line) => said.push(line) })
  assert.equal(store.meta('schema_version'), String(SCHEMA_VERSION))
  // Had they run, the job would have a list row and the second run would be booked as 3, not 5.
  assert.equal(store.row("SELECT list_raw FROM jobs WHERE id = 'j1'").list_raw, null)
  assert.equal(store.object("SELECT raw FROM runs WHERE id = 'r2'").usageJson.costUsd, 5)
  assert.equal(JSON.parse(store.meta('migration:3')).how, 'done before')
  assert.equal(JSON.parse(store.meta('migration:4')).how, 'done before')
  assert.equal(JSON.parse(store.meta('migration:2')).how, 'nothing to do')
  assert.ok(said.includes('migration 3 (give every job its row for the job list) was done on this store before migrations were numbered'), said.join('\n'))
  assert.deepEqual(copiesOf(file), [], 'nothing changed, so nothing was copied')
  store.close()
  gone(file)
})

test('a yard that never had that work gets it once: the old index goes, jobs get list rows, runs their own share', () => {
  const file = oldYardWithWork("DELETE FROM meta WHERE key = 'job_list_rows'; CREATE INDEX jobs_by_company_id_status ON jobs (company_id, status)")
  const said = []
  let store = openStore(file, { log: (line) => said.push(line) })
  assert.equal(store.row("SELECT 1 AS there FROM sqlite_master WHERE name = 'jobs_by_company_id_status'"), null)
  const listed = JSON.parse(store.row("SELECT list_raw FROM jobs WHERE id = 'j1'").list_raw)
  assert.equal(listed.description.length, 1200)
  assert.equal('ancestors' in listed, false)
  assert.equal(store.object("SELECT raw FROM runs WHERE id = 'r2'").usageJson.costUsd, 3)
  for (const n of [2, 3, 4]) assert.equal(JSON.parse(store.meta(`migration:${n}`)).how, 'ran')
  assert.ok(said.includes(`migration 3 (${MIGRATIONS[1].name}) ran in ${said.find((l) => l.startsWith('migration 3')).match(/ran in (.*?):/)[1]}: 1 jobs`), said.join('\n'))
  assert.ok(said.some((line) => /^migration 4 .*: 2 runs changed$/.test(line)), said.join('\n'))
  store.close()
  // One copy, made before the first migration, holding the yard as it was.
  const copies = copiesOf(file)
  assert.equal(copies.length, 1)
  assert.match(copies[0], /^studio\.db\.before-schema-2-\d{8}-\d{6}$/)
  const copy = path.join(path.dirname(file), copies[0])
  assert.equal(metaIn(copy, 'schema_version'), '1')
  const old = new DatabaseSync(copy, { readOnly: true })
  assert.equal(old.prepare("SELECT list_raw FROM jobs WHERE id = 'j1'").get().list_raw, null)
  assert.ok(old.prepare("SELECT 1 AS there FROM sqlite_master WHERE name = 'jobs_by_company_id_status'").get())
  old.close()
  assert.ok(said.some((line) => line.startsWith(`copied the store to ${copy} (`) && line.endsWith('before migration 2 (drop the jobs index a wider one replaced)')), said.join('\n'))
  assert.ok(said.includes(`the store is at schema ${SCHEMA_VERSION}; the store as it was is kept in ${copy}`), said.join('\n'))
  // Opened again: nothing runs, nothing is copied, nothing is said.
  const again = []
  store = openStore(file, { log: (line) => again.push(line) })
  assert.equal(store.object("SELECT raw FROM runs WHERE id = 'r2'").usageJson.costUsd, 3)
  store.close()
  assert.deepEqual(again, [])
  assert.equal(copiesOf(file).length, 1)
  gone(file)
})

test('with no room for the copy the upgrade is refused and the store left as it was; told to, it goes on without one', () => {
  const file = oldYardWithWork()
  const migrations = [{ version: 2, name: 'retitle', run: (store) => { store.db.exec("UPDATE jobs SET title = 'Renamed'") } }]
  const full = () => ({ bavail: 3, bsize: 4096 })
  assert.throws(() => openStore(file, { migrations, statfs: full, log: () => {} }), /The store \(\d+ kB\) is due migration 2 \(retitle\)\. That needs [\d.]+ (kB|MB) free, for a copy of the store and for room to work, and .* has 13 kB\. Free some room and start again, or set BOTYARD_STORE_NO_COPY=1/)
  assert.equal(metaIn(file, 'schema_version'), '1')
  assert.deepEqual(copiesOf(file), [])
  const store = openStore(file, { migrations, statfs: full, copy: false, log: () => {} })
  assert.equal(store.row("SELECT title FROM jobs WHERE id = 'j1'").title, 'Renamed')
  store.close()
  assert.deepEqual(copiesOf(file), [])
  gone(file)
})

test('a copy made for a migration that then failed first is removed: the store is as the copy was', () => {
  const file = oldYardWithWork()
  const said = []
  assert.throws(() => openStore(file, { migrations: [{ version: 2, name: 'breaks', run: () => { throw new Error('no') } }], log: (line) => said.push(line) }), /migration 2 \(breaks\) failed and was undone: no\. The store is still at schema 1/)
  assert.deepEqual(copiesOf(file), [])
  assert.ok(said.some((line) => line.startsWith('removed the copy ')), said.join('\n'))
  gone(file)
})

test('a new store is made at the newest schema: no migration runs on it and nothing is copied', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-migrations-'))
  const file = path.join(dir, 'studio.db')
  const said = []
  const ran = []
  const migrations = [{ version: 2, name: 'never on a new store', run: () => { ran.push(2) } }]
  const store = openStore(file, { migrations, log: (line) => said.push(line) })
  assert.equal(store.meta('schema_version'), '2')
  assert.equal(store.meta('schema_new_at'), '2')
  assert.deepEqual(ran, [])
  assert.deepEqual(said, [])
  store.close()
  assert.deepEqual(copiesOf(file), [])
  fs.rmSync(dir, { recursive: true })
  // The same holds for a store in memory.
  const memory = openStore(':memory:')
  assert.equal(memory.meta('schema_version'), String(SCHEMA_VERSION))
  memory.close()
})

test('an early store with tables but no schema number is taken as schema 1 and gets every migration', () => {
  const file = oldYard("DELETE FROM meta WHERE key = 'schema_version'")
  const ran = []
  const store = openStore(file, { migrations: [{ version: 2, name: 'first', run: () => { ran.push(2) } }], log: () => {} })
  assert.deepEqual(ran, [2])
  assert.equal(store.meta('schema_version'), '2')
  store.close()
  gone(file)
})

test('a store that is up to date opens while another writer holds it: opening only reads', () => {
  const file = oldYard()
  openStore(file, { log: () => {} }).close()
  const writer = new DatabaseSync(file)
  writer.exec('BEGIN IMMEDIATE')
  writer.prepare("INSERT INTO meta (key, value) VALUES ('held', 'yes')").run()
  const started = Date.now()
  const store = openStore(file, { log: () => {} })
  assert.equal(store.count('jobs'), 0)
  assert.ok(Date.now() - started < 2000, 'opening waited for the writer')
  store.close()
  writer.exec('ROLLBACK')
  writer.close()
  gone(file)
})

test('the job list carries the jobs a job waits on, and migration 5 puts them in the rows written before (NGE-9981)', () => {
  // The break: the list left blockedBy out, so every crew script that reads the list (standing-still, free-fill,
  // start-session, blocked-jobs) took a job that waits on another for a job that waits on nothing.
  const waits = { ...JOB, id: 'j2', blockedBy: [{ id: 'j9', identifier: 'NGE-9', title: 'The check', status: 'in_progress' }] }
  const file = oldYard()
  let store = openStore(file, { migrations: [] })
  store.put('jobs', waits)
  store.put('jobs', { ...JOB, id: 'j3', blockedBy: [] })
  const listed = (s, id) => JSON.parse(s.row('SELECT list_raw FROM jobs WHERE id = ?', id).list_raw)
  assert.deepEqual(listed(store, 'j2').blockedBy, waits.blockedBy)
  // A row written by a Botyard that left the field out, as every store holds today:
  store.db.exec("UPDATE jobs SET list_raw = json_remove(list_raw, '$.blockedBy')")
  assert.equal(listed(store, 'j2').blockedBy, undefined)
  store.close()
  const said = []
  store = openStore(file, { migrations: MIGRATIONS.filter((m) => m.version <= 5), log: (line) => said.push(line) })
  assert.deepEqual(listed(store, 'j2').blockedBy, waits.blockedBy)
  assert.equal(listed(store, 'j3').blockedBy, undefined)    // a job that waits on nothing is not rewritten
  assert.ok(said.some((line) => /^migration 5 \(the job list carries the jobs each job waits on\) ran in .*: 1 jobs$/.test(line)), said.join('\n'))
  store.close()
  gone(file)
})
