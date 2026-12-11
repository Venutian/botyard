#!/usr/bin/env node
/**
 * Measure how long work takes from its builder's first run to main, and where it waits: building, waiting for a
 * check, checking, fix rounds, waiting for a ruling, waiting for the landing step, landing. Per project.
 *
 *   node studio/tools/landing-measure.mjs [--store <studio.db>] [--days 30] [--until <ISO time>] [--behind 20] [--json] [--list]
 *
 * Reads only: the store is opened read-only and the repositories are only asked for their history.
 *
 * A piece of work is found from the merges on main's own line: a merge named after a job ("Merge: <title>",
 * "Merge LH-12: ...") landed that job's piece, and a merge of a landing job ("Land Lighthouse: LH-12, LH-15 ...")
 * landed every piece it lists. Commits made straight on main belong to no job and are not counted.
 */
import { options } from './conflicts-lib.mjs'
import { landingsIn, summary, LEGS } from './landing-lib.mjs'

const { opt, has, file, days, from, until } = options()
const behindLimit = Number(opt('behind', '20')) || 20
let found
try { found = landingsIn({ file, from, until, behindLimit }) } catch (err) { console.error(err.message); process.exit(1) }
const { pieces, merges, unmatched, noBuilderRun, again, tries, testsTries } = found

const projects = [...new Set(pieces.map((p) => p.project))].map((name) => ({ project: name, ...summary(pieces.filter((p) => p.project === name), { behindLimit }) })).sort((a, b) => b.totalHours - a.totalHours)
const all = summary(pieces, { behindLimit })
const landingWaits = pieces.map((p) => p.legs['waiting for the landing step']).sort((a, b) => a - b)
const report = {
  from, until, days, merges: merges.length, mergesOfNoJob: unmatched.length, piecesWithNoBuilderRun: noBuilderRun.length,
  all, projects,
  mergesBehind: { limit: behindLimit, over: merges.filter((m) => m.behind > behindLimit).length, of: merges.length },
  landedAgainLater: { pieces: new Set(again.map((a) => a.job)).size, merges: again.length },
  landingStep: tries, testsStep: testsTries,
  waitForLanding: { over60: landingWaits.filter((m) => m > 60).length, over360: landingWaits.filter((m) => m > 360).length, over1440: landingWaits.filter((m) => m > 1440).length },
  ...(has('list') ? { list: pieces } : {}),
}
if (has('json')) { console.log(JSON.stringify(report, null, 2)); process.exit(0) }

const span = (minutes) => minutes < 90 ? `${Math.round(minutes)} min` : minutes < 2880 ? `${Math.round(minutes / 6) / 10} h` : `${Math.round(minutes / 144) / 10} d`
const table = (s) => { for (const l of s.legs) if (l.hours) console.log(`    ${String(l.hours).padStart(8)} h  ${String(l.share).padStart(3)}%  longest leg of ${String(l.longestIn).padStart(3)}  ${l.leg}`) }
console.log(`First run to main, ${from.slice(0, 10)} to ${until.slice(0, 10)} (${days} days)\n`)
console.log(`${merges.length} merges on main's own line; ${unmatched.length} name no job; ${noBuilderRun.length} pieces have no builder's run.`)
console.log(`${all.pieces} pieces of work landed: median ${span(all.medianMinutes)}, a quarter over ${span(all.p75Minutes)}, worst ${span(all.worstMinutes)}; ${all.within45} within 45 minutes.`)
console.log(`\nWhere the ${all.totalHours} hours went:`)
table(all)
console.log(`\nBehind main when it landed: ${all.behind.over} of ${all.pieces} pieces were more than ${behindLimit} of main's commits behind (median ${all.behind.median}); of all ${merges.length} merges, ${report.mergesBehind.over}.`)
console.log(`Landed by a landing job made afterwards: ${all.byLandingJob}. Landed again later (work left behind by the first merge): ${report.landedAgainLater.pieces} pieces.`)
console.log(`Waited for the landing step more than an hour: ${report.waitForLanding.over60}; more than six hours: ${report.waitForLanding.over360}; more than a day: ${report.waitForLanding.over1440}.`)
for (const [name, t, passed] of [['landing', tries, 'landed'], ['tests', testsTries, 'passed']]) {
  if (!t.tries) continue
  console.log(`\nThe track's ${name} step: ${t.tries} tries, ${t.failed} failed; ${t.notTheWorks} of those for a reason not in the work:`)
  for (const [why, n] of Object.entries(t.causes).sort((x, y) => y[1] - x[1])) console.log(`    ${String(n).padStart(4)}  ${why}`)
  console.log(`  ${t.tripsRefusedNotForTheWork} requests were first refused for a reason not in the work: ${t.landedLater} ${passed} later (median ${span(t.medianMinutesLater)} later), ${t.notLanded} did not on that trip; ${t.runsAfter} runs followed, ${t.runHoursAfter} run-hours.`)
}
console.log('\nPer project:')
for (const p of projects) {
  console.log(`\n  ${p.project}: ${p.pieces} pieces, median ${span(p.medianMinutes)}, a quarter over ${span(p.p75Minutes)}, worst ${span(p.worstMinutes)}; ${p.behind.over} more than ${behindLimit} behind; ${p.totalHours} h in all`)
  table(p)
}
if (has('list')) {
  console.log('\nEach piece (slowest first):')
  for (const p of [...pieces].sort((a, b) => b.minutes - a.minutes)) {
    const top = LEGS.filter((l) => p.legs[l] >= 1).sort((a, b) => p.legs[b] - p.legs[a]).slice(0, 3).map((l) => `${l} ${span(p.legs[l])}`).join(', ')
    console.log(`  ${p.job} (${p.project}) ${span(p.minutes)}, ${p.behind} behind${p.byLandingJob ? ', by a landing job' : ''}: ${top}  ${p.title.slice(0, 70)}`)
  }
}
