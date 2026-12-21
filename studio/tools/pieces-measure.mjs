#!/usr/bin/env node
/**
 * Measure how scattered a yard's work was: per project, the areas that many separate pieces and bots changed, and
 * how many new pieces a "give it to the owner" rule would have sent to an earlier piece instead. No model.
 *
 *   node studio/tools/pieces-measure.mjs [--store <studio.db>] [--days 30] [--project <name>] [--top 10] [--json]
 *
 * Reads only: the store is opened read-only and nothing is written anywhere. engine/pieces.mjs has the rules and
 * docs/pieces.md what the numbers mean.
 */
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { places } from '../server/lib/home.mjs'
import { scatter, replay, PIECES } from '../server/engine/pieces.mjs'

const argv = process.argv.slice(2)
const flag = (name, fallback = '') => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : fallback }
const has = (name) => argv.includes(`--${name}`)
const file = flag('store', path.join(places().data, 'studio.db'))
const days = Number(flag('days', PIECES.days)) || PIECES.days
const top = Number(flag('top', 10)) || 10
const only = flag('project')

let db
try { db = new DatabaseSync(file, { readOnly: true }) } catch (err) { console.error(`Cannot open the store read-only: ${err.message}`); process.exit(1) }
const names = new Map(db.prepare('SELECT id, name FROM projects').all().map((p) => [p.id, p.name]))
const bots = new Map(db.prepare('SELECT id, name FROM agents').all().map((a) => [a.id, a.name]))
const jobs = []
for (const row of db.prepare("SELECT raw FROM jobs WHERE raw LIKE '%\"changed\"%'").iterate()) {
  let job; try { job = JSON.parse(typeof row.raw === 'string' ? row.raw : Buffer.from(row.raw).toString()) } catch { continue }
  if (only && names.get(job.projectId) !== only) continue
  jobs.push({ ...job, bot: bots.get(job.assigneeAgentId) || job.assigneeAgentId || '' })
}
const now = Date.now()
const rows = scatter(jobs, { now, days })
const routed = replay(jobs, { days, from: now - days * 86_400_000 })
const byProject = new Map()
for (const r of rows) { const list = byProject.get(r.projectId) || []; list.push(r); byProject.set(r.projectId, list) }
const report = {
  store: path.basename(file), days, jobsWithFiles: jobs.length,
  projects: [...byProject].map(([id, list]) => ({
    project: names.get(id) || '(none)', areas: list.length, scattered: list.filter((r) => r.scattered).length,
    top: list.slice(0, top).map(({ projectId, goals, ...r }) => ({ ...r, goals: goals.slice(0, 6) })),
  })).sort((a, b) => b.scattered - a.scattered),
  replay: routed.map(({ projectId, ...r }) => ({ project: names.get(projectId) || '(none)', ...r, share: r.newPieces ? Math.round((r.routed / r.newPieces) * 100) / 100 : 0 })),
}
if (has('json')) { console.log(JSON.stringify(report, null, 1)); process.exit(0) }
console.log(`${report.jobsWithFiles} finished jobs with changed files, last ${days} days.`)
for (const p of report.projects) {
  if (!p.scattered) continue
  console.log(`\n${p.project}: ${p.scattered} of ${p.areas} areas scattered`)
  for (const r of p.top.filter((x) => x.scattered)) console.log(`  ${r.area}: ${r.pieces} pieces, ${r.bots} bots, ${r.jobs} jobs over ${r.days} days`)
}
console.log('\nA new piece that started where another piece already worked (would go to that owner):')
for (const r of report.replay) if (r.newPieces) console.log(`  ${r.project}: ${r.routed} of ${r.newPieces} new pieces (${Math.round(r.share * 100)}%), ${r.toAnotherBot} of them from another bot`)
