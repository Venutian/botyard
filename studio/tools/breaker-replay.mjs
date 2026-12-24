#!/usr/bin/env node
/**
 * Replay the breaker (server/engine/breaker.mjs) over a store's history: which runs it would not have started,
 * which jobs it would have stopped, and whether any run it would have held back changed something in real life.
 *
 *   node studio/tools/breaker-replay.mjs [--store <studio.db>] [--days 7] [--runs 4] [--until <ISO time>] [--jobs] [--json]
 *   node studio/tools/breaker-replay.mjs --runs 4,6,8           the same history under several limits, side by side
 *   node studio/tools/breaker-replay.mjs --trace <job code>     one job, run by run: what woke it, what it left, what the rule says
 *
 * Reads only: the store is opened read-only and the repositories are only asked for their commits. The rule is
 * the engine's own (`judge`, `progressOf`, `latestNews`), asked at the moment each real run started, with what was
 * known then. What a run left is read from the record (statuses, cards, jobs, documents) and from the commits of
 * its repository made while it ran by its bot (or by a name that is no bot's). A commit that was since thrown
 * away and pruned cannot be seen; such a run reads as having left nothing.
 *
 * It answers "what if the breaker had been on": after a stop, the runs that really followed are held back until
 * something in the real history would have started the job again (news, a run asked for by a person or another
 * bot, another bot given the job).
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'
import { BREAKER, judge, latestNews, progressOf } from '../server/engine/breaker.mjs'
import { firstName } from '../server/engine/git-identity.mjs'
import { mustBeKnown } from '../server/lib/repositories.mjs'

const args = process.argv.slice(2)
const opt = (name, fallback = '') => { const i = args.indexOf(`--${name}`); return i >= 0 ? String(args[i + 1] || '') : fallback }
const file = opt('store') || path.join(process.env.BOTYARD_HOME || path.join(os.homedir(), '.botyard'), 'studio.db')
const days = Number(opt('days', '7')) || 7
const limitsList = opt('runs', String(BREAKER.runs)).split(',').map((n) => ({ ...BREAKER, runs: Number(n) || BREAKER.runs }))
const until = opt('until') ? new Date(opt('until')).toISOString() : new Date().toISOString()
const from = new Date(Date.parse(until) - days * 86_400_000).toISOString()

if (!fs.existsSync(file)) { console.error(`No store at ${file}`); process.exit(1) }
const db = new DatabaseSync(file, { readOnly: true })
db.exec('PRAGMA busy_timeout = 5000')
const unpack = (raw) => JSON.parse(typeof raw === 'string' ? raw : zlib.inflateSync(raw).toString())
/** The part of the engine's store the rule reads from, over the read-only file. */
const prepared = new Map()
const statement = (sql) => { if (!prepared.has(sql)) prepared.set(sql, db.prepare(sql)); return prepared.get(sql) }
const store = {
  rows: (sql, ...p) => statement(sql).all(...p),
  row: (sql, ...p) => statement(sql).get(...p),
  object: (sql, ...p) => { const found = statement(sql).get(...p); return found ? unpack(found.raw) : null },
}

const bots = new Map(store.rows('SELECT id, name FROM agents').map((a) => [a.id, a.name]))
const botNames = new Set([...bots.values()].map(firstName))

// ── commits ─────────────────────────────────────────────────────────────────────────

// Only in a repository that is known to be yours (lib/repositories.mjs): this reads the folders runs work in.
const git = (cwd, a, input) => mustBeKnown(cwd) || execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 1 << 28, timeout: 300_000 })
const repoOfFolder = new Map()
/** The repository a run's folder belongs to; a worktree that is gone is looked for from the nearest folder still there. */
function repoOf(cwd) {
  if (!cwd) return ''
  if (repoOfFolder.has(cwd)) return repoOfFolder.get(cwd)
  let dir = cwd
  while (dir !== path.dirname(dir) && !fs.existsSync(dir)) dir = path.dirname(dir)
  let repo = ''
  try { repo = git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim() } catch { /* no repository there */ }
  repoOfFolder.set(cwd, repo)
  return repo
}
const commitsOfRepo = new Map()
/** Every commit the repository still holds, reachable or not: `[{ at (ms), by, codes }]` (`codes`: the job codes its subject names). */
function commitsOf(repo) {
  if (commitsOfRepo.has(repo)) return commitsOfRepo.get(repo)
  let list = []
  try {
    const ids = git(repo, ['cat-file', '--batch-all-objects', '--batch-check=%(objecttype) %(objectname)']).split('\n').filter((l) => l.startsWith('commit ')).map((l) => l.slice(7))
    list = git(repo, ['log', '--no-walk=unsorted', '--stdin', '--format=%ct\t%an\t%s'], ids.join('\n')).split('\n').filter(Boolean)
      .map((l) => { const [at, by, ...subject] = l.split('\t'); return { at: Number(at) * 1000, by, codes: subject.join(' ').match(/\b[A-Z]{2,}-\d+\b/g) || [] } })
  } catch { /* a repository that cannot be read has no commits to show */ }
  commitsOfRepo.set(repo, list)
  return list
}
const commitsOfBranch = new Map()
/** The commits made on a job's own branch (what a merge brought in is another job's) while it still exists: `[{ at, by }]`, or null when the branch is gone. */
function branchCommits(repo, branch) {
  const key = `${repo}\n${branch}`
  if (commitsOfBranch.has(key)) return commitsOfBranch.get(key)
  let list = null
  try { list = git(repo, ['log', '--first-parent', '--format=%ct\t%an', `refs/heads/${branch}`, '--']).split('\n').filter(Boolean).map((l) => { const [at, by] = l.split('\t'); return { at: Number(at) * 1000, by } }) } catch { /* the branch is gone */ }
  commitsOfBranch.set(key, list)
  return list
}
const branchOfJob = new Map()
const codeOfJob = new Map()
function branchOf(jobId) {
  if (!branchOfJob.has(jobId)) {
    const ws = store.row('SELECT execution_workspace_id AS id FROM jobs WHERE id = ?', jobId)?.id
    branchOfJob.set(jobId, (ws && store.object('SELECT raw FROM workspaces WHERE id = ?', ws)?.branchName) || '')
  }
  return branchOfJob.get(jobId)
}
/**
 * Did the run's bot (or a name that is no bot's) commit while it ran? On the job's own branch when that still
 * exists; else anywhere in the run's repository, leaving out a commit whose subject names another job's code
 * (this may still count another job's commit by the same bot: the replay then holds back less, never more).
 */
async function madeCommit(_io, run) {
  const repo = repoOf(run.contextSnapshot?.cwd)
  if (!repo) return false
  const start = (Math.floor(Date.parse(run.startedAt) / 1000) + 1) * 1000
  const end = Date.parse(run.finishedAt || run.startedAt) + 1000
  const mine = firstName(bots.get(run.agentId))
  const branch = branchOf(run.issueId)
  const own = branch && branchCommits(repo, branch)
  const code = codeOfJob.get(run.issueId)
  const list = own || commitsOf(repo).filter((c) => !c.codes.length || c.codes.includes(code))
  return list.some((c) => c.at >= start && c.at <= end && (c.by === mine || !botNames.has(c.by)))
}

// ── the replay ──────────────────────────────────────────────────────────────────────

const trace = opt('trace')
const jobs = trace ? store.rows('SELECT id, identifier, title, status FROM jobs WHERE identifier = ? AND conversation_agent_id IS NULL', trace) : store.rows(`SELECT j.id, j.identifier, j.title, j.status FROM jobs j WHERE j.conversation_agent_id IS NULL
  AND EXISTS (SELECT 1 FROM runs r WHERE r.job_id = j.id AND r.started_at >= ? AND r.started_at < ?) ORDER BY j.created_at`, from, until)
for (const job of jobs) codeOfJob.set(job.id, job.identifier)
const hoursOf = (run) => Math.max(0, Date.parse(run.finishedAt || run.startedAt) - Date.parse(run.startedAt)) / 3_600_000
const nameOf = (id) => (bots.has(id) ? firstName(bots.get(id)) : id || '?')

/** Each job's history as the rule needs it: what could be news, and every ended run with its wake and what it left. */
const histories = []
for (const job of jobs) {
  const facts = {
    comments: store.rows('SELECT id, author_agent_id AS bot, author_user_id AS user, body, created_at AS at FROM comments WHERE job_id = ? AND deleted_at IS NULL ORDER BY position', job.id),
    answered: store.rows('SELECT resolved_at AS at FROM cards WHERE job_id = ? AND resolved_at IS NOT NULL', job.id).map((r) => r.at),
    changes: store.rows("SELECT actor_type, actor_id, raw, created_at AS at FROM activity WHERE entity_type = 'issue' AND entity_id = ? AND action = 'issue.updated' ORDER BY created_at", job.id),
  }
  const statuses = facts.changes.map((c) => ({ at: c.at, status: JSON.parse(c.raw).details?.status || '' })).filter((c) => c.status)
  const real = store.rows('SELECT raw FROM runs WHERE job_id = ? AND finished_at IS NOT NULL ORDER BY started_at', job.id).map((r) => unpack(r.raw))
  /** The job's status at a moment: what the record last set, and in progress once a run has started on a job that waited. */
  const statusAt = (at) => {
    const set = statuses.filter((s) => s.at <= at).at(-1)
    const started = real.find((r) => r.startedAt <= at && (!set || r.startedAt >= set.at))
    return set ? (['todo', 'backlog'].includes(set.status) && started ? 'in_progress' : set.status) : started ? 'in_progress' : 'todo'
  }
  const runs = []
  for (const run of real) {
    const progress = { ...(await progressOf(store, run, { madeCommit, dataDir: path.dirname(file) })), jobStatus: statusAt(run.finishedAt || run.startedAt) }
    const wakeRow = store.row('SELECT raw FROM wakes WHERE id = ?', run.wakeupRequestId || '')
    const wake = wakeRow ? JSON.parse(wakeRow.raw) : {}
    const comment = wake.reason === 'issue_commented' ? facts.comments.find((c) => c.id === wake.payload?.commentId) || null : null
    runs.push({ run, progress, wake: { ...wake, comment }, statusBefore: statusAt(run.startedAt), inWindow: run.startedAt >= from && run.startedAt < until })
  }
  histories.push({ job, facts, runs })
}

/** The history under one set of limits. */
function replay(limits) {
  const total = { runs: 0, hours: 0, skipped: 0, skippedHours: 0, byRule: { stopped: 0, held: 0, nothing_new: 0 }, harmed: [], stops: [], restarts: 0 }
  const perJob = []
  for (const { job, facts, runs } of histories) {
    const sim = { runs: [], breaker: null }
    const row = { job: job.identifier, title: String(job.title || '').slice(0, 70), status: job.status, runs: 0, skipped: 0, stops: 0, restarts: 0, harmed: 0, leftStopped: false }
    for (const { run, progress, wake, statusBefore, inWindow } of runs) {
      const at = run.startedAt
      const verdict = judge({
        job: { status: sim.breaker ? 'blocked' : statusBefore, breaker: sim.breaker }, agentId: run.agentId, limits, wake, runs: [...sim.runs].reverse(),
        news: (since, floor) => latestNews(facts, run.agentId, since, { until: at, floor }),
      })
      if (inWindow) { total.runs += 1; total.hours += hoursOf(run); row.runs += 1 }
      const kind = verdict?.breaker?.kind
      if (trace) console.log(`${at.slice(5, 16)} ${String(Math.round(hoursOf(run) * 3600)).padStart(5)}s ${nameOf(run.agentId)} ${run.status}${run.errorCode ? `/${run.errorCode}` : ''} <${wake.reason || '?'} by ${nameOf(wake.requestedByActorId)}> left [${progress.made.join(', ')}] job ${statusBefore} -> ${kind === 'restarted' ? `STARTED AGAIN (${verdict.breaker.why})` : kind ? `NOT STARTED (${kind})` : 'runs'}`)
      if (kind === 'restarted') { sim.breaker = null; if (inWindow) { total.restarts += 1; row.restarts += 1 } }
      if (!verdict || kind === 'restarted') { sim.runs.push({ agentId: run.agentId, status: run.status, startedAt: run.startedAt, reason: wake.reason || run.triggerDetail || '', progress }); continue }
      if (kind === 'stopped') {
        sim.breaker = { at, runs: verdict.breaker.runs, agentId: run.agentId }
        if (inWindow) { row.stops += 1; total.stops.push({ job: job.identifier, at, status: job.status }) }
      }
      if (!inWindow) continue
      total.skipped += 1; total.skippedHours += hoursOf(run); total.byRule[kind] += 1; row.skipped += 1
      if (progress.made.length) { row.harmed += 1; total.harmed.push({ job: job.identifier, status: job.status, at, rule: kind, made: progress.made, bot: nameOf(run.agentId) }) }
    }
    // Still stopped when its history ends: nothing in what really happened next would have started it again.
    row.leftStopped = Boolean(sim.breaker) && row.stops + row.skipped > 0
    perJob.push(row)
  }
  const stoppedJobs = [...new Set(total.stops.map((s) => s.job))]
  const finalOf = (code) => perJob.find((r) => r.job === code)?.status
  const harmedJobs = [...new Set(total.harmed.map((h) => h.job))]
  return {
    limits, runs: total.runs, runHours: Math.round(total.hours * 10) / 10,
    notStarted: total.skipped, notStartedHours: Math.round(total.skippedHours * 10) / 10, byRule: total.byRule,
    jobsStopped: stoppedJobs.length, stops: total.stops.length, restarts: total.restarts,
    stoppedJobsByFinalStatus: stoppedJobs.reduce((acc, code) => { const s = finalOf(code); acc[s] = (acc[s] || 0) + 1; return acc }, {}),
    heldBackRunsThatChangedSomething: total.harmed,
    jobsWithSuchARun: harmedJobs.length, ofThemDone: harmedJobs.filter((code) => finalOf(code) === 'done').length,
    leftStopped: perJob.filter((r) => r.leftStopped).map((r) => ({ job: r.job, status: r.status, title: r.title })),
    jobs: perJob.filter((r) => r.skipped).sort((a, b) => b.skipped - a.skipped),
  }
}

const reports = limitsList.map(replay)
if (trace) process.exit(0)
if (args.includes('--json')) { console.log(JSON.stringify({ store: file, window: { from, until, days }, reports }, null, 2)); process.exit(0) }
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '0%')
for (const report of reports) {
  console.log(`Breaker replay over ${days} days to ${until.slice(0, 16)}Z (stop after ${report.limits.runs} runs that change nothing)`)
  console.log(`  runs on jobs (chats left out):     ${report.runs} (${report.runHours} run-hours)`)
  console.log(`  runs it would not have started:    ${report.notStarted} (${pct(report.notStarted, report.runs)}), ${report.notStartedHours} run-hours (${pct(report.notStartedHours, report.runHours)})`)
  console.log(`    the wake that stopped a job:     ${report.byRule.stopped}`)
  console.log(`    wakes on a stopped job:          ${report.byRule.held}`)
  console.log(`    a script heard already:          ${report.byRule.nothing_new}`)
  console.log(`  jobs it would have stopped:        ${report.jobsStopped} (${report.stops} stops, ${report.restarts} started again by news)`)
  console.log(`    how those jobs ended for real:   ${Object.entries(report.stoppedJobsByFinalStatus).map(([s, n]) => `${s} ${n}`).join(', ') || 'none'}`)
  const left = report.leftStopped
  console.log(`    still stopped when their history ends: ${left.length}${left.length ? ` (${left.map((j) => `${j.job} ${j.status}`).join(', ')})` : ''}`)
  console.log(`  held-back runs that changed something in real life: ${report.heldBackRunsThatChangedSomething.length}, on ${report.jobsWithSuchARun} jobs (${report.ofThemDone} of them ended done)`)
  for (const h of report.heldBackRunsThatChangedSomething) console.log(`    ${h.job} (${h.status}) ${h.at.slice(0, 16)}Z ${h.bot}: ${h.made.join(', ')} [${h.rule}]`)
  if (args.includes('--jobs')) for (const r of report.jobs) console.log(`  ${String(r.skipped).padStart(3)} of ${String(r.runs).padStart(3)} runs  ${r.job} (${r.status}) ${r.title}${r.harmed ? `  <- ${r.harmed} changed something` : ''}`)
  console.log('')
}
