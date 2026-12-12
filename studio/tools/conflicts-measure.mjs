#!/usr/bin/env node
/**
 * Measure the merge conflicts in a store's history: which jobs' work did not merge into main, in which files,
 * what stood on main's side (another job's work, or a commit made straight on main), whether the two jobs ran
 * side by side, and what each conflict cost in runs afterwards.
 *
 *   node studio/tools/conflicts-measure.mjs [--store <studio.db>] [--days 30] [--until <ISO time>] [--json] [--list]
 *
 * Reads only: the store is opened read-only; the repositories are only asked for their history, and the trial
 * merges (git merge-tree) write their objects to a temporary folder, not into the repository.
 *
 * A conflict is found by the words the yard's own scripts leave on a job when a merge is refused (track-tools/
 * land.mjs "does not merge cleanly", a landing script's "conflicts with main in ...", a send-back with the mark
 * `botyard-send-back: n merge`, a proof list's "FAIL merges_clean", git's own "CONFLICT (" lines). One conflict
 * is one commit that did not merge; the same commit refused five times is counted once, with five refusals.
 * When the commit is still in the repository the merge is made again against main as it stood then, so the files
 * are git's answer and not the comment's.
 */
import { kindOfFile } from '../server/engine/overlap.mjs'
import { conflictsIn, options } from './conflicts-lib.mjs'

const { has, file, days, from, until, cacheFile, progress } = options()
let record
try { record = conflictsIn({ file, from, until, cacheFile, progress }) } catch (err) { console.error(err.message); process.exit(1) }
const { rows, said, conflicts, hours } = record
const args = { includes: (flag) => has(flag.replace(/^--/, '')) }

// ── the report ──────────────────────────────────────────────────────────────────────

const count = (list, key) => { const m = new Map(); for (const x of list) m.set(key(x), (m.get(key(x)) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1]) }
const sum = (list, key) => list.reduce((n, x) => n + key(x), 0)
const real = conflicts.filter((c) => c.real)
const clean = conflicts.filter((c) => c.verdict === 'clean when made again')
const withFiles = real.filter((c) => c.files.length)
const perProject = count(conflicts, (c) => c.project).map(([project]) => {
  const all = conflicts.filter((c) => c.project === project); const mine = all.filter((c) => c.real)
  const started = rows('SELECT COUNT(DISTINCT r.job_id) n FROM runs r JOIN jobs j ON j.id = r.job_id WHERE r.started_at >= ? AND r.started_at <= ? AND j.project_id IN (SELECT id FROM projects WHERE name = ?)', from, until, project)[0].n
  return { project, conflicts: mine.length, jobs: new Set(mine.map((c) => c.job)).size, jobsRun: started, cleanWhenMadeAgain: all.filter((c) => c.verdict === 'clean when made again').length, refusals: sum(mine, (c) => c.refusals), runsAfter: sum(mine, (c) => c.runsAfter), hoursAfter: hours(sum(mine, (c) => c.hoursAfter) * 3_600_000) }
}).sort((a, b) => b.conflicts - a.conflicts)
const fileCounts = count(withFiles.flatMap((c) => c.files.map((f) => `${c.repo}: ${f}`)), (f) => f)
const kindCounts = count(withFiles.flatMap((c) => [...new Set(c.files.map(kindOfFile))]), (k) => k)
const onlyKind = count(withFiles, (c) => { const kinds = [...new Set(c.files.map(kindOfFile))]; return kinds.length === 1 ? `only ${kinds[0]}` : kinds.every((k) => k !== 'source' && k !== 'test') ? 'no source or test in it' : 'source or tests among them' })
/** The other side of each conflict, one answer per conflict: the closest way the rule could have seen it. */
const ORDER = ['ran side by side', 'the other was built and not yet in main when this one started', 'this one was built and waited; the other started after', 'one after the other', 'unknown job', 'straight on main', 'not known']
const sideOf = (c) => { const hows = c.others.map((o) => o.how || o.who); return ORDER.find((h) => hows.includes(h)) || 'not known' }
const sides = count(withFiles, sideOf)
const sideBySide = withFiles.filter((c) => ['ran side by side', 'the other was built and not yet in main when this one started'].includes(sideOf(c)))
const waits = sideBySide.map((c) => Math.min(...c.others.filter((o) => o.waitToLandMinutes).map((o) => o.waitToLandMinutes))).filter(Number.isFinite).sort((a, b) => a - b)
const report = {
  from, until, days, comments: said.length, commits: conflicts.length,
  conflicts: real.length, jobs: new Set(real.map((c) => c.job)).size,
  verdicts: Object.fromEntries(count(conflicts, (c) => c.verdict)),
  cleanWhenMadeAgain: { commits: clean.length, saidByAProofListThatNamedNoFile: clean.filter((c) => c.noNames).length, runsAfter: sum(clean, (c) => c.runsAfter), hoursAfter: hours(sum(clean, (c) => c.hoursAfter) * 3_600_000) },
  filesKnown: withFiles.length, perProject, sides: Object.fromEntries(sides),
  couldHaveWaited: { conflicts: sideBySide.length, waitToLandMinutes: waits, runsAfter: sum(sideBySide, (c) => c.runsAfter), hoursAfter: hours(sum(sideBySide, (c) => c.hoursAfter) * 3_600_000) },
  cost: { runsAfter: sum(real, (c) => c.runsAfter), hoursAfter: hours(sum(real, (c) => c.hoursAfter) * 3_600_000), refusals: sum(real, (c) => c.refusals) },
  kinds: Object.fromEntries(kindCounts), mix: Object.fromEntries(onlyKind), topFiles: fileCounts.slice(0, 25),
  ...(args.includes('--list') ? { list: conflicts } : {}),
}

if (args.includes('--json')) { console.log(JSON.stringify(report, null, 2)); process.exit(0) }
const line = (...cells) => console.log(cells.join('  '))
console.log(`Merge conflicts, ${from.slice(0, 10)} to ${until.slice(0, 10)} (${days} days)\n`)
console.log(`${report.comments} comments say a merge was refused, about ${report.commits} commits:`)
for (const [verdict, n] of Object.entries(report.verdicts)) line(`  ${String(n).padStart(4)}`, verdict)
console.log(`\n${report.conflicts} are counted as conflicts (${report.jobs} jobs, refused ${report.cost.refusals} times). After the first refusal those jobs ran ${report.cost.runsAfter} more times, ${report.cost.hoursAfter} run-hours.`)
console.log(`${clean.length} commits were said to conflict and merge cleanly into main as it stood then (${report.cleanWhenMadeAgain.saidByAProofListThatNamedNoFile} said so by a proof list that named no file); their jobs ran ${report.cleanWhenMadeAgain.runsAfter} more times, ${report.cleanWhenMadeAgain.hoursAfter} run-hours.\n`)
console.log('Per project: conflicts, jobs with one (of jobs that ran), clean when made again, runs after, run-hours after')
for (const p of perProject) line(`  ${p.project.slice(0, 26).padEnd(26)}`, String(p.conflicts).padStart(4), `${p.jobs} of ${p.jobsRun}`.padStart(12), String(p.cleanWhenMadeAgain).padStart(4), String(p.runsAfter).padStart(5), String(p.hoursAfter).padStart(7))
console.log(`\nWhat stood on main's side, for the ${withFiles.length} conflicts whose files are known (one answer each, the closest):`)
for (const [how, n] of sides) line(`  ${String(n).padStart(4)}`, how)
console.log(`\nA wait could have helped ${report.couldHaveWaited.conflicts} of them (${report.couldHaveWaited.runsAfter} runs after, ${report.couldHaveWaited.hoursAfter} run-hours). Minutes the later job would have waited for the other to land: ${waits.join(', ') || 'none'}.`)
console.log('\nKinds of file (conflicts with at least one such file):')
for (const [kind, n] of kindCounts) line(`  ${String(n).padStart(4)}`, kind)
console.log('What each conflict was made of:')
for (const [kind, n] of onlyKind) line(`  ${String(n).padStart(4)}`, kind)
console.log('\nFiles that conflict most:')
for (const [f, n] of report.topFiles) line(`  ${String(n).padStart(4)}`, `${f}  (${kindOfFile(f.split(': ')[1])})`)
if (args.includes('--list')) {
  console.log('\nEach commit:')
  for (const c of conflicts) {
    console.log(`  ${c.at.slice(0, 16)} ${c.job} (${c.project}) ${c.commit || 'no commit named'}: ${c.verdict}, refused ${c.refusals}x, ${c.runsAfter} runs after${c.files.length ? `; files: ${c.files.slice(0, 6).join(', ')}${c.files.length > 6 ? ` and ${c.files.length - 6} more` : ''}` : ''}`)
    for (const o of c.others) console.log(`      ${o.who}: ${o.how || o.subject?.slice(0, 60) || ''}${o.togetherMinutes ? ` (${o.togetherMinutes} min together)` : ''}${o.waitToLandMinutes ? `, in main ${o.waitToLandMinutes} min after this one started` : ''} in ${o.files.slice(0, 4).join(', ')}`)
  }
}
