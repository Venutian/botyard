/**
 * The store's numbered migrations, oldest first (docs/store-migrations.md says how to add one).
 *
 * A migration is for what adding cannot do: rows that need rewriting, something to drop or rename, a
 * key that changes. A new table, column or index needs no migration: the store adds what its file lacks
 * every time it opens (migrate.mjs), and it does that before these run, so a migration finds every
 * column the code describes.
 *
 * Each is `{ version, name, run(store) }`, run once on a store, in one transaction. `needed(store)`
 * says by reading whether there is anything to do; `legacy` is the `meta` key an older Botyard wrote
 * when it did the same work, before migrations were numbered.
 *
 * Rules: a number that has reached main is never changed or reused, and a migration's work is never
 * edited after it has run on anyone's store; a mistake is put right by the next number.
 */
import { listRowOf } from './job-list-row.mjs'
import { convertBookedRuns } from './run-usage.mjs'

export const MIGRATIONS = [
  {
    version: 2,
    name: 'drop the jobs index a wider one replaced',
    needed: (store) => Boolean(store.row("SELECT 1 AS there FROM sqlite_master WHERE type = 'index' AND name = 'jobs_by_company_id_status'")),
    run: (store) => { store.db.exec('DROP INDEX IF EXISTS "jobs_by_company_id_status"') },
  },
  {
    version: 3,
    name: 'give every job its row for the job list',
    legacy: 'job_list_rows',
    needed: (store) => Boolean(store.row('SELECT 1 AS there FROM jobs WHERE list_raw IS NULL LIMIT 1')),
    run: (store) => {
      const set = store.db.prepare('UPDATE jobs SET list_raw = ? WHERE id = ?')
      const rows = store.rows('SELECT id, raw, last_activity_at FROM jobs WHERE list_raw IS NULL')
      for (const row of rows) set.run(JSON.stringify(listRowOf(JSON.parse(row.raw), row.last_activity_at)), row.id)
      return `${rows.length} jobs`
    },
  },
  {
    version: 4,
    name: "book every run's usage as its own share of a resumed session",
    legacy: 'usage_per_run',
    needed: (store) => Boolean(store.row('SELECT 1 AS there FROM runs LIMIT 1')),
    run: (store) => `${convertBookedRuns(store)} runs changed`,
  },
  {
    version: 5,
    name: 'the job list carries the jobs each job waits on',
    // Only the rows of jobs that wait on another: every other row is the same with or without the field.
    needed: (store) => Boolean(store.row(WAITING_ROWS_SQL.replace('id, raw, last_activity_at', '1 AS there') + ' LIMIT 1')),
    run: (store) => {
      const set = store.db.prepare('UPDATE jobs SET list_raw = ? WHERE id = ?')
      const rows = store.rows(WAITING_ROWS_SQL)
      for (const row of rows) set.run(JSON.stringify(listRowOf(JSON.parse(row.raw), row.last_activity_at)), row.id)
      return `${rows.length} jobs`
    },
  },
]

const WAITING_ROWS_SQL = "SELECT id, raw, last_activity_at FROM jobs WHERE json_array_length(json_extract(raw, '$.blockedBy')) > 0"
  + " AND json_extract(list_raw, '$.blockedBy') IS NULL"
