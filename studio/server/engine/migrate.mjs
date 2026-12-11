/**
 * How the store's file is brought up to this Botyard when it is opened (docs/store-migrations.md):
 *
 *   1. A file written by a newer Botyard is refused: this one would not know what is in it.
 *   2. The file is compared with the tables the code describes, and every table, column and index it
 *      lacks is added. Nothing is ever taken away or changed here, so this needs no copy of the file.
 *   3. The numbered migrations the file has not had yet run in order, each in one transaction with the
 *      note that it ran. One that fails is undone and named, and the store is not opened.
 *      Before the first one that changes anything, the file is copied beside itself.
 *
 * A file that is already up to date is only read: opening it takes no write lock, so a script can open
 * the store while the engine is writing.
 *
 * This file knows nothing about what is in the tables; the list of migrations is in migrations.mjs.
 */
import fs from 'node:fs'
import path from 'node:path'

/** The schema of the store before it had numbered migrations. */
export const FIRST_SCHEMA = 1

const metaOf = (db, key) => db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null
const setMeta = (db, key, value) => { db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value)) }
const versionOf = (db) => Number(metaOf(db, 'schema_version') || 0)
const q = (name) => `"${name}"`
const size = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.ceil(bytes / 1e3)} kB`)
const seconds = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`)

/** Everything inside `work` is written together or not at all, and no other writer gets in between. */
function writing(db, work) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (err) {
    try { db.exec('ROLLBACK') } catch { /* nothing was open */ }
    throw err
  }
}

/**
 * The list of migrations must be one a store can follow: whole numbers above the first schema, rising,
 * each with a plain name and a function. Returns the newest schema the list reaches.
 */
export function newestOf(migrations) {
  let last = FIRST_SCHEMA
  for (const m of migrations) {
    if (!Number.isInteger(m.version) || m.version <= last) throw new Error(`The store's migrations are out of order: ${m.version} (${m.name || 'no name'}) comes after ${last}`)
    if (!m.name || typeof m.run !== 'function') throw new Error(`The store's migration ${m.version} needs a name and a function`)
    last = m.version
  }
  return last
}

/** Why a store newer than this Botyard is not opened. */
function refuseNewer(db, version, newest, botyard) {
  if (version <= newest) return
  const by = metaOf(db, 'schema_written_by')
  throw new Error(`This store was written by a newer Botyard (${by ? `version ${by}, ` : ''}schema ${version}). This Botyard${botyard ? ` (${botyard})` : ''} knows up to schema ${newest} and will not open it. Start the newer Botyard again, or put back the copy made before the upgrade (the file beside the store named "before-schema-...").`)
}

const indexName = (table, index) => `${table}_by_${index.join('_')}`

/** The columns a table has by its description, with their types. */
function columnsOf(table, typeOf) {
  const out = Object.keys(table.cols).map((c) => [c, typeOf(c)])
  if (table.raw !== false) out.push(['raw', table.packed ? 'BLOB' : 'TEXT'])
  for (const extra of table.more || []) out.push([extra, 'TEXT'])
  return out
}

/**
 * What the file lacks of what the tables describe. Only reads. A table whose key in the file is not the
 * key the code writes by cannot be mended by adding, so it is refused here, by name.
 */
export function lacking(db, tables, typeOf) {
  const have = new Map()
  for (const r of db.prepare("SELECT m.name AS tbl, p.name AS col, p.pk AS pk FROM sqlite_master m, pragma_table_info(m.name) p WHERE m.type = 'table'").all()) {
    if (!have.has(r.tbl)) have.set(r.tbl, { cols: new Set(), key: [] })
    have.get(r.tbl).cols.add(r.col)
    if (r.pk) have.get(r.tbl).key.push(r.col)
  }
  const indexes = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name))
  const out = { tables: [], columns: [], indexes: [] }
  for (const [name, table] of Object.entries(tables)) {
    const found = have.get(name)
    if (!found) out.tables.push(name)
    else {
      if ([...found.key].sort().join(', ') !== [...table.key].sort().join(', ')) {
        throw new Error(`The store's table ${name} is keyed by (${found.key.join(', ') || 'nothing'}) in the file and by (${table.key.join(', ')}) in this Botyard. A key cannot be changed by adding a column: it needs a numbered migration (docs/store-migrations.md).`)
      }
      for (const [col, type] of columnsOf(table, typeOf)) if (!found.cols.has(col)) out.columns.push({ table: name, col, type })
    }
    for (const index of table.indexes || []) if (!indexes.has(indexName(name, index))) out.indexes.push({ table: name, index })
  }
  out.any = out.tables.length + out.columns.length + out.indexes.length > 0
  return out
}

function add(db, tables, typeOf, lacks) {
  for (const name of lacks.tables) {
    const table = tables[name]
    db.exec(`CREATE TABLE ${q(name)} (${columnsOf(table, typeOf).map(([c, type]) => `${q(c)} ${type}`).join(', ')}, PRIMARY KEY (${table.key.map(q).join(', ')}))`)
  }
  for (const { table, col, type } of lacks.columns) db.exec(`ALTER TABLE ${q(table)} ADD COLUMN ${q(col)} ${type}`)
  for (const { table, index } of lacks.indexes) db.exec(`CREATE INDEX ${q(indexName(table, index))} ON ${q(table)} (${index.map(q).join(', ')})`)
}

/**
 * Steps 1 and 2: refuse a newer file, then add what the file lacks. A file with no tables yet is a new
 * store: it is made as the code describes it and marked as the newest schema, with no migration to run.
 * Returns the schema the file is at, and whether it was just made.
 */
export function matchTables(db, { tables, typeOf, newest, botyard = '', log = () => {} }) {
  let version = versionOf(db)
  refuseNewer(db, version, newest, botyard)
  let made = false
  if (version === 0 || lacking(db, tables, typeOf).any) {
    writing(db, () => {
      // Read again now that no one else can write: another opener may have done this a moment ago.
      version = versionOf(db)
      refuseNewer(db, version, newest, botyard)
      const lacks = lacking(db, tables, typeOf)
      made = version === 0 && lacks.tables.length === Object.keys(tables).length
      add(db, tables, typeOf, lacks)
      if (made) {
        version = newest
        setMeta(db, 'schema_version', newest)
        setMeta(db, 'schema_new_at', newest)
        setMeta(db, 'schema_written_by', botyard)
      } else {
        // Tables but no number: an early store that stopped before it wrote one. It is the first schema.
        if (version === 0) {
          version = FIRST_SCHEMA
          setMeta(db, 'schema_version', version)
        }
        for (const name of lacks.tables) log(`added the table ${name}`)
        for (const { table, col } of lacks.columns) log(`added the column ${table}.${col}`)
        for (const { table, index } of lacks.indexes) log(`added the index of ${table} by ${index.join(', ')}`)
      }
    })
  }
  return { version, made }
}

const two = (n) => String(n).padStart(2, '0')
const fileStamp = (d) => `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`

/**
 * Copy the store beside itself as it is now, before migration `m` changes it. The copy is one whole
 * file (what waits in the write-ahead file is in it). Refused, and so is the upgrade, when the disk has
 * no room for the copy and for the migration's own writing. Returns the copy's path and size.
 */
export function copyAside(db, file, m, { log = () => {}, statfs = (dir) => fs.statfsSync(dir), now = () => new Date() } = {}) {
  const whole = path.resolve(file)
  const dir = path.dirname(whole)
  const bytes = db.prepare('PRAGMA page_count').get().page_count * db.prepare('PRAGMA page_size').get().page_size
  const s = statfs(dir)
  const free = Number(s.bavail) * Number(s.bsize)
  const need = bytes * 2
  if (free < need) {
    throw new Error(`The store (${size(bytes)}) is due migration ${m.version} (${m.name}). That needs ${size(need)} free, for a copy of the store and for room to work, and ${dir} has ${size(free)}. Free some room and start again, or set BOTYARD_STORE_NO_COPY=1 to go on without the copy.`)
  }
  let target = `${whole}.before-schema-${m.version}-${fileStamp(now())}`
  for (let n = 2; fs.existsSync(target); n += 1) target = `${target.replace(/~\d+$/, '')}~${n}`
  const started = Date.now()
  db.prepare('VACUUM INTO ?').run(target)
  const copied = fs.statSync(target).size
  if (!copied) throw new Error(`The copy of the store before migration ${m.version} came out empty: ${target}`)
  log(`copied the store to ${target} (${size(copied)}, ${seconds(Date.now() - started)}) before migration ${m.version} (${m.name})`)
  return { file: target, bytes: copied }
}

/**
 * Step 3: run the migrations the store has not had, in order. `store` is the open store, so a migration
 * reads and writes the way the rest of the engine does; `within` runs a piece of work in one write
 * transaction of that store.
 *
 * A migration is `{ version, name, run(store), legacy?, needed?(store) }`:
 *   legacy  the `meta` key an older Botyard wrote when it did this same work; a store that has the key
 *           is marked as having had the migration, and it does not run again
 *   needed  says, by reading only, whether there is anything to do; a store with nothing to do is marked
 *           and neither copied nor written
 * Returns the schema the store is at.
 */
export function runMigrations(store, { db, file, migrations, from, within, botyard = '', log = () => {}, copy = true, statfs, now = () => new Date() }) {
  let version = from
  let aside = null
  let changedSinceCopy = false
  const dropUnusedCopy = (why) => {
    if (!aside || changedSinceCopy) return
    fs.rmSync(aside.file, { force: true })
    log(`removed the copy ${aside.file}: ${why}`)
    aside = null
  }
  for (const m of migrations) {
    if (m.version <= version) continue
    const before = metaOf(db, m.legacy || '') !== null && Boolean(m.legacy)
    let how = 'ran'
    const failed = (err) => {
      dropUnusedCopy('nothing was changed, so the store is as the copy was')
      return new Error(`The store's migration ${m.version} (${m.name}) failed and was undone: ${err?.message || err}. The store is still at schema ${version}.`, { cause: err })
    }
    try {
      if (before) how = 'done before'
      else if (m.needed && !m.needed(store)) how = 'nothing to do'
    } catch (err) { throw failed(err) }
    // No room for the copy stops the upgrade with its own plain message.
    if (how === 'ran' && copy && !aside && file !== ':memory:') aside = copyAside(db, file, m, { log, statfs, now })
    const started = Date.now()
    let done
    try {
      done = within(() => {
        // Another opener may have taken this step while this one was copying or waiting.
        if (versionOf(db) >= m.version) return null
        const note = how === 'ran' ? m.run(store) : undefined
        const ms = Date.now() - started
        setMeta(db, `migration:${m.version}`, JSON.stringify({ name: m.name, how, at: now().toISOString(), ms, by: botyard }))
        setMeta(db, 'schema_version', m.version)
        setMeta(db, 'schema_written_by', botyard)
        return { ms, note }
      })
    } catch (err) { throw failed(err) }
    version = m.version
    if (!done) continue
    if (how === 'ran') {
      changedSinceCopy = true
      log(`migration ${m.version} (${m.name}) ran in ${seconds(done.ms)}${done.note !== undefined && done.note !== null && done.note !== '' ? `: ${done.note}` : ''}`)
    } else {
      log(`migration ${m.version} (${m.name}) ${how === 'done before' ? 'was done on this store before migrations were numbered' : 'had nothing to do'}`)
    }
  }
  dropUnusedCopy('another Botyard did the upgrade first')
  if (version !== from) log(`the store is at schema ${version}${aside ? `; the store as it was is kept in ${aside.file}` : ''}`)
  return version
}
