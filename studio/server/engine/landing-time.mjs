/**
 * How long work takes from its builder's first run to main, and where that time goes.
 *
 * `legsOf` splits a stretch of time into legs from what ran in it. A moment a run was going counts as what that
 * run was; a moment nothing ran counts as waiting for whatever started next, and as waiting for the landing step
 * when nothing more started before the merge.
 */

/** The legs, in the order work meets them. */
export const LEGS = [
  'building', 'between the builder\'s runs', 'waiting for a check to start', 'checking', 'waiting for a fix round to start',
  'fix rounds', 'waiting for a ruling', 'waiting for the owner', 'waiting for the landing step', 'landing',
]

/** What a span of each kind counts as while it runs, and what the wait before it counts as. */
const RUNS = { build: 'building', fix: 'fix rounds', check: 'checking', ruling: 'waiting for a ruling', owner: 'waiting for the owner', landing: 'landing' }
const WAIT = { build: 'between the builder\'s runs', fix: 'waiting for a fix round to start', check: 'waiting for a check to start', ruling: 'waiting for a ruling', owner: 'waiting for the owner', landing: 'waiting for the landing step' }
/** When two things run at once, the moment counts once, as the first of these. */
const FIRST = ['landing', 'fix', 'build', 'check', 'ruling', 'owner']

/**
 * Minutes per leg between `from` and `to` (both in ms). `spans` is what ran: `{ from, to, kind }` with kind one of
 * build, fix, check, ruling, owner, landing. A builder's run that starts after a check has ended is a fix round.
 */
export function legsOf(spans, from, to) {
  const out = Object.fromEntries(LEGS.map((leg) => [leg, 0]))
  if (!(to > from)) return out
  const firstCheckEnd = Math.min(...spans.filter((s) => s.kind === 'check' || s.kind === 'landing').map((s) => s.to))
  const inside = spans
    .map((s) => ({ ...s, kind: s.kind === 'build' && s.from >= firstCheckEnd ? 'fix' : s.kind }))
    .filter((s) => RUNS[s.kind] && s.to > from && s.from < to)
    .map((s) => ({ ...s, from: Math.max(s.from, from), to: Math.min(s.to, to) }))
    .sort((a, b) => a.from - b.from)
  const edges = [...new Set([from, to, ...inside.flatMap((s) => [s.from, s.to])])].sort((a, b) => a - b)
  for (let i = 0; i + 1 < edges.length; i += 1) {
    const [a, b] = [edges[i], edges[i + 1]]
    const going = inside.filter((s) => s.from <= a && s.to >= b && s.to > s.from)
    let leg
    if (going.length) leg = RUNS[FIRST.find((kind) => going.some((s) => s.kind === kind))]
    else { const next = inside.find((s) => s.from >= b); leg = next ? WAIT[next.kind] : WAIT.landing }
    out[leg] += (b - a) / 60_000
  }
  return out
}

const iso = (ms) => new Date(ms).toISOString()
const parse = (raw) => { try { return JSON.parse(raw) } catch { return {} } }

/**
 * The store's own numbers on landing, read-only (`rows` runs a query and gives its rows): how long requests took
 * from their first run to main in the last `days`, what is done and not in main, which landings wait now and why,
 * and how the landing step's tries ended. Requests on a track only: the engine knows when their work was in main.
 */
export function landingNumbers(rows, { now = Date.now(), days = 7 } = {}) {
  const since = iso(now - days * 86_400_000)
  const minutes = []
  let worst = null
  for (const r of rows("SELECT r.id AS id, r.raw AS raw FROM requests r WHERE r.status = 'done' AND r.updated_at >= ?", since)) {
    const request = parse(r.raw)
    const finished = Date.parse(request.finishedAt || '')
    if (!(finished >= Date.parse(since))) continue
    // Only work that was merged: a request that delivers nothing leaves no commit on its trip.
    const landed = rows("SELECT 1 AS yes FROM trips WHERE request_id = ? AND status = 'done' AND json_extract(raw, '$.commit') IS NOT NULL LIMIT 1", r.id)
    if (!landed.length) continue
    const first = rows('SELECT MIN(started_at) AS at FROM runs WHERE started_at IS NOT NULL AND job_id IN (SELECT s.job_id FROM trip_steps s JOIN trips t ON t.id = s.trip_id WHERE t.request_id = ? AND s.job_id IS NOT NULL)', r.id)[0]?.at
    if (!first || Date.parse(first) > finished) continue
    const took = (finished - Date.parse(first)) / 60_000
    minutes.push(took)
    if (!worst || took > worst.minutes) worst = { minutes: Math.round(took), job: request.jobCode || '', title: String(request.title || '').slice(0, 120) }
  }
  minutes.sort((a, b) => a - b)
  const open = rows("SELECT t.id AS id, (SELECT MAX(finished_at) FROM trip_steps WHERE trip_id = t.id) AS at FROM trips t WHERE t.status = 'not-in-main'")
  const oldest = Math.min(...open.map((t) => Date.parse(t.at || '')).filter(Number.isFinite))
  const waiting = rows("SELECT t.raw AS trip, r.raw AS request, p.name AS project FROM trips t JOIN requests r ON r.id = t.request_id LEFT JOIN projects p ON p.id = r.project_id WHERE t.status = 'running' AND json_extract(t.raw, '$.waits.since') IS NOT NULL").map((w) => {
    const waits = parse(w.trip).waits || {}; const request = parse(w.request)
    return { job: request.jobCode || '', title: String(request.title || '').slice(0, 120), project: w.project || '', why: waits.why || '', files: waits.files || [], tests: waits.tests || [], minutes: Math.round((now - Date.parse(waits.since)) / 60_000), tries: waits.tries || 0 }
  }).sort((a, b) => b.minutes - a.minutes)
  // The landing step's tries: a try that merged, one that waited (not the work's), one that went back to the builder.
  const tries = { landed: 0, onRedMain: 0, waited: 0, sentBack: 0 }
  const red = new Map()   // project -> the newest landing there, when main failed its own check under it
  for (const s of rows("SELECT s.raw AS raw, p.name AS project FROM trip_steps s JOIN trips t ON t.id = s.trip_id JOIN requests r ON r.id = t.request_id LEFT JOIN projects p ON p.id = r.project_id WHERE s.finished_at >= ? AND (s.step_id = 'land' OR json_extract(s.raw, '$.snapshot.numbers.merged') IS NOT NULL OR json_extract(s.raw, '$.snapshot.wait.why') IS NOT NULL) ORDER BY s.finished_at", since)) {
    const row = parse(s.raw); const shot = row.snapshot || {}
    if (shot.verdict === 'pass') {
      if (!shot.numbers?.merged) continue
      tries.landed += 1
      if (shot.numbers.mainFails) { tries.onRedMain += 1; red.set(s.project || '', { project: s.project || '', at: row.finishedAt || '', failing: shot.numbers.mainFails, summary: String(shot.summary || '').slice(0, 600) }) } else red.delete(s.project || '')
    } else if (shot.wait) tries.waited += 1
    else if (shot.verdict === 'fail' && !shot.refused) tries.sentBack += 1
  }
  return {
    days, reached: minutes.length, medianMinutes: minutes.length ? Math.round(minutes[Math.floor(minutes.length / 2)]) : 0, worst,
    notInMain: { count: open.length, oldestMinutes: Number.isFinite(oldest) ? Math.round((now - oldest) / 60_000) : 0 },
    waiting, tries, redMain: [...red.values()],
  }
}

/** Minutes as a person says them: 40 min, 3.5 h, 2.1 days. */
export const spanWords = (minutes) => (minutes < 90 ? `${Math.round(minutes)} min` : minutes < 2880 ? `${Math.round(minutes / 6) / 10} h` : `${Math.round(minutes / 144) / 10} days`)
