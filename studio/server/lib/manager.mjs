/**
 * The manager's view of the studio: who is doing what right now, where each piece of work stands
 * between "being built" and "pushed", what happened today, and what is wrong.
 *
 * Read-only, and no AI. It is worked out from the engine's own records (jobs, bots, runs), the logs
 * the crew's scripts keep in $BOTYARD_HOME/crew, and git in each project's folder. The crew names its
 * jobs in a fixed way ("Check LH-12: title", "Fix 2 of title", "title (v2)", "Ruling: ..."), and the
 * work lines are read from those names: one line per piece of work, however many rounds it took.
 *
 * The phone's Home and the 3D map both draw this one answer, so it stays small: the phone choked on
 * large answers before, and the map asks for it every few seconds.
 */
import fs from 'node:fs'
import path from 'node:path'
import { git } from './changes.mjs'
import { crewFolder, modelLabel } from './models.mjs'
import { crewLooks, roleOf } from './looks.mjs'
import { copyGroups, foldKeys, runningCopy } from './copies.mjs'
import { readRested } from './crew.mjs'
import { pilesOf, startOfToday } from './piles.mjs'
import { costOf } from './tracks.mjs'
import { frozen } from '../engine/direct.mjs'
import { EngineError, call, cancelJob, companyId, crewRecords, jobComments, orElse, plainTitle, refOf, stopJob, withRefs } from './engine.mjs'
import { keptJobs } from './jobs-kept.mjs'
import { startLine as readStartLine, withLine } from './line.mjs'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const LATE_MS = HOUR_MS
const SHOWN_LINES = 24
const SHOWN_FEED = 40
const SHOWN_TITLE = 72
const LOG_TAIL = 60
const VERDICT_LOOKBACK = 8
const VERDICT_AGE_MS = 3 * DAY_MS
const GIT_TTL_MS = 60_000
// "Check LH-12: …" is a checker's; "Check LH-12 (Lead): …" names who rules on it after the check.
const CHECK = /^Check ([A-Z]+-\d+)( \([^)]{1,40}\))?:\s*/
const FIX = /^Fix (\d+) of /
const RULING = /^Ruling:\s*/
const VERSION = /\s*\(v(\d+)\)$/
const LOG_LINE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}) (.*)$/
const MERGED = /^([A-Z]+-\d+) ([0-9a-f]{7,40}) into (\S+) (\S+): merged/
const STOPPED = /^([A-Z]+-\d+) stopped by ([^:]+): (.*)$/
const MODEL_ID = /\b[\w.-]+\/[\w./:-]+/g
const OPEN = new Set(['in_progress', 'todo', 'backlog', 'blocked', 'in_review'])
const WAITING = new Set(['todo', 'backlog'])
const WHERE = { claude_local: 'Claude', codex_local: 'Codex', gemini_local: 'Antigravity', opencode_local: 'free' }
const STEPS = ['build', 'check', 'ruling', 'merged', 'pushed']
const SETTLED = new Set(['pushed', 'kept', 'replaced', 'stopped'])
const NO_REPO = { unpushed: null, remote: false, merged: new Set(), pushed: new Set() }

const short = (text, max = SHOWN_TITLE) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text)
const stamp = (value) => (value ? Date.parse(value) || 0 : 0)
const lastTouched = (issue) => stamp(issue.lastActivityAt || issue.updatedAt || issue.createdAt)
/** When a job last changed hands. The crew's scripts comment on old jobs, so a finished job's activity time is not it. */
const movedAt = (issue) => (OPEN.has(issue.status) ? lastTouched(issue) : stamp(issue.completedAt || issue.cancelledAt || issue.startedAt || issue.createdAt))
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const clock = (ms) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' })

function readJson(file, empty) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'))
    return value === null || typeof value !== 'object' || Array.isArray(value) !== Array.isArray(empty) ? empty : value
  } catch {
    return empty
  }
}

/** The last lines of one of the crew's logs, each with its time. The scripts write local time. */
function readLog(file) {
  let text = ''
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return []
  }
  return text.split('\n').slice(-LOG_TAIL).map((line) => {
    const match = LOG_LINE.exec(line)
    if (!match) return null
    const [, y, mo, d, h, mi, rest] = match
    return { at: new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi)).getTime(), text: rest }
  }).filter(Boolean)
}

/**
 * Short lines a crew script leaves for the owner (crew/owner-notes.jsonl, {"at", "text"} per line): shown under "Also
 * going on" for two days, never as a card. For news the owner should see but not answer (a ruling that landed).
 */
const NOTE_DAYS = 2
function readOwnerNotes(file, now = Date.now()) {
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { return [] }
  return text.split('\n').slice(-200).map((line) => { try { return JSON.parse(line) } catch { return null } })
    .filter((n) => n && typeof n.text === 'string' && Date.parse(n.at) > now - NOTE_DAYS * 86_400_000)
    .slice(-6).map((n) => ({ at: Date.parse(n.at), text: n.text.replace(/[\u0000-\u001f]/g, ' ').slice(0, 240) }))
}

/** What the crew's scripts wrote down, read once per answer. Every file may be missing. */
export function readCrewFiles(folder = crewFolder()) {
  const at = (name) => path.join(folder, name)
  return {
    merges: readLog(at('merges.log')),
    stopped: readLog(at('sessions-stopped.log')),
    switches: readLog(at('fallback.log')),
    pace: readJson(at('pace.json'), {}),
    thinker: readJson(at('thinker.json'), {}),
    freeOut: readJson(at('free-out.json'), {}),
    freeOk: readJson(at('free-ok.json'), {}),
    notInMain: readJson(at('not-in-main.json'), {}),
    ownerNotes: readOwnerNotes(at('owner-notes.jsonl')),
    rested: readRested(folder),
  }
}

/** What a job is, from the way the crew names it. */
export function kindOf(title = '') {
  const check = CHECK.exec(title)
  if (check) return { kind: 'check', of: check[1], ruling: Boolean(check[2]) }
  if (RULING.test(title)) return { kind: 'ruling' }
  const fix = FIX.exec(title)
  return fix ? { kind: 'fix', round: Number(fix[1]) } : { kind: 'build' }
}

/** A title without its round and retry marks, so every round of one piece of work has the same name. */
export const workName = (title = '') => title.replace(FIX, '').replace(VERSION, '').trim()

/**
 * What a checker decided, from the newest comments on its check (newest first). The checker writes
 * "## OUTCOME: PASS", the crew's review guard reads "VERDICT: PASS", and the lead lists "BLOCKING"
 * findings; a check that says neither has no verdict, and the line says so instead of guessing.
 */
export function verdictOf(comments = []) {
  for (const comment of comments) {
    if (comment.authorType !== 'agent') continue
    const body = comment.body || ''
    const named = /(?:OUTCOME|VERDICT)\W{1,6}(PASS|FAIL|BLOCK|NOT MET|MET)/i.exec(body)
    if (named) return /^(PASS|MET)$/i.test(named[1]) ? 'pass' : 'blocking'
    if (/\bBLOCKING\b/.test(body)) return 'blocking'
    if (/\bPASS(ED)?\b/.test(body)) return 'pass'
  }
  return null
}

const stepOf = (state, extra = {}) => ({ state, ...extra })

/** One check on a piece of work, as a step: running, passed, found problems, or not asked for. */
function checkStep(check, verdicts, isLive = () => true) {
  if (!check) return stepOf('wait')
  // Marked in progress with no run going is waiting for a bot, not being worked on (otherwise jobs read "working" with no run going).
  if (check.status === 'in_progress') return stepOf(isLive(check) ? 'now' : 'queued', { id: check.id, since: stamp(check.startedAt) || lastTouched(check) })
  if (WAITING.has(check.status)) return stepOf('queued', { id: check.id, since: stamp(check.createdAt) })
  if (check.status === 'blocked') return stepOf('failed', { id: check.id, why: 'the check is blocked' })
  if (check.status === 'cancelled') return stepOf('wait')
  const verdict = verdicts.get(check.id)
  return verdict === 'blocking' ? stepOf('failed', { id: check.id, why: 'found blocking problems' }) : stepOf('done', { id: check.id, unsure: !verdict })
}

/**
 * Every piece of work as one line: Build, Check (the checker), the lead, Merged, Pushed. A line follows the
 * newest round that was not cancelled, and counts the rounds before it.
 */
/** Dollars as a line says them. */
const usd = (n) => (n >= 0.01 ? `$${n.toFixed(2)}` : n > 0 ? '<$0.01' : '$0')

/**
 * A request on a track as one work line: where its trip stands, who is on its step now (the line wears that bot's
 * colour, like any other), and what it cost so far, across every step, round and rerun. Its steps' own jobs are not
 * lines of their own. A script or a gate names nobody: the line says the step instead.
 */
export function requestLine(r, issue, projectNames, now, names = new Map()) {
  const trip = r.trip || {}
  // At list price, every tool counted (tracks.mjs): equivalent cost, not money spent.
  const cost = costOf(r.cost).costUsd
  const step = trip.currentTitle || ''
  const said = step ? step.charAt(0).toLowerCase() + step.slice(1) : 'its next step'
  const working = !['done', 'not-in-main', 'stopped'].includes(r.status) && !['stopped', 'stuck', 'paused', 'not-in-main', 'done'].includes(trip.status)
  const who = working && trip.currentKind === 'bot' ? names.get(trip.currentBotId) || '' : ''
  // The engine says whether a run is going on the step's job; an older engine says nothing, and the step's word stands.
  const idle = Boolean(who) && trip.currentRunning === false
  const checks = trip.currentRuling || /check|test|review|rul/i.test(`${trip.current} ${step}`)
  // The rounds back to this step so far, over every back-line that leads to it (keyed "from>to").
  const fixes = Object.entries(trip.rounds || {}).filter(([key]) => key.endsWith(`>${trip.current}`)).reduce((a, [, n]) => a + (Number(n) || 0), 0)
  let stage = 'build'
  let pill = ''
  let note = ''
  if (r.status === 'done') { stage = 'merged'; note = 'In main' }
  else if (r.status === 'not-in-main' || trip.status === 'not-in-main') { stage = 'passed'; note = 'Done, not in main yet' }
  // A job closed by hand while its track was held is what it says, not held up (an older engine leaves the trip stuck).
  else if (['stopped', 'stuck', 'paused'].includes(trip.status) && issue?.status === 'done') { stage = 'done'; note = 'Closed as done; its track had stopped short' }
  else if (r.status === 'stopped' || trip.status === 'stopped') { stage = 'stopped'; note = 'Stopped' }
  else if (['stuck', 'paused'].includes(trip.status) && issue?.status === 'cancelled') { stage = 'stopped'; note = 'Stopped: its job was cancelled' }
  else if (trip.status === 'stuck') { stage = 'blocked'; note = `Stuck: ${trip.reason || 'see its trip'}` }
  else if (trip.status === 'paused') { stage = 'queued'; note = `Paused at ${said}` }
  else if (trip.currentKind === 'gate') { stage = 'queued'; pill = 'waits'; note = `Waiting for you: ${said}` }
  else if (trip.currentKind === 'bot' && !who) { stage = checks ? 'check' : 'build'; note = `Waiting for a bot to take ${said}, on its track` }
  else if (idle) { stage = checks ? 'check' : 'build'; note = `Waiting for ${who} to start ${said}, on its track` }
  else if (trip.currentRuling) { stage = 'ruling'; note = `${who} is ruling on it, on its track` }
  else if (checks && who) { stage = 'check'; note = `${who} is checking it, on its track` }
  else if (who && /build|fix|code/i.test(`${trip.current} ${step}`)) { stage = 'build'; note = `${who} is ${fixes ? `on fix ${fixes}` : 'building it'}, on its track` }
  else if (who) { stage = 'build'; note = `${who} is on ${said}, on its track` }
  else { stage = checks ? 'check' : 'build'; note = `${step || 'Starting'}, on its track` }
  const rounds = Object.values(trip.rounds || {}).reduce((a, b) => a + b, 0)
  const at = Date.parse(r.updatedAt) || now
  const at2 = idle || (trip.currentKind === 'bot' && !who) ? 'queued' : 'now'
  const state = (name) => ({ build: stage === 'build' ? at2 : 'done', check: stage === 'check' ? at2 : ['merged', 'passed'].includes(stage) ? 'done' : 'wait', ruling: 'skipped', merged: stage === 'merged' ? 'done' : 'wait', pushed: 'wait' })[name]
  // Which tab of the Work list it stands in: stopped, held up (stuck, paused, or the owner's own step), done, waiting
  // for a bot to take its step, or moving.
  const tab = stage === 'stopped' ? 'cancelled'
    : stage === 'blocked' || trip.status === 'paused' || pill === 'waits' ? 'blocked'
    : ['merged', 'passed', 'done'].includes(stage) ? 'done'
    : at2 === 'queued' ? 'next' : 'running'
  return {
    tab,
    id: issue?.id || r.jobId, ref: issue ? refOf(issue, projectNames) : r.jobCode, title: short(plainTitle(withRefs(r.title))), project: projectNames.get(r.projectId) || '', projectId: r.projectId || '',
    bot: who, stage, pill: pill || stage, note: `${note}${cost > 0 ? `, ${usd(cost)} so far` : ''}`, steps: STEPS.map(state), fixes: rounds, since: at, late: false,
    open: !['merged', 'stopped', 'done'].includes(stage), at, track: { tripId: trip.id || '', cost, costText: usd(cost), status: r.status },
  }
}

/**
 * Which tab of the Work list a piece of work stands in. Every line is in exactly one, so each tab's count is the
 * number of rows it shows: moving now, waiting to start, held up, in the backlog, done, or cancelled.
 */
export function tabOf(line, { backlog = false, recent = true } = {}) {
  if (line.stage === 'stopped') return 'cancelled'
  // Work that failed its check and was never fixed is held up while it is news (a day); after that every job of it
  // is closed and nobody is on it, so it is history: it stands with the finished work, saying it failed.
  if (line.stage === 'fix' && !recent) return 'done'
  if (line.pill === 'waits' || line.stage === 'blocked' || line.stage === 'fix') return 'blocked'
  if (['build', 'check', 'ruling'].includes(line.stage)) return 'running'
  if (line.stage === 'queued') return backlog ? 'backlog' : 'next'
  return 'done'
}

/** The tabs of the Work list that hold work still open, and how many pieces of work stand in each. */
export function workCounts(lines) {
  const counts = { running: 0, next: 0, blocked: 0, backlog: 0, done: 0, cancelled: 0 }
  for (const line of lines) if (Object.hasOwn(counts, line.tab)) counts[line.tab] += 1
  return { ...counts, open: counts.running + counts.next + counts.blocked, all: lines.length }
}

/**
 * Every piece of work as one line, newest stage first. `recent` marks the ones the board shows: touched in the
 * last day or still open (the yard, the crew bar and the project pages read those). The Work list reads them all.
 */
function workLines({ issues, names, roles = new Map(), projectNames, verdicts, mergedAt, repos, now, requests = [], liveJobs = null, newestWorkAt = newestWork(issues), onFollowed = null, requestLines = true, stepsOf = null }) {
  // With the live runs known, "now" means a run is going on that job; without them (an older caller), the job's own word stands.
  const isLive = (issue) => !liveJobs || liveJobs.has(issue.id) || liveJobs.has(`bot:${issue.assigneeAgentId}`)
  const groups = new Map()
  // The first job of each piece of work as the jobs were given: where its line stood before the lines were sorted.
  const firstOf = new Map()
  const checks = new Map()
  // Work moved by a track is the request's one line; its steps' jobs are left out here.
  const onTrack = new Map(requests.map((r) => [r.jobId, r]))
  const byId = new Map(issues.map((i) => [i.id, i]))
  for (const issue of issues) {
    if (onTrack.has(issue.id) || onTrack.has(issue.parentId)) continue
    const what = kindOf(issue.title)
    if (what.kind === 'ruling') continue
    if (what.kind === 'check') {
      checks.set(what.of, [...(checks.get(what.of) || []), { ...issue, ruling: what.ruling || ['lead', 'ruler'].includes(roles.get(issue.assigneeAgentId)) }])
      continue
    }
    const key = `${issue.projectId || ''}|${workName(issue.title)}`
    if (!groups.has(key)) firstOf.set(key, issue.id)
    groups.set(key, [...(groups.get(key) || []), issue])
  }
  const lines = []
  // The checks that belong to a piece of work: the rest are jobs of their own.
  const claimed = new Set()
  for (const [key, rounds] of groups) {
    rounds.sort((a, b) => a.issueNumber - b.issueNumber)
    const kept = rounds.filter((r) => r.status !== 'cancelled')
    const work = kept[kept.length - 1] || rounds[rounds.length - 1]
    const mine = (checks.get(work.identifier) || []).sort((a, b) => a.issueNumber - b.issueNumber)
    const all = [...rounds, ...rounds.flatMap((r) => checks.get(r.identifier) || [])]
    for (const r of rounds) claimed.add(r.identifier)
    const touched = Math.max(...all.map(movedAt), mergedAt.get(work.identifier) || 0)
    const recent = !(now - touched > DAY_MS && !all.some((i) => OPEN.has(i.status)))

    const latest = (ruling) => mine.filter((c) => c.ruling === ruling && c.status !== 'cancelled').pop()
    const build = work.status === 'in_progress' ? stepOf(isLive(work) ? 'now' : 'queued', { since: stamp(work.startedAt) || lastTouched(work) })
      : work.status === 'done' ? stepOf('done')
      : work.status === 'blocked' ? stepOf('failed', { why: 'blocked' })
      : work.status === 'cancelled' ? stepOf('failed', { why: 'stopped' })
      : stepOf('queued', { since: stamp(work.createdAt) })
    const built = build.state === 'done'
    const check = built ? checkStep(latest(false), verdicts, isLive) : stepOf('wait')
    const ruling = built ? checkStep(latest(true), verdicts, isLive) : stepOf('wait')
    const repo = repos.get(work.projectId) || NO_REPO
    const merged = built && (mergedAt.has(work.identifier) || repo.merged.has(work.identifier))
    const isPushed = merged && repo.pushed.has(work.identifier)
    // Work that failed its check is settled once the crew has started something newer in the project:
    // The lead names follow-up jobs freely, so a later job is the only sign there is.
    const failedAt = [check, ruling].filter((s) => s.state === 'failed').map((s) => movedAt(mine.find((c) => c.id === s.id)))[0]
    const followed = failedAt && (newestWorkAt.get(work.projectId) ?? -Infinity) > failedAt
    if (failedAt && onFollowed) onFollowed(work, failedAt, Boolean(followed))
    const steps = {
      build,
      check: check.state === 'wait' && (ruling.state !== 'wait' || merged) ? stepOf('skipped') : check,
      ruling: ruling.state === 'wait' && merged ? stepOf('skipped') : ruling,
      merged: merged ? stepOf('done') : stepOf('wait'),
      pushed: isPushed ? stepOf('done') : stepOf('wait'),
    }
    const at = STEPS.find((name) => steps[name].state === 'now') || STEPS.find((name) => steps[name].state === 'failed')
      || STEPS.find((name) => steps[name].state === 'queued')
    const state = at ? steps[at].state : null
    const who = { build: names.get(work.assigneeAgentId) || 'A bot', check: names.get(latest(false)?.assigneeAgentId) || 'A checker', ruling: names.get(latest(true)?.assigneeAgentId) || 'The lead' }
    const checked = [steps.check, steps.ruling].some((s) => s.state === 'done')
    const fixes = kept.length > 1 ? kept.length - 1 : 0
    let stage
    let note
    if (state === 'now') {
      stage = at
      note = at === 'build' ? `${who.build} is ${fixes ? `on fix ${fixes}` : 'building it'}` : `${who[at]} is checking it`
    } else if (state === 'failed' && at !== 'build' && (followed || merged)) {
      stage = 'replaced'
      note = `${who[at]} ${steps[at].why}; newer work took over`
    } else if (state === 'failed') {
      stage = at === 'build' ? (steps.build.why === 'stopped' ? 'stopped' : 'blocked') : 'fix'
      note = at === 'build' ? (steps.build.why === 'stopped' ? 'Stopped, and nothing replaced it' : `Blocked: ${who.build} cannot go on`)
        : `${who[at]} ${steps[at].why}; no fix has started`
    } else if (state === 'queued') {
      stage = 'queued'
      note = at === 'build' ? `Waiting for ${who.build} to start` : `Waiting for ${who[at]} to check it`
      // A job put to the owner on a card waits for the answer, not for its bot; one in the backlog waits to be picked.
      if (at === 'build' && work.status === 'in_review') note = 'Waiting for your answer'
      else if (at === 'build' && work.status === 'backlog') note = 'In the backlog'
    } else if (steps.pushed.state === 'done') {
      stage = 'pushed'
      note = 'Merged and pushed'
    } else if (merged) {
      stage = repo.remote ? 'merged' : 'kept'
      note = repo.remote ? 'Merged on this machine, not pushed yet' : 'Merged; this project is not on GitHub'
    } else if (checked) {
      stage = 'passed'
      note = 'Passed its check, waiting to be merged'
    } else {
      stage = 'built'
      note = 'Built; no check was asked for'
    }
    const since = at ? steps[at].since || touched : touched
    const waitingOn = state === 'now' || state === 'queued'
    const asked = stage === 'queued' && at === 'build' && work.status === 'in_review'
    lines.push(placed(0, firstOf.get(key), {
      recent,
      tab: tabOf({ stage, pill: asked ? 'waits' : stage }, { backlog: at === 'build' && work.status === 'backlog', recent }),
      jobIds: all.map((i) => i.id),
      botIds: [...new Set(all.map((i) => i.assigneeAgentId).filter(Boolean))],
      id: work.id,
      ref: refOf(work, projectNames),
      title: short(plainTitle(withRefs(workName(work.title)))),
      project: projectNames.get(work.projectId) || '',
      projectId: work.projectId || '',
      bot: who.build,
      stage,
      // The pill: "Checking" while the lead checks, "Ruling" only when a bot whose role is ruler is on it.
      pill: asked ? 'waits' : stage === 'ruling' && roles.get(latest(true)?.assigneeAgentId) === 'ruler' ? 'ruled' : stage,
      note,
      steps: STEPS.map((name) => steps[name].state),
      fixes,
      since,
      late: waitingOn && now - since > LATE_MS,
      open: !SETTLED.has(stage),
      at: touched,
    }))
  }
  // A job with no piece of work to belong to is a row of its own: a ruling the lead asked for, a check whose
  // work is gone. The board never showed these; the Work list does.
  const solo = (issue, kind) => {
    const who = names.get(issue.assigneeAgentId) || (kind === 'ruling' ? 'The ruler' : 'A checker')
    const doing = kind === 'ruling' ? 'ruling on it' : 'checking it'
    let stage = 'done'
    let pill = ''
    let note = kind === 'ruling' ? 'Ruled' : 'Checked'
    if (issue.status === 'in_progress' && isLive(issue)) { stage = kind === 'ruling' ? 'ruling' : 'check'; note = `${who} is ${doing}` }
    else if (issue.status === 'in_progress' || WAITING.has(issue.status)) { stage = 'queued'; note = issue.status === 'backlog' ? 'In the backlog' : `Waiting for ${who} to start` }
    else if (issue.status === 'in_review') { stage = 'queued'; pill = 'waits'; note = 'Waiting for your answer' }
    else if (issue.status === 'blocked') { stage = 'blocked'; note = `Blocked: ${who} cannot go on` }
    else if (issue.status === 'cancelled') { stage = 'stopped'; note = 'Cancelled' }
    const at = movedAt(issue)
    return placed(1, issue.id, {
      recent: false, tab: tabOf({ stage, pill: pill || stage }, { backlog: issue.status === 'backlog' }),
      jobIds: [issue.id], botIds: issue.assigneeAgentId ? [issue.assigneeAgentId] : [],
      id: issue.id, ref: refOf(issue, projectNames), title: short(plainTitle(withRefs(issue.title.replace(CHECK, 'Check: ')))),
      project: projectNames.get(issue.projectId) || '', projectId: issue.projectId || '', bot: names.get(issue.assigneeAgentId) || '',
      stage, pill: pill || stage, note, steps: [], fixes: 0, since: at, late: false, open: OPEN.has(issue.status), at,
    })
  }
  for (const issue of issues) {
    if (onTrack.has(issue.id) || onTrack.has(issue.parentId)) continue
    const what = kindOf(issue.title)
    if (what.kind === 'ruling') lines.push(solo(issue, 'ruling'))
    else if (what.kind === 'check' && !claimed.has(what.of)) lines.push(solo(issue, 'check'))
  }
  // The jobs a request's steps made are its own: a search for their words finds the request.
  // `stepsOf` names them for a caller that gave only some of the jobs; `requestLines: false` leaves the requests' own lines to another call.
  const stepJobs = new Map()
  if (requestLines && !stepsOf) for (const issue of issues) if (onTrack.has(issue.parentId)) stepJobs.set(issue.parentId, [...(stepJobs.get(issue.parentId) || []), issue])
  if (requestLines) requests.forEach((r, nth) => {
    const at = Date.parse(r.updatedAt) || 0
    const mine = (stepsOf ? stepsOf(r.jobId) : stepJobs.get(r.jobId)) || []
    lines.push(placed(2, nth, {
      recent: !(['done', 'stopped'].includes(r.status) && now - at > DAY_MS),
      jobIds: [r.jobId, ...mine.map((i) => i.id)].filter(Boolean),
      botIds: [...new Set([r.trip?.currentBotId, ...mine.map((i) => i.assigneeAgentId)].filter(Boolean))],
      ...requestLine(r, byId.get(r.jobId), projectNames, now, names),
    }))
  })
  return lines.sort((a, b) => STAGE_RANK[a.stage] - STAGE_RANK[b.stage] || b.at - a.at)
}

// The order of the lines: what moves first, then what is held up, what waits, what is done; within each, newest first.
const STAGE_RANK = { build: 0, check: 0, ruling: 0, fix: 1, blocked: 1, queued: 2, passed: 3, built: 3, merged: 4, done: 5, kept: 6, replaced: 6, stopped: 6, pushed: 6 }

/**
 * Where a line stood before the lines were sorted: pieces of work first (0), in the order their first job was
 * given; then jobs that are a row of their own (1), in the order given; then requests (2), in theirs. Lines
 * that are level in the sort keep that order, so two lists of lines sorted apart can be put together again
 * (`linesTogether`). Kept off the line's own fields: it is never sent.
 */
const PLACE = Symbol('where the line stood')
const placed = (kind, at, line) => Object.defineProperty(line, PLACE, { value: { kind, at } })

/**
 * Lines worked out in two parts, as the one sorted list working them out together would have given.
 * `indexOf` says where a job stands in the whole job list.
 */
export function linesTogether(parts, indexOf) {
  const at = (line) => (line[PLACE].kind === 2 ? line[PLACE].at : indexOf.get(line[PLACE].at) ?? Infinity)
  return parts.flat().sort((a, b) => STAGE_RANK[a.stage] - STAGE_RANK[b.stage] || b.at - a.at || a[PLACE].kind - b[PLACE].kind || at(a) - at(b))
}

/** Per project, when its newest job that is not a check was made: work that failed its check is settled once something newer was started there. */
export function newestWork(issues) {
  const newest = new Map()
  for (const i of issues) {
    if (kindOf(i.title).kind === 'check') continue
    const at = stamp(i.createdAt)
    if (!(newest.get(i.projectId) >= at)) newest.set(i.projectId, at)
  }
  return newest
}

/** A line as the board sends it: without the marks the Work list keeps to itself. */
const boardLine = ({ recent, tab, jobIds, botIds, ...line }) => line

/** A job started this lately may have a run still starting: it counts as worked on. */
const STARTING_MIN = 15
/** Worked on now: a run is going on it, or it was started a moment ago. */
const isGoing = (w) => w.running || w.minutes < STARTING_MIN
/**
 * What a bot does with a job that is marked in progress while no run is going on it: it holds it. Said in place
 * of "Building", so no page shows a bot at work on a job whose run has ended (lib/flow.mjs says the same word).
 */
export const HOLDS = 'Holds'

/** What each bot is doing this minute. A job marked running with no live run is said to be waiting. */
function workingNow({ issues, names, projectNames, agents, liveAgents, liveJobs = new Set(), unnamed = new Set(), fold = copyGroups([]), now }) {
  const models = new Map(agents.map((a) => [a.id, a.adapterConfig?.model || '']))
  // A run going on a job puts its bot in that job's bay, even before the job is marked in progress.
  return issues.filter((i) => (i.status === 'in_progress' || (liveJobs.has(i.id) && i.status !== 'done' && i.status !== 'cancelled')) && i.assigneeAgentId).map((issue) => {
    const what = kindOf(issue.title)
    const since = stamp(issue.startedAt) || lastTouched(issue)
    return {
      id: issue.id,
      ref: refOf(issue, projectNames),
      title: short(withRefs(what.kind === 'check' ? issue.title.replace(CHECK, '') : workName(issue.title).replace(RULING, ''))),
      // A copy's job is its bot's: the card shows the bot, with the AI the copy runs on.
      botId: fold.idOf(issue.assigneeAgentId),
      copyId: issue.assigneeAgentId,
      bot: names.get(issue.assigneeAgentId) || 'A bot',
      project: projectNames.get(issue.projectId) || '',
      projectId: issue.projectId || '',
      model: modelLabel(models.get(issue.assigneeAgentId)),
      stage: what.kind === 'check' ? `Checking ${withRefs(what.of)}` : what.kind === 'ruling' ? 'Ruling' : what.kind === 'fix' ? `Fix ${what.round}` : 'Building',
      minutes: Math.max(0, Math.round((now - since) / 60_000)),
      live: liveAgents.has(issue.assigneeAgentId),
      // A run is going on this very job; a job marked in progress whose run has ended is not being worked on.
      running: liveJobs.has(issue.id) || unnamed.has(issue.assigneeAgentId),
    }
  }).sort((a, b) => a.minutes - b.minutes)
}

/** Why a paused bot is paused, in the owner's words. The token guard pauses the Claude bots when the week runs out. */
function pauseWhy(agent, files, now) {
  if (agent.status !== 'paused') return ''
  // health.py rests a bot whose engine ran out (STANDARDS.md rule 3), and wakes it at the reset.
  const rest = files.rested?.[agent.id]
  if (rest && rest.until > now) return rest.text
  const { pace } = files
  if (agent.adapterType === 'claude_local' && pace.week >= (pace.cap ?? 1) * 0.9 && pace.resets * 1000 > now) {
    return `Claude's week is ${Math.round(pace.week * 100)}% used; back ${clock(pace.resets * 1000)}`
  }
  return agent.pauseReason === 'manual' ? 'Paused by hand' : agent.pauseReason ? `Paused: ${agent.pauseReason}` : 'Paused'
}

/** Every bot, with the job it is on or the last one it touched, and the project that puts it in. */
/**
 * The crew in fixed places by the chain of command (a bot keeps its place in the hierarchy instead of a line that
 * changes with who is working). Who is
 * working shows on the bot, never by moving it. Read by role: the lead, the judges, the builders, the checkers; within a tier,
 * under whoever a bot reports to, then by name.
 */
const TIERS = [['lead', 'Lead'], ['ruler', 'Judges'], ['reviewer', 'Judges'], ['builder', 'Builders'], ['checker', 'Checkers'], ['researcher', 'Research'], ['general', 'Crew']]
const RANK = new Map(TIERS.map(([role, tier], i) => [role, { i, tier }]))

/** The bots in their fixed order, each with its tier; the order never depends on who is working. */
export function inHierarchy(rows, agents = []) {
  const reportsTo = new Map(agents.map((a) => [a.id, a.reportsTo || null]))
  const depth = (id, seen = new Set()) => {
    const boss = reportsTo.get(id)
    return boss && !seen.has(boss) ? 1 + depth(boss, seen.add(id)) : 0
  }
  return rows
    .map((row) => ({ row, rank: RANK.get(row.role) || RANK.get('general') }))
    .sort((a, b) => a.rank.i - b.rank.i || depth(a.row.id) - depth(b.row.id) || a.row.name.localeCompare(b.row.name))
    .map(({ row, rank }) => ({ ...row, tier: rank.tier }))
}

/** How far back a bot's jobs count toward the projects it is working in: a mini of it stands in each. */
export const ALSO_IN_MS = 6 * 60 * 60 * 1000

/**
 * The other projects a bot is working in: those of its jobs running now or touched in the last six
 * hours, other than the one its current job puts it in. Names, in the order of their latest touch.
 */
export function alsoIn({ issues, botId, projectNames, home, now }) {
  const latest = new Map()
  for (const i of issues) {
    if (i.assigneeAgentId !== botId || !i.projectId || i.projectId === home) continue
    const at = lastTouched(i)
    if (i.status !== 'in_progress' && now - at > ALSO_IN_MS) continue
    latest.set(i.projectId, Math.max(latest.get(i.projectId) || 0, at))
  }
  return [...latest].sort((a, b) => b[1] - a[1]).map(([id]) => projectNames.get(id)).filter(Boolean)
}

function botRows({ agents, issues, projectNames, liveAgents, working, files, fold = copyGroups([]), known = false, now }) {
  const newest = [...issues].sort((a, b) => lastTouched(b) - lastTouched(a))
  const looks = crewLooks(agents)
  return inHierarchy(agents.map((agent) => {
    // One card per bot: its copies on other AIs count as it (their jobs are already put under its id).
    const held = working.filter((w) => w.botId === agent.id)
    const family = fold.family(agent)
    const live = family.some((a) => liveAgents.has(a.id))
    // With the live runs in hand, a bot works on the jobs a run is going on. A job left in progress after its run
    // ended is held, not worked on: the bot is not said to be running, and the job reads "Holds", on every page.
    const going = known ? held.filter(isGoing) : held
    const between = !going.length && !live && held.length > 0
    const mine = going.length ? going : between ? held.slice(0, 1) : held
    const job = mine[0] || null
    const last = job ? null : newest.find((i) => i.assigneeAgentId === agent.id)
    const today = issues.filter((i) => i.assigneeAgentId === agent.id && i.status === 'done' && now - stamp(i.completedAt) < DAY_MS).length
    const on = runningCopy(agent, fold, { liveIds: liveAgents, heldIds: new Set(mine.map((w) => w.copyId)) })
    const copies = family.length > 1 ? family.map((a) => ({ id: a.id, name: a.name, model: modelLabel(a.adapterConfig?.model), where: WHERE[a.adapterType] || 'Other', running: a.id === on.id })) : null
    return {
      id: agent.id,
      name: agent.name,
      title: agent.title || '',
      ...looks.get(agent.id),
      status: live || (job && !between) ? 'running' : agent.status,
      model: modelLabel(on.adapterConfig?.model),
      where: WHERE[on.adapterType] || 'Other',
      // Set only for a bot with copies: the AI the running copy is on, for the tag on its card.
      ...(copies ? { copies, on: WHERE[on.adapterType] || 'Other' } : {}),
      why: pauseWhy(agent, files, now),
      ...(agent.status === 'paused' && files.rested?.[agent.id]?.until > now ? { resting: true } : {}),
      job: job && { id: job.id, ref: job.ref, title: job.title, stage: between ? HOLDS : job.stage, minutes: job.minutes, ...(between ? { held: held.length } : {}) },
      // Every job it holds now, for "checking 3".
      jobs: mine.map((w) => ({ id: w.id, ref: w.ref, title: w.title, stage: between ? HOLDS : w.stage, minutes: w.minutes })),
      last: last ? { id: last.id, ref: refOf(last, projectNames), title: short(withRefs(last.title)), at: lastTouched(last) } : null,
      projectId: job?.projectId || last?.projectId || '',
      alsoIn: alsoIn({ issues, botId: agent.id, projectNames, home: job?.projectId || '', now }),
      doneToday: today,
    }
  }), agents)
}

/** The last day as a list of things that happened, newest first. */
function dayFeed({ issues, names, projectNames, byRef, files, verdicts, now }) {
  const since = now - DAY_MS
  const events = []
  const named = (ref) => (byRef.has(ref) ? refOf(byRef.get(ref), projectNames) : ref)
  for (const issue of issues) {
    const what = kindOf(issue.title)
    const bot = names.get(issue.assigneeAgentId) || 'A bot'
    const ref = refOf(issue, projectNames)
    const title = short(withRefs(workName(issue.title)), 60)
    const done = stamp(issue.completedAt)
    if (issue.status === 'done' && done >= since) {
      if (what.kind === 'check') {
        const verdict = verdicts.get(issue.id)
        const said = verdict === 'pass' ? 'passed' : verdict === 'blocking' ? 'found blocking problems in' : 'checked'
        events.push({ at: done, kind: verdict === 'blocking' ? 'blocking' : 'check', id: issue.id, text: `${bot} ${said} ${named(what.of)}` })
      } else if (what.kind === 'ruling') {
        events.push({ at: done, kind: 'ruling', id: issue.id, text: `${bot} ruled: ${short(withRefs(issue.title.replace(RULING, '')), 60)}` })
      } else {
        events.push({ at: done, kind: 'done', id: issue.id, text: `${bot} finished ${ref} ${title}` })
      }
    }
    const cancelled = stamp(issue.cancelledAt)
    if (issue.status === 'cancelled' && cancelled >= since) events.push({ at: cancelled, kind: 'stopped', id: issue.id, text: `${ref} was cancelled: ${title}` })
    const started = stamp(issue.startedAt)
    if (issue.status === 'in_progress' && started >= since) events.push({ at: started, kind: 'started', id: issue.id, text: `${bot} started ${ref} ${title}` })
  }
  for (const line of files.merges) {
    const match = MERGED.exec(line.text)
    const into = projectNames.get(byRef.get(match?.[1])?.projectId) || match?.[3]
    if (match && line.at >= since) events.push({ at: line.at, kind: 'merged', id: byRef.get(match[1])?.id || '', text: `${named(match[1])} merged into ${into}` })
  }
  for (const line of files.stopped) {
    const match = STOPPED.exec(line.text)
    if (match && line.at >= since) events.push({ at: line.at, kind: 'stopped', id: byRef.get(match[1])?.id || '', text: short(`${named(match[1])} stopped by ${match[2]}: ${withRefs(match[3])}`, 140) })
  }
  for (const line of files.switches) {
    if (line.at >= since) events.push({ at: line.at, kind: 'switch', id: '', text: short(withRefs(line.text).replace(MODEL_ID, (id) => modelLabel(id)), 140) })
  }
  return events.sort((a, b) => b.at - a.at).slice(0, SHOWN_FEED)
}

/** Each project: how much is moving, who is in it, and how many commits wait to be pushed. */
function projectRows({ projects, issues, bots, repos, now, liveJobs = null, lines = null }) {
  return projects.map((project) => {
    const jobs = issues.filter((i) => i.projectId === project.id)
    const count = (test) => jobs.filter(test).length
    // Blocked is counted as the Work list counts its Blocked tab (pieces of work), so the two numbers are one.
    const held = lines ? lines.filter((l) => l.projectId === project.id && l.tab === 'blocked').length : count((i) => i.status === 'blocked')
    return {
      id: project.id,
      name: project.name,
      running: count((i) => (liveJobs ? (liveJobs.has(i.id) || (i.status === 'in_progress' && liveJobs.has(`bot:${i.assigneeAgentId}`))) && i.status !== 'done' && i.status !== 'cancelled' : i.status === 'in_progress')),
      queued: count((i) => WAITING.has(i.status) || (liveJobs && i.status === 'in_progress' && !liveJobs.has(i.id) && !liveJobs.has(`bot:${i.assigneeAgentId}`))),
      blocked: held,
      doneToday: count((i) => i.status === 'done' && now - stamp(i.completedAt) < DAY_MS),
      unpushed: repos.get(project.id)?.unpushed ?? null,
      bots: bots.filter((b) => b.projectId === project.id).map((b) => b.name),
      at: Math.max(0, ...jobs.map(lastTouched)),
    }
  }).sort((a, b) => b.running - a.running || b.at - a.at)
}

/** What is wrong, worst first, one sentence each. An empty list means nothing needs a look. */
function troubleList({ issues, projectNames, lines, bots, files, now, held = null }) {
  const out = []
  const { pace, thinker, freeOut, freeOk } = files
  // What is blocked is said in the Work list's unit and with its count (`held`: the rows of its Blocked tab), so
  // this sentence, the tab, the Status tile and a project's line all say one number.
  if (held) {
    if (held.length) out.push({ level: 'bad', text: `${plural(held.length, 'piece of work is', 'pieces of work are')} blocked: ${held.slice(0, 4).map((l) => l.ref).join(', ')}${held.length > 4 ? ' and more' : ''}` })
  } else {
    const blocked = issues.filter((i) => i.status === 'blocked')
    if (blocked.length) out.push({ level: 'bad', text: `${plural(blocked.length, 'job is', 'jobs are')} blocked: ${blocked.slice(0, 4).map((i) => refOf(i, projectNames)).join(', ')}${blocked.length > 4 ? ' and more' : ''}` })
  }
  for (const line of lines.filter((l) => l.stage === 'fix')) out.push({ level: 'bad', text: `${line.ref} failed its check and no fix has started` })
  for (const line of lines.filter((l) => l.late)) {
    out.push({ level: 'warn', text: `${line.ref} has been ${line.stage === 'queued' ? 'waiting' : 'running'} for ${Math.round((now - line.since) / 60_000)} minutes` })
  }
  if (typeof pace.week === 'number' && pace.week >= (pace.cap ?? 1) * 0.9 && pace.resets * 1000 > now) {
    const paused = bots.filter((b) => b.where === 'Claude' && b.status === 'paused').length
    out.push({ level: 'warn', text: `Claude's week is ${Math.round(pace.week * 100)}% used${paused ? `, so ${plural(paused, 'Claude bot is', 'Claude bots are')} paused` : ''} until ${clock(pace.resets * 1000)}` })
  }
  if (thinker.on && thinker.on !== 'codex') {
    out.push({ level: 'warn', text: `Codex is out; the thinking bots run on ${thinker.on === 'gemini' ? 'Antigravity' : thinker.on}${thinker.back ? ` until ${clock(thinker.back * 1000)}` : ''}` })
  }
  const aside = Object.entries(freeOut).filter(([, v]) => v?.until * 1000 > now).map(([model]) => model)
  const answering = Object.keys(freeOk).filter((model) => !aside.includes(model))
  if (aside.length && !answering.length) out.push({ level: 'bad', text: 'Every free model is out, so the bots on free models cannot work' })
  else if (aside.length) out.push({ level: 'info', text: `${plural(aside.length, 'free model is', 'free models are')} set aside; ${answering.length} still answer` })
  // Done jobs whose code never reached main (crew/not-in-main.py): a job is not done while its work is not in main.
  // An older try whose goal landed later (not-in-main.py marks it `superseded`) is not lost work, nor one a lander left out on purpose (`dropped`).
  const left = (files.notInMain?.jobs || []).filter((j) => j && j.job && !j.superseded && !j.dropped)
  if (left.length) {
    const byCode = new Map(issues.map((i) => [i.identifier, i]))
    const named = [...new Set(left.map((j) => (byCode.has(j.job) ? refOf(byCode.get(j.job), projectNames) : j.job)))]
    out.push({ level: 'bad', text: `${plural(named.length, 'job is', 'jobs are')} marked done but ${named.length === 1 ? 'its' : 'their'} code is not in main: ${named.slice(0, 4).join(', ')}${named.length > 4 ? ' and more' : ''}` })
  }
  for (const note of files.ownerNotes || []) out.push({ level: 'info', text: note.text })
  const unpushed = lines.filter((l) => l.stage === 'merged').length
  if (unpushed) out.push({ level: 'info', text: `${plural(unpushed, 'finished piece', 'finished pieces')} of work ${unpushed === 1 ? 'is' : 'are'} merged but not pushed` })
  const rank = { bad: 0, warn: 1, info: 2 }
  return out.sort((a, b) => rank[a.level] - rank[b.level])
}

/** One sentence for the top of the screen. */
function stateLine({ working, trouble, lines }) {
  const bad = trouble.filter((t) => t.level === 'bad').length
  // The short title first and the code after it (the owner reads it that way): "Lead checking Town kit LH-3".
  const said = (w) => {
    const checked = /^Checking ([A-Z]+-\d+)/.exec(w.stage || '')?.[1]
    const verb = checked ? 'checking' : w.stage === 'Ruling' ? 'ruling on' : 'on'
    return `${w.bot.split(' ')[0]} ${verb} ${short(w.title.replace(FIX, ''), 34)} ${checked || w.ref}`
  }
  // Only a job with a run going counts as worked on: the engine keeps some jobs "in progress" after their run ends.
  // A job started in the last quarter hour counts too: its run may still be starting.
  const busy = working.filter(isGoing)
  // Bots are counted as bots: one bot on three jobs is one bot working, on three jobs.
  const bots = new Set(busy.map((w) => w.botId)).size
  const doing = busy.length
    ? `${plural(bots, 'bot is', 'bots are')} working${busy.length > bots ? ` on ${busy.length} jobs` : ''}: ${busy.slice(0, 3).map(said).join(', ')}${busy.length > 3 ? ' and more' : ''}`
    : 'Nobody is working right now'
  const open = lines.filter((l) => l.open && !['build', 'check', 'ruling'].includes(l.stage)).length
  return `${doing}.${bad ? ` ${plural(bad, 'thing needs', 'things need')} a look.` : open ? ` ${plural(open, 'piece', 'pieces')} of work ${open === 1 ? 'is' : 'are'} waiting.` : ''}`
}

/**
 * What every part of the view reads besides the jobs: the crew with its copies folded, the names, what is
 * running, and when the merge log says each job landed.
 */
function groundOf({ agents, projects, live: liveGiven, files }) {
  // With no list of live runs given, a job's own word stands; with one, "now" means a run is going.
  const live = liveGiven || []
  // A copy of a bot on another AI is that bot to every list: its jobs, its name, one card.
  const fold = copyGroups(agents)
  const names = new Map(agents.map((a) => [a.id, (fold.parentOf.get(a.id) || a).name]))
  const projectNames = new Map(projects.map((p) => [p.id, p.name]))
  const liveAgents = new Set(live.map((run) => run.agentId))
  const mergedAt = new Map()
  for (const line of files.merges) {
    const match = MERGED.exec(line.text)
    if (match) mergedAt.set(match[1], line.at)
  }
  const liveJobs = new Set(live.map((run) => run.issueId).filter(Boolean))
  // A live run that names no job still counts for the job its bot holds.
  const unnamed = new Set(live.filter((run) => !run.issueId).map((run) => run.agentId))
  // For the steps and the project counts: a job with a run going, or held by a bot whose run names no job.
  const liveWork = !liveGiven ? null : new Set([...liveJobs, ...[...unnamed].map((id) => `bot:${id}`)])
  return { live, fold, names, projectNames, liveAgents, mergedAt, liveJobs, unnamed, liveWork, roles: new Map(fold.top.map((a) => [a.id, roleOf(a)])) }
}

/**
 * The whole view from records already in hand. Pure, so the tests can feed it a studio.
 *
 * `issues` is every job, or (from `managerWithRecords`, with a kept job list) only the jobs the view still
 * reads one by one: then `settled` carries the rest as lines already worked out (`{ counts, lines(), stepsOf() }`,
 * the last naming the jobs a request's steps made), and `newestWorkAt` says per project when its newest work
 * was made, which the jobs given can no longer say.
 */
export function buildManager({ agents, issues, projects, live: liveGiven, files, verdicts = new Map(), repos = new Map(), requests = [], counts = null, startLine = null, now = Date.now(), newestWorkAt, settled = null }) {
  const { fold, names, projectNames, liveAgents, mergedAt, liveJobs, unnamed, liveWork, roles } = groundOf({ agents, projects, live: liveGiven, files })
  const byRef = new Map(issues.map((i) => [i.identifier, i]))
  for (const issue of issues) refOf(issue, projectNames)
  const working = workingNow({ issues, names, projectNames, agents, liveAgents, liveJobs, unnamed, fold, now })
  const jobs = foldKeys(issues, ['assigneeAgentId'], fold)
  const allLines = workLines({
    issues: jobs, names, roles, projectNames, verdicts, mergedAt, repos, now, requests, liveJobs: liveWork, ...(newestWorkAt ? { newestWorkAt } : {}),
    ...(settled?.stepsOf ? { stepsOf: (jobId) => foldKeys(settled.stepsOf(jobId) || [], ['assigneeAgentId'], fold) } : {}),
  })
  // Each line's priority, and for work whose run waits to start its place in the engine's line (lib/line.mjs).
  withLine(allLines, { issues: jobs, line: startLine })
  // The board's lines: what moved in the last day or is still open, the most pressing first, and no more than fit.
  const lines = allLines.filter((l) => l.recent).slice(0, SHOWN_LINES).map(boardLine)
  const bots = botRows({ agents: fold.top, issues: jobs, projectNames, liveAgents, working, files, fold, known: Boolean(liveGiven), now })
  const trouble = troubleList({ issues, projectNames, lines, bots, files, now, held: allLines.filter((l) => l.tab === 'blocked') })
  // Jobs left in progress with no run for an hour: counted as stuck, never as work going on.
  const stale = working.filter((w) => !w.running && w.minutes >= 60).length
  if (stale) trouble.push({ level: 'warn', text: `${plural(stale, 'job is', 'jobs are')} marked in progress with no run going for over an hour` })
  const manager = {
    state: stateLine({ working, trouble, lines }),
    trouble,
    now: working,
    lines,
    bots,
    projects: projectRows({ projects, issues, bots, repos, now, liveJobs: liveWork, lines: allLines }),
    feed: dayFeed({ issues, names, projectNames, byRef, files, verdicts, now }),
    // How many pieces of work stand in each tab of the Work list, counted in the same unit as its rows.
    work: settled ? countsTogether(workCounts(allLines), settled.counts) : workCounts(allLines),
    // The older count of raw jobs by status, kept for a phone app that still shows piles.
    piles: pilesOf(counts),
    at: now,
  }
  // Every piece of work, for the Work list (lib/work-list.mjs). Not sent with the view: it can be thousands of rows.
  // With settled work kept apart, the two are put together when the Work list first asks, not for every view.
  if (!settled) Object.defineProperty(manager, 'allLines', { value: allLines, enumerable: false })
  else {
    let together = null
    Object.defineProperty(manager, 'allLines', { get: () => (together ||= settled.lines(allLines)), enumerable: false })
  }
  return manager
}

/** Two counts of the Work list's tabs as one. */
function countsTogether(a, b) {
  const out = {}
  for (const key of Object.keys(a)) out[key] = a[key] + (b[key] || 0)
  return out
}

// A finished check does not change its mind, so its verdict is read once.
const verdictsSeen = new Map()
const gitSeen = new Map()

/** A finished check with no verdict in its thread is looked at again only this often, not on every poll. */
const NO_VERDICT_RETRY_MS = 5 * 60_000
const verdictsMissed = new Map()

export async function readVerdicts(issues, options, now) {
  const wanted = issues.filter((i) => i.status === 'done' && kindOf(i.title).kind === 'check'
    && now - (stamp(i.completedAt) || lastTouched(i)) < VERDICT_AGE_MS && !verdictsSeen.has(i.id)
    && !(now - (verdictsMissed.get(i.id) ?? -Infinity) < NO_VERDICT_RETRY_MS))
  await Promise.all(wanted.map(async (issue) => {
    const verdict = verdictOf(await jobComments(issue.id, VERDICT_LOOKBACK, options))
    if (verdict) verdictsSeen.set(issue.id, verdict)
    // Without this a check that ended without saying pass or fail was read again every three seconds, for a day.
    else verdictsMissed.set(issue.id, now)
  }))
  return verdictsSeen
}

const folderOf = (project) => (project.primaryWorkspace || project.workspaces?.[0])?.cwd || ''
/** The jobs whose branches are in a list of branches: a job's branch starts with its code (`LH-12-what-it-is`). */
const jobsOn = (branches) => new Set(branches.split('\n').map((line) => /^[*+\s]*([A-Z]{2,6}-\d+)/.exec(line)?.[1]).filter(Boolean))

/**
 * What git says about a project's folder: commits its remote does not have, and which jobs'
 * branches are already in main and in the remote's main. Asked once a minute per folder.
 */
async function repoState(project, now) {
  const cwd = folderOf(project)
  if (!cwd) return NO_REPO
  const seen = gitSeen.get(cwd)
  if (seen && now - seen.at < GIT_TTL_MS) return seen.state
  const ask = (args) => git(cwd, args).catch(() => null)
  const state = (await repoStateInOne(cwd, ask)) || await repoStateInFour(ask)
  gitSeen.set(cwd, { at: now, state })
  return state
}

/** The four asks, one git each: for a folder whose main is `master`, that has no remote, or an older git. */
export async function repoStateInFour(ask) {
  const main = (await ask(['rev-parse', '--verify', '-q', 'main'])) === null ? 'master' : 'main'
  const [count, merged, pushed] = await Promise.all([
    ask(['rev-list', '--count', `origin/${main}..${main}`]),
    ask(['branch', '--merged', main]),
    ask(['branch', '--merged', `origin/${main}`]),
  ])
  return { unpushed: count === null ? null : Number(count.trim()), remote: count !== null, merged: jobsOn(merged || ''), pushed: jobsOn(pushed || '') }
}

// The ways one ask can be put, tried in this order: main or master, with a remote or without.
const ONE_ASK_WAYS = [{ main: 'main', remote: true }, { main: 'main', remote: false }, { main: 'master', remote: true }, { main: 'master', remote: false }]
const oneAsk = ({ main, remote }) => ['for-each-ref', `--format=%(refname:short)%09%(ahead-behind:${main})${remote ? `%09%(ahead-behind:origin/${main})` : ''}`, 'refs/heads']
// Which way worked in a folder, and when the first way was last tried there: again after ten minutes, since a remote may have been added.
const ONE_ASK_AGAIN_MS = 10 * 60_000
const oneAskWay = new Map()

/** The lines `git for-each-ref` gives for one of `ONE_ASK_WAYS`, as the state the four asks give. Pure, so the tests can pin it. */
export function stateOfRefs(text, { main = 'main', remote = true } = {}) {
  const merged = []
  const pushed = []
  let unpushed = null
  // A branch is in main when it has no commit main lacks: what `git branch --merged` lists.
  const ahead = (cell) => (/^\d+ \d+$/.test(String(cell || '').trim()) ? Number(String(cell).trim().split(' ')[0]) : NaN)
  for (const line of String(text).split('\n')) {
    const [name, toMain, toRemote] = line.split('\t')
    if (!name) continue
    if (ahead(toMain) === 0) merged.push(name)
    if (remote && ahead(toRemote) === 0) pushed.push(name)
    if (remote && name === main) unpushed = ahead(toRemote)
  }
  if (remote && (unpushed === null || Number.isNaN(unpushed))) return null
  return { unpushed, remote, merged: jobsOn(merged.join('\n')), pushed: jobsOn(pushed.join('\n')) }
}

/**
 * The same state from one git instead of four. Starting a program holds this whole service for about 60 ms
 * (measured 11 December 2026, with the store's 8,000 jobs in memory), and fifteen folders asked four times a
 * minute was a tenth of its processor time. Null where git cannot answer in one ask (a git older than 2.41,
 * or a folder that is not a repository): the four asks are made then.
 */
export async function repoStateInOne(cwd, ask, now = Date.now()) {
  const known = oneAskWay.get(cwd)
  const from = known && now - known.at < ONE_ASK_AGAIN_MS ? known.way : 0
  if (from === -1) return null
  for (let way = from; way < ONE_ASK_WAYS.length; way++) {
    const text = await ask(oneAsk(ONE_ASK_WAYS[way]))
    const state = text === null ? null : stateOfRefs(text, ONE_ASK_WAYS[way])
    if (!state) continue
    oneAskWay.set(cwd, { way, at: from === 0 ? now : known.at })
    return state
  }
  oneAskWay.set(cwd, { way: -1, at: now })
  return null
}

// ── the view from a kept job list ────────────────────────────────────────────────
//
// With the job list kept beside the view (lib/jobs-kept.mjs), the view is not worked out from every job the yard
// has ever had. A job belongs to one piece of work (every round of it, and the checks on them) or is a row of its
// own, and each of those is one line. The lines are worked out in two parts:
//
// - the work the view reads job by job: anything open, anything that moved in the last day (what the board, the
//   feed and "today" look back), and the few older jobs something still points at: the job a bot or a project
//   last touched, a job the merge log, the stopped log or the not-in-main list names, the job a fresh check is
//   about. `buildManager` gets these jobs, each request's own job, and nothing else;
// - settled work: every other piece of work. Its line is worked out once and kept until one of its jobs changes,
//   or something else a settled line is made of does (a name, git's merged and pushed branches, a verdict read
//   late, newer work in its project, which of its jobs are a request's steps). Only its counts go into the view;
//   the lines themselves are for the Work list.
//
// The two parts together are what `buildManager` gives from every job: `test/manager-parts.test.mjs` holds them
// to that, and if the parts ever do not add up the view is worked out from every job, as before.

/** How long after it last moved a job is still read one by one: the day the board and the feed look back, and a minute. */
const HOT_MS = DAY_MS + 60_000

/** How the view was worked out, counted: from parts, from every job, and how many settled lines were worked out. For tests and measuring. */
const viewCounts = { parts: 0, whole: 0, settledMade: 0, partsFailed: 0 }
export const managerViewCounts = () => ({ ...viewCounts })

class PartsFailed extends Error {}

// What the split reads of a job, worked out once per job as the list gives it.
const partsSeen = new WeakMap()
function partsOf(job) {
  let parts = partsSeen.get(job)
  if (!parts) {
    const what = kindOf(job.title)
    const group = what.kind === 'build' || what.kind === 'fix'
    parts = {
      kind: what.kind, of: what.of || '', group, key: group ? `${job.projectId || ''}|${workName(job.title)}` : '',
      settled: job.status === 'done' || job.status === 'cancelled',
      latest: Math.max(stamp(job.createdAt), stamp(job.startedAt), stamp(job.completedAt), stamp(job.cancelledAt), stamp(job.updatedAt), stamp(job.lastActivityAt)),
      touched: lastTouched(job), created: stamp(job.createdAt),
    }
    partsSeen.set(job, parts)
  }
  return parts
}

const later = (parts, best) => !best || parts.touched > partsOf(best).touched

// The jobs sorted into pieces of work, once per reading of the kept list.
const indexSeen = new WeakMap()
function workIndex(kept) {
  let index = indexSeen.get(kept)
  if (index) return index
  const unitOf = new Map()
  const units = new Map()
  const children = new Map()
  const bestOfBot = new Map()
  const bestOfProject = new Map()
  const newestWorkAt = new Map()
  const place = new Map()
  kept.list.forEach((job, nth) => {
    const p = partsOf(job)
    place.set(job.id, nth)
    // A piece of work is its rounds and the checks on any of them; a ruling, or a check of anything else, is its own.
    let key = `s:${job.id}`
    if (p.group) key = `g:${p.key}`
    else if (p.kind === 'check') {
      const about = kept.byCode.get(p.of)
      if (about && partsOf(about).group) key = `g:${partsOf(about).key}`
    }
    unitOf.set(job.id, key)
    let unit = units.get(key)
    if (!unit) units.set(key, unit = { key, jobs: [], rev: 0 })
    unit.jobs.push(job)
    unit.rev = Math.max(unit.rev, kept.changedAt.get(job.id) || 0)
    if (job.parentId) children.set(job.parentId, [...(children.get(job.parentId) || []), job])
    // The job each bot and each project last touched: of two touched in the same instant, the first in the list.
    if (job.assigneeAgentId && later(p, bestOfBot.get(job.assigneeAgentId))) bestOfBot.set(job.assigneeAgentId, job)
    if (job.projectId && later(p, bestOfProject.get(job.projectId))) bestOfProject.set(job.projectId, job)
    if (p.kind !== 'check' && !(newestWorkAt.get(job.projectId) >= p.created)) newestWorkAt.set(job.projectId, p.created)
  })
  const always = new Set([...bestOfBot.values(), ...bestOfProject.values()].map((job) => unitOf.get(job.id)))
  indexSeen.set(kept, index = { unitOf, units, children, always, newestWorkAt, place })
  return index
}

// What git says of each folder, as text, read once per state.
const repoTextSeen = new WeakMap()
function repoText(state) {
  let text = repoTextSeen.get(state)
  if (text === undefined) repoTextSeen.set(state, text = `${state.remote}|${[...state.merged].sort().join(',')}|${[...state.pushed].sort().join(',')}`)
  return text
}

// Settled lines, per kept list: `made` is everything but the jobs that a settled line is made of.
const settledSeen = new WeakMap()

/**
 * The view from a kept job list, in the two parts above. `kept` is what `keptJobs` gives; the rest is what
 * `buildManager` takes. Throws `PartsFailed` if the settled work does not come out as one line each.
 */
function managerFromParts(kept, { records, files, verdicts, repos, requests, counts, startLine, now }) {
  const index = workIndex(kept)
  const pulled = new Set(index.always)
  const pull = (job) => { if (job) pulled.add(index.unitOf.get(job.id)) }
  const since = now - HOT_MS
  for (const job of kept.list) {
    const p = partsOf(job)
    if (p.settled && p.latest < since) continue
    pull(job)
    // The feed names the job a check was about.
    if (p.kind === 'check') pull(kept.byCode.get(p.of))
  }
  for (const line of files.merges) pull(kept.byCode.get(MERGED.exec(line.text)?.[1]))
  for (const line of files.stopped) pull(kept.byCode.get(STOPPED.exec(line.text)?.[1]))
  // Only the jobs still counted as not in main are named (the same ones `troubleList` names).
  for (const left of Array.isArray(files.notInMain?.jobs) ? files.notInMain.jobs : []) if (left && left.job && !left.superseded && !left.dropped) pull(kept.byCode.get(left.job))
  // A request is one line, made from its own job, which is read for it; that job and the jobs its steps made are
  // never lines of their own, so the rest of the work they stand in can stay settled. `steps` says, per piece of
  // work, which of its jobs are a request's.
  const steps = new Map()
  const asked = new Set()
  const isStep = (job) => { const key = index.unitOf.get(job.id); steps.set(key, `${steps.get(key) || ''}${job.id},`) }
  for (const r of requests) {
    const job = kept.byId.get(r.jobId)
    if (job && !asked.has(job.id)) { asked.add(job.id); isStep(job) }
    for (const step of index.children.get(r.jobId) || []) isStep(step)
  }
  const hot = kept.list.filter((job) => pulled.has(index.unitOf.get(job.id)) || asked.has(job.id))

  const ground = groundOf({ ...records, files })
  const made = JSON.stringify([[...ground.names], [...ground.roles], [...ground.projectNames], records.agents.map((a) => ground.fold.idOf(a.id)), [...repos].map(([id, state]) => [id, repoText(state)])])
  let settled = settledSeen.get(kept.home)
  if (!settled || settled.made !== made) settledSeen.set(kept.home, settled = { made, lines: new Map() })
  // A verdict is read once and kept (readVerdicts), so the verdicts a settled line was made with are looked at
  // again only when more have been read since that line was last looked at.
  const verdictsOf = (ids) => ids.map((id) => verdicts.get(id) || '').join('|')
  const sameVerdicts = (had) => {
    if (!had.checks || had.verdictsAt === verdicts.size) return true
    if (had.verdicts !== verdictsOf(had.checks)) return false
    had.verdictsAt = verdicts.size
    return true
  }
  const stillSo = (had) => (!had.followed || had.followed.every(([project, failedAt, was]) => ((index.newestWorkAt.get(project) ?? -Infinity) > failedAt) === was)) && sameVerdicts(had)
  const lines = []
  const make = []
  for (const unit of index.units.values()) {
    if (pulled.has(unit.key)) continue
    const had = settled.lines.get(unit.key)
    if (had && had.count === unit.jobs.length && had.rev === unit.rev && had.steps === (steps.get(unit.key) || '') && stillSo(had)) for (const line of had.lines) lines.push(line)
    else make.push(unit)
  }
  if (make.length) {
    const jobs = foldKeys(make.flatMap((unit) => unit.jobs).sort((a, b) => index.place.get(a.id) - index.place.get(b.id)), ['assigneeAgentId'], ground.fold)
    const followed = new Map()
    const fresh = workLines({
      issues: jobs, names: ground.names, roles: ground.roles, projectNames: ground.projectNames, verdicts, mergedAt: ground.mergedAt, repos, now, liveJobs: ground.liveWork, newestWorkAt: index.newestWorkAt,
      requests, requestLines: false,
      onFollowed: (work, failedAt, was) => followed.set(index.unitOf.get(work.id), [...(followed.get(index.unitOf.get(work.id)) || []), [work.projectId, failedAt, was]]),
    })
    withLine(fresh, { issues: jobs, line: startLine })
    // A piece of settled work is one line (none, where every job of it is a request's step; a check left alone
    // by one is a line more), and none of them is news: a line that is, or that belongs to no work asked for,
    // means the parts were cut wrong.
    const by = new Map(make.map((unit) => [unit.key, []]))
    for (const line of fresh) {
      const of = by.get(index.unitOf.get(line.id))
      if (!of || line.recent) throw new PartsFailed()
      of.push(line)
    }
    for (const unit of make) {
      // A finished check's verdict may be read after its line was made (readVerdicts looks for three days).
      const checks = unit.jobs.filter((job) => job.status === 'done' && partsOf(job).kind === 'check').map((job) => job.id)
      settled.lines.set(unit.key, { count: unit.jobs.length, rev: unit.rev, lines: by.get(unit.key), steps: steps.get(unit.key) || '', followed: followed.get(unit.key) || null, checks: checks.length ? checks : null, verdicts: verdictsOf(checks), verdictsAt: verdicts.size })
      for (const line of by.get(unit.key)) lines.push(line)
    }
    viewCounts.settledMade += make.length
    // Work that no longer exists under its old name is dropped now and then.
    if (settled.lines.size > index.units.size + 500) for (const key of [...settled.lines.keys()]) if (!index.units.has(key)) settled.lines.delete(key)
  }
  // The settled lines in the order every line is listed in, and counted: once, while the same lines are settled.
  // (Two settled lines level in the sort stand as their jobs do in the job list, which only a change to one of them moves.)
  let inOrder = settled.inOrder
  if (!inOrder || inOrder.from.length !== lines.length || lines.some((line, nth) => line !== inOrder.from[nth])) {
    settled.inOrder = inOrder = { from: lines, lines: linesTogether([lines], index.place), counts: workCounts(lines) }
  }
  const manager = buildManager({
    ...records, issues: hot, files, verdicts, repos, requests, counts, startLine, now, newestWorkAt: index.newestWorkAt,
    settled: { counts: inOrder.counts, lines: (hotLines) => linesTogether([hotLines, inOrder.lines], index.place), stepsOf: (jobId) => index.children.get(jobId) },
  })
  return { manager, records: { ...records, issues: hot } }
}

/** The finished checks whose verdict may still be read, of a kept list: what `readVerdicts` would pick from every job. */
const checksToRead = (kept, now) => kept.list.filter((job) => job.status === 'done' && partsOf(job).kind === 'check' && now - (stamp(job.completedAt) || partsOf(job).touched) < VERDICT_AGE_MS)

/**
 * The manager's view with the engine's records it was worked out from, for the office's map.
 * `whole: true` works it out from every job, never in parts: the same view, for a test or a measurement to hold the parts to.
 */
export async function managerWithRecords({ folder = crewFolder(), now = Date.now(), whole = false, ...options } = {}) {
  // The yard's jobs, kept and brought up to date with what changed; null from an engine that cannot say what changed.
  const id = await companyId(options)
  const kept = await keptJobs(options, id)
  const records = await crewRecords(options, kept ? { issues: kept.list, id } : { id })
  const files = readCrewFiles(folder)
  const [verdicts, repos, requests, counts, startLine] = await Promise.all([
    readVerdicts(kept ? checksToRead(kept, now) : records.issues, options, now),
    Promise.all(records.projects.map(async (p) => [p.id, await repoState(p, now)])),
    // Requests on tracks: an engine without tracks has none.
    orElse(call(`/companies/${id}/requests?limit=200`, options), []),
    // How many jobs each pile holds: the Work sheet's tabs. An engine without counts has none, and no tabs show.
    orElse(call(`/companies/${id}/job-counts?since=${encodeURIComponent(startOfToday(now))}`, options), null),
    // The line of waiting runs, in the engine's own words: an engine without it says nothing, and the old notes stand.
    readStartLine(options),
  ])
  // The same records, files and git state as the last time give the same view: it is not worked out again.
  const from = {
    issues: records.issues, whole, repos: repos.map(([, state]) => state), verdicts: verdicts.size, slot: Math.floor(now / MANAGER_KEPT_MS),
    rest: JSON.stringify([records.name, records.agents, records.projects, records.live, records.runs, requests, counts, files, startLine], (key, value) => (value instanceof Map || value instanceof Set ? [...value] : value)),
  }
  const same = lastView && lastView.from.issues === from.issues && lastView.from.whole === whole && lastView.from.verdicts === from.verdicts && lastView.from.slot === from.slot
    && lastView.from.rest === from.rest && lastView.from.repos.length === from.repos.length && from.repos.every((state, i) => state === lastView.from.repos[i])
  if (same) return lastView.out
  const given = { records, files, verdicts, repos: new Map(repos), requests, counts, startLine, now }
  let out = null
  if (kept && !whole) {
    try {
      out = managerFromParts(kept, given)
      viewCounts.parts += 1
    } catch (err) {
      if (!(err instanceof PartsFailed)) throw err
      viewCounts.partsFailed += 1
    }
  }
  if (!out) {
    out = { manager: buildManager({ ...records, files, verdicts, repos: given.repos, requests, counts, startLine, now }), records }
    viewCounts.whole += 1
  }
  // One view is given to every asker until it changes: under the test runner it is frozen, so an asker that changes it fails its test.
  if (process.env.NODE_TEST_CONTEXT) frozen(out.manager)
  lastView = { from, out }
  return out
}

/**
 * The last view and what it was worked out from. The map, the Work list and the phone each asked for it every few
 * seconds: about twenty times a minute on 11 December 2026, for a view that had changed in few of them. It is
 * worked out again when anything it reads has changed, and at least every `MANAGER_KEPT_MS`, because parts of it
 * count from the clock (what is recent, how long a job has waited). The job list is the same list while no job
 * has changed (lib/jobs-kept.mjs); from an engine that cannot say what changed, only while it gives the same
 * reading of the whole list (engine/direct.mjs).
 */
const MANAGER_KEPT_MS = 10_000
let lastView = null
/** For tests: start from nothing, as after a restart. */
export function forgetManagerView() { lastView = null }

export const managerSummary = async (options) => (await managerWithRecords(options)).manager

/**
 * Everything that has to close for one line of work to leave the list: each round of the job that
 * is not cancelled yet, and the checks still open on any of them. Closing only the newest round
 * would bring the one before it back as the line.
 */
export function workToClear(issues, jobId) {
  const job = issues.find((i) => i.id === jobId)
  if (!job) return []
  const isWork = (i) => !['check', 'ruling'].includes(kindOf(i.title).kind)
  const rounds = issues.filter((i) => isWork(i) && (i.projectId || '') === (job.projectId || '') && workName(i.title) === workName(job.title))
  const refs = new Set(rounds.map((r) => r.identifier))
  const checks = issues.filter((i) => kindOf(i.title).kind === 'check' && refs.has(kindOf(i.title).of) && OPEN.has(i.status))
  return [...rounds.filter((r) => r.status !== 'cancelled'), ...checks]
}

/** Clear a line of work the owner no longer needs. The engine keeps every job, so it can be reopened there. */
export async function clearWork(jobId, options) {
  const issues = (await keptJobs(options))?.list || (await crewRecords(options)).issues
  const closing = workToClear(issues, jobId)
  if (!closing.length) throw new EngineError(404, 'That job is not on the board any more')
  for (const issue of closing) {
    await stopJob(issue.id, options)
    await cancelJob(issue.id, options)
  }
  return { ok: true, cleared: closing.map((i) => i.identifier) }
}
