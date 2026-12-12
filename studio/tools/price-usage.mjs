#!/usr/bin/env node
/**
 * Price the usage rows already in a store (docs/prices.md): what each run's tokens would cost at list
 * price, written beside the row. Nothing is billed and no billed amount is changed.
 *
 *   node studio/tools/price-usage.mjs [--home <Botyard's home folder>] [--days 7] [--json]
 *       a dry run: the store is opened read-only, nothing is changed. Prints what would be written,
 *       the cost by model, and the last days by bot and by project with the dearest jobs.
 *   node studio/tools/price-usage.mjs --write [--all]
 *       writes the list price onto every usage row that has none (--all: onto every row again, after
 *       a price was corrected). Stop Botyard first, or run it while the crew is quiet.
 *
 * Exit 0 when done, 1 when the store or the price table could not be read.
 */
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { defaultDataDir, storeFile } from '../server/engine/names.mjs'
import { listDollars, ownPricesFile, priceStore, readPrices } from '../server/engine/prices.mjs'

const args = process.argv.slice(2)
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? String(args[i + 1] || '') : '' }
const home = path.resolve(opt('home') || process.env.BOTYARD_HOME || defaultDataDir())
const days = Math.max(1, Number(opt('days')) || 7)
const write = args.includes('--write')
const file = storeFile(home)
if (!fs.existsSync(file)) { console.error(`No store at ${file}`); process.exit(1) }

const table = readPrices({ dataDir: home })
if (!table.rows.length) { console.error(`The price table is empty: ${table.problems.join('; ')}`); process.exit(1) }

const db = new DatabaseSync(file, write ? {} : { readOnly: true })
if (write) db.exec('PRAGMA busy_timeout = 5000;')
const store = {
  db,
  rows: (sql, ...params) => db.prepare(sql).all(...params),
  tx: (work) => { db.exec('BEGIN IMMEDIATE'); try { work(); db.exec('COMMIT') } catch (err) { db.exec('ROLLBACK'); throw err } },
}

const since = new Date(Date.now() - days * 86_400_000).toISOString()
const blank = () => ({ cents: 0, runs: 0, unpriced: new Map() })
const week = { bots: new Map(), projects: new Map(), jobs: new Map() }
const ever = { jobs: new Map() }
const jobProject = new Map(store.rows('SELECT id, project_id FROM jobs').map((j) => [j.id, j.project_id]))
const add = (map, key, row, cost) => {
  const sum = map.get(key) || blank()
  sum.runs += 1
  sum.cents += Number(cost.listCents) || 0
  if (cost.listStatus === 'unpriced') sum.unpriced.set(row.model || 'unknown', (sum.unpriced.get(row.model || 'unknown') || 0) + 1)
  map.set(key, sum)
}
const report = priceStore(store, table, {
  write, all: args.includes('--all'),
  each: (row, cost) => {
    if (row.job_id) add(ever.jobs, row.job_id, row, cost)
    if (row.at < since) return
    add(week.bots, row.agent_id || '', row, cost)
    add(week.projects, row.project_id || jobProject.get(row.job_id) || '', row, cost)
    if (row.job_id) add(week.jobs, row.job_id, row, cost)
  },
})

const bots = new Map(store.rows('SELECT id, name FROM agents').map((a) => [a.id, a.name]))
const projects = new Map(store.rows('SELECT id, name FROM projects').map((p) => [p.id, p.name]))
const jobName = (id) => { const j = store.rows('SELECT identifier, title FROM jobs WHERE id = ?', id)[0]; return j ? `${j.identifier || ''} ${String(j.title || '').slice(0, 70)}`.trim() : id }
const lines = (map, nameOf, top = 0) => [...map].map(([id, s]) => ({ name: nameOf(id), cents: Math.round(s.cents * 10_000) / 10_000, runs: s.runs, unpriced: [...s.unpriced].map(([model, runs]) => ({ model, runs })) }))
  .sort((a, b) => b.cents - a.cents || b.runs - a.runs).slice(0, top || undefined)
const out = {
  store: file, wrote: write, prices: { checked: table.checked, rows: table.rows.length, own: fs.existsSync(ownPricesFile(home)), problems: table.problems },
  ...report,
  days,
  bots: lines(week.bots, (id) => bots.get(id) || 'No bot'),
  projects: lines(week.projects, (id) => projects.get(id) || 'No project'),
  dearestJobs: lines(week.jobs, jobName, 10),
  dearestJobsEver: lines(ever.jobs, jobName, 10),
}
db.close()

if (args.includes('--json')) { console.log(JSON.stringify(out, null, 2)); process.exit(0) }

const money = (cents) => listDollars(cents).padStart(11)
const notPriced = (u) => (u.length ? `   not priced: ${u.map((m) => `${m.model}${m.runs > 1 ? ` (${m.runs} runs)` : ''}`).join(', ')}` : '')
console.log(`${write ? 'Priced' : 'Dry run, nothing changed:'} ${file}`)
console.log(`Price table checked ${table.checked}, ${table.rows.length} rows${out.prices.own ? ', with your own config/prices.json' : ''}.`)
for (const problem of table.problems) console.log(`  left out: ${problem}`)
console.log(`\n${report.rows} usage rows; ${report.changed} ${write ? 'written' : 'would be written'}.`)
console.log(`  priced ${report.priced} (${report.byBasis.tool} by the tool's own figure, ${report.byBasis.table - report.free} by the table), free ${report.free}, not priced ${report.unpriced}`)
console.log(`  all of it at list price: ${listDollars(report.cents)}. This is equivalent cost, not money spent.`)
console.log('\nBy model')
for (const m of report.models) console.log(`  ${m.status === 'unpriced' ? ' not priced' : m.status === 'free' ? '       free' : money(m.cents)}  ${String(m.rows).padStart(5)} rows  ${m.provider}  ${m.model}${m.basis ? `  (${m.basis})` : ''}`)
console.log(`\nLast ${days} days by bot`)
for (const b of out.bots) console.log(`  ${money(b.cents)}  ${String(b.runs).padStart(5)} runs  ${b.name}${notPriced(b.unpriced)}`)
console.log(`\nLast ${days} days by project`)
for (const p of out.projects) console.log(`  ${money(p.cents)}  ${String(p.runs).padStart(5)} runs  ${p.name}${notPriced(p.unpriced)}`)
console.log(`\nDearest jobs, last ${days} days`)
for (const j of out.dearestJobs) console.log(`  ${money(j.cents)}  ${String(j.runs).padStart(5)} runs  ${j.name}${notPriced(j.unpriced)}`)
console.log('\nDearest jobs ever')
for (const j of out.dearestJobsEver) console.log(`  ${money(j.cents)}  ${String(j.runs).padStart(5)} runs  ${j.name}${notPriced(j.unpriced)}`)
