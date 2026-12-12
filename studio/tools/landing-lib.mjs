/**
 * Where finished work waits on its way to main, read from a store's record and its repositories' history. Read by
 * landing-measure.mjs. Reads only: the store is opened read-only and the repositories are only asked for their
 * history (through conflicts-lib.mjs, which reads each repository once).
 *
 * A piece of work is the job a builder was given. Everything made for it afterwards belongs to it: its checks
 * ("Check LH-12: ..."), its fix rounds ("Fix 1 of ..."), the rulings and decisions that name it, the steps of its
 * trip on a track, and the landing jobs that list it ("Land Lighthouse: LH-12, LH-15 done but not in main"). It
 * landed when a merge on main's own line names it. The time from the builder's first run to that merge is split
 * into legs: every moment a run was going counts as what that run was (building, checking, a fix round, a ruling,
 * landing); every moment nothing ran counts as waiting for whatever started next.
 */
import { conflictsIn } from './conflicts-lib.mjs'
import { LEGS, legsOf } from '../server/engine/landing-time.mjs'
import { failureKey } from '../server/engine/track-tools/land-cause.mjs'

export { LEGS }

const CODE = '[A-Z][A-Z0-9]*-\\d+'
/** What a track's step is to the piece it works on. */
const STEP_KIND = { build: 'build', check: 'check', tests: 'check', review: 'check', rule: 'ruling', land: 'landing', owner: 'owner' }
const LAND_JOB = /^(Land|Merge)\b/

export function landingsIn({ file, from, until, behindLimit = 20 }) {
  // The refusals are not wanted here: an empty window for them, the same record and histories.
  const record = conflictsIn({ file, from, until: from })
  const { rows, unpack, projects, allRepos, historyOf, repoAt } = record
  const start = Date.parse(from); const end = Date.parse(until)

  const jobs = new Map(rows('SELECT id, identifier, title, description, status, project_id, parent_id, created_at, completed_at FROM jobs WHERE conversation_agent_id IS NULL').map((j) => [j.id, j]))
  const byCode = new Map([...jobs.values()].map((j) => [j.identifier, j]))
  const byTitle = new Map()
  for (const j of jobs.values()) byTitle.set(j.title, [...(byTitle.get(j.title) || []), j])
  const runsOf = new Map()
  for (const r of rows('SELECT job_id, status, started_at, finished_at FROM runs WHERE started_at IS NOT NULL ORDER BY started_at')) {
    if (!runsOf.has(r.job_id)) runsOf.set(r.job_id, [])
    runsOf.get(r.job_id).push({ from: Date.parse(r.started_at), to: Date.parse(r.finished_at || until), status: r.status })
  }

  // ── trips: which job is which step of which request ─────────────────────────────────
  const requestJob = new Map(rows('SELECT id, job_id FROM requests').map((r) => [r.id, r.job_id]))
  const tripRequest = new Map(rows('SELECT id, request_id FROM trips').map((t) => [t.id, requestJob.get(t.request_id)]))
  const stepOfJob = new Map()        // a step's job -> { request job, step }
  const scriptSteps = new Map()      // request job -> [{ from, to, kind }]: the steps no bot runs (tests, the merge, the owner's gate)
  for (const s of rows('SELECT trip_id, step_id, job_id, started_at, finished_at, raw FROM trip_steps ORDER BY created_at')) {
    const request = tripRequest.get(s.trip_id)
    if (!request || !jobs.has(request)) continue
    const kind = STEP_KIND[s.step_id] || 'build'
    if (s.job_id) { stepOfJob.set(s.job_id, { request, kind }); continue }
    if (!s.started_at || !['check', 'landing', 'owner'].includes(kind)) continue
    let skipped = false
    try { skipped = Boolean(unpack(s.raw).snapshot?.skipped) } catch { /* an unreadable step is counted as it stands */ }
    if (skipped) continue
    if (!scriptSteps.has(request)) scriptSteps.set(request, [])
    scriptSteps.get(request).push({ from: Date.parse(s.started_at), to: Date.parse(s.finished_at || until), kind })
  }

  // ── the piece a job belongs to ──────────────────────────────────────────────────────
  const nearest = (list, at) => [...list].filter((j) => Date.parse(j.created_at) <= at).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0] || list[0] || null
  const rootOf = new Map()
  /** [the piece's own job, what this job is to it]. */
  function belongs(job, seen = new Set()) {
    if (rootOf.has(job.id)) return rootOf.get(job.id)
    if (seen.has(job.id)) return [job, 'build']
    seen.add(job.id)
    const up = (other, kind) => { if (!other || other.id === job.id) return null; const [root, theirs] = belongs(other, seen); return [root, theirs === 'landing' ? 'landing' : kind] }
    const title = job.title || ''
    const step = stepOfJob.get(job.id)
    let out = null
    if (step) out = up(jobs.get(step.request), step.kind)
    if (!out) {
      const check = new RegExp(`^(?:Check|Recheck|Review) (${CODE})`).exec(title)
      const fixCode = new RegExp(`^Fix \\d+ of (${CODE})\\b`).exec(title)
      const fixTitle = /^Fix \d+ of (.+)$/.exec(title)
      const decide = new RegExp(`^(?:Decide next step|Unblock): (${CODE})\\b`).exec(title)
      const ruling = new RegExp(`^(?:Ruling|Rule)\\b.*?\\b(${CODE})\\b`).exec(title)
      if (check) out = up(byCode.get(check[1]), 'check')
      else if (fixCode) out = up(byCode.get(fixCode[1]), 'fix')
      else if (fixTitle) out = up(nearest(byTitle.get(fixTitle[1]) || [...jobs.values()].filter((j) => j.title.startsWith(fixTitle[1].replace(/…$/, '')) && j.id !== job.id), Date.parse(job.created_at)), 'fix')
      else if (decide) out = up(byCode.get(decide[1]), 'ruling')
      else if (ruling) out = up(byCode.get(ruling[1]), 'ruling')
    }
    out ||= [job, LAND_JOB.test(title) ? 'landing' : 'build']
    rootOf.set(job.id, out)
    return out
  }
  const family = new Map()   // piece -> [[job, kind]]
  for (const job of jobs.values()) { const [root, kind] = belongs(job); family.set(root.id, [...(family.get(root.id) || []), [job, kind]]) }
  /** The pieces a landing job lands: the codes in its title and on its list ("- LH-12 (done ...): ..."). */
  function landedBy(landJob) {
    const codes = new Set([...(landJob.title || '').matchAll(new RegExp(`\\b${CODE}\\b`, 'g'))].map((m) => m[0]))
    for (const m of (landJob.description || '').matchAll(new RegExp(`^- (${CODE})\\b`, 'gm'))) codes.add(m[1])
    const out = new Map()
    for (const code of codes) { const job = byCode.get(code); if (!job) continue; const [root] = belongs(job); if (root.id !== landJob.id && !LAND_JOB.test(root.title)) out.set(root.id, root) }
    return [...out.values()]
  }

  // ── the merges on main's own line ───────────────────────────────────────────────────
  const reposOfProject = new Map()
  for (const w of rows('SELECT project_id, cwd FROM project_workspaces')) { const repo = repoAt(w.cwd); if (repo) reposOfProject.set(w.project_id, [...(reposOfProject.get(w.project_id) || []), repo.root]) }
  const merges = []; const unmatched = []
  const landings = new Map()   // piece -> [{ at, sha, repo, behind, landJob }]
  for (const repo of allRepos) {
    const h = historyOf(repo)
    const position = new Map(h.line.map((sha, i) => [sha, i]))   // newest first
    const brought = new Map()   // merge on the line -> the commits it brought in
    for (const [sha, by] of h.landedBy) if (sha !== by) brought.set(by, [...(brought.get(by) || []), sha])
    for (const sha of h.line) {
      const c = h.commits.get(sha)
      if (c.parents.length < 2 || c.at < start || c.at > end) continue
      // How far behind main the work was: main's own commits between where its oldest commit was cut and the merge.
      const mine = new Set(brought.get(sha) || [])
      let cutAt = position.get(c.parents[0])
      for (const b of mine) {
        const parent = h.commits.get(b)?.parents[0]
        if (!parent || mine.has(parent)) continue
        const onMain = position.has(parent) ? parent : h.landedBy.get(parent)
        if (onMain && position.has(onMain)) cutAt = Math.max(cutAt, position.get(onMain))
      }
      const behind = Math.max(0, cutAt - position.get(c.parents[0]))
      const title = /^Merge: (.+)$/.exec(c.subject)?.[1]
      const code = new RegExp(`\\b(${CODE})\\b`).exec(c.subject)?.[1]
      const titled = title ? (byTitle.get(title) || []) : []
      const here = titled.filter((j) => (reposOfProject.get(j.project_id) || []).includes(repo.root))
      const job = (title && nearest(here.length ? here : titled, c.at)) || (code && byCode.get(code)) || null
      const merge = { sha, at: c.at, repo: repo.name, subject: c.subject, behind, job: job?.identifier || '' }
      merges.push(merge)
      if (!job) { unmatched.push(merge); continue }
      const [root, kind] = belongs(job)
      const pieces = kind === 'landing' && LAND_JOB.test(root.title) ? landedBy(root) : [root]
      for (const piece of pieces.length ? pieces : [root]) landings.set(piece.id, [...(landings.get(piece.id) || []), { ...merge, landJob: kind === 'landing' ? root : null }])
    }
  }

  // ── each piece's time, by leg ───────────────────────────────────────────────────────
  const pieces = []; const noBuilderRun = []; const again = []
  for (const [id, list] of landings) {
    const root = jobs.get(id)
    const members = family.get(id) || [[root, 'build']]
    const spans = []
    for (const [job, kind] of members) for (const r of runsOf.get(job.id) || []) spans.push({ from: r.from, to: r.to, kind })
    for (const s of scriptSteps.get(id) || []) spans.push(s)
    const firstBuild = Math.min(...spans.filter((s) => s.kind === 'build' || s.kind === 'fix').map((s) => s.from))
    if (!Number.isFinite(firstBuild)) { noBuilderRun.push(root.identifier); continue }
    const after = list.filter((l) => l.at >= firstBuild).sort((a, b) => a.at - b.at)
    const first = after[0]
    if (!first) continue
    for (const later of after.slice(1)) again.push({ job: root.identifier, hoursAfter: (later.at - first.at) / 3_600_000 })
    // What landing jobs did for it, up to the merge, is landing.
    for (const l of after) {
      if (!l.landJob || l !== first) continue
      for (const [job] of family.get(l.landJob.id) || []) for (const r of runsOf.get(job.id) || []) spans.push({ from: r.from, to: r.to, kind: 'landing' })
      for (const s of scriptSteps.get(l.landJob.id) || []) spans.push({ ...s, kind: 'landing' })
    }
    const legs = legsOf(spans, firstBuild, first.at)
    pieces.push({
      job: root.identifier, title: root.title, project: projects.get(root.project_id) || '(no project)', repo: first.repo,
      firstRun: firstBuild, landedAt: first.at, minutes: (first.at - firstBuild) / 60_000, behind: first.behind,
      byLandingJob: Boolean(first.landJob), merge: first.sha.slice(0, 10), legs,
      rounds: spans.filter((s) => s.kind === 'check' && s.from >= firstBuild && s.from <= first.at).length,
    })
  }
  return { pieces, merges, unmatched, noBuilderRun, again, behindLimit, tries: landingTries({ rows, unpack, from, until }), testsTries: landingTries({ rows, unpack, from, until, step: 'tests' }) }
}

/**
 * How the track's landing step (or, with `step: 'tests'`, its tests step) ended, try by try, and whose each failure was. A failure of the tests is counted as
 * main's own when the same tests failed on the merged tree of another request in the same project (the record does
 * not hold main's own run; from now on the landing step asks main itself). The folder in the way is nobody's work.
 */
export function landingTries({ rows, unpack, from, until, step = 'land' }) {
  const steps = rows("SELECT s.trip_id, s.started_at, s.finished_at, s.raw, t.status AS trip_status, r.id AS request, r.job_id, r.project_id FROM trip_steps s JOIN trips t ON t.id = s.trip_id JOIN requests r ON r.id = t.request_id WHERE s.step_id = ? AND s.started_at >= ? AND s.started_at <= ? ORDER BY s.created_at", step, from, until)
    .map((s) => { let shot = {}; try { shot = unpack(s.raw).snapshot || {} } catch { /* counted as no verdict */ } return { ...s, verdict: shot.verdict || '', findings: String(shot.findings || ''), refused: Boolean(shot.refused) } })
  // Every failure of the tests step is its test command's; the landing step says in its findings what stopped it.
  const kindOf = (f) => (step !== 'land' ? 'tests' : /does not merge cleanly/.test(f) ? 'conflict' : /failed on the merged tree/.test(f) ? 'tests' : /changes to files this merge touches|untracked working tree|untracked files this merge adds|The project's folder is on /.test(f) ? 'folder' : 'other')
  const failed = steps.filter((s) => s.verdict && s.verdict !== 'pass')
  const sharedBy = new Map()   // project + how it failed -> the requests it failed for
  for (const s of failed) if (kindOf(s.findings) === 'tests') { const key = `${s.project_id}\n${failureKey(s.findings)}`; sharedBy.set(key, new Set([...(sharedBy.get(key) || []), s.request])) }
  const whose = (s) => {
    if (s.refused) return 'the guard: a pass is missing'
    const kind = kindOf(s.findings)
    if (kind === 'folder') return 'the project\'s folder was in the way'
    if (kind === 'conflict') return 'the work: it conflicts with main'
    if (kind === 'tests') return failureKey(s.findings) && (sharedBy.get(`${s.project_id}\n${failureKey(s.findings)}`)?.size || 0) > 1 ? 'main: the same tests failed for other work too' : 'the work: its tests failed, or it cannot be told'
    return 'other'
  }
  const causes = {}
  for (const s of failed) causes[whose(s)] = (causes[whose(s)] || 0) + 1
  const notTheWorks = (s) => /^(main|the project)/.test(whose(s))
  // Each trip first refused for a reason not in the work: did it reach main, how much later, and what ran meanwhile.
  const first = new Map()
  for (const s of failed) if (notTheWorks(s) && !first.has(s.trip_id)) first.set(s.trip_id, s)
  const later = []; let open = 0; let runs = 0; let runMinutes = 0
  for (const [trip, s] of first) {
    const at = Date.parse(s.finished_at || s.started_at)
    const landed = steps.find((x) => x.trip_id === trip && x.verdict === 'pass' && Date.parse(x.finished_at) >= at)
    if (landed) later.push((Date.parse(landed.finished_at) - at) / 60_000); else open += 1
    for (const r of rows('SELECT started_at, finished_at FROM runs WHERE started_at > ? AND started_at <= ? AND job_id IN (SELECT job_id FROM trip_steps WHERE trip_id = ? AND job_id IS NOT NULL)', s.finished_at || s.started_at, landed?.finished_at || until, trip)) { runs += 1; runMinutes += (Date.parse(r.finished_at || until) - Date.parse(r.started_at)) / 60_000 }
  }
  later.sort((a, b) => a - b)
  return {
    tries: steps.length, failed: failed.length, causes, notTheWorks: failed.filter(notTheWorks).length,
    tripsRefusedNotForTheWork: first.size, landedLater: later.length, medianMinutesLater: Math.round(later[Math.floor(later.length / 2)] || 0), notLanded: open,
    runsAfter: runs, runHoursAfter: Math.round(runMinutes / 6) / 10,
  }
}

/** The numbers of a list of pieces: how long from first run to main, where the hours went, how old the branches were. */
export function summary(pieces, { behindLimit = 20 } = {}) {
  const sorted = pieces.map((p) => p.minutes).sort((a, b) => a - b)
  const at = (q) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : 0
  const hours = Object.fromEntries(LEGS.map((leg) => [leg, pieces.reduce((n, p) => n + (p.legs[leg] || 0), 0) / 60]))
  const total = Object.values(hours).reduce((a, b) => a + b, 0)
  const longest = Object.fromEntries(LEGS.map((leg) => [leg, 0]))
  for (const p of pieces) { const top = LEGS.reduce((a, b) => ((p.legs[b] || 0) > (p.legs[a] || 0) ? b : a)); longest[top] += 1 }
  return {
    pieces: pieces.length, medianMinutes: Math.round(at(0.5)), p75Minutes: Math.round(at(0.75)), worstMinutes: Math.round(sorted.at(-1) || 0),
    within45: pieces.filter((p) => p.minutes <= 45).length, totalHours: Math.round(total * 10) / 10,
    legs: LEGS.map((leg) => ({ leg, hours: Math.round(hours[leg] * 10) / 10, share: total ? Math.round((hours[leg] / total) * 100) : 0, longestIn: longest[leg] })),
    behind: { limit: behindLimit, over: pieces.filter((p) => p.behind > behindLimit).length, median: [...pieces.map((p) => p.behind)].sort((a, b) => a - b)[Math.floor(pieces.length / 2)] || 0 },
    byLandingJob: pieces.filter((p) => p.byLandingJob).length,
  }
}
