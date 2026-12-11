# The store's schema and its migrations

The store is one SQLite file, `studio.db` in Botyard's home folder. Every time it is opened
(`openStore` in `studio/server/engine/store.mjs`) the file is brought up to the Botyard that opens it.
The work is in `studio/server/engine/migrate.mjs`; the list of migrations is in
`studio/server/engine/migrations.mjs`.

## What happens when the store is opened

1. **A newer store is refused.** `meta.schema_version` is the file's schema number and
   `meta.schema_written_by` the Botyard version that last moved it. If the number is higher than this
   Botyard knows, the store is not opened and the message says which version wrote it.
2. **What the file lacks is added.** The file is compared with `TABLES` and every missing table, column
   and index is added. Nothing is removed or changed in this step, so it makes no copy. Each addition
   is logged (`[store] added the column jobs.shelf`).
3. **The numbered migrations run.** Each one the file has not had runs once, in order, in one
   transaction together with the note that it ran. One that fails is undone, the error names it, and the
   store is not opened; the migrations before it stay done.

Before the first migration that changes anything, the store is copied beside itself as
`studio.db.before-schema-<number>-<date>-<time>` (one whole file, made with `VACUUM INTO`), and the log
says where. The copy needs room: the upgrade is refused unless the disk has twice the store's size
free, one for the copy and one for the migration's own writing. `BOTYARD_STORE_NO_COPY=1` goes on
without the copy. If the migration fails before anything was changed, the copy is removed again. Copies
are not removed otherwise; delete one when you no longer want to go back.

A store that is up to date is only read when it is opened: no write lock is taken and nothing is logged.
A new store is made straight from `TABLES` at the newest number, and no migration runs on it.

What the store has had is in `meta`: `schema_version`, `schema_written_by`, and one row
`migration:<number>` for each migration with its name, when, how long, and how it went (`ran`,
`nothing to do`, or `done before` for work an older Botyard did under its own key).

## Adding a table, a column or an index

Add it to `TABLES` (or to the table file it spreads in). That is all: step 2 adds it to every yard that
already exists the next time its store is opened. Rows written before have the new column empty until
they are written again; if they must be filled, add a migration that fills them.

A whole-number column also goes into `WHOLE_NUMBERS` in `store.mjs`, before it first ships: a column's
type cannot be changed by adding.

## Adding a migration

A migration is for what adding cannot do: rewriting rows, filling a new column, dropping or renaming
something, changing a table's key.

Add an entry at the end of `MIGRATIONS` in `migrations.mjs`, with the next number:

```js
{
  version: 5,
  name: 'fill the shelf of every job',
  needed: (store) => Boolean(store.row('SELECT 1 AS there FROM jobs WHERE shelf IS NULL LIMIT 1')),
  run: (store) => {
    const set = store.db.prepare('UPDATE jobs SET shelf = ? WHERE id = ?')
    const rows = store.rows('SELECT id, raw FROM jobs WHERE shelf IS NULL')
    for (const row of rows) set.run(JSON.parse(row.raw).shelf ?? 'none', row.id)
    return `${rows.length} jobs`
  },
}
```

- `version`: the next whole number. The newest one is the store's schema number (`SCHEMA_VERSION`).
- `name`: what it does, in plain words. It is shown in the log and in an error.
- `run(store)`: the work, with the open store. It is already inside a transaction; do not commit.
  What it returns is added to its log line.
- `needed(store)`, optional: says, by reading only, whether there is anything to do. A yard with nothing
  to do is marked as having had the migration without a copy being made, which matters on a store of a
  gigabyte. Leave it out only when the migration always has work.
- `legacy`, only for the three oldest: the `meta` key an older Botyard wrote when it did the same work.

Rules:

- The tables are brought up to `TABLES` before migrations run, so a migration finds every column the
  code describes. To rename a column, add the new one to `TABLES`, copy the values and drop the old one
  in a migration.
- To change a table's key, rebuild the table in a migration (new table, copy the rows, drop the old,
  rename). The store refuses to open a table whose key differs from the code's, and names it.
- A number that has reached main is never changed or reused, and a migration that has run on anyone's
  store is never edited. A mistake is put right by the next number.
- Use SQL and the store's own reads (`store.rows`, `store.row`, `store.db`) rather than `store.put`:
  `put` writes with today's code, and a migration must do the same thing a year from now.

## Tests

`studio/test/engine-migrations.test.mjs` builds a yard from `studio/test/fixtures/store-schema-1.sql`,
the store exactly as Botyard 2.16.0 made it, opens it with today's tables and writes a row into every
table. If that fails after a change to `TABLES`, the change needs a migration. The fixture is never
edited: yards like it are on real disks.

Give a new migration its own test there: a yard as it was before, opened, with what the migration
should have changed and what it should have left alone.
