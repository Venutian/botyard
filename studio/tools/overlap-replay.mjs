#!/usr/bin/env node
/**
 * Replay the overlap rule (server/engine/overlap.mjs) over a store's history: which jobs it would have held at
 * their first start, for how long, whether the two jobs really changed a file in common, and which of the real
 * merge conflicts of the time (conflicts-measure.mjs) the wait would have prevented.
 *
 *   node studio/tools/overlap-replay.mjs [--store <studio.db>] [--days 30] [--until <ISO time>] [--cache <file>] [--list] [--json]
 *   node studio/tools/overlap-replay.mjs --wait 30,45,60,120,480 --confidence likely,maybe      several settings side by side
 *
 * Reads only (the store read-only, the repositories asked for their history). The guess and the overlap are the
 * engine's own (`predict`, `overlapOf`, `kindOfJob`, `addSeen`), asked at the moment each job really first
 * started, with what was known then: the briefs as written, what the jobs done before had changed, and for a job
 * under way the files in the commits it had made by then.
 *
 * What it cannot see, so the numbers are a floor for the holds: a change a running job had not committed yet (the
 * engine reads the folder itself), and the work of a job whose branch was removed without landing. It also leaves
 * the knock-on out: a job held an hour starts, ends and lands an hour later than it really did.
 */
import fs from 'node:fs'
import path from 'node:path'
import { OVERLAP, LEVELS, addSeen, kindOfJob, overlapOf, overlapSettings, predict, sameWork } from '../server/engine/overlap.mjs'
import { conflictsIn, options } from './conflicts-lib.mjs'

const { opt, has, file, days, from, until, cacheFile, progress } = options()
let record
try { record = conflictsIn({ file, from, until, cacheFile, progress }) } catch (err) { console.error(err.message); process.exit(1) }
const { rows, unpack, spaces, runsOf, repoAt, git, conflicts } = record
const MINUTE = 60_000
const set0 = overlapSettings({})
const waits = (opt('wait') || String(OVERLAP.waitMinutes)).split(',').map(Number).filter((n) => n > 0)
const levels = (opt('confidence') || OVERLAP.confidence).split(',').filter((l) => LEVELS.includes(l))

// ── every repository's commits, once ────────────────────────────────────────────────

const histories = new Map()
function fullHistory(repo) {
  if (histories.has(repo.root)) return histories.get(repo.root)
  const since = new Date(Date.parse(from) - 30 * 86_400_000).toISOString()
  const commits = new Map()
  for (const part of git(repo.root, ['log', '--all', `--since=${since}`, '--name-only', '--format=%x01%H%x09%P%x09%ct%x09%s']).split('\x01').filter(Boolean)) {
    const [first, ...names] = part.split('\n')
    const [sha, parents, at, ...subject] = first.split('\t')
    commits.set(sha, { sha, parents: parents ? parents.split(' ') : [], at: Number(at) * 1000, subject: subject.join('\t'), files: names.map((l) => l.trim()).filter(Boolean) })
  }
  const tips = new Map(git(repo.root, ['for-each-ref', '--format=%(refname:short)%09%(objectname)', 'refs/heads']).split('\n').filter(Boolean).map((l) => l.split('\t')))
  const line = []
  for (let at = tips.get(repo.main); commits.has(at); at = commits.get(at).parents[0]) line.push(at)
  const onLine = new Set(line)
  const landedBy = new Map()
  for (const sha of [...line].reverse()) {
    const todo = commits.get(sha).parents.slice(1)
    while (todo.length) {
      const next = todo.pop()
      if (!commits.has(next) || onLine.has(next) || landedBy.has(next)) continue
      landedBy.set(next, sha)
      todo.push(...commits.get(next).parents)
    }
  }
  const out = { commits, tips, onLine, landedBy, line }
  histories.set(repo.root, out)
  return out
}

// ── the jobs as the rule would have met them ────────────────────────────────────────

const mark = `${path.sep}.botyard${path.sep}worktrees${path.sep}`
const all = new Map()   // job id -> what the replay knows of it
for (const space of spaces) {
  if (space.strategyType !== 'git_worktree' || !space.cwd?.includes(mark) || !runsOf.has(space.sourceIssueId)) continue
  const root = path.resolve(space.cwd.slice(0, space.cwd.indexOf(mark)))
  const repo = fs.existsSync(root) ? repoAt(root) : null
  if (!repo) continue
  const raw = rows('SELECT raw FROM jobs WHERE id = ?', space.sourceIssueId)[0]
  const job = raw ? unpack(raw.raw) : null
  if (!job || job.conversationAgentId) continue
  const runs = runsOf.get(job.id)
  all.set(job.id, { job, space, repo, root: repo.root, runs, t0: runs[0].from, lastEnd: Math.max(...runs.map((r) => r.to)), own: null, landedAt: null, files: null })
}
if (progress) process.stderr.write(`\n${all.size} jobs with a folder of their own\n`)

/** A job's own commits (with their time and files) and when its work reached main; `files: null` when its work cannot be found. */
function workOf(j) {
  if (j.own) return j
  const h = fullHistory(j.repo)
  const own = []
  let tip = h.tips.get(j.space.branchName)
  if (tip && h.commits.has(tip)) {
    for (let at = tip, n = 0; h.commits.has(at) && !h.onLine.has(at) && !(j.space.baseRef && at.startsWith(j.space.baseRef)) && n < 400; at = h.commits.get(at).parents[0], n += 1) if (h.commits.get(at).parents.length < 2) own.push(h.commits.get(at))
    j.files = [...new Set(own.flatMap((c) => c.files))]
  } else {
    // The branch is gone: its work is what the merge named after the job brought into main.
    const code = j.job.identifier
    const plain = String(j.job.title || '').split(' · ')[0]
    const landing = h.line.map((sha) => h.commits.get(sha)).filter((c) => c.parents.length > 1 && c.at >= j.t0 && (c.subject === `Merge: ${j.job.title}` || c.subject === `Merge: ${plain}` || new RegExp(`\\b${code}\\b`).test(c.subject))).at(-1)
    if (landing) { for (const [sha, by] of h.landedBy) if (by === landing.sha && h.commits.get(sha).parents.length < 2) own.push(h.commits.get(sha)); j.files = [...new Set(own.flatMap((c) => c.files))] }
    tip = own[0]?.sha
  }
  // Done, its branch gone and nothing of it in main: it changed nothing (a check, a ruling, a report).
  if (!j.files && j.job.status === 'done' && !(tip && h.commits.has(tip))) j.files = []
  j.own = own
  const by = tip && h.commits.has(tip) ? (h.onLine.has(tip) ? tip : h.landedBy.get(tip)) : null
  j.landedAt = own.length && by ? h.commits.get(by).at : null
  return j
}

// ── the replay ──────────────────────────────────────────────────────────────────────

const byRoot = new Map()
for (const j of all.values()) { if (!byRoot.has(j.root)) byRoot.set(j.root, []); byRoot.get(j.root).push(j) }
const real = conflicts.filter((c) => c.real)
const conflictsOf = new Map()
for (const c of real) { if (!conflictsOf.has(c.job)) conflictsOf.set(c.job, []); conflictsOf.get(c.job).push(c) }
const hours = (ms) => Math.round(ms / 360_000) / 10

/** One pass over the window under one pair of limits. */
function replay(waitMinutes, confidence) {
  const out = { waitMinutes, confidence, started: 0, guessed: 0, held: [], why: new Map(), never: {}, score: { jobs: 0, named: 0, right: 0, changed: 0, found: 0, bySource: {} } }
  for (const [root, list] of byRoot) {
    const seen = { all: { n: 0, files: {} }, kinds: {} }
    const done = list.filter((j) => j.job.status === 'done').sort((a, b) => a.lastEnd - b.lastEnd)
    let nextDone = 0
    const guesses = new Map()
    const guessOf = (j) => { if (!guesses.has(j.job.id)) guesses.set(j.job.id, predict(j.job, { root, seen }).files); return guesses.get(j.job.id) }
    for (const w of [...list].sort((a, b) => a.t0 - b.t0)) {
      // What the repository had seen by then: every job done before this one started.
      while (nextDone < done.length && done[nextDone].lastEnd < w.t0) { const d = workOf(done[nextDone]); if (d.files) addSeen(seen, kindOfJob(d.job.title), d.files); nextDone += 1 }
      if (w.t0 < Date.parse(from) || w.t0 > Date.parse(until)) continue
      const mine = guessOf(w)
      workOf(w)
      if (mine.length && w.files?.length) {
        out.score.jobs += 1; out.score.named += mine.length; out.score.changed += w.files.length
        for (const f of mine) { const s = (out.score.bySource[`${f.from}, ${f.sure}`] ||= { named: 0, right: 0 }); s.named += 1; if (w.files.includes(f.path)) { s.right += 1; out.score.right += 1 } }
        out.score.found += w.files.filter((f) => mine.some((m) => m.path === f)).length
      }
      const never = w.job.priority === 'critical' ? 'never held: critical' : set0.never.test(w.job.title || '') ? 'never held: a landing step' : w.job.startFrom ? 'never held: it starts from a commit its job names, not from main' : ''
      if (never) { out.why.set(w.job.identifier, never); out.never[never] = (out.never[never] || 0) + 1; continue }
      out.started += 1
      if (!mine.some((f) => LEVELS.indexOf(f.sure) >= LEVELS.indexOf(confidence))) { out.why.set(w.job.identifier, 'its brief gave no guess'); continue }
      out.guessed += 1
      // Step through the wait: who holds it at this moment, and when that one is in main or no longer under way.
      const end = w.t0 + waitMinutes * MINUTE
      const on = []
      let t = w.t0
      for (let step = 0; step < 30 && t < end; step += 1) {
        let blocker = null
        for (const o of list) {
          if (o === w || o.t0 > t || sameWork(w.job, o.job) || o.job.status === 'cancelled' && o.lastEnd <= t) continue
          const live = o.runs.some((r) => r.from <= t && r.to > t)
          const lastEnded = Math.max(0, ...o.runs.filter((r) => r.to <= t).map((r) => r.to))
          if (!live && !(lastEnded && t - lastEnded < set0.landMinutes * MINUTE)) continue
          workOf(o)
          if (o.landedAt && o.landedAt <= t) continue
          const made = (o.own || []).filter((c) => c.at <= t)
          if (!live && !made.length) continue
          const claim = new Map(guessOf(o).map((f) => [f.path, f]))
          for (const c of made) for (const f of c.files) claim.set(f, { path: f, sure: 'sure' })
          const both = overlapOf(mine, [...claim.values()], confidence)
          if (!both) continue
          // When it lets go: its work in main, or its runs over and the landing window past.
          let free = t
          for (const r of o.runs) if (r.from <= free + set0.landMinutes * MINUTE && r.to > free) free = r.to
          free += set0.landMinutes * MINUTE
          if (o.landedAt && o.landedAt > t && o.landedAt < free) free = o.landedAt
          if (!blocker || o.t0 < blocker.o.t0) blocker = { o, free, ...both }
        }
        if (!blocker) break
        on.push({ job: blocker.o.job.identifier, path: blocker.path, sure: blocker.sure, landed: Boolean(blocker.o.landedAt && blocker.o.landedAt <= Math.min(blocker.free, end)), files: blocker.o.files })
        t = Math.min(blocker.free, end)
      }
      out.why.set(w.job.identifier, on.length ? on : 'the guess met no file of a job under way')
      if (!on.length) continue
      const known = w.files && on.some((o) => o.files)
      const right = known ? on.some((o) => o.files && w.files.some((f) => o.files.includes(f))) : null
      // The conflicts this job really had with a job it would have waited for, and whether that one was in main by the end of the wait.
      // Either way round: the job refused waited for the one on main's side, or that one would have waited for it.
      const met = (c, landed) => on.some((o) => (!landed || o.landed) && (c.job === w.job.identifier ? c.others.some((x) => x.who === o.job) : c.job === o.job))
      const had = [...(conflictsOf.get(w.job.identifier) || []), ...real.filter((c) => c.others.some((x) => x.who === w.job.identifier))].filter((c) => met(c, false))
      const prevented = had.filter((c) => met(c, true))
      out.held.push({ job: w.job.identifier, title: String(w.job.title).slice(0, 70), project: w.repo.name, minutes: Math.round((t - w.t0) / MINUTE), limit: t >= end, on, right, had: had.length, prevented: prevented.length, runsSaved: prevented.reduce((n, c) => n + c.runsAfter, 0) })
    }
  }
  return out
}

const rowsOut = []
for (const level of levels) for (const wait of waits) {
  const r = replay(wait, level)
  const scored = r.held.filter((h) => h.right !== null)
  rowsOut.push({
    confidence: level, waitMinutes: wait, started: r.started, guessed: r.guessed, held: r.held.length,
    hoursWaited: hours(r.held.reduce((n, h) => n + h.minutes * MINUTE, 0)), toTheLimit: r.held.filter((h) => h.limit).length,
    rightKnown: scored.length, right: scored.filter((h) => h.right).length, forNothing: scored.filter((h) => !h.right).length,
    conflictsMet: r.held.reduce((n, h) => n + h.had, 0), prevented: r.held.reduce((n, h) => n + h.prevented, 0), runsSaved: r.held.reduce((n, h) => n + h.runsSaved, 0),
    score: r.score, list: r.held, why: r.why, never: r.never,
  })
}

// The conflicts a wait could have touched at all: the other job ran beside this one, or was built and not yet in main.
const reachable = real.filter((c) => c.others.some((o) => ['ran side by side', 'the other was built and not yet in main when this one started'].includes(o.how)))
/** Each of them under the first setting: which of the two started later (the one that would wait), and what the rule made of it. */
const byCode = new Map([...all.values()].map((j) => [j.job.identifier, j]))
const reach = reachable.map((c) => {
  const other = c.others.find((o) => ['ran side by side', 'the other was built and not yet in main when this one started'].includes(o.how))
  const a = byCode.get(c.job); const b = byCode.get(other.who)
  const later = a && b ? (a.t0 >= b.t0 ? c.job : other.who) : c.job
  const earlier = later === c.job ? other.who : c.job
  const why = rowsOut[0].why.get(later)
  const what = !byCode.has(later) ? 'the later job had no folder of its own in the time measured'
    : !why ? 'the later job first started outside the time measured'
    : typeof why === 'string' ? why
    : why.some((o) => o.job === earlier) ? (why.find((o) => o.job === earlier).landed ? 'held until the other was in main: prevented' : 'held, and the other was not in main when the wait ended')
    : 'held on another job, not this one'
  return { job: c.job, other: other.who, later, how: other.how, files: c.files.slice(0, 3), waitToLandMinutes: other.waitToLandMinutes, what }
})
const report = { from, until, days, jobs: all.size, conflicts: real.length, reachable: reachable.length, reach, rows: rowsOut.map(({ list, why, ...r }) => (has('list') ? { ...r, list } : r)) }
if (has('json')) { console.log(JSON.stringify(report, null, 2)); process.exit(0) }

console.log(`The overlap rule over ${from.slice(0, 10)} to ${until.slice(0, 10)} (${days} days): ${all.size} jobs with a folder of their own, ${real.length} real merge conflicts, ${reachable.length} of them between jobs under way at the same time.\n`)
console.log('confidence  wait   first starts  with a guess  held  job-hours waited  to the limit  same file in the end  for nothing  conflicts prevented (of met)  runs saved')
for (const r of rowsOut) console.log(`${r.confidence.padEnd(10)}  ${String(r.waitMinutes).padStart(4)}   ${String(r.started).padStart(12)}  ${String(r.guessed).padStart(12)}  ${String(r.held).padStart(4)}  ${String(r.hoursWaited).padStart(16)}  ${String(r.toTheLimit).padStart(12)}  ${`${r.right} of ${r.rightKnown}`.padStart(20)}  ${String(r.forNothing).padStart(11)}  ${`${r.prevented} (of ${r.conflictsMet})`.padStart(28)}  ${String(r.runsSaved).padStart(10)}`)
console.log(`\nNot counted as first starts: ${Object.entries(rowsOut[0].never).map(([why, n]) => `${n} ${why.replace('never held: ', '')}`).join('; ')}.`)
const s = rowsOut[0].score
console.log(`\nThe guess, on ${s.jobs} jobs that had one and changed something: ${s.right} of ${s.named} guessed files were changed (${Math.round(100 * s.right / (s.named || 1))}%); the guess found ${s.found} of the ${s.changed} files they changed (${Math.round(100 * s.found / (s.changed || 1))}%).`)
for (const [source, n] of Object.entries(s.bySource)) console.log(`  ${source}: ${n.right} of ${n.named} right (${Math.round(100 * n.right / (n.named || 1))}%)`)
console.log(`\nThe ${reach.length} conflicts a wait could have touched (${rowsOut[0].confidence}, ${rowsOut[0].waitMinutes} minutes):`)
for (const c of reach) console.log(`  ${c.job} and ${c.other} over ${c.files.join(', ')}: ${c.later} started later (the other in main ${c.waitToLandMinutes} min after); ${c.what}`)
if (has('list')) {
  const r = rowsOut[0]
  console.log(`\nEach job held (${r.confidence}, ${r.waitMinutes} minutes):`)
  for (const h of r.list) console.log(`  ${h.job} (${h.project}) ${h.minutes} min${h.limit ? ', to the limit' : ''}; on ${h.on.map((o) => `${o.job} over ${o.path} (${o.sure})${o.landed ? ', which landed' : ''}`).join('; ')}; ${h.right === null ? 'not known whether they met' : h.right ? 'they changed a file in common' : 'they changed no file in common'}${h.had ? `; a real conflict, ${h.prevented ? 'prevented' : 'not prevented'}` : ''}  ${h.title}`)
}
