/**
 * Tracks: the way a job moves, kept as data and run by the engine (docs/tracks.md).
 *
 * A track is saved as steps and the lines between them. A request is the job someone asked for; a
 * trip is one run of a track for it. On every turn the engine moves each trip on: a step whose needs
 * are there is started, a step that ended is booked as a snapshot, and the line its outcome names is
 * taken. A failed check goes back along its back-line with the findings, up to its rounds, and then to
 * its `then` step. A request that delivers a change is finished only when its commit is in main.
 *
 * Steps are one of four kinds: a bot (a job for a bot under the request), a script (a plain command
 * run by its own keeper, so it outlives a restart), a gate (the owner decides) and another track.
 */
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { ownerOnly, ownerOrScript } from './caller.mjs'
import { askText, ownerOf } from './card-kind.mjs'
import { Refused, addComment, createCard, createJob, note, patchJob, settleCard } from './write.mjs'
import { readFindings } from './findings.mjs'
import { sandboxSettings } from './sandbox.mjs'
import { rootOfJob } from './projects.mjs'
import { checkRetry, checkTrackRetry, effectOf, effectsOf, journal, journalOf, journalRow, keepEffect, once, retryAfter, takeScriptEffects } from './journal.mjs'
import { stepWait, waitOf } from './step-wait.mjs'
import { GIVE_UP_MS, waitList } from './evals.mjs'
import { askForPiece, holdFor } from './claims.mjs'
import { runSettings } from './boundary.mjs'
import { traceStep } from './trace.mjs'
import { addList, listOfRuns } from './prices.mjs'
import { scriptLimitSec } from './track-tools/test-limit.mjs'
import { gitArgs } from '../lib/safe-git.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const exec = promisify(execFile)
const iso = (now) => new Date(now).toISOString()
const ENGINE = { user: 'engine:tracks' }

export const STEP_KINDS = ['bot', 'script', 'gate', 'track']
export const LINE_ON = ['pass', 'fail', 'always', 'ask']
/** What a request gives every trip without saying so. */
export const GIVEN = ['title', 'words']
/** What a step may be handed besides what it needs: the last check's findings, the owner's note, the work it continues. */
export const HANDED = ['findings', 'note', 'base']
const NAME = /^[a-z][a-z0-9_-]{0,39}$/
/** The last line of every job a bot step makes: the crew's own scripts leave such a job to its track. */
export const TRACK_MARK = 'TRACK STEP:'
/** What a title says beyond its goal: a fix round, a check, a track's step or round ("Crew: X · Build (round 3)"). */
const GOAL_NOISE = /^(?:fix \d+ of |check [a-z]+-\d+(?: \([^)]*\))?: |review [a-z]+-\d+: )|\s*·.*$|\s*\(round \d+\)$/i
/** The goal a title works on: "Fix 2 of Crew: X", "Crew: X · Build" and "Crew: X" share one. */
export function goalOf(title) {
  let text = String(title || '').trim()
  for (let n = 0; n < 3; n++) text = text.replace(GOAL_NOISE, '').trim()
  return text.toLowerCase()
}
/** Small tools a track's script steps may call: `node "$BOTYARD_TRACK_TOOLS/land.mjs"`. */
export const TRACK_TOOLS = path.join(here, 'track-tools')
const MOST_STEPS = 40
const MOST_ROUNDS = 20
/**
 * The most tries one step of one trip gets, however many lines send work back to it (if each line kept its
 * own count, one build could be tried far more often than any line allows). A version may set `maxTries`; past it the trip is stuck,
 * which blocks its request's job with the reason, for a person to decide.
 */
const MAX_TRIES = 5
/** A pull request on GitHub, as the land step leaves it. */
const PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/
/** How often a request delivered as a pull request asks GitHub whether it was merged. */
const PR_LOOK_MS = 5 * 60_000
const VALUE_CHARS = 20_000
const LOST_AFTER_MS = 20_000
// A bot step whose last run ended this long ago, with the job still open and no run going or held, was left open.
const LEFT_OPEN_MS = 6 * 60 * 60 * 1000
/** Trips still moving: the engine looks at these on every turn. */
const MOVING = ['running', 'not-in-main']

/** What the track runner does outside the store. Replaced in tests. */
export const trackIo = {
  /** Start a script step's keeper (the same keeper a bot's run has) and let go of it. */
  startKeeper(specFile) {
    const keeper = spawn(process.execPath, [path.join(here, 'run-one.mjs'), specFile], { detached: true, stdio: 'ignore' })
    keeper.unref()
    return keeper.pid
  },
  alive(pid) {
    if (!pid) return false
    try { process.kill(pid, 0); return true } catch { return false }
  },
  stop(pid) { try { process.kill(pid, 'SIGTERM') } catch { /* already gone */ } },
  /** The commit a folder's checkout is at. */
  async head(cwd) {
    return (await exec('git', gitArgs(['-C', cwd, 'rev-parse', 'HEAD']), { timeout: 30_000 })).stdout.trim()
  },
  /** true when `commit` is in `branch` of the repo, false when it is not, null when git cannot say. */
  async inMain(repo, commit, branch) {
    try {
      await exec('git', gitArgs(['-C', repo, 'merge-base', '--is-ancestor', commit, branch]), { timeout: 30_000 })
      return true
    } catch (err) {
      return err?.code === 1 ? false : null
    }
  },
  /**
   * true when a pull request the land step opened (docs/issue-to-pr.md) was merged on GitHub, false when it is open
   * or closed, null when gh cannot say. A squash merge leaves the commit out of main, so the pull request is asked.
   */
  async prMerged(url) {
    if (!PR_URL.test(String(url || ''))) return null
    try {
      const out = await exec('gh', ['pr', 'view', url, '--json', 'state', '--jq', '.state'], { timeout: 60_000, env: { ...process.env, GH_PROMPT_DISABLED: '1' } })
      return out.stdout.trim() === 'MERGED'
    } catch {
      return null
    }
  },
  /** The files a commit changes against where it left `branch`, or null when git cannot say. */
  async changedFiles(repo, commit, branch) {
    try {
      const base = (await exec('git', gitArgs(['-C', repo, 'merge-base', branch, commit]), { timeout: 30_000 })).stdout.trim()
      return (await exec('git', gitArgs(['-C', repo, 'diff', '--name-only', base, commit]), { timeout: 30_000 })).stdout.split('\n').filter(Boolean)
    } catch {
      return null
    }
  },
}

// ── saving a track ────────────────────────────────────────────────────────────────

const words = (value, most = 4000) => (value === null || value === undefined ? '' : String(value).slice(0, most))
const names = (list, what) => {
  if (list === undefined || list === null) return []
  if (!Array.isArray(list)) throw new Refused(400, `${what} is a list of names`)
  for (const name of list) if (!NAME.test(String(name))) throw new Refused(400, `${what}: "${String(name).slice(0, 40)}" is not a name (small letters, numbers, - and _)`)
  return [...new Set(list.map(String))]
}

/**
 * A track as it is saved, or refused with the reason in plain words. The rules (docs/tracks.md):
 * steps are named once; every line joins two steps; a step has at most one way on for a pass and one
 * for a fail; every step that can fail has a fail line; a back-line has rounds and a `then` that is a
 * gate or a ruling step; every need comes from the request or from an earlier step; every step can be
 * reached; a track step names another saved track.
 */
export function checkTrack(body = {}, { trackKeys = [], selfKey = '' } = {}) {
  if (!Array.isArray(body.steps) || !body.steps.length) throw new Refused(400, 'A track needs at least one step')
  if (body.steps.length > MOST_STEPS) throw new Refused(400, `A track has at most ${MOST_STEPS} steps`)
  const inputs = names(body.inputs, 'The track\'s inputs')
  // Inputs a request may give but need not: a step that names one copes when it is empty.
  const optional = names(body.optional, 'The track\'s optional inputs').filter((n) => !inputs.includes(n))
  const known = [...inputs, ...optional]
  // Values a studio fills in once for the track (which bot builds, which checks): a request may say otherwise.
  const defaults = {}
  if (body.defaults !== undefined && (typeof body.defaults !== 'object' || Array.isArray(body.defaults) || body.defaults === null)) throw new Refused(400, 'A track\'s defaults are names and their values')
  for (const [name, value] of Object.entries(body.defaults || {})) {
    if (!NAME.test(name)) throw new Refused(400, `Default "${String(name).slice(0, 40)}" is not a name`)
    if (!known.includes(name)) throw new Refused(400, `Default "${name}" is not one of the track's inputs`)
    defaults[name] = words(value, 4000)
  }
  const steps = body.steps.map((raw, index) => {
    const step = raw && typeof raw === 'object' ? raw : {}
    const id = String(step.id || '')
    if (!NAME.test(id)) throw new Refused(400, `Step ${index + 1} needs an id: small letters, numbers, - and _`)
    if (!STEP_KINDS.includes(step.kind)) throw new Refused(400, `Step "${id}" is one of: ${STEP_KINDS.join(', ')}`)
    const out = { id, kind: step.kind, title: words(step.title, 200) || id, needs: names(step.needs, `Step "${id}" needs`), leaves: names(step.leaves, `Step "${id}" leaves`) }
    if (step.onlyFor !== undefined) {
      if (step.onlyFor !== 'public') throw new Refused(400, `Step "${id}": onlyFor is "public" (the step runs only for work the public will see)`)
      if (step.kind === 'gate') throw new Refused(400, `Step "${id}": a gate always waits; it cannot run only for public work`)
      out.onlyFor = 'public'
    }
    // A step for one setting of the track: `onlyIf: "land_review=owner"` runs it only when that input says so.
    if (step.onlyIf !== undefined) {
      const [name, value = ''] = String(step.onlyIf).split('=')
      if (!NAME.test(name) || !known.includes(name)) throw new Refused(400, `Step "${id}": onlyIf names one of the track's inputs, as "name" or "name=value"`)
      out.onlyIf = value ? `${name}=${words(value, 60)}` : name
    }
    // The look at the whole change before it lands (docs/diff-review.md): a gate shows the diff; a bot step reads it.
    if (step.landReview) {
      if (step.kind !== 'gate' && step.kind !== 'bot') throw new Refused(400, `Step "${id}": a look before landing is a gate or a bot step`)
      out.landReview = true
    }
    if (step.kind === 'bot') {
      if (!String(step.bot || '').trim()) throw new Refused(400, `Step "${id}" is a bot step: say which bot`)
      Object.assign(out, { bot: words(step.bot, 200).trim(), words: words(step.words, 40_000), ruling: Boolean(step.ruling) })
      if (step.orBot) out.orBot = words(step.orBot, 200).trim()
      if (step.model) out.model = words(step.model, 120)
      if (step.timeoutSec) out.timeoutSec = Math.max(60, Math.min(24 * 3600, Number(step.timeoutSec) || 0))
      // A step that may end the request with a finding instead of a change (OUTCOME: NO FAULT or NEEDS INFO and a
      // FINDING line), only when the input it names is set on the request: a report that is not a fault here.
      if (step.endsWithFinding !== undefined) {
        if (!NAME.test(String(step.endsWithFinding)) || !known.includes(String(step.endsWithFinding))) throw new Refused(400, `Step "${id}": endsWithFinding names one of the track's inputs`)
        out.endsWithFinding = String(step.endsWithFinding)
      }
    }
    if (step.kind === 'script') {
      if (!String(step.command || '').trim()) throw new Refused(400, `Step "${id}" is a script step: give its command`)
      Object.assign(out, { command: words(step.command, 4000), timeoutSec: Math.max(5, Math.min(24 * 3600, Number(step.timeoutSec) || 1800)) })
    }
    if (step.kind === 'gate') out.words = words(step.words, 4000)
    if (step.retry !== undefined) {
      if (step.kind === 'gate') throw new Refused(400, `Step "${id}" is a gate: it waits for a person and is never retried`)
      out.retry = checkRetry(step.retry, `Step "${id}"`)
    }
    if (step.kind === 'track') {
      const key = String(step.track || '')
      if (!key) throw new Refused(400, `Step "${id}" runs another track: say which`)
      if (key === selfKey) throw new Refused(400, `Step "${id}" cannot run the track it is in`)
      if (!trackKeys.includes(key)) throw new Refused(400, `Step "${id}" runs track "${key}", which is not saved here`)
      out.track = key
    }
    return out
  })
  const index = new Map()
  steps.forEach((s, n) => {
    if (index.has(s.id)) throw new Refused(400, `Two steps are called "${s.id}"`)
    index.set(s.id, n)
  })
  const lines = (Array.isArray(body.lines) ? body.lines : []).map((raw) => {
    const line = raw && typeof raw === 'object' ? raw : {}
    const out = { from: String(line.from || ''), to: String(line.to || ''), on: line.on || 'pass' }
    if (!index.has(out.from) || !index.has(out.to)) throw new Refused(400, `A line joins steps of this track: "${out.from}" to "${out.to}" does not`)
    if (!LINE_ON.includes(out.on)) throw new Refused(400, `A line is taken on ${LINE_ON.join(', ')}`)
    // A fail line to an earlier step that redoes work is a back-line: it has rounds and a "then". One to an
    // earlier gate or ruling step needs neither, since the owner or the ruling bounds it.
    const target = steps[index.get(out.to)]
    const decides = target.kind === 'gate' || (target.kind === 'bot' && target.ruling)
    const back = out.on !== 'pass' && index.get(out.to) <= index.get(out.from) && !decides
    if (back) {
      const rounds = Number(line.rounds)
      if (!Number.isInteger(rounds) || rounds < 1 || rounds > MOST_ROUNDS) throw new Refused(400, `The line back from "${out.from}" to "${out.to}" needs its rounds: 1 to ${MOST_ROUNDS}`)
      if (!index.has(String(line.then || ''))) throw new Refused(400, `The line back from "${out.from}" to "${out.to}" needs a "then": the step taken when its rounds are used`)
      const then = steps[index.get(String(line.then))]
      if (!(then.kind === 'gate' || (then.kind === 'bot' && then.ruling))) throw new Refused(400, `When the rounds back to "${out.to}" are used, the work goes to a gate or a ruling step, not to "${then.id}"`)
      Object.assign(out, { rounds, then: then.id })
    } else if (out.on !== 'fail' && index.get(out.to) <= index.get(out.from)) {
      throw new Refused(400, `A pass goes forward: "${out.from}" to "${out.to}" goes back`)
    }
    return out
  })
  for (const s of steps) {
    const on = (kind) => lines.filter((l) => l.from === s.id && (l.on === kind || l.on === 'always'))
    if (on('pass').length > 1) throw new Refused(400, `Step "${s.id}" has two ways on for a pass: one step runs at a time`)
    if (on('fail').length > 1) throw new Refused(400, `Step "${s.id}" has two ways on for a fail`)
    // A gate's "no" goes where the owner sends it; every other step that fails must have somewhere to go.
    if (s.kind !== 'gate' && !on('fail').length) throw new Refused(400, `Step "${s.id}" can fail and has nothing after a fail: give it a fail line (back to a step, to a gate or to a ruling step)`)
  }
  // Every need is there by the time its step starts: from the request, or left by an earlier step.
  steps.forEach((s, n) => {
    const before = new Set([...GIVEN, ...known, ...HANDED, ...steps.slice(0, n).flatMap((e) => e.leaves)])
    for (const need of s.needs) if (!before.has(need)) throw new Refused(400, `Step "${s.id}" needs "${need}", which no earlier step leaves and the request does not give`)
    // A bot named as $name is the bot the request (or the track's default) names under that input.
    for (const ref of [s.bot, s.orBot]) if (s.kind === 'bot' && ref?.startsWith('$') && !known.includes(ref.slice(1))) throw new Refused(400, `Step "${s.id}" takes its bot from "${ref.slice(1)}", which is not one of the track's inputs`)
  })
  // Every step can be reached from the first.
  const reached = new Set([steps[0].id])
  for (let grew = true; grew;) {
    grew = false
    for (const l of lines) {
      for (const to of [l.to, l.then].filter(Boolean)) if (reached.has(l.from) && !reached.has(to)) { reached.add(to); grew = true }
    }
  }
  const lost = steps.filter((s) => !reached.has(s.id)).map((s) => s.id)
  if (lost.length) throw new Refused(400, `No line reaches ${lost.map((id) => `"${id}"`).join(', ')}`)
  const delivers = body.delivers === 'nothing' ? 'nothing' : 'change'
  const main = /^[\w][\w./-]{0,99}$/.test(String(body.main || '')) ? String(body.main) : 'main'
  // Retry rules by kind of step (journal.mjs): kept only when the track gives them, so a track saved before is the same shape.
  const retry = checkTrackRetry(body.retry)
  return { title: words(body.title, 200), description: words(body.description, 4000), inputs, ...(optional.length ? { optional } : {}), defaults, delivers, main, steps, lines, ...(retry ? { retry } : {}) }
}

const sameShape = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const trackOf = (store, companyId, ref) => store.object('SELECT raw FROM tracks WHERE company_id = ? AND (id = ? OR key = ?)', companyId, ref, ref)
const versionOf = (store, trackId, version) => store.object('SELECT raw FROM track_versions WHERE track_id = ? AND version = ?', trackId, version)

/**
 * Save a track under its key: a new track, or a new version of the one with that key when its steps
 * or lines changed. The owner or a crew script saves tracks; a bot does not.
 */
export function saveTrack(store, companyId, body = {}, { now = Date.now(), actor, builtIn = false } = {}) {
  if (!builtIn) ownerOrScript(actor, 'saves a track')
  if (!store.row('SELECT id FROM company WHERE id = ?', companyId)) throw new Refused(404, 'Company not found')
  const key = String(body.key || '')
  if (!NAME.test(key)) throw new Refused(400, 'A track needs a key: small letters, numbers, - and _')
  const trackKeys = store.rows('SELECT key FROM tracks WHERE company_id = ? AND status = ?', companyId, 'active').map((r) => r.key)
  const shape = checkTrack(body, { trackKeys, selfKey: key })
  const before = trackOf(store, companyId, key)
  if (before) {
    const latest = versionOf(store, before.id, before.version)
    const { id, trackId, version, createdAt, ...kept } = latest || {}
    if (latest && sameShape(kept, shape) && before.status === 'active') return { ...before, unchanged: true }
  }
  const version = (before?.version || 0) + 1
  const track = { id: before?.id || randomUUID(), companyId, key, title: shape.title || key, description: shape.description, status: 'active', version, builtIn: before?.builtIn || builtIn, createdAt: before?.createdAt || iso(now), updatedAt: iso(now) }
  store.tx(() => {
    store.put('tracks', track)
    store.put('track_versions', { id: randomUUID(), trackId: track.id, version, ...shape, createdAt: iso(now) })
    note(store, 'track.saved', { type: 'track', id: track.id }, actor || ENGINE, { key, version }, now)
  })
  return track
}

/**
 * The built-in sample: a script step and an owner gate, so a new yard shows a whole trip without any
 * model key. The script counts what is in the project's folder (or the trip's own) and leaves a line
 * of report; the owner approves it at the gate.
 */
export const SAMPLE_TRACK = {
  key: 'sample-check',
  title: 'Sample: count and approve',
  description: 'A script counts what is in the folder, then you approve the count. No bot and no key needed.',
  delivers: 'nothing',
  steps: [
    {
      id: 'count', kind: 'script', title: 'Count the files', leaves: ['report'], timeoutSec: 60,
      command: 'node -e "const fs=require(\'fs\');const n=fs.readdirSync(\'.\').length;fs.writeFileSync(process.env.BOTYARD_STEP_OUT,JSON.stringify({verdict:\'pass\',leaves:{report:\'This folder holds \'+n+(n===1?\' file or folder.\':\' files and folders.\')},numbers:{entries:n}}))"',
    },
    { id: 'approve', kind: 'gate', title: 'You look at the count', words: 'Approve the count, or send it back with a note.' },
  ],
  lines: [
    { from: 'count', to: 'approve', on: 'always' },
  ],
}

/**
 * The crew's way, built in: brief, build, tests, a check by another bot, back to the builder with the
 * findings when a check fails, a ruling when the rounds are used, the owner when the ruling says no, and
 * the landing in main. The studio says which bots by the track's defaults (`builder`, `checker`, `lead`)
 * or each request does; the request's words are the brief. Saved again with other defaults, sections or
 * rounds, it is the studio's own.
 */
/** What the ruler is told when the studio has the ruler look at each change before it lands. */
const LOOK_WORDS = 'The work passed its checks and is ready to land in main. Look at the whole change as the owner would: run `git diff main...<commit>` in the project\'s folder, read it against the brief, and read the test results. Then end with one verdict. VERDICT: PASS to land it as it is. VERDICT: FAIL to send it back to the builder, followed by one line per thing to change, each as `path:line: what to change` (the line as in the file after the change); these lines are the builder\'s next brief. VERDICT: STOP with the reason, to reject the work: nothing is merged and the request stops.'

export const BUILD_TRACK = {
  key: 'build-check-land',
  title: 'Build, check, land',
  description: 'A bot builds, the tests run, another bot checks; work the public will see is also scored by the reviewer before it lands; a failed check or score goes back to the builder with its findings; the work is finished when it is in main.',
  inputs: ['builder', 'checker', 'lead'],
  optional: ['ruler', 'reviewer', 'public_paths', 'public_projects', 'public_mark', 'land_review', 'red_main', 'finding_end'],
  // The ruling is the ruler's, a bot other than the one that checked, when the studio names one; else the lead's.
  // What counts as public: a project named here, a changed path starting with one of these, or a brief with this mark.
  // A script whose keeper died with no answer (a restart of the PC) is tried again before its fail line is taken.
  retry: { script: { attempts: 3, backoffSec: 30, factor: 2, on: 'error' } },
  // land_review: who looks at the whole change before it lands: '' nobody (the passes are enough), "owner" (a card with the
  // diff, answered by the owner or a standing rule) or "ruler" (the ruler reads the diff and approves, sends back or rejects).
  // finding_end: set on a request (a GitHub issue, docs/issue-to-pr.md) whose builder may end it with a finding and no
  // change, when the report is not a fault in this project or says too little to find one.
  // red_main: what the landing does when main fails its own tests and the work adds no failure: '' lands (main needs its own
  // fix), "hold" waits until main passes (docs/landing.md).
  defaults: { ruler: '', reviewer: '', public_paths: 'site/,web/,public/,pages/,marketing/,store/,press/,trailer/,release-notes,CHANGELOG', public_projects: '', public_mark: '', land_review: '', red_main: '' },
  steps: [
    { id: 'brief', kind: 'script', title: 'Brief check', command: 'node "$BOTYARD_TRACK_TOOLS/brief.mjs"', leaves: ['brief'], timeoutSec: 60 },
    { id: 'write-brief', kind: 'bot', bot: '$lead', title: 'Write the brief', needs: ['words'], leaves: ['brief'], words: 'Turn this request into a brief the builder can work from, with every section the brief check named in its findings. Save it as the document `brief`.' },
    { id: 'build', kind: 'bot', bot: '$builder', title: 'Build', endsWithFinding: 'finding_end', needs: ['brief'], leaves: ['commit', 'report'], words: 'Build what the brief asks, commit it on this job\'s branch, and end your report with COMMIT: <sha> and OUTCOME: MET or NOT MET.' },
    // The test command on the work, and on main as it stands when it fails there: only what the work broke goes back (docs/landing.md).
    { id: 'tests', kind: 'script', title: 'Tests', needs: ['commit'], command: 'node "$BOTYARD_TRACK_TOOLS/tests.mjs"', timeoutSec: 3900 },
    { id: 'check', kind: 'bot', bot: '$checker', title: 'Check', needs: ['brief', 'commit'], leaves: ['verdict'], words: 'Check the build against the brief: run what proves it, read the change. End with VERDICT: PASS or VERDICT: FAIL and, on a fail, what must change.' },
    { id: 'rule', kind: 'bot', bot: '$ruler', orBot: '$lead', title: 'Ruling', ruling: true, needs: [], leaves: ['verdict'], words: 'A step failed past its rounds. You decide in the owner\'s place: read the findings and the work, then end with one verdict. VERDICT: PASS when the work is good enough as it is (it goes on to land). When the check or the scored review did not pass and you let the work land anyway, add a line WAIVER: what you waive (the check, the review, or both) and why; without that line the land step refuses it, and a waiver that does not name the review does not cover it. VERDICT: FAIL followed by your plan, when it can be fixed: the plan goes to the builder as its note, so name the commit to start from, what to change and how it will be proven. VERDICT: STOP with the reason, when it should not go on. VERDICT: ASK OWNER followed by the options and your pick, only when it needs the owner: a spend, deleting work that is not merged, a final store release, final art or a sign-in. Everything else you decide.' },
    { id: 'review', kind: 'bot', bot: '$reviewer', orBot: '$checker', title: 'Scored review', onlyFor: 'public', needs: ['brief', 'commit'], leaves: ['verdict'], words: 'This work will be seen by the public. Score it against the bar that matches what changed: the page bar for pages, the kit bar for store listings, art and marketing kits, the release bar for release notes and public releases. Look at the real result (screenshots at phone and desktop width for pages), not only the code. End with VERDICT: PASS or VERDICT: FAIL and, on a fail, each thing that must change.' },
    { id: 'owner', kind: 'gate', title: 'The owner decides', words: 'The ruler could not decide this one and asks you, with the options and the pick below.' },
    { id: 'look-rule', kind: 'bot', bot: '$ruler', orBot: '$lead', title: 'Ruler looks at the change', onlyIf: 'land_review=ruler', landReview: true, needs: ['brief', 'commit'], leaves: ['verdict'], words: LOOK_WORDS },
    { id: 'look', kind: 'gate', title: 'Look at the change', onlyIf: 'land_review=owner', landReview: true, needs: ['commit'], words: 'The work passed its checks and is ready to land. Read the change, the test results and the brief, then approve and land it, send it back with comments on its lines, or reject it.' },
    // Lands in main, or (deliver=pr, docs/issue-to-pr.md) opens a pull request and leaves its address.
    { id: 'land', kind: 'script', title: 'Land in main', needs: ['commit'], leaves: ['commit', 'pr'], command: 'node "$BOTYARD_TRACK_TOOLS/land.mjs"', timeoutSec: 3600 },
  ],
  lines: [
    { from: 'brief', to: 'build', on: 'pass' }, { from: 'brief', to: 'write-brief', on: 'fail' },
    { from: 'write-brief', to: 'build', on: 'pass' }, { from: 'write-brief', to: 'rule', on: 'fail' },
    { from: 'build', to: 'tests', on: 'pass' }, { from: 'build', to: 'build', on: 'fail', rounds: 1, then: 'rule' },
    { from: 'tests', to: 'check', on: 'pass' }, { from: 'tests', to: 'build', on: 'fail', rounds: 2, then: 'rule' },
    { from: 'check', to: 'review', on: 'pass' }, { from: 'check', to: 'build', on: 'fail', rounds: 2, then: 'rule' },
    { from: 'review', to: 'look-rule', on: 'pass' }, { from: 'review', to: 'build', on: 'fail', rounds: 2, then: 'rule' },
    // The ruler decides every failure past its rounds: PASS goes on, FAIL sends it back with his plan, STOP ends it,
    // and only ASK OWNER reaches the owner's gate. A PASS that ruled on the brief itself starts the build
    // instead, since nothing has been built yet (briefBuildAfter in route).
    { from: 'rule', to: 'review', on: 'pass' }, { from: 'rule', to: 'build', on: 'fail', rounds: 2, then: 'rule' }, { from: 'rule', to: 'owner', on: 'ask' },
    { from: 'owner', to: 'land', on: 'pass' },
    // The look before landing, when the studio asks for one: the ruler's comments or the owner's go back to the builder.
    { from: 'look-rule', to: 'look', on: 'pass' }, { from: 'look-rule', to: 'build', on: 'fail', rounds: 2, then: 'rule' },
    { from: 'look', to: 'land', on: 'pass' },
    { from: 'land', to: 'build', on: 'fail', rounds: 1, then: 'rule' },
  ],
}

/**
 * A product's release to the stores (docs/launch.md): the crew builds it, writes the listing, makes the store images
 * and scores them; a script checks everything a store would refuse and uploads to the stores' testing lanes; the
 * owner says yes before anything is sent for review; the stores are then watched until it is live. Nothing goes to
 * main: what it delivers is a release.
 */
export const RELEASE_TRACK = {
  key: 'release-app',
  title: 'Release to the stores',
  description: 'Build, write the listing, make and score the store images, scan the app against the store rules, check what a store would refuse, upload to testing, your one yes, send for review, go live by itself.',
  delivers: 'nothing',
  inputs: ['builder', 'writer', 'artist'],
  optional: ['reviewer', 'ruler', 'lead', 'package', 'bundle', 'notes', 'rollout', 'watch_hours', 'watch_every_ms', 'live_every_ms', 'regions', 'features'],
  // regions: the countries it ships to, for the store-rules scan (US, GB, DE and SE when none are named); features: what
  // the app does that laws name (personal_data, subscriptions, kids, ai, ...). A failure past its rounds is the ruler's.
  // The store calls are each kept under a key (release-lib.mjs once), so a retried upload or send is never had twice.
  retry: { script: { attempts: 3, backoffSec: 60, factor: 2, on: 'error' } },
  defaults: { reviewer: '', ruler: '', lead: '', package: '', bundle: '', notes: '', rollout: '0.2', watch_hours: '20', watch_every_ms: '', live_every_ms: '', regions: '', features: '' },
  steps: [
    { id: 'build', kind: 'bot', bot: '$builder', title: 'Build the release', leaves: ['aab', 'version', 'build', 'ios_build'], words: 'Build this app\'s next release for the stores named below (Google Play when it has a package, the App Store when it has a bundle id). Raise the version and the build number above what each store already holds; commit that raise on this job\'s branch. Build the Android App Bundle (.aab) for release, signed with the app\'s upload key, and, when the app ships on iOS, the iOS build through the app\'s own cloud build, sending it to TestFlight. Leave in your last comment: AAB: <full path of the .aab on this computer>, VERSION: <version name>, BUILD: <build number / version code>, IOS_BUILD: <the iOS build number, or none>.' },
    { id: 'listing', kind: 'bot', bot: '$writer', title: 'Write the store listing', needs: ['version'], leaves: ['listing'], words: 'Write this release\'s store listing and save it as the document `listing`, as JSON: {"language": "en-US", "play": {"title", "short", "full", "whatsNew"}, "appstore": {"name", "subtitle", "keywords", "description", "promo", "whatsNew"}, "privacyUrl", "supportUrl"}. Keep each store\'s limits (Play: title 30, short 80, full 4000, what\'s new 500; App Store: name 30, subtitle 30, keywords 100, description 4000, promo 170). Every claim must be true of the app as it is: read its code. No placeholder text. Leave out a store the app is not on.' },
    { id: 'art', kind: 'bot', bot: '$artist', title: 'Make the store images', needs: ['listing'], leaves: ['art'], words: 'Make this release\'s store images from the real app: screenshots captured on the test phone (no mock-ups), then each store\'s set at its exact sizes: Play icon 512 x 512, feature graphic 1024 x 500, 2 to 8 phone screenshots; App Store at least 3 iPhone 6.9 inch screenshots (1320 x 2868). Put them all in one folder and leave ART: <the folder\'s full path>.' },
    { id: 'score', kind: 'bot', bot: '$reviewer', orBot: '$writer', title: 'Score the listing and images', needs: ['listing', 'art'], leaves: ['verdict'], words: 'Score this release\'s store listing (the document `listing`) and its images (the folder named below) against the store kit bar: true to the app, clear, no slop, each store\'s sizes and limits. End with VERDICT: PASS or VERDICT: FAIL and, on a fail, each thing that must change.' },
    { id: 'rule', kind: 'bot', bot: '$ruler', orBot: '$lead', title: 'Ruling', ruling: true, needs: [], leaves: ['verdict'], words: 'A release step failed past its rounds. You decide in the owner\'s place: read the findings and the work, then end with one verdict. VERDICT: PASS when it is good enough as it is (it goes on to the store-rules scan and the checks again). VERDICT: FAIL followed by your plan, when it can be fixed: the plan goes to the builder as its note. VERDICT: STOP with the reason, when this release should not go on. VERDICT: ASK OWNER followed by the options and your pick, only when it needs the owner: a spend, a sign-in, a key, a form only a person may fill. Never waive a critical store-rules finding.' },
    { id: 'decide', kind: 'gate', title: 'The owner decides', words: 'The ruler could not decide this one and asks you, with the options and the pick below.' },
    { id: 'comply', kind: 'script', title: 'Scan against the store rules', needs: ['version'], leaves: ['rules', 'statements'], command: 'node "$BOTYARD_TRACK_TOOLS/release-comply.mjs"', timeoutSec: 900 },
    { id: 'ready', kind: 'script', title: 'Check what a store would refuse', needs: ['listing', 'art'], leaves: ['ready'], command: 'node "$BOTYARD_TRACK_TOOLS/release-ready.mjs"', timeoutSec: 600 },
    { id: 'upload', kind: 'script', title: 'Upload to testing', needs: ['version'], leaves: ['uploaded', 'play_code'], command: 'node "$BOTYARD_TRACK_TOOLS/release-upload.mjs"', timeoutSec: 3600 },
    { id: 'owner', kind: 'gate', title: 'Release it?', needs: ['rules', 'ready', 'uploaded'], words: 'Your one yes for this release. It is built, its listing and images are scored, the store-rules scan and the store checks pass, and it is on the stores\' testing lanes. Yes does the rest by itself: the listing goes onto each store and it is sent for review; Apple releases it once approved, phased over seven days; Play rolls it out to 20%, then 50% after a day and everyone after three, halting by itself if crashes pass Google\'s line. Your yes also states what the store rules below list for you to state.' },
    { id: 'submit', kind: 'script', title: 'Send for review', needs: ['listing', 'uploaded'], leaves: ['sent'], command: 'node "$BOTYARD_TRACK_TOOLS/release-submit.mjs"', timeoutSec: 900 },
    { id: 'watch', kind: 'script', title: 'Watch the review', needs: ['sent'], leaves: ['outcome'], command: 'node "$BOTYARD_TRACK_TOOLS/release-watch.mjs"', timeoutSec: 24 * 3600 },
    { id: 'live', kind: 'script', title: 'Go live', needs: ['sent'], leaves: ['live'], command: 'node "$BOTYARD_TRACK_TOOLS/release-live.mjs"', timeoutSec: 5 * 24 * 3600 },
  ],
  lines: [
    { from: 'build', to: 'listing', on: 'pass' }, { from: 'build', to: 'build', on: 'fail', rounds: 1, then: 'rule' },
    { from: 'listing', to: 'art', on: 'pass' }, { from: 'listing', to: 'listing', on: 'fail', rounds: 1, then: 'rule' },
    { from: 'art', to: 'score', on: 'pass' }, { from: 'art', to: 'art', on: 'fail', rounds: 1, then: 'rule' },
    { from: 'score', to: 'comply', on: 'pass' }, { from: 'score', to: 'listing', on: 'fail', rounds: 2, then: 'rule' },
    // The store-rules scan's findings go to the builder with each fix; past its rounds, to the ruler, never the owner.
    { from: 'comply', to: 'ready', on: 'pass' }, { from: 'comply', to: 'build', on: 'fail', rounds: 2, then: 'rule' },
    { from: 'ready', to: 'upload', on: 'pass' }, { from: 'ready', to: 'build', on: 'fail', rounds: 2, then: 'rule' },
    { from: 'upload', to: 'owner', on: 'pass' }, { from: 'upload', to: 'upload', on: 'fail', rounds: 1, then: 'rule' },
    // The owner's one card: everything after it runs by itself.
    { from: 'owner', to: 'submit', on: 'pass' },
    { from: 'submit', to: 'watch', on: 'pass' }, { from: 'submit', to: 'rule', on: 'fail' },
    { from: 'watch', to: 'live', on: 'pass' }, { from: 'watch', to: 'build', on: 'fail', rounds: 1, then: 'rule' },
    { from: 'live', to: 'rule', on: 'fail' },
    { from: 'rule', to: 'comply', on: 'pass' }, { from: 'rule', to: 'build', on: 'fail', rounds: 2, then: 'rule' }, { from: 'rule', to: 'decide', on: 'ask' },
    { from: 'decide', to: 'comply', on: 'pass' },
  ],
}

const BUILT_IN = [SAMPLE_TRACK, BUILD_TRACK, RELEASE_TRACK]
const seeded = new WeakSet()
/** The built-in tracks, saved once in every studio that does not have them yet. */
export function ensureBuiltIns(store, { now = Date.now() } = {}) {
  if (seeded.has(store)) return
  for (const company of store.rows('SELECT id FROM company')) {
    // A built-in track that has changed in this release is saved again as a new version (the same shape saves nothing);
    // trips already moving keep the version they started on.
    for (const track of BUILT_IN) {
      const have = trackOf(store, company.id, track.key)
      if (!have || have.builtIn) saveTrack(store, company.id, track, { now, builtIn: true })
    }
  }
  seeded.add(store)
}

// ── requests and trips ────────────────────────────────────────────────────────────

const requestOr404 = (store, id) => {
  const found = store.object('SELECT raw FROM requests WHERE id = ?', id)
  if (!found) throw new Refused(404, 'Request not found')
  return found
}
const tripOr404 = (store, id) => {
  const found = store.object('SELECT raw FROM trips WHERE id = ?', id)
  if (!found) throw new Refused(404, 'Trip not found')
  return found
}
const putTrip = (store, trip, now) => store.put('trips', { ...trip, updatedAt: iso(now) })
const putRequest = (store, request, now) => store.put('requests', { ...request, updatedAt: iso(now) })
/** Write a try: the journal says what changed, and the step's span is kept (journal.mjs, trace.mjs). */
function putRow(store, row, now) {
  const before = store.row('SELECT status FROM trip_steps WHERE id = ?', row.id)?.status ?? null
  store.put('trip_steps', { ...row, updatedAt: iso(now) })
  if (before === row.status) return
  journalRow(store, before, row, now)
  try { traceStep(store, row, { cost: ['passed', 'failed', 'retried'].includes(row.status) ? costOfRow(store, row) : null }) } catch { /* a span is never worth a step */ }
}
/** A try that is not the step's own any more: dropped when the work went back, or tried again after it failed. */
const NOT_LIVE = "'stale', 'retried'"

const rowsOf = (store, tripId) => store.objects('SELECT raw FROM trip_steps WHERE trip_id = ? ORDER BY created_at, try_number', tripId)

function makeTrip(store, request, track, version, { parentTripId = null, parentStepRowId = null, inputs = {}, now }) {
  const trip = {
    id: randomUUID(), requestId: request.id, trackId: track.id, trackKey: track.key, version: version.version, status: 'running',
    current: version.steps[0].id, rounds: {}, handoff: null, parentTripId, parentStepRowId, inputs, reason: '',
    createdAt: iso(now), updatedAt: iso(now), endedAt: null,
  }
  store.put('trips', trip)
  return trip
}

/**
 * The commit a request starts from when nobody handed the track one: the start its job was made with, else the one its
 * brief names ("Start from commit 43a1b9d1", wherever it stands in the line). A track that did not read them cut the build
 * from the main line, the builder refused to work on the wrong code, and the track sent it back to the same folder until
 * a ruling stopped it.
 */
export function startOf(job, text = '') {
  if (job?.startFrom) return String(job.startFrom)
  const said = /\bstart(?:s|ed|ing)?\s+from\s+(?:the\s+)?commit\s+[`*]*([0-9a-f]{7,40})\b/i.exec(`${job?.description || ''}\n${text || ''}`)
  return said ? said[1] : ''
}

/**
 * Ask for work on a track. The request is a job of its own (made here unless `jobId` names one) and its
 * first trip starts on the engine's next turn. A bot may ask (the lead asks for most work); the track and
 * its rules are the owner's.
 */
export function startRequest(store, companyId, body = {}, { now = Date.now(), actor, dataDir = '', settings = dataDir ? runSettings(dataDir) : {} } = {}) {
  ensureBuiltIns(store, { now })
  const track = trackOf(store, companyId, String(body.track || ''))
  if (!track || track.status !== 'active') throw new Refused(400, 'Say which saved track this request runs on')
  const version = versionOf(store, track.id, track.version)
  const given = body.inputs && typeof body.inputs === 'object' && !Array.isArray(body.inputs) ? body.inputs : {}
  let job = body.jobId ? store.object('SELECT raw FROM jobs WHERE id = ? OR identifier = ?', body.jobId, body.jobId) : null
  if (body.jobId && !job) throw new Refused(400, 'That job does not exist')
  const filled = { ...(version.defaults || {}), ...Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined && v !== null && v !== '')) }
  if (!filled.base) {
    const from = startOf(job, body.words)
    if (from) filled.base = from
  }
  const missing = version.inputs.filter((name) => filled[name] === undefined || filled[name] === '')
  if (missing.length) throw new Refused(400, `This track needs ${missing.join(', ')} from the request`)
  // A track's own step is not a request: a track started on it would run the same work twice (a step titled "· Build · Build").
  if (job && String(job.description || '').includes(TRACK_MARK)) throw new Refused(409, `${job.identifier} is a step of a track already: ask for the work on its request instead`)
  if (job && store.row("SELECT id FROM requests WHERE job_id = ? AND status NOT IN ('done', 'stopped')", job.id)) throw new Refused(409, 'That job already has a request moving')
  const projectId = body.projectId || job?.projectId || null
  if (version.delivers === 'change' && !projectId && !given.repo) throw new Refused(400, 'This track delivers a change: say which project (or repo) it lands in')
  // One request a goal (a goal asked for several times would run one track for each): the one moving
  // already carries it, and findings go to it instead.
  const goal = goalOf(job?.title || words(body.title, 500))
  const twin = goal && store.objects("SELECT raw FROM requests WHERE company_id = ? AND status IN ('working', 'not-in-main')", companyId)
    .find((r) => (r.projectId || null) === (projectId || null) && r.jobId !== job?.id && goalOf(r.title) === goal)
  if (twin) throw new Refused(409, `${twin.jobCode || 'A request'} already carries this goal on its track: send it the findings or a note instead of asking again`)
  // One owner a piece: work on a piece somebody holds (another request, a session outside the board) is theirs (claims.mjs).
  const work = version.delivers === 'change' ? askForPiece(store, { projectId, job, title: job?.title || words(body.title, 500), words: job?.description || words(body.words, 40_000) || String(given.brief || ''), alongside: body.alongside }, { settings, now, actor }) : null
  if (!job) job = createJob(store, companyId, { title: words(body.title, 500) || track.title, description: words(body.words, 40_000), projectId, status: 'in_progress' }, { now, actor })
  const request = {
    id: randomUUID(), companyId, projectId, jobId: job.id, jobCode: job.identifier, trackId: track.id, trackKey: track.key, version: version.version,
    title: job.title, words: job.description || '', inputs: Object.fromEntries(Object.entries(filled).map(([k, v]) => [k, words(v, VALUE_CHARS)])),
    status: 'working', askedBy: actor?.agent ? { agent: actor.agent } : { user: actor?.user || 'local-board' }, createdAt: iso(now), updatedAt: iso(now), finishedAt: null,
  }
  store.tx(() => {
    store.put('requests', request)
    makeTrip(store, request, track, version, { inputs: { title: request.title, words: request.words, ...request.inputs }, now })
    note(store, 'request.started', { type: 'issue', id: job.id }, actor, { track: track.key }, now)
    holdFor(store, work, { companyId, kind: 'request', holderId: request.id, jobId: job.id, jobCode: job.identifier, who: request.askedBy.user || '' }, { now, actor })
  })
  return request
}

/** Every value a trip holds now: what it was given, then each live step's leaves, newest last. */
export function valuesOf(store, trip) {
  const out = { ...(trip.inputs || {}) }
  const steps = versionOf(store, trip.trackId, trip.version)?.steps || []
  const rulings = new Set(steps.filter((s) => s.ruling).map((s) => s.id))
  const rows = rowsOf(store, trip.id)
  for (const [at, row] of rows.entries()) {
    if (row.status !== 'passed' && row.status !== 'failed') continue
    for (const [name, value] of Object.entries(row.snapshot?.leaves || {})) if (value !== undefined && value !== null && value !== '') out[name] = value
    // A ruling that says PASS and names the commit to land ("Land commit 53e702cc") hands that commit on, when its builder
    // never left one (its job was cancelled or closed without a COMMIT line). Without it the next step is stuck forever.
    // The same ruling stands in for the report its builder never left: the next step reads what was ruled and why.
    // (A build round can end NOT MET waiting on the ruling, when the ruling passed it with "Land X (commit, merged
    // with main as ...) as it is" and the track then stuck on "needs commit, report".)
    if (rulings.has(row.stepId) && row.status === 'passed' && !row.snapshot?.leaves?.commit) {
      const named = rulingCommit(row.snapshot?.leaves?.verdict)
      if (named) {
        out.commit = named
        if (out.report === undefined) out.report = String(row.snapshot?.leaves?.verdict || '')
      } else if (verdictOf(row.snapshot?.leaves?.verdict) === 'pass' && !out.commit) {
        // A PASS that names no commit goes on with the one the newest earlier commit-leaving step left in any of its
        // tries (a send-back makes its try stale, a cancelled last round leaves none): one lookup for this ruling.
        const maker = rows.slice(0, at).reverse().find((r) => steps.find((s) => s.id === r.stepId)?.leaves?.includes('commit') && !rulings.has(r.stepId))
        const left = maker && commitLeft(store, trip.id, maker.stepId)
        if (left) {
          out.commit = left
          if (out.report === undefined) out.report = String(row.snapshot?.leaves?.verdict || '')
        }
      }
    }
  }
  return out
}

/**
 * The commit a ruling's verdict says to land, or '' when it names none: only a PASS, only after "COMMIT:", in a
 * sentence with the word "land" ("Land commit 53e702cc", "JOB-1 (9fcf12fa, merged with main as 472eeec1) lands as it
 * is": the first one named), or in the PASS's own opening sentence ("PASS from 9fcf12fa"). A word counts as a commit
 * only with a digit in it.
 */
export function rulingCommit(verdict) {
  const text = String(verdict || '').trim().replace(/^\**\s*verdict\s*\**\s*:\s*\**\s*/i, '')
  if (!/^pass\b/i.test(text)) return ''
  const said = /\bCOMMIT:\s*([0-9a-f]{7,40})\b/i.exec(text)?.[1]
  if (said) return said
  for (const sentence of text.split(/[.!?](?:\s|$)|\n/)) {
    if (!/\bland(?:s|ed|ing)?\b/i.test(sentence)) continue
    const sha = shaIn(sentence)
    if (sha) return sha
  }
  // A PASS whose opening sentence names the commit it passed ("PASS from bfab2feb", "PASS on 9f03fcef (NGE-1 tip)",
  // "PASS: be0960c4 meets the brief") hands that commit on: 18 Dec 2026 a ruling "PASS from bfab2feb. WAIVER: ..." whose
  // build was cancelled named no "land" sentence, so the trip stuck on "needs commit, report" and the work never landed.
  // A "land" sentence, when there is one, has won above; a commit in a later sentence is not the one that passed.
  const opening = text.split(/[.!?](?:\s|$)|\n/)[0]
  if (/^pass\b/i.test(opening)) {
    const sha = shaIn(opening)
    if (sha) return sha
  }
  // A PASS that sends the commit to the next review ("NEXT: Karen's scored look round on 17f00f84") hands it on too;
  // a "land" sentence, when there is one, has won above.
  for (const sentence of text.split(/[.!?](?:\s|$)|\n/)) {
    if (!/\b(?:review|scored)\b/i.test(sentence)) continue
    const sha = shaIn(sentence)
    if (sha) return sha
  }
  return ''
}

const shaIn = (sentence) => [...sentence.matchAll(/\b[0-9a-f]{7,40}\b/gi)].map((m) => m[0]).find((word) => /\d/.test(word))

const latestRow = (store, tripId, stepId) => store.objects(`SELECT raw FROM trip_steps WHERE trip_id = ? AND step_id = ? AND status NOT IN (${NOT_LIVE}) ORDER BY created_at DESC, try_number DESC LIMIT 1`, tripId, stepId)[0] || null

function projectFolder(store, projectId) {
  if (!projectId) return ''
  const found = store.row('SELECT cwd FROM project_workspaces WHERE project_id = ? AND cwd IS NOT NULL ORDER BY is_primary DESC LIMIT 1', projectId)
  return found?.cwd || ''
}

/**
 * The folder a request's work is in: its job's own folder, where the job names one of its project's (rootOfJob), else
 * the project's first. A project may hold more than one repository; a request for the second was tested, landed and
 * checked against the first (a landing of one repo's work, filed in a project whose first folder is another).
 */
export function requestFolder(store, request) {
  const job = request?.jobId ? store.object('SELECT raw FROM jobs WHERE id = ?', request.jobId) : null
  return (job && rootOfJob(store, job)) || projectFolder(store, request?.projectId)
}

function botOf(store, companyId, ref) {
  return store.objects("SELECT raw FROM agents WHERE company_id = ? AND status != 'terminated'", companyId)
    .find((a) => a.id === ref || String(a.name || '').toLowerCase() === String(ref).toLowerCase() || a.urlKey === ref) || null
}

/** What a bot step's job says: the step's own words, what it has, and what to leave. */
export function botJobText(step, inputs) {
  const parts = [step.words || step.title]
  const shown = step.needs.filter((n) => inputs[n] !== undefined)
  if (shown.length) parts.push('## What you have', ...shown.map((n) => `### ${n}\n\n${words(inputs[n], VALUE_CHARS)}`))
  if (inputs.findings) parts.push('## Findings from the last check: fix these', words(inputs.findings, VALUE_CHARS))
  if (inputs.base) parts.push('## The work you continue', `Start from commit ${words(inputs.base, 80)}.`)
  if (inputs.note) parts.push('## The owner\'s note', words(inputs.note, VALUE_CHARS))
  if (step.endsWithFinding && onlyIfMet(step.endsWithFinding, inputs)) parts.push(FINDING_HEAD, FINDING_WORDS)
  const leave = step.leaves.filter((n) => n !== 'verdict')
  const asks = []
  if (step.ruling || step.leaves.includes('verdict')) asks.push('a document `verdict` that starts with PASS or FAIL and then says why')
  for (const n of leave) asks.push(`a document \`${n}\``)
  parts.push('## When you are done', `${asks.length ? `Save on this job ${asks.join(', ')}. ` : ''}Then mark this job done. This job is one step of a track: the engine reads what you leave and moves the work on.`)
  return parts.join('\n\n')
}

/** What a step that may end with a finding is told (endsWithFinding). The FINDING line is posted where the request came from. */
export const FINDING_HEAD = '## When there is nothing to change'
export const FINDING_WORDS = 'If you find no fault in this project to fix, or the request says too little to find one, change nothing and close the job with OUTCOME: NO FAULT (not a fault in this project) or OUTCOME: NEEDS INFO (more information is needed), and a line FINDING: what you found, in two or three plain sentences. The FINDING line is posted in public: no paths on this computer, no keys, nothing private. The request then ends here, without a change.'
/** The finding a step left, when it may end with one and did: `{ outcome: 'NO FAULT' | 'NEEDS INFO', finding }`, else null. */
export function findingOf(step, inputs, left) {
  if (!step.endsWithFinding || !onlyIfMet(step.endsWithFinding, inputs)) return null
  const said = String(left('outcome') || '').trim()
  const kind = /^no[ _-]?fault\b/i.test(said) ? 'NO FAULT' : /^needs?[ _-]?(more[ _-]?)?info/i.test(said) ? 'NEEDS INFO' : ''
  return kind ? { outcome: kind, finding: words(left('finding') || '', 2000) } : null
}

/** The commit id in a value that may say more around it, or '' when there is none. */
export const commitIn = (value) => /\b[0-9a-f]{7,40}\b/i.exec(String(value || ''))?.[0] || ''

/** PASS / FAIL in the words the crew uses, or null when the text says neither. */
export function verdictOf(text) {
  // A verdict kept as a document often repeats its own name: "VERDICT: PASS" is read as PASS.
  const t = String(text || '').trim().replace(/^\**\s*verdict\s*\**\s*:\s*\**\s*/i, '')
  // A ruler's two other answers: hand it to the owner with the options, or end the request.
  if (/^ask(\s+the)?\s+owner\b/i.test(t)) return 'ask'
  if (/^stop\b/i.test(t)) return 'stop'
  if (/^(fail|failed|not met|rejected|no go|no-go|not approved)\b/i.test(t)) return 'fail'
  if (/^(pass|passed|met|approved|go|ok|report only)\b/i.test(t)) return 'pass'
  return null
}

/** Cost of the given jobs' bot runs: dollars where the tool said them, and tokens. */
export function costOfJobs(store, jobIds, { from = '', to = '' } = {}) {
  const out = { usd: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, runs: 0 }
  const counted = []
  for (const id of jobIds.filter(Boolean)) {
    for (const run of store.rows('SELECT id, usage_json, started_at FROM runs WHERE job_id = ?', id)) {
      // A window: the runs of one round on a job that was sent back (a run with no start time counts in the first).
      if ((from && !(run.started_at && run.started_at >= from)) || (to && run.started_at && run.started_at >= to)) continue
      let usage = {}
      try { usage = JSON.parse(run.usage_json || '{}') || {} } catch { /* none kept */ }
      out.usd += Number(usage.costUsd) || 0
      out.inputTokens += Number(usage.inputTokens) || 0
      out.cachedInputTokens += Number(usage.cachedInputTokens) || 0
      out.outputTokens += Number(usage.outputTokens) || 0
      out.runs += 1
      counted.push(run.id)
    }
  }
  out.usd = Math.round(out.usd * 10_000) / 10_000
  // What those runs would cost at list price, every tool counted (prices.mjs); `usd` is only what the tools said themselves.
  out.list = listOfRuns(store, counted)
  return out
}

const addCost = (a, b) => ({ usd: Math.round(((a.usd || 0) + (b.usd || 0)) * 10_000) / 10_000, inputTokens: (a.inputTokens || 0) + (b.inputTokens || 0), cachedInputTokens: (a.cachedInputTokens || 0) + (b.cachedInputTokens || 0), outputTokens: (a.outputTokens || 0) + (b.outputTokens || 0), runs: (a.runs || 0) + (b.runs || 0), list: addList(a.list, b.list) })
const ZERO = { usd: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, runs: 0 }

/** One try of a step, as it costs: its bot job's runs (read now, so a run booked late counts), or what its script said. */
export function costOfRow(store, row) {
  if (row.jobId) {
    // A job sent back holds several rounds: each try counts the runs from its own start to the next try's on that job.
    const sharers = store.objects('SELECT raw FROM trip_steps WHERE trip_id = ? AND job_id = ? ORDER BY created_at, try_number', row.tripId, row.jobId)
    if (sharers.length < 2) return costOfJobs(store, [row.jobId])
    const at = sharers.findIndex((r) => r.id === row.id)
    return costOfJobs(store, [row.jobId], { from: at > 0 ? row.startedAt || '' : '', to: sharers[at + 1]?.startedAt || '' })
  }
  if (row.childTripId) return costOfTrip(store, row.childTripId)
  // A script's own figure counts at list price as it stands.
  const usd = Number(row.snapshot?.costUsd) || 0
  return { ...ZERO, usd, ...(usd > 0 ? { list: { cents: Math.round(usd * 1e6) / 10_000, priced: 1, free: 0, unpriced: [], waiting: 0 } } : {}) }
}
export const costOfTrip = (store, tripId) => rowsOf(store, tripId).reduce((sum, row) => addCost(sum, costOfRow(store, row)), { ...ZERO })
/** What a request cost, across all its trips, steps, rounds and reruns. */
export function costOfRequest(store, requestId) {
  return store.rows('SELECT id FROM trips WHERE request_id = ? AND parent_trip_id IS NULL', requestId).reduce((sum, t) => addCost(sum, costOfTrip(store, t.id)), { ...ZERO })
}

// ── the turn ──────────────────────────────────────────────────────────────────────

function shellOf(command) {
  // A command that starts with `node` runs on the same Node as Botyard, which may not be on the PATH.
  const line = String(command).replace(/^node(?=\s)/, `"${process.execPath}"`)
  return process.platform === 'win32' ? { command: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', line] } : { command: '/bin/sh', args: ['-c', line] }
}

const envName = (name) => `BOTYARD_IN_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`

/** Whether a step's `onlyIf` holds: "name" is any value but '', off, no, 0 or false; "name=value" is that value. */
export function onlyIfMet(onlyIf, inputs = {}) {
  const [name, value = ''] = String(onlyIf || '').split('=')
  const have = String(inputs[name] ?? '').trim().toLowerCase()
  return value ? have === value.toLowerCase() : Boolean(have) && !['off', 'no', '0', 'false'].includes(have)
}

/** Start one step's try. Returns the row as it is now. */
async function startStep(store, trip, request, version, step, row, values, { dataDir, io, now }) {
  const inputs = { ...values, ...(row.inputs || {}) }
  if (step.onlyIf && !onlyIfMet(step.onlyIf, inputs)) return { ...row, status: 'passed', snapshot: { verdict: 'pass', leaves: {}, findings: '', summary: `Not run: ${step.onlyIf.replace('=', ' is not ')}`, skipped: true }, startedAt: iso(now), finishedAt: iso(now) }
  if (step.onlyFor === 'public') {
    const seen = await publicOf(store, request, version, inputs, io)
    if (!seen.public) return { ...row, status: 'passed', snapshot: { verdict: 'pass', leaves: {}, findings: '', summary: `Not run: ${seen.why}`, skipped: true }, startedAt: iso(now), finishedAt: iso(now) }
    // The ruling that stands waived the review by name: it is not run again, and the land step keeps the waiver.
    const waived = standingWaiver(store, trip, version)
    if (coversReview(waived)) return { ...row, status: 'passed', snapshot: { verdict: 'pass', leaves: {}, findings: '', summary: `Not run: the ruling waived it. ${waived}`, skipped: true, waived: true }, startedAt: iso(now), finishedAt: iso(now) }
    inputs.public_why = seen.why
    row = { ...row, public: { kind: seen.kind || 'work', why: seen.why } }
  }
  if (step.kind === 'bot') {
    const pick = (ref) => (ref?.startsWith('$') ? String(inputs[ref.slice(1)] || '') : ref || '')
    const named = pick(step.bot) || pick(step.orBot)
    const bot = named && botOf(store, request.companyId, named)
    if (!bot) return { stuck: `Step "${step.id}" asks for a bot called "${named || step.bot}", and there is none` }
    // Work sent back goes to the job it was built on: the same bot, branch and folder, with what failed on it, so a
    // bot whose tool keeps sessions carries on where it was. Only a step that makes the work (it leaves a commit) is
    // sent back so; a new job is made when there is none to go back to.
    const earlier = row.try > 1 && inputs.findings && (step.leaves || []).includes('commit') ? ownerJob(store, trip.id, step.id, bot.id, String(inputs.base || '')) : null
    if (earlier) {
      const said = `Sent back to you, round ${row.try}: a later step failed. Carry on in this same job, on this same branch and folder${inputs.base ? `, from commit ${String(inputs.base).slice(0, 40)}` : ''}. Fix each blocking item below and prove each one fixed; keep what already works. If an item is wrong, do not change code for it: write NO CHANGE NEEDED: <item> and the evidence. Close the job again with your closing lines.\n\n## Findings from the last check: fix these\n${words(inputs.findings, VALUE_CHARS)}${inputs.note ? `\n\n## The owner's note\n${words(inputs.note, VALUE_CHARS)}` : ''}\n\n<!-- botyard-send-back: ${row.try - 1} ${step.id} -->`
      // Sent back once under the try's key: a restart before the try was saved does not write the round on it twice.
      once(store, `${row.id}:send-back`, { tripId: trip.id, rowId: row.id, kind: 'send-back' }, () => { patchJob(store, earlier.id, { status: 'todo', comment: said }, { now, actor: ENGINE }); return { jobId: earlier.id } }, now)
      return { ...row, status: 'working', jobId: earlier.id, jobCode: earlier.identifier, botId: bot.id, sentBack: true, startedAt: iso(now) }
    }
    // The job is made once under the try's key: an engine that stopped before the try was saved finds it again.
    const job = once(store, `${row.id}:job`, { tripId: trip.id, rowId: row.id, kind: 'job' }, () => {
      const made = createJob(store, request.companyId, {
      title: `${request.title} · ${step.title}${row.try > 1 ? ` (round ${row.try})` : ''}`.slice(0, 500), description: `${botJobText(step, inputs)}\n\n${TRACK_MARK} ${trip.id}/${step.id}/${row.try}`,
      projectId: request.projectId, parentId: request.jobId, assigneeAgentId: bot.id, status: 'todo',
      ...(step.model ? { assigneeAdapterOverrides: { model: step.model } } : {}),
      ...(/^[\w][\w./-]{0,199}$/.test(String(inputs.base || '')) ? { baseRef: String(inputs.base) } : {}),
      }, { now, actor: ENGINE })
      return { id: made.id, identifier: made.identifier }
    }, now)
    return { ...row, status: 'working', jobId: job.id, jobCode: job.identifier, botId: bot.id, startedAt: iso(now) }
  }
  if (step.kind === 'script') {
    // Nothing lands without its passes: a refusal is a failed try that says why, and it never becomes a card.
    const guard = await landGuard(store, trip, request, version, step, inputs, io)
    if (guard.refusal) return { ...row, status: 'failed', snapshot: { verdict: 'fail', leaves: {}, findings: guard.refusal, summary: guard.refusal, refused: { why: guard.why, ...(guard.reviewStep ? { reviewStep: guard.reviewStep } : {}) } }, startedAt: iso(now), finishedAt: iso(now) }
    if (guard.waiver) row = { ...row, waiver: guard.waiver }
    const dir = path.join(dataDir, 'trips', trip.id, row.id)
    fs.mkdirSync(dir, { recursive: true })
    const cwd = [inputs.workdir, requestFolder(store, request)].find((d) => d && fs.existsSync(d)) || dir
    const env = {
      ...process.env, BOTYARD_STEP_OUT: path.join(dir, 'out.json'), BOTYARD_TRIP_ID: trip.id, BOTYARD_REQUEST_JOB: request.jobCode || request.jobId, BOTYARD_STEP_ID: step.id,
      BOTYARD_TRACK_TOOLS: TRACK_TOOLS, BOTYARD_PROJECT_FOLDER: requestFolder(store, request), BOTYARD_MAIN: version.main, BOTYARD_REQUEST_TITLE: request.title,
      // The try's idempotency key, and the trip's file where a script keeps the side effects it already had (release-lib.mjs).
      BOTYARD_STEP_KEY: `${trip.id}/${step.id}/${row.try}`, BOTYARD_EFFECTS: path.join(dataDir, 'trips', trip.id, 'effects.json'),
    }
    for (const [name, value] of Object.entries(inputs)) if (NAME.test(name) && typeof value !== 'object') env[envName(name)] = String(value).slice(0, VALUE_CHARS)
    const { command, args } = shellOf(step.command)
    const spec = { runId: row.id, command, args, cwd, env, promptFile: '', logFile: path.join(dir, 'log.ndjson'), resultFile: path.join(dir, 'result.json'), pidFile: path.join(dir, 'pid.json'), timeoutSec: scriptLimitSec(step), graceSec: 10 }
    // A script step is the owner's own and runs as it is; a step that asks for a sandbox (a check: `sandbox: { network:
    // "closed" }`) gets one, writing only its folder and the step's own.
    if (step.sandbox && typeof step.sandbox === 'object') spec.sandbox = { ...sandboxSettings({ sandbox: step.sandbox }), dataDir, extraWrite: [dir] }
    // At most once: the start is kept before the keeper is, so a restart in between never starts the script twice.
    // A keeper that never came up is a lost try, which the step's retry rule may try again.
    const key = `${row.id}:script`
    if (!store.row('SELECT key FROM effects WHERE key = ?', key)) {
      fs.writeFileSync(path.join(dir, 'spec.json'), JSON.stringify(spec))
      keepEffect(store, key, { tripId: trip.id, rowId: row.id, kind: 'script', result: { folder: dir } }, now)
      io.startKeeper(path.join(dir, 'spec.json'))
    }
    return { ...row, status: 'working', folder: dir, cwd, limitSec: spec.timeoutSec, startedAt: iso(now) }
  }
  if (step.kind === 'gate') {
    const order = version.steps.map((s) => s.id)
    const before = order.indexOf(step.id) > 0 ? latestRow(store, trip.id, order[order.indexOf(step.id) - 1]) : null
    const tried = store.rows('SELECT DISTINCT step_id FROM trip_steps WHERE trip_id = ?', trip.id).map((r) => r.step_id)
    const failedStep = store.objects("SELECT raw FROM trip_steps WHERE trip_id = ? AND status = 'failed' ORDER BY created_at DESC LIMIT 1", trip.id)[0]?.stepId || ''
    const asked = gateCard(version, step, { ...row, beforeLeaves: before?.snapshot?.leaves || {}, tried, failedStep }, trip, request, inputs)
    const card = once(store, `${row.id}:card`, { tripId: trip.id, rowId: row.id, kind: 'card' }, () => ({ id: openCardFor(store, request, trip, asked, now).id }), now)
    // The trip's own page asks the same question in the same words as the card.
    return { ...row, status: 'working', cardId: card.id, ask: { prompt: asked.payload.prompt, accept: asked.payload.acceptLabel, reject: asked.payload.rejectLabel }, startedAt: iso(now) }
  }
  // Another track: a trip of its own under this one, for the same request.
  const inner = store.object("SELECT raw FROM tracks WHERE company_id = ? AND key = ? AND status = 'active'", request.companyId, step.track)
  if (!inner) return { stuck: `Step "${step.id}" runs track "${step.track}", which is no longer saved` }
  const innerVersion = versionOf(store, inner.id, inner.version)
  const missing = innerVersion.inputs.filter((n) => inputs[n] === undefined)
  if (missing.length) return { stuck: `Step "${step.id}" runs "${step.track}", which needs ${missing.join(', ')}` }
  const child = once(store, `${row.id}:trip`, { tripId: trip.id, rowId: row.id, kind: 'trip' }, () => ({ id: makeTrip(store, request, inner, innerVersion, { parentTripId: trip.id, parentStepRowId: row.id, inputs, now }).id }), now)
  return { ...row, status: 'working', childTripId: child.id, startedAt: iso(now) }
}

/**
 * The job an earlier try of this step was built on, to send the work back to: made by the same bot, closed (done or
 * blocked, never cancelled), its folder still on the disk, and its branch at the commit the round goes on from (a round
 * told to start from another commit, by the owner at a gate, gets a job of its own cut from it). Null when there is
 * none, and a new job is made.
 */
function ownerJob(store, tripId, stepId, botId, base = '') {
  const tries = store.objects('SELECT raw FROM trip_steps WHERE trip_id = ? AND step_id = ? AND job_id IS NOT NULL ORDER BY created_at DESC, try_number DESC', tripId, stepId)
  const same = (a, b) => Boolean(a && b) && (a.startsWith(b) || b.startsWith(a))
  for (const tried of tries) {
    if (tried.botId !== botId || !tried.jobId) continue
    const job = store.object('SELECT raw FROM jobs WHERE id = ?', tried.jobId)
    if (!job || !['done', 'blocked'].includes(job.status)) return null
    // Its branch is at the newest work any of its tries left, else still where it was cut.
    const work = tries.find((t) => t.jobId === job.id && !keptNothing(t) && commitIn(t.snapshot?.leaves?.commit))
    if (base && !same(base, commitIn(work?.snapshot.leaves.commit) || job.startFrom || '')) return null
    const place = store.object('SELECT raw FROM workspaces WHERE id = ? OR job_id = ? ORDER BY updated_at DESC LIMIT 1', job.executionWorkspaceId || '', job.id)
    if (place?.cwd && !fs.existsSync(place.cwd)) return null
    return job
  }
  return null
}

const lower = (title) => (title ? title.charAt(0).toLowerCase() + title.slice(1) : '')
const upper = (title) => (title ? title.charAt(0).toUpperCase() + title.slice(1) : '')

/**
 * The owner's card at a gate: what is decided, why it waits for the owner, and what each answer does, in words.
 * When the step after the gate cannot run (nothing to land: no build passed), a yes cannot mean "go on": it sends
 * the work back to the step that makes the change (from the commit the findings name, when they name exactly one),
 * and a no stops the request. Otherwise a yes goes on and a no sends the work back to the step before the gate.
 */
export function gateCard(version, step, row, trip, request, inputs) {
  if (step.landReview && commitIn(inputs.commit) && !inputs.findings) return lookCard(version, step, row, trip, request, inputs)
  const order = version.steps.map((s) => s.id)
  const at = order.indexOf(step.id)
  const before = at > 0 ? version.steps[at - 1] : null
  const passTo = version.lines.find((l) => l.from === step.id && (l.on === 'pass' || l.on === 'always'))
  const next = passTo ? version.steps.find((s) => s.id === passTo.to) : null
  const missing = next ? next.needs.filter((n) => inputs[n] === undefined || (n === 'commit' && !commitIn(inputs[n]))) : []
  const findings = inputs.findings ? words(inputs.findings, 1500) : ''
  // Where the work goes back to: the step that makes the change, once it has run; before that, the step that failed.
  const makes = version.steps.slice(0, at).filter((s) => s.leaves.includes('commit')).at(-1)
  const failed = version.steps.find((s) => s.id === row.failedStep && order.indexOf(s.id) < at)
  const maker = (makes && (!row.tried || row.tried.includes(makes.id)) ? makes : failed || makes) || before
  const named = [...new Set(String(findings).match(/\b[0-9a-f]{40}\b/g) || [])]
  // A gate reached because a step failed never offers to go on as if it had passed: its yes sends the work back.
  const blocked = Boolean(next && maker && (missing.length || findings))
  const commit = commitIn(inputs.commit)
  let yes, no, yesText, noText
  if (blocked) {
    const base = named.length === 1 ? named[0] : ''
    yes = { label: `Send it back to ${lower(maker.title)}`, act: 'back', backTo: maker.id, ...(base ? { base } : {}) }
    yesText = `${upper(maker.title)} starts again${base ? ` from ${base.slice(0, 12)}, the commit the findings name,` : ''} with the findings above as its note. ${missing.length ? `There is nothing to ${lower(next.title)} yet: ${missing.includes('commit') ? 'no build passed' : `nothing left ${missing.join(', ')}`}.` : `The work did not pass, so going on to ${lower(next.title)} is not offered here.`}`
    no = { label: 'Stop it', act: 'stop' }
    noText = 'The request stops here and nothing is merged. Its jobs and branches are kept.'
  } else {
    yes = { label: next ? `Yes, ${lower(next.title)}` : 'Yes, finish it', act: 'pass' }
    yesText = !next ? 'The request is finished.' : next.needs.includes('commit') && commit ? `${upper(next.title)}: ${commit.slice(0, 12)} is merged as it is.` : `The track goes on to ${lower(next.title)}.`
    no = { label: before ? `No, back to ${lower(before.title)}` : 'No', act: 'back' }
    noText = before ? `${upper(before.title)} runs again with your reason as its note.` : 'Your reason is kept with the request.'
  }
  const why = findings ? `It waits for you because a step failed. What it said:\n${findings}` : step.words || 'The steps before this one passed; the next one waits for your yes.'
  // What the work is: what the gate needs and what the step before it left, for the owner to judge.
  // A value that only repeats the findings (a ruling's verdict, say) is not said twice.
  const plain = (v) => String(v).replace(/^\s*verdict:\s*/i, '').replace(/\s+/g, ' ').trim().toLowerCase()
  const same = (v) => Boolean(findings) && plain(findings).includes(plain(v).slice(0, 160))
  const made = [...new Set([...step.needs, ...Object.keys(row.beforeLeaves || {})])].filter((n) => !['workdir', 'branch', 'findings'].includes(n) && inputs[n] !== undefined && !same(inputs[n]))
  const work = made.map((n) => `${n}: ${words(inputs[n], 600)}`).join('\n')
  const prompt = [why, work && `What there is to look at:\n${work}`, `${yes.label}: ${yesText}\n${no.label}: ${noText}`].filter(Boolean).join('\n\n')
  // The card's kind (card-kind.mjs). A yes that starts a script (a landing, a store upload) or ends the request
  // cannot be taken back by the engine, and an answer the owner took back is asked of the owner alone: those are
  // `must`. Any other gate carries its yes as the default, applied after a day and taken back by asking again.
  const held = trip.heldForOwner === step.id
  const final = yes.act === 'pass' && (!next || next.kind !== 'bot')
  const owner = held ? { ownerKind: 'must', mustWhy: 'You took back its default answer' } : final ? { ownerKind: 'must', mustWhy: next ? `Its yes starts "${lower(next.title)}", which cannot be undone` : 'Its yes finishes the request' } : { default: 'accept' }
  return {
    kind: 'request_confirmation', title: `Your call: ${[request.jobCode, request.title].filter(Boolean).join(' ')}`.slice(0, 500), summary: prompt.slice(0, 4000),
    decisionKind: 'gate', continuationPolicy: 'none', idempotencyKey: `trip-step:${row.id}`,
    payload: { tripId: trip.id, stepId: step.id, rowId: row.id, prompt: prompt.slice(0, 4000), acceptLabel: yes.label, rejectLabel: no.label, yes, no, findings, ...owner },
  }
}

/**
 * The card at the look before landing: the whole change waits for a yes. It is a card about merging finished work
 * (`merge`), so a standing rule for that kind answers it as it answers any other; it has no default, so it never
 * answers itself after a day. Yes lands it; no sends it back to the step that made it with the reason (the comments
 * on its lines, from the review sheet); rejecting it stops the request (answerGate's `stop`).
 */
export function lookCard(version, step, row, trip, request, inputs) {
  const at = version.steps.findIndex((s) => s.id === step.id)
  const maker = version.steps.slice(0, at).filter((s) => s.leaves.includes('commit')).at(-1)
  const commit = commitIn(inputs.commit)
  const yes = { label: 'Approve and land', act: 'pass' }
  const no = maker ? { label: `Send back to ${lower(maker.title)}`, act: 'back', backTo: maker.id } : { label: 'Send back', act: 'back' }
  const prompt = [
    step.words || 'The work is ready to land.',
    `Commit ${commit.slice(0, 12)} into ${version.main || 'main'}.`,
    `${yes.label}: it is merged into ${version.main || 'main'} now. Not pushed.\n${no.label}: your reason and line comments are its next brief.\nReject: the request stops and nothing is merged.`,
  ].join('\n\n')
  return {
    kind: 'request_confirmation', title: `Ready to land: ${[request.jobCode, request.title].filter(Boolean).join(' ')}`.slice(0, 500), summary: prompt.slice(0, 4000),
    decisionKind: 'merge', continuationPolicy: 'none', idempotencyKey: `trip-step:${row.id}`,
    payload: { tripId: trip.id, stepId: step.id, rowId: row.id, prompt: prompt.slice(0, 4000), acceptLabel: yes.label, rejectLabel: no.label, yes, no, findings: '', diffReview: { tripId: trip.id, commit } },
  }
}

/**
 * Line comments as the note work goes back with: one line each, `path:line: what to change`, under the reviewer's
 * own words. Comments that name no file or say nothing are left out.
 */
export function commentsNote(comments = [], said = '') {
  const lines = (Array.isArray(comments) ? comments : []).slice(0, 200).map((c) => {
    const file = String(c?.path || '').replace(/[\r\n]/g, '').slice(0, 300)
    const line = Number.isInteger(Number(c?.line)) && Number(c.line) > 0 ? Number(c.line) : 0
    const text = words(c?.text, 2000).replace(/\s+/g, ' ').trim()
    return file && text ? `- ${file}${line ? `:${line}` : ''}${c?.side === 'old' ? ' (before the change)' : ''}: ${text}` : ''
  }).filter(Boolean)
  return [String(said || '').trim(), lines.length ? `## Comments on the change\n${lines.join('\n')}` : ''].filter(Boolean).join('\n\n')
}

/** A ruling's explicit waiver, in its own words: a line "WAIVER: what is waived and why". '' when it has none. */
export function waiverIn(text) {
  const found = /^\s*[*_`#>-]*\s*waiver[*_`]*\s*:\s*[*_`]*\s*(.+?)\s*$/im.exec(String(text || ''))
  return found ? found[1].replace(/[*_`]+$/, '').trim().slice(0, 1000) : ''
}

/** Whether a waiver names the scored review: only then does it cover it. */
export const coversReview = (waiver) => /\b(scored review|the review|review step|the score)\b/i.test(String(waiver || ''))

/** The waiver of the ruling that stands on a trip now (its newest try, passed), or '' when there is none. */
function standingWaiver(store, trip, version) {
  const rulings = rowsOf(store, trip.id).filter((r) => r.status !== 'stale' && ['passed', 'failed'].includes(r.status) && version.steps.find((s) => s.id === r.stepId)?.ruling)
  const last = rulings.sort((a, b) => String(a.finishedAt || a.createdAt).localeCompare(String(b.finishedAt || b.createdAt))).at(-1)
  return last?.status === 'passed' ? String(last.snapshot?.waiver || '') : ''
}

/** A step that lands work in main: the land tool's script. Only this step is guarded. */
const landsWork = (step) => step?.kind !== 'bot' && /land\.mjs/.test(step?.command || '')
/** A check: a bot step that gives a verdict and is neither the ruling nor the scored review. */
const isCheck = (step) => step?.kind === 'bot' && !step.ruling && !step.landReview && step.onlyFor !== 'public' && (step.id === 'check' || (step.leaves || []).includes('verdict'))

/**
 * The land step's own guard (docs/tracks.md, "Nothing lands without its passes"). Work is merged only when
 *
 *   every check step of the track passed on the work as it is now,
 *   no ruling said no (a FAIL or a STOP; an ASK OWNER counts as a no until the owner said yes at the gate), and
 *   work the public will see has a scored review that passed, kept as a row in `reviews`.
 *
 * The one way past a check or a review that did not pass is a waiver: a ruling that passed (or asked the owner, who
 * said yes) and says so in a line of its own, "WAIVER: what and why". An owner's note on a rerun is not a waiver.
 * A waiver covers the checks; it covers the scored review only when it names the review. Public work that has no
 * score and no such waiver is sent to its review step, which starts by itself.
 *
 * Returns `{ refusal, why, reviewStep, waiver }`: `refusal` is '' when the work may land; `waiver` is set when it
 * lands on one, to be kept with the trip.
 */
export async function landGuard(store, trip, request, version, step, inputs = {}, io = trackIo) {
  if (!landsWork(step)) return { refusal: '' }
  const stepOf = (id) => version.steps.find((s) => s.id === id)
  const at = (r) => String(r.finishedAt || r.createdAt || '')
  const all = rowsOf(store, trip.id)
  const live = all.filter((r) => r.status !== 'stale')
  const ended = (r) => ['passed', 'failed'].includes(r.status)
  const newest = (rows) => [...rows].sort((a, b) => at(a).localeCompare(at(b))).at(-1) || null
  const said = (r) => words(r?.snapshot?.findings || r?.snapshot?.leaves?.verdict, 1200)

  // The ruling: the newest one still standing. A no is a no; an ASK OWNER needs the owner's yes after it.
  const ruling = newest(live.filter((r) => stepOf(r.stepId)?.ruling && ended(r)))
  const asked = ruling?.snapshot?.verdict === 'ask'
  const ownerYes = asked && all.some((r) => r.kind === 'gate' && r.status === 'passed' && at(r) >= at(ruling))
  if (ruling && ruling.status === 'failed' && !ownerYes) {
    const how = asked ? 'asked the owner, who has not said yes' : ruling.snapshot?.verdict === 'stop' ? 'said STOP' : 'said no'
    return { refusal: `Not landed: the ruling ${how}.\n${said(ruling)}`.trim(), why: 'ruling' }
  }
  const mayWaive = ruling && (ruling.status === 'passed' || ownerYes)
  const waiverText = mayWaive ? String(ruling.snapshot?.waiver || '') : ''
  const waivesReview = coversReview(waiverText)

  // The checks: each one's newest try on this work must have passed.
  const failed = []
  for (const check of version.steps.filter(isCheck)) {
    const row = newest(live.filter((r) => r.stepId === check.id))
    if (row?.status === 'passed') continue
    failed.push({ what: `the ${lower(check.title || check.id)} ${row?.status === 'failed' ? 'failed' : 'did not run on this work'}`, said: row?.status === 'failed' ? said(row) : '' })
  }

  // The scored review: public work needs a passed one, kept in `reviews`.
  const scoring = version.steps.filter((s) => s.onlyFor === 'public')
  const seen = await publicOf(store, request, version, inputs, io)
  if (seen.public) {
    const scored = newest(live.filter((r) => scoring.some((s) => s.id === r.stepId) && ended(r) && !r.snapshot?.skipped))
    const kept = scored ? store.object('SELECT raw FROM reviews WHERE id = ?', `track-${scored.id}`) : null
    if (waivesReview && !(scored?.status === 'passed' && kept?.verdict === 'pass')) {
      failed.push({ what: `the scored review ${scored ? 'failed' : 'did not run'}`, said: scored ? said(scored) : '' })
    } else if (!scored || !kept) {
      // No score on this work at all: the review step starts by itself. A track with no review step cannot land it.
      if (scoring.length) return { refusal: `Not landed yet: the public will see this work (${seen.why}) and it has no scored review. The review starts now, by itself.`, why: 'review-missing', reviewStep: scoring[0].id }
      failed.push({ what: `the public will see this work (${seen.why}) and this track has no scored review`, said: '' })
    } else if (scored.status !== 'passed' || kept.verdict !== 'pass') {
      failed.push({ what: 'the scored review failed', said: said(scored) })
    }
  }
  if (!failed.length) return { refusal: '' }
  const what = failed.map((f) => f.what).join('; ')
  // A waiver covers the checks; the review only when it names it.
  const review = failed.some((f) => /scored review/.test(f.what))
  if (waiverText && (!review || waivesReview)) return { refusal: '', waiver: { by: ruling.jobCode || ruling.stepId, rowId: ruling.id, botId: ruling.botId || null, reason: waiverText, waived: what, ...(ownerYes ? { ownerYes: true } : {}) } }
  const detail = failed.map((f) => f.said).filter(Boolean).join('\n')
  return { refusal: `Not landed: ${what}. Only a ruling that says "WAIVER: what and why" lets it land as it is${review ? ', and it must name the review to cover it' : ''}.\n${detail}`.trim(), why: review ? 'review' : 'check' }
}

/** What kind of piece a set of public files is, for counting reviews: kit, release, page or work. */
export function pieceKind(files = []) {
  const all = files.join('\n').toLowerCase()
  if (/(^|\/)(kits?|store|store-listing|portal|capsules?|steam|trailer|press|screenshots)(\/|-|\.|$)/.test(all)) return 'kit'
  if (/release-notes|changelog/.test(all)) return 'release'
  if (/(^|\/)(site|web|pages|public|apps\/web)\//.test(all)) return 'page'
  return 'work'
}

/** The scored review's verdict, kept in the `reviews` table so the reviews can be counted (project, piece, verdict). */
function recordReview(store, request, trip, step, row, now) {
  if (row.snapshot?.skipped) return
  const job = row.jobId ? store.object('SELECT raw FROM jobs WHERE id = ?', row.jobId) : null
  store.put('reviews', {
    id: `track-${row.id}`, companyId: request.companyId, jobId: row.jobId || request.jobId, jobRef: request.jobCode || null, projectId: request.projectId || null, botId: job?.assigneeAgentId || row.botId || null,
    piece: { kind: row.public?.kind || 'work', title: request.title, commit: '' }, verdict: row.snapshot.verdict, note: '', marks: [], text: words(row.snapshot.findings || row.snapshot.leaves?.verdict, 4000), commentId: null,
    gate: null, cuts: [], source: 'track', tripId: trip.id, stepId: step.id, why: row.public?.why || '', createdAt: iso(now), by: 'track',
  })
}

/** One open card per request: a card still waiting is updated for the new question, never doubled; a repeat says so. */
function openCardFor(store, request, trip, asked, now) {
  const earlier = store.objects('SELECT raw FROM cards WHERE job_id = ?', request.jobId).filter((c) => c.payload?.tripId === trip.id && String(c.idempotencyKey || '').startsWith('trip-step:'))
  const titled = earlier.length ? { ...asked, title: `${asked.title} (asked ${earlier.length + 1} times)`.slice(0, 500) } : asked
  const open = earlier.find((c) => c.status === 'pending')
  if (!open) {
    const made = createCard(store, request.jobId, titled, { now, actor: ENGINE })
    if (earlier.length && made.asked !== earlier.length + 1) store.put('cards', { ...made, asked: earlier.length + 1 }, { position: store.row('SELECT position FROM cards WHERE id = ?', made.id).position })
    return made
  }
  const position = store.row('SELECT position FROM cards WHERE id = ?', open.id).position
  const card = { ...open, title: titled.title, summary: titled.summary, payload: titled.payload, idempotencyKey: titled.idempotencyKey, asked: earlier.length + 1, lastAskedAt: iso(now), updatedAt: iso(now) }
  // A new question starts its day again; the same question asked again keeps the clock it had.
  if (!open.owner || askText(card) !== askText(open)) card.owner = ownerOf(card, now)
  store.put('cards', card, { position })
  return card
}

const listOf = (value) => String(value || '').split(',').map((x) => x.trim()).filter(Boolean)

/**
 * Whether the public will see this work, decided from the project and the paths the commit touches, never from
 * whether the brief asked for a review: a project on the public list, a changed path under a public prefix, or a
 * brief carrying the public mark. When the changed files cannot be read, the work is treated as public.
 */
export async function publicOf(store, request, version, inputs, io) {
  const project = request.projectId ? store.row('SELECT name FROM projects WHERE id = ?', request.projectId)?.name || '' : ''
  if (project && listOf(inputs.public_projects).some((p) => p.toLowerCase() === project.toLowerCase())) return { public: true, why: `${project} is a public project` }
  const mark = String(inputs.public_mark || '').trim()
  if (mark && String(inputs.brief || '').includes(mark)) return { public: true, why: `the brief carries ${mark}` }
  const prefixes = listOf(inputs.public_paths)
  if (!prefixes.length) return { public: false, why: 'no public paths are set for this track' }
  const commit = commitIn(inputs.commit)
  const repo = String(inputs.repo || requestFolder(store, request) || '')
  const files = commit && repo ? await io.changedFiles(repo, commit, version.main) : null
  if (!files) return { public: true, why: 'the changed files could not be read, so it is scored to be safe' }
  // No files against main (the commit is already in main, or a merge commit): what it changes is unknown, so it is scored.
  if (!files.length) return { public: true, why: 'its changes could not be told apart from main, so it is scored to be safe' }
  const shown = files.filter((f) => prefixes.some((p) => f.startsWith(p) || f.includes(`/${p}`)))
  return shown.length ? { public: true, kind: pieceKind(shown), why: `it changes ${shown.slice(0, 3).join(', ')}${shown.length > 3 ? ` and ${shown.length - 3} more` : ''}` } : { public: false, why: 'nothing it changes is seen by the public' }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

function tailOf(logFile, stream, most = 1500) {
  let text = ''
  try {
    for (const line of fs.readFileSync(logFile, 'utf8').split('\n')) {
      if (!line) continue
      try { const entry = JSON.parse(line); if (entry.stream === stream) text += entry.chunk } catch { /* a cut line */ }
    }
  } catch { /* no log */ }
  return text.slice(-most).trim()
}

/**
 * What a bot left on its job for each name: a document with that key, or else a `NAME: value` line in
 * its last comment (the crew's reports end with `COMMIT: …`, `VERDICT: …`, `OUTCOME: MET`).
 */
export function botLeft(docs, lastComment = '') {
  const lines = new Map()
  for (const line of String(lastComment || '').split('\n')) {
    const found = /^\s*[*_`]*([A-Z][A-Z _-]{1,30}?)[*_`]*\s*:\s*(.+?)\s*$/.exec(line)
    if (found) lines.set(found[1].trim().toLowerCase().replace(/[ -]+/g, '_'), found[2].replace(/^[*_`]+\s*/, '').replace(/[*_`]+$/, '').trim())
  }
  return (name) => (docs.has(name) ? docs.get(name) : lines.get(name))
}

/** The outcome of a working step, or null while it is still going. */
async function pollStep(store, step, row, { io, now, trip, dataDir }) {
  if (step.kind === 'bot') {
    const job = store.object('SELECT raw FROM jobs WHERE id = ?', row.jobId)
    if (!job) return { verdict: 'fail', findings: 'The step\'s job is gone' }
    if (job.status === 'cancelled') return { verdict: 'fail', findings: `The step's job ${job.identifier} was cancelled` }
    // A bot that stopped and marked its job blocked, with no question waiting for the owner, has failed the step:
    // its last words are the findings, and the track's fail line decides what comes next.
    if (job.status === 'blocked' && !store.row("SELECT id FROM cards WHERE job_id = ? AND status = 'pending' LIMIT 1", job.id)) {
      const said = store.objects('SELECT raw FROM comments WHERE job_id = ? AND author_agent_id = ? ORDER BY position DESC LIMIT 1', job.id, job.assigneeAgentId || '')[0]?.body
      return { verdict: 'fail', leaves: {}, findings: words(said || `The step's job ${job.identifier} is blocked`, VALUE_CHARS) }
    }
    if (job.status !== 'done') {
      // A run that ended well without closing its job leaves the step waiting for ever (steps that read "working"
      // for hours with no run). Long after its last run it fails, and the track's fail line decides what is next.
      // A run that was held (a pace or a limit) did not end well: that job is waiting its turn, and is left alone.
      const live = store.row("SELECT id FROM runs WHERE job_id = ? AND status IN ('running', 'queued') LIMIT 1", job.id)
      const last = live ? null : store.row('SELECT status, finished_at AS at FROM runs WHERE job_id = ? ORDER BY COALESCE(finished_at, started_at) DESC LIMIT 1', job.id)
      // A job sent back for another round is idle from when it was sent back, not from its last round's run.
      if (last?.status !== 'succeeded' || !last.at) return null
      // A bot that ended its run to wait for something it started, or to ask the owner, did not leave the job open.
      // A wait protects for so long only; when it is over, the hours count from when it was last seen.
      if (waitList(dataDir).some((w) => w.issueId === job.id && now - w.startedAt * 1000 < GIVE_UP_MS)) {
        if (!(now - Date.parse(row.waitSeenAt) < 10 * 60_000)) putRow(store, { ...row, waitSeenAt: iso(now) }, now)
        return null
      }
      if (store.row("SELECT id FROM cards WHERE job_id = ? AND status = 'pending' LIMIT 1", job.id)) return null
      const idle = now - Math.max(Date.parse(last.at), Date.parse(row.startedAt) || 0)
      if (Math.min(idle, now - (Date.parse(row.waitSeenAt) || 0)) >= LEFT_OPEN_MS) return { verdict: 'fail', leaves: {}, findings: `The bot's last run on ${job.identifier} ended ${Math.round(idle / 3_600_000)} hours ago without closing the job: no OUTCOME was left` }
      return null
    }
    // On a job sent back, what the round before left is not this round's answer: only documents written since count.
    const docs = new Map(store.rows('SELECT jd.key AS key, d.body AS body, d.updated_at AS at FROM job_documents jd JOIN documents d ON d.id = jd.document_id WHERE jd.job_id = ?', job.id)
      .filter((d) => !row.sentBack || !d.at || d.at >= row.startedAt).map((d) => [d.key, d.body]))
    const last = store.objects('SELECT raw FROM comments WHERE job_id = ? AND author_agent_id = ? ORDER BY position DESC LIMIT 1', job.id, job.assigneeAgentId || '')[0]
    const left = botLeft(docs, last?.body)
    // The verdict: a PASS or FAIL it said, or else its report's OUTCOME (MET or NOT MET), or else a closed job passes
    // unless the step asks for a verdict.
    // A finding and no change, where the step may end so: the request stops with the finding as its reason.
    const finding = findingOf(step, trip?.inputs || {}, left)
    if (finding) return { verdict: 'stop', leaves: { outcome: finding.outcome, finding: finding.finding }, findings: `${finding.outcome}: ${finding.finding || 'no finding was written'}` }
    const said = left('verdict') || left('outcome')
    const read = said ? verdictOf(said) || 'fail' : step.ruling || step.leaves.includes('verdict') ? 'fail' : 'pass'
    // ASK OWNER and STOP are a ruler's answers; from any other step they are a fail.
    // A look before landing may reject the work (STOP); it never asks the owner.
    let verdict = ['ask', 'stop'].includes(read) && !step.ruling && !(step.landReview && read === 'stop') ? 'fail' : read
    // A check's finding blocks only with its proof (findings.mjs): a FAIL that proves none of its items is read as notes.
    // Only a FAIL the bot itself said (its verdict document or VERDICT line) is read so; a check that said no verdict
    // stays a fail, and the track's fail line decides.
    const saidFail = isCheck(step) && read === 'fail' && left('verdict') !== undefined && verdictOf(left('verdict')) === 'fail'
    const checked = saidFail ? String(docs.get('verdict') || last?.body || '') : ''
    const found = checked ? readFindings(/^\W*VERDICT:\W*FAIL\b/im.test(checked) ? checked : `VERDICT: FAIL\n${checked}`) : null
    if (found?.effective === 'notes') verdict = 'pass'
    const leaves = {}
    for (const name of step.leaves) { const value = left(name); if (value !== undefined && value !== '') leaves[name] = words(value, VALUE_CHARS) }
    // A report line often says more than the commit (`COMMIT: 1f7431e on its-branch`): the commit is its id.
    if (leaves.commit !== undefined) leaves.commit = commitIn(leaves.commit) || leaves.commit
    if (said) leaves.verdict = words(said, VALUE_CHARS)
    if (found?.effective === 'notes') leaves.notes = words(`${found.why}\n\n${checked}`, VALUE_CHARS)
    if (last?.body && step.leaves.includes('report') && !leaves.report) leaves.report = words(last.body, VALUE_CHARS)
    const place = store.object('SELECT raw FROM workspaces WHERE id = ? OR job_id = ? ORDER BY updated_at DESC LIMIT 1', job.executionWorkspaceId || '', job.id)
    if (place?.cwd && !leaves.workdir) leaves.workdir = place.cwd
    if (place?.branchName && !leaves.branch) leaves.branch = place.branchName
    // A commit it made but did not name: the head of its own branch, when that moved past where it started.
    if (step.leaves.includes('commit') && !leaves.commit && place?.branchName && io.head) {
      const head = await io.head(place.cwd).catch(() => '')
      if (head && !(place.baseRef && head.startsWith(place.baseRef))) leaves.commit = head
    }
    const missing = verdict === 'pass' ? step.leaves.filter((n) => n !== 'verdict' && n !== 'report' && leaves[n] === undefined) : []
    if (missing.length) return { verdict: 'fail', leaves, findings: `The step's job ${job.identifier} closed but did not leave ${missing.join(', ')}` }
    // Its closing CHANGE line, when it wrote one: NONE says the try kept no work (keptNothing).
    const change = left('change')
    const unchanged = change === undefined ? undefined : /^\W*NONE\b/i.test(String(change))
    // A ruling's waiver is its own line, in its verdict or its last words: kept with the try, never as a value of the trip.
    const waiver = step.ruling ? waiverIn(docs.get('waiver') ? `WAIVER: ${docs.get('waiver')}` : '') || waiverIn(docs.get('verdict')) || waiverIn(last?.body) : ''
    return { verdict, leaves, findings: verdict === 'fail' ? words(docs.get('verdict') || last?.body || said || `The job ${job.identifier} closed without a verdict`, VALUE_CHARS) : '', ...(waiver ? { waiver } : {}), ...(found?.effective === 'notes' ? { demoted: found.why } : {}), ...(unchanged === undefined ? {} : { unchanged }) }
  }
  if (step.kind === 'script') {
    const result = readJson(path.join(row.folder, 'result.json'))
    if (!result) {
      const pid = readJson(path.join(row.folder, 'pid.json'))?.keeper
      if (io.alive(pid) || now - Date.parse(row.startedAt) < LOST_AFTER_MS) return null
      return { verdict: 'fail', findings: 'The script\'s keeper stopped without leaving a result', error: 'lost' }
    }
    const out = readJson(path.join(row.folder, 'out.json')) || {}
    const said = out.verdict ? verdictOf(out.verdict) : null
    const verdict = result.timedOut || result.exitCode !== 0 ? 'fail' : said || 'pass'
    const leaves = {}
    const given = out.leaves && typeof out.leaves === 'object' ? out.leaves : {}
    for (const name of step.leaves) {
      const value = given[name] ?? out[name]
      if (value !== undefined && value !== null) leaves[name] = typeof value === 'string' ? words(value, VALUE_CHARS) : value
    }
    const stdout = tailOf(path.join(row.folder, 'log.ndjson'), 'stdout')
    const stderr = tailOf(path.join(row.folder, 'log.ndjson'), 'stderr')
    const findings = verdict === 'fail' ? words(out.findings || [result.timedOut ? `Stopped at its time limit of ${row.limitSec || step.timeoutSec} s.` : `Ended with code ${result.exitCode}.`, stderr, stdout].filter(Boolean).join('\n'), VALUE_CHARS) : ''
    return { verdict, leaves, findings, numbers: out.numbers && typeof out.numbers === 'object' ? out.numbers : {}, summary: words(out.summary || stdout, 2000), costUsd: Number(out.costUsd) || 0, exitCode: result.exitCode, ...(result.timedOut ? { error: 'timeout' } : {}), ...(verdict === 'fail' && waitOf(out.wait) ? { wait: waitOf(out.wait) } : {}) }
  }
  if (step.kind === 'gate') {
    const card = store.object('SELECT raw FROM cards WHERE id = ?', row.cardId)
    if (!card || card.status === 'pending') return null
    const { yes, no, findings = '' } = card.payload || {}
    if (card.status === 'accepted') {
      if (yes?.act === 'back') return { verdict: 'fail', leaves: {}, findings: findings || 'The owner sent it back at the gate', gate: { backTo: yes.backTo, ...(yes.base ? { base: yes.base } : {}) } }
      return { verdict: 'pass', leaves: {}, findings: '' }
    }
    const reason = card.result?.reason || ''
    if (no?.act === 'stop') return { verdict: 'fail', leaves: {}, findings: reason || 'The owner stopped it at the gate', gate: { stop: true } }
    if (no?.act === 'back' && no.backTo) return { verdict: 'fail', leaves: {}, findings: reason || 'Sent back at the look before landing', gate: { backTo: no.backTo } }
    return { verdict: 'fail', leaves: {}, findings: reason || 'The owner said no at the gate', gateNo: true }
  }
  const child = store.object('SELECT raw FROM trips WHERE id = ?', row.childTripId)
  if (!child) return { verdict: 'fail', findings: 'The inner trip is gone' }
  if (child.status === 'done') {
    const values = valuesOf(store, child)
    const leaves = {}
    for (const name of step.leaves) if (values[name] !== undefined) leaves[name] = values[name]
    return { verdict: 'pass', leaves, findings: '' }
  }
  if (child.status === 'stuck' || child.status === 'stopped') return { verdict: 'fail', findings: child.reason || `The inner track ${child.trackKey} stopped` }
  return null
}

/** Move a trip to a step: that step and every later one start fresh; what they left before is kept but no longer read. */
function goTo(store, trip, version, target, handoff, now) {
  const order = new Map(version.steps.map((s, n) => [s.id, n]))
  for (const row of rowsOf(store, trip.id)) {
    if (row.status !== 'stale' && row.status !== 'retried' && order.get(row.stepId) >= order.get(target)) letGo(store, row, now)
  }
  // A step that makes a commit goes on from the last one a passing try of it left, whoever sent the work back.
  const step = version.steps.find((s) => s.id === target)
  const base = !handoff.base && step?.leaves.includes('commit') ? baseOf(store, trip.id, target) : ''
  return { ...trip, current: target, handoff: { step: target, ...handoff, ...(base ? { base } : {}) } }
}

/** A try that will not be read any more: the job, card or inner trip still at work on it is let go of, and it is dropped. */
function letGo(store, row, now) {
  // A job still working on a step that starts over is let go of.
  if (row.status === 'working' && row.jobId) {
    const job = store.object('SELECT raw FROM jobs WHERE id = ?', row.jobId)
    if (job && !['done', 'cancelled'].includes(job.status)) patchJob(store, job.id, { status: 'cancelled' }, { now, actor: ENGINE })
  }
  if (row.status === 'working' && row.cardId) {
    const card = store.object('SELECT raw FROM cards WHERE id = ?', row.cardId)
    if (card?.status === 'pending') store.put('cards', { ...card, status: 'cancelled', result: { outcome: 'withdrawn' }, resolvedAt: iso(now), updatedAt: iso(now) }, { position: store.row('SELECT position FROM cards WHERE id = ?', card.id).position })
  }
  if (row.status === 'working' && row.childTripId) {
    const child = store.object('SELECT raw FROM trips WHERE id = ?', row.childTripId)
    if (child && MOVING.includes(child.status)) putTrip(store, { ...child, status: 'stopped', reason: 'Its step started over', endedAt: iso(now) }, now)
  }
  putRow(store, { ...row, status: 'stale', staleAt: iso(now) }, now)
}

/**
 * A trip that stops: what is still at work or waiting is let go of; every try that ended keeps what it left, so a
 * replay from a later step reads it and nothing before that step runs again.
 */
function letGoOfAll(store, trip, now) {
  for (const row of rowsOf(store, trip.id)) if (row.status === 'working' || row.status === 'waiting') letGo(store, row, now)
}

/** A trip that ends here: every step at work is let go of, the request is stopped, and the reason is kept. */
function stopped(store, trip, version, reason, now) {
  letGoOfAll(store, trip, now)
  if (!trip.parentTripId) putRequest(store, { ...requestOr404(store, trip.requestId), status: 'stopped' }, now)
  return { ...trip, current: trip.current, handoff: null, status: 'stopped', reason: words(reason, 500), endedAt: iso(now) }
}

/**
 * A try whose closing line says CHANGE: NONE kept nothing: the commit it names is the one it was given, not work. Only
 * the last CHANGE line counts (a report may quote the round before): the one read when the try closed, else the report's.
 */
const keptNothing = (row) => row.snapshot?.unchanged ?? /^NONE$/i.test([...String(row.snapshot?.leaves?.report || '').matchAll(/^\W*CHANGE:\W*(\w+)/gim)].at(-1)?.[1] || '')

/**
 * The last commit a step's tries left: a passing try first, then a failed or stale one; '' when none left one. A try
 * that changed nothing left none. `since` counts only the tries made after that time.
 */
function commitLeft(store, tripId, stepId, since = '') {
  const tries = store.objects('SELECT raw FROM trip_steps WHERE trip_id = ? AND step_id = ? ORDER BY created_at DESC, try_number DESC', tripId, stepId)
    .filter((row) => !keptNothing(row) && String(row.createdAt || '') > since)
  for (const row of tries) if (row.snapshot?.verdict === 'pass' && commitIn(row.snapshot?.leaves?.commit)) return commitIn(row.snapshot.leaves.commit)
  for (const row of tries) if (['failed', 'stale'].includes(row.status) && commitIn(row.snapshot?.leaves?.commit)) return commitIn(row.snapshot.leaves.commit)
  return ''
}

/**
 * The newest ruling on a step's work (its fail line leads back to the step) that names a commit for it: `{ sha, at }`,
 * else null. A PASS names the commit it passed (rulingCommit): a review that then sends that work back goes on from
 * it, though the try that made it left no commit. A FAIL names the start on a line of its own ("Start from commit
 * 43a1b9d1").
 */
function ruledStart(store, tripId, stepId) {
  const trip = store.object('SELECT raw FROM trips WHERE id = ?', tripId)
  const version = trip && versionOf(store, trip.trackId, trip.version)
  const rulings = new Set((version?.steps || []).filter((s) => s.ruling && version.lines.some((l) => l.from === s.id && l.to === stepId && (l.on === 'fail' || l.on === 'always'))).map((s) => s.id))
  for (const row of rulings.size ? rowsOf(store, tripId).reverse() : []) {
    if (!rulings.has(row.stepId)) continue
    const verdict = row.snapshot?.leaves?.verdict
    let sha = rulingCommit(verdict)
    if (!sha && verdictOf(verdict) === 'fail') {
      const said = `${row.snapshot.findings || ''}\n${verdict}`
      sha = [...said.matchAll(/^start from commit [`*]*([0-9a-f]{7,40})\b/gim)].map((m) => m[1]).find((word) => /\d/.test(word))
    }
    if (sha) return { sha, at: String(row.createdAt || '') }
  }
  return null
}

/**
 * The commit the next round of a step goes on from: the one the newest ruling on it named, until a later try leaves
 * work of its own; else the newest passing try's commit, else the newest commit any
 * try left (a build that reported NOT MET still holds the work its fix round continues; cut from main, the round
 * starts without it). A commit the repository lacks is handled where the branch is cut: it falls back to
 * main and the bot is told.
 */
export function baseOf(store, tripId, stepId) {
  const ruled = ruledStart(store, tripId, stepId)
  const left = commitLeft(store, tripId, stepId, ruled?.at)
  if (left || ruled) return left || ruled.sha
  const tries = store.objects('SELECT raw FROM trip_steps WHERE trip_id = ? AND step_id = ? ORDER BY created_at DESC, try_number DESC', tripId, stepId)
  // A round that stopped before it made a commit leaves none: the next round goes on from the commit that round
  // was itself told to start from, never from the main line.
  for (const row of tries) {
    const job = row.jobId && store.object('SELECT raw FROM jobs WHERE id = ?', row.jobId)
    if (job?.startFrom) return job.startFrom
  }
  return ''
}

/**
 * How often a step was tried toward the cap on tries. A ruling that decided (a verdict of its own, not a failed script or a
 * cancelled job) opens a new budget for the other steps: its plan is a fresh start, so the rounds before it do not count against
 * them (the ruling's own tries still count, or a ruling that keeps saying PASS to a refused landing would loop). Without this a
 * trip whose builds were cancelled five times stayed stuck after the ruling had named what to do.
 */
function triesOf(store, trip, version, stepId) {
  const rulings = new Set(version.steps.filter((s) => s.ruling).map((s) => s.id))
  let since = ''
  for (const row of rowsOf(store, trip.id)) {
    // A ruling's own tries are never reset by itself: a ruling that keeps saying PASS to a refused landing stops at the cap.
    if (row.stepId !== stepId && rulings.has(row.stepId) && row.snapshot?.leaves?.verdict && verdictOf(row.snapshot.leaves.verdict) && String(row.createdAt || '') > since) since = String(row.createdAt)
  }
  return store.objects("SELECT raw FROM trip_steps WHERE trip_id = ? AND step_id = ? AND status != 'retried'", trip.id, stepId).filter((r) => String(r.createdAt || '') > since).length
}

/**
 * The build step a ruling that passed a brief starts, or '' when the ruling was not about a brief: the
 * newest failed try before this ruling was a step that leaves (or is named for) the brief, no commit
 * stands or is named by the ruling, and a bot step after it makes the commit. Passing a brief starts
 * its build; passing a build keeps the pass line, which hands its commit on (valuesOf).
 */
function briefBuildAfter(store, trip, version, row) {
  if (valuesOf(store, trip).commit) return ''
  const rows = rowsOf(store, trip.id)
  const at = rows.findIndex((r) => r.id === row.id)
  if (at < 0) return ''
  const stepOf = (id) => version.steps.find((s) => s.id === id)
  let ruled = null
  for (let n = at - 1; n >= 0; n--) {
    const before = rows[n]
    if (before.status !== 'failed' || stepOf(before.stepId)?.ruling) continue
    ruled = stepOf(before.stepId)
    break
  }
  if (!ruled || !((ruled.leaves || []).includes('brief') || /brief/i.test(ruled.id))) return ''
  return version.steps.slice(version.steps.indexOf(ruled) + 1).find((s) => s.kind === 'bot' && (s.leaves || []).includes('commit'))?.id || ''
}

/** Where a step's outcome sends the trip, and the trip after it. */
function route(store, trip, version, step, row, outcome, now) {
  const lines = version.lines.filter((l) => l.from === step.id)
  // A ruler's STOP ends the request here, with his words as the reason.
  if (outcome === 'stop') return stopped(store, trip, version, row.snapshot?.findings || row.snapshot?.leaves?.verdict || `${step.title} stopped it`, now)
  // ASK OWNER takes its own line when the track has one; otherwise it is a fail.
  if (outcome === 'ask' && !lines.some((l) => l.on === 'ask')) outcome = 'fail'
  // The land guard refused: a missing review starts by itself; anything else is the ruling's, never the owner's.
  // Either is tried as often as a step may be, and then the trip is stuck with the reason.
  const refused = step.kind === 'script' ? row.snapshot?.refused : null
  if (refused) {
    const reason = row.snapshot.findings || 'Not landed'
    const target = version.steps.find((s) => s.id === refused.reviewStep)?.id || version.steps.find((s) => s.ruling)?.id
    if (!target) return { ...trip, status: 'stuck', reason: words(reason, 500) }
    const tries = triesOf(store, trip, version, target)
    if (tries >= (Number(version.maxTries) || MAX_TRIES)) return { ...trip, status: 'stuck', reason: words(`${reason.split('\n')[0]} "${target}" was already tried ${tries} times.`, 500) }
    return goTo(store, trip, version, target, refused.reviewStep === target ? {} : { findings: reason }, now)
  }
  // A ruling that passed a brief starts the build: its pass line (to the review, on the crew track)
  // assumes work already exists, and nothing has been built yet.
  if (step.ruling && outcome === 'pass') {
    const build = briefBuildAfter(store, trip, version, row)
    if (build) return goTo(store, trip, version, build, {}, now)
  }
  const line = lines.find((l) => l.on === outcome) || lines.find((l) => l.on === 'always')
  const order = version.steps.map((s) => s.id)
  // The owner's answer at a gate that could not go on: back to the step that makes the change, or stop.
  const gate = step.kind === 'gate' ? row.snapshot?.gate : null
  if (gate?.stop) return stopped(store, trip, version, row.snapshot.findings || 'Stopped by the owner at the gate', now)
  if (gate?.backTo && order.includes(gate.backTo)) {
    const said = row.snapshot?.findings || ''
    return goTo(store, trip, version, gate.backTo, { findings: said, note: said, ...(gate.base ? { base: gate.base } : {}) }, now)
  }
  if (!line) {
    if (outcome === 'pass') return { ...trip, ended: true }
    // A gate's "no" with no fail line: the work goes back to the step before the gate.
    if (step.kind === 'gate' && order.indexOf(step.id) > 0) return goTo(store, trip, version, order[order.indexOf(step.id) - 1], { findings: row.snapshot?.findings || '', note: row.snapshot?.findings || '' }, now)
    return { ...trip, status: 'stuck', reason: `Step "${step.id}" failed and has nothing after it` }
  }
  const findings = row.snapshot?.findings || ''
  // Going back to a step tried as often as a trip may: the trip stops trying and waits for a person.
  if (outcome === 'fail' && order.indexOf(line.to) <= order.indexOf(step.id)) {
    const most = Number(version.maxTries) || MAX_TRIES
    const tries = triesOf(store, trip, version, line.to)
    if (tries >= most) return { ...trip, status: 'stuck', reason: words(`"${line.to}" was tried ${tries} times and "${step.id}" still failed: ${findings}`, 500) }
  }
  const back = outcome === 'fail' && order.indexOf(line.to) <= order.indexOf(step.id) && line.rounds
  if (!back) return goTo(store, trip, version, line.to, outcome === 'fail' ? { findings } : {}, now)
  const key = `${line.from}>${line.to}`
  const taken = trip.rounds?.[key] || 0
  // The work the round continues: the last commit a passing try of the step being redone left (a try that
  // failed or stopped may name a commit that holds nothing new).
  const before = baseOf(store, trip.id, line.to)
  // A ruler whose own rounds back are used has already decided twice: the request stops instead of asking him again.
  if (taken >= line.rounds && line.then === step.id) return stopped(store, trip, version, `${step.title} sent it back ${line.rounds} time${line.rounds === 1 ? "" : "s"} and it still failed: ${findings}`.slice(0, 500), now)
  if (taken < line.rounds) return goTo(store, { ...trip, rounds: { ...trip.rounds, [key]: taken + 1 } }, version, line.to, { findings, ...(before ? { base: before } : {}) }, now)
  return goTo(store, trip, version, line.then, { findings: `${findings}\n\n(${line.rounds} round${line.rounds === 1 ? '' : 's'} back to "${line.to}" used; this step decides.)`.trim() }, now)
}

/** The end of a trip: the request is finished, or waits for its change to be in main. */
async function endTrip(store, trip, version, { io, now }) {
  if (trip.parentTripId) return { ...trip, status: 'done', endedAt: iso(now) }
  const request = requestOr404(store, trip.requestId)
  if (version.delivers === 'nothing') return finish(store, trip, request, now)
  const values = valuesOf(store, trip)
  if (!values.commit) return { ...trip, status: 'stuck', reason: 'The track ended but no step left a commit: a request that delivers a change is finished only when its commit is in main' }
  return checkMain(store, { ...trip, status: 'not-in-main', commit: String(values.commit), repo: String(values.repo || requestFolder(store, request) || ''), ...(PR_URL.test(String(values.pr || '')) ? { pr: String(values.pr) } : {}) }, request, version, { io, now })
}

async function checkMain(store, trip, request, version, { io, now }) {
  if (!trip.repo) return { ...trip, status: 'stuck', reason: 'The project has no folder to look for its main branch in' }
  const there = await io.inMain(trip.repo, trip.commit, version.main)
  if (there === true) return finish(store, trip, request, now)
  // Delivered as a pull request: it is finished when the pull request is merged, whichever way GitHub merged it.
  if (trip.pr && io.prMerged && !(now - (Date.parse(trip.prCheckedAt || '') || 0) < PR_LOOK_MS)) {
    if (await io.prMerged(trip.pr) === true) return finish(store, trip, request, now)
    trip = { ...trip, prCheckedAt: iso(now) }
  }
  if (request.status !== 'not-in-main') putRequest(store, { ...request, status: 'not-in-main' }, now)
  return { ...trip, status: 'not-in-main', checkedAt: iso(now), reason: there === false ? `Commit ${trip.commit.slice(0, 12)} is not in ${version.main} yet` : `git could not say whether ${trip.commit.slice(0, 12)} is in ${version.main}` }
}

function finish(store, trip, request, now) {
  putRequest(store, { ...request, status: 'done', finishedAt: iso(now) }, now)
  // Earlier rounds of a step that makes a commit were replaced by the round that landed: their jobs are closed as
  // superseded, so a "done, not in main" measure does not list them. Their branches are left as they are.
  const kept = new Set(rowsOf(store, trip.id).filter((r) => r.status !== 'stale' && r.jobId).map((r) => r.jobId))
  for (const row of rowsOf(store, trip.id)) {
    if (row.status !== 'stale' || !row.jobId || kept.has(row.jobId)) continue
    const step = versionOf(store, trip.trackId, trip.version)?.steps.find((s) => s.id === row.stepId)
    const old = store.object('SELECT raw FROM jobs WHERE id = ?', row.jobId)
    if (!step?.leaves.includes('commit') || old?.status !== 'done') continue
    if (effectOf(store, `${row.id}:superseded`)) continue
    keepEffect(store, `${row.id}:superseded`, { tripId: trip.id, rowId: row.id, kind: 'comment', result: { jobId: old.id } }, now)
    addComment(store, old.id, { body: `Superseded: a later round of this request landed in ${trip.commit ? `main (${String(trip.commit).slice(0, 12)})` : 'main'}. This round's branch is kept as it is.` }, { now, actor: ENGINE, quiet: true })
    patchJob(store, old.id, { status: 'cancelled' }, { now, actor: ENGINE })
  }
  const job = store.object('SELECT raw FROM jobs WHERE id = ?', request.jobId)
  if (job && !['done', 'cancelled'].includes(job.status)) patchJob(store, job.id, { status: 'done' }, { now, actor: ENGINE })
  return { ...trip, status: 'done', reason: '', endedAt: iso(now) }
}

/**
 * One move of one trip. Returns true when it moved and may move again at once (a step ended and the
 * next one can start), false when it waits.
 */
async function moveTrip(store, tripId, ctx) {
  const { now } = ctx
  let trip = tripOr404(store, tripId)
  const version = versionOf(store, trip.trackId, trip.version)
  if (trip.status === 'not-in-main') {
    // Looked at again once a minute: a landing script merges on its own time.
    if (trip.checkedAt && now - Date.parse(trip.checkedAt) < 60_000) return false
    putTrip(store, await checkMain(store, trip, requestOr404(store, trip.requestId), version, ctx), now)
    return false
  }
  if (trip.status === 'stuck' && /\bneeds .* and nothing left it/.test(trip.reason || '')) {
    // Stuck for a missing need: when a ruling has since named the commit (or anything else it lacked), it goes on by itself.
    const wanted = version.steps.find((s) => s.id === trip.current)
    const values = wanted ? valuesOf(store, trip) : {}
    const row = wanted && latestRow(store, trip.id, wanted.id)
    if (!wanted || !row || wanted.needs.some((n) => values[n] === undefined && row.inputs?.[n] === undefined)) return false
    putTrip(store, { ...trip, status: 'running', reason: '', endedAt: null }, now)
    journal(store, { tripId: trip.id, stepId: wanted.id }, 'resumed', { from: 'stuck', note: 'what the step needed has been left since' }, now)
    trip = tripOr404(store, tripId)
  }
  if (trip.status !== 'running') return false
  const request = requestOr404(store, trip.requestId)
  const step = version.steps.find((s) => s.id === trip.current)
  let row = latestRow(store, trip.id, step.id)
  if (!row) {
    const tries = store.row("SELECT COUNT(*) AS n FROM trip_steps WHERE trip_id = ? AND step_id = ? AND status != 'retried'", trip.id, step.id).n
    const handed = trip.handoff?.step === step.id ? trip.handoff : {}
    const inputs = {}
    for (const name of HANDED) if (handed[name]) inputs[name] = words(handed[name], VALUE_CHARS)
    row = { id: randomUUID(), tripId: trip.id, requestId: request.id, stepId: step.id, kind: step.kind, title: step.title, try: tries + 1, status: 'waiting', inputs, snapshot: null, createdAt: iso(now) }
    putRow(store, row, now)
    putTrip(store, { ...trip, handoff: null }, now)
    trip = tripOr404(store, trip.id)
  }
  if (row.status === 'waiting') {
    // A try that is a retry waits out its backoff.
    if (row.notBefore && Date.parse(row.notBefore) > now) return false
    // The owner's Pace is at Stop: no new step starts (a script's keeper or a bot's wake); it waits as it is and starts when Stop lifts.
    if (ctx.stopped) return false
    const values = valuesOf(store, trip)
    const missing = step.needs.filter((n) => values[n] === undefined && row.inputs?.[n] === undefined)
    if (missing.length) {
      putTrip(store, { ...trip, status: 'stuck', reason: `Step "${step.id}" needs ${missing.join(', ')}, and nothing left it` }, now)
      return false
    }
    const started = await startStep(store, trip, request, version, step, row, values, ctx)
    if (started.stuck) {
      putRow(store, { ...row, status: 'failed', snapshot: { verdict: 'fail', findings: started.stuck, leaves: {} }, finishedAt: iso(now) }, now)
      putTrip(store, { ...trip, status: 'stuck', reason: started.stuck }, now)
      return false
    }
    putRow(store, started, now)
    // A refusal is a state of the trip, with its reason, until the work does land; a waiver it lands on is kept.
    const refusal = started.snapshot?.refused ? { step: step.id, why: started.snapshot.refused.why, reason: words(started.snapshot.findings, 2000), at: iso(now), count: (trip.refusal?.count || 0) + 1 } : null
    if (refusal) {
      putTrip(store, { ...trip, refusal, refusals: (trip.refusals || 0) + 1 }, now)
      note(store, 'trip.land_refused', { type: 'issue', id: request.jobId }, ENGINE, { tripId: trip.id, why: refusal.why }, now)
    } else if (started.waiver || (trip.refusal && started.status === 'working' && step.id === trip.refusal.step)) {
      const waiver = started.waiver ? { ...started.waiver, step: step.id, at: iso(now) } : null
      putTrip(store, { ...trip, refusal: null, ...(waiver ? { waivers: [...(trip.waivers || []), waiver] } : {}) }, now)
      if (waiver) note(store, 'trip.waived', { type: 'issue', id: request.jobId }, ENGINE, { tripId: trip.id, by: waiver.by, reason: waiver.reason, waived: waiver.waived }, now)
    }
    // Looked at again at once: a short script may already have ended.
    return true
  }
  if (row.status === 'working') {
    const result = await pollStep(store, step, row, { ...ctx, trip })
    if (!result) return false
    const snapshot = { verdict: result.verdict, leaves: result.leaves || {}, findings: result.findings || '', numbers: result.numbers || {}, summary: result.summary || '', costUsd: result.costUsd || 0, ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}), ...(result.error ? { error: result.error } : {}), ...(result.gate ? { gate: result.gate } : {}), ...(result.waiver ? { waiver: result.waiver } : {}), ...(result.demoted ? { demoted: result.demoted } : {}), ...(result.unchanged === undefined ? {} : { unchanged: result.unchanged }), ...(result.wait ? { wait: result.wait } : {}) }
    row = { ...row, status: result.verdict === 'pass' ? 'passed' : 'failed', snapshot, finishedAt: iso(now) }
    if (step.kind === 'script' && row.folder) takeScriptEffects(store, path.join(path.dirname(row.folder), 'effects.json'), { tripId: trip.id, rowId: row.id }, now)
    // A failure the step's retry rule covers is tried again after its backoff, as the same round, before any line is taken.
    // A script that said "not now" (step-wait.mjs: the project's folder was in the way) is tried again later too; past
    // its waits the failure goes to the ruling, not to the builder.
    const wait = row.status === 'failed' ? stepWait(row, now) : null
    if (wait?.refused) row = { ...row, snapshot: { ...row.snapshot, refused: wait.refused, findings: `${row.snapshot.findings}\n\n${wait.note}`.trim() } }
    const again = wait?.again || (row.status === 'failed' ? retryAfter(version, step, row, now) : null)
    if (again) {
      putRow(store, { ...row, status: 'retried', retry: { attempt: again.attempt, waitSec: again.waitSec } }, now)
      putRow(store, { id: randomUUID(), tripId: trip.id, requestId: request.id, stepId: step.id, kind: step.kind, title: step.title, try: row.try, attempt: again.attempt, notBefore: again.notBefore, status: 'waiting', inputs: row.inputs || {}, snapshot: null, createdAt: iso(now) }, now)
      if (wait?.again) putTrip(store, { ...trip, reason: wait.reason, waits: { step: step.id, why: row.snapshot.wait.why, files: row.snapshot.wait.files, tests: row.snapshot.wait.tests, since: trip.waits?.since || iso(now), tries: (trip.waits?.tries || 0) + 1 } }, now)
      return false
    }
    if (trip.waits) trip = { ...trip, waits: null, reason: '' }
    putRow(store, row, now)
    if (step.onlyFor === 'public') recordReview(store, request, trip, step, row, now)
  }
  // The step has ended (now, or before a restart came between): take its line.
  const outcome = row.status === 'passed' ? 'pass' : step.ruling && ['ask', 'stop'].includes(row.snapshot?.verdict) ? row.snapshot.verdict : (step.landReview || step.endsWithFinding) && row.snapshot?.verdict === 'stop' ? 'stop' : 'fail'
  let next = route(store, trip, version, step, row, outcome, now)
  if (next.ended) { delete next.ended; next = await endTrip(store, next, version, ctx) }
  putTrip(store, next, now)
  return next.status === 'running'
}

/**
 * The engine's turn for tracks: every moving trip is moved as far as it can go now. Inner trips are
 * moved before the trips that wait on them.
 */
export async function tickTracks(store, { dataDir, io = trackIo, now = Date.now(), stopped = false } = {}) {
  ensureBuiltIns(store, { now })
  const report = { moved: [], stuck: [], settled: settleLeftovers(store, { now }) }
  const trips = store.rows(`SELECT id FROM trips WHERE status IN (${MOVING.map(() => '?').join(', ')}) OR (status = 'stuck' AND raw LIKE '%nothing left it%') ORDER BY parent_trip_id IS NULL, created_at`, ...MOVING)
  for (const { id } of trips) {
    try {
      for (let n = 0; n < 12; n++) if (!(await moveTrip(store, id, { dataDir, io, now, stopped }))) break
    } catch (err) {
      const trip = store.object('SELECT raw FROM trips WHERE id = ?', id)
      if (trip) putTrip(store, { ...trip, status: 'stuck', reason: `The engine could not move this trip: ${String(err?.message || err).slice(0, 300)}` }, now)
    }
    const after = store.object('SELECT raw FROM trips WHERE id = ?', id)
    report.moved.push({ id, status: after?.status, current: after?.current })
    if (after?.status === 'stuck') report.stuck.push({ id, reason: after.reason })
  }
  return report
}

/**
 * What a track leaves open, closed on every turn, so no job stays "in progress" or "blocked" for work that has
 * moved on (otherwise most open jobs have no run going):
 *
 *   a round that ended (passed, failed or started over) whose job is still open: closed, cancelled, with why
 *   a request whose trip is stuck: its job blocked, with the reason, once
 *   a request whose trip was stopped: its job cancelled, with the reason
 *   a request whose own job was cancelled while its trip still runs: the trip stopped
 *   a request whose trip is stuck or paused and whose own job was closed since: the trip stopped
 *
 * Returns the codes of the jobs it closed. Nothing it closes had a bot at work on it: a step at work is a
 * working row, which it does not touch.
 */
export function settleLeftovers(store, { now = Date.now() } = {}) {
  const settled = []
  const ended = store.objects("SELECT ts.raw AS raw FROM trip_steps ts JOIN jobs j ON j.id = ts.job_id WHERE ts.status IN ('passed', 'failed', 'stale', 'retried') AND j.status NOT IN ('done', 'cancelled')")
  for (const row of ended) {
    const job = store.object('SELECT raw FROM jobs WHERE id = ?', row.jobId)
    if (!job || ['done', 'cancelled'].includes(job.status)) continue
    // A job sent back for another round is at work again under a newer try: it is not left over.
    if (store.row("SELECT id FROM trip_steps WHERE job_id = ? AND status IN ('working', 'waiting') LIMIT 1", job.id)) continue
    const why = row.status === 'passed' ? 'its round passed' : row.status === 'retried' ? 'the step is being tried again' : row.status === 'stale' ? 'the work went back to an earlier step' : `its round ended NOT MET${row.snapshot?.findings ? `: ${words(String(row.snapshot.findings).split('\n')[0], 300)}` : ''}`
    addComment(store, job.id, { body: `Closed by the track: ${why}. The track goes on in a later round or step; this job holds nothing more to do.` }, { now, actor: ENGINE, quiet: true })
    patchJob(store, job.id, { status: 'cancelled' }, { now, actor: ENGINE })
    settled.push(job.identifier)
  }
  // A request whose own job was cancelled has nothing left to deliver: its trip stops, and the step jobs it holds close.
  for (const trip of store.objects("SELECT t.raw AS raw FROM trips t WHERE t.status = 'running' AND t.parent_trip_id IS NULL")) {
    const request = store.object('SELECT raw FROM requests WHERE id = ?', trip.requestId)
    const job = request && store.object('SELECT raw FROM jobs WHERE id = ?', request.jobId)
    if (!job || job.status !== 'cancelled') continue
    const version = versionOf(store, trip.trackId, trip.version)
    putTrip(store, stopped(store, trip, version, `The request's job ${job.identifier} was cancelled`, now), now)
    settled.push(job.identifier)
  }
  // A held trip (stuck or paused) whose own job was closed since, by a bot, a ruling or the owner, has nothing left to
  // deliver: it ends there, so the Work list stops showing it as held up (otherwise rows under Blocked
  // pile up for trips whose jobs were done or cancelled long ago).
  for (const trip of store.objects("SELECT t.raw AS raw FROM trips t WHERE t.status IN ('stuck', 'paused') AND t.parent_trip_id IS NULL")) {
    const request = store.object('SELECT raw FROM requests WHERE id = ?', trip.requestId)
    const job = request && store.object('SELECT raw FROM jobs WHERE id = ?', request.jobId)
    if (!job || !['done', 'cancelled'].includes(job.status)) continue
    const version = versionOf(store, trip.trackId, trip.version)
    const how = job.status === 'done' ? 'closed as done' : 'cancelled'
    putTrip(store, stopped(store, trip, version, `Its job ${job.identifier} was ${how} while the track was ${trip.status}: the track ends there`, now), now)
    settled.push(job.identifier)
  }
  const done = store.objects("SELECT t.raw AS raw FROM trips t WHERE t.status IN ('stuck', 'stopped') AND t.parent_trip_id IS NULL")
  for (const trip of done) {
    const request = store.object('SELECT raw FROM requests WHERE id = ?', trip.requestId)
    const job = request && store.object('SELECT raw FROM jobs WHERE id = ?', request.jobId)
    if (!job || ['done', 'cancelled'].includes(job.status)) continue
    if (trip.status === 'stuck' && job.status === 'blocked') continue
    const reason = words(trip.reason || (trip.status === 'stuck' ? 'The track cannot go on' : 'The track was stopped'), 500)
    addComment(store, job.id, { body: trip.status === 'stuck' ? `Blocked: the track cannot go on. ${reason}` : `Closed: the track was stopped. ${reason}` }, { now, actor: ENGINE, quiet: true })
    patchJob(store, job.id, { status: trip.status === 'stuck' ? 'blocked' : 'cancelled' }, { now, actor: ENGINE })
    settled.push(job.identifier)
  }
  return settled
}

// ── the owner's hands on a trip ──────────────────────────────────────────────────────

const OPEN_AGAIN = ['done', 'stuck', 'stopped', 'not-in-main']

export function pauseTrip(store, tripId, { now = Date.now(), actor } = {}) {
  ownerOrScript(actor, 'pauses a trip')
  const trip = tripOr404(store, tripId)
  if (trip.status !== 'running') throw new Refused(409, `This trip is ${trip.status}, not running`)
  putTrip(store, { ...trip, status: 'paused', pausedAt: iso(now) }, now)
  return tripOr404(store, tripId)
}

export function resumeTrip(store, tripId, { now = Date.now(), actor } = {}) {
  ownerOrScript(actor, 'resumes a trip')
  const trip = tripOr404(store, tripId)
  if (trip.status !== 'paused') throw new Refused(409, `This trip is ${trip.status}, not paused`)
  putTrip(store, { ...trip, status: 'running', pausedAt: null }, now)
  return tripOr404(store, tripId)
}

export function stopTrip(store, tripId, { now = Date.now(), actor, reason = '' } = {}) {
  ownerOnly(actor, 'stops a trip')
  const trip = tripOr404(store, tripId)
  if (['done', 'stopped'].includes(trip.status)) throw new Refused(409, `This trip is already ${trip.status}`)
  // Every step still working is let go of and nothing starts again; what the steps that ended left is kept for a replay.
  letGoOfAll(store, trip, now)
  putTrip(store, { ...trip, current: trip.current, handoff: null, status: 'stopped', reason: words(reason, 500) || 'Stopped by the owner', endedAt: iso(now) }, now)
  if (!trip.parentTripId) {
    const request = requestOr404(store, trip.requestId)
    putRequest(store, { ...request, status: 'stopped' }, now)
  }
  return tripOr404(store, tripId)
}

/**
 * Run a trip again from a step, keeping every snapshot before it: the step and those after it start
 * fresh, with the owner's note when there is one. A finished or stuck trip opens again.
 */
export function rerunTrip(store, tripId, body = {}, { now = Date.now(), actor } = {}) {
  ownerOrScript(actor, 'reruns a trip')
  const trip = tripOr404(store, tripId)
  const version = versionOf(store, trip.trackId, trip.version)
  const step = version.steps.find((s) => s.id === body.step)
  if (!step) throw new Refused(400, `Say which step to run again: ${version.steps.map((s) => s.id).join(', ')}`)
  const said = words(body.note, VALUE_CHARS)
  const reopened = OPEN_AGAIN.includes(trip.status) || trip.status === 'paused'
  // `findings` come with a gate that is asked again: its card says what failed, as it did the first time.
  const found = words(body.findings, VALUE_CHARS)
  const next = goTo(store, trip, version, step.id, { ...(said ? { note: said } : {}), ...(found ? { findings: found } : {}) }, now)
  putTrip(store, { ...next, status: 'running', reason: '', endedAt: null, pausedAt: null, reruns: (trip.reruns || 0) + 1 }, now)
  journal(store, { tripId: trip.id, stepId: step.id }, 'replayed', { from: trip.status, note: said || '', by: actor?.agent ? { agent: actor.agent } : { user: actor?.user || '' } }, now)
  if (reopened && !trip.parentTripId) {
    const request = requestOr404(store, trip.requestId)
    if (request.status !== 'working') putRequest(store, { ...request, status: 'working', finishedAt: null }, now)
    const job = store.object('SELECT raw FROM jobs WHERE id = ?', request.jobId)
    if (job && ['done', 'cancelled', 'blocked'].includes(job.status)) patchJob(store, job.id, { status: 'in_progress' }, { now, actor: ENGINE })
  }
  return tripOr404(store, tripId)
}

/**
 * Replay a request from a step: its newest trip runs again from there (a failed, stuck or stopped one opens again),
 * keeping what every step before it left, so nothing before it runs or is paid for again, and no side effect of a
 * step before it is had twice. Named by the request, or by its job (LH-12).
 */
export function replayRequest(store, ref, body = {}, ctx = {}) {
  const request = store.object('SELECT raw FROM requests WHERE id = ?', ref)
    || store.object('SELECT r.raw AS raw FROM requests r JOIN jobs j ON j.id = r.job_id WHERE j.id = ? OR j.identifier = ? ORDER BY r.created_at DESC LIMIT 1', ref, ref)
  if (!request) throw new Refused(404, 'Request not found')
  const trip = store.objects('SELECT raw FROM trips WHERE request_id = ? AND parent_trip_id IS NULL ORDER BY created_at DESC LIMIT 1', request.id)[0]
  if (!trip) throw new Refused(409, 'This request has no trip to replay')
  return rerunTrip(store, trip.id, body, ctx)
}

/**
 * The owner at a gate: approve it; send the work back to an earlier step with a note; or add context
 * and run the step before the gate again. Only the owner answers a gate.
 */
export function answerGate(store, tripId, body = {}, { now = Date.now(), actor } = {}) {
  ownerOnly(actor, 'answers a gate')
  const trip = tripOr404(store, tripId)
  const version = versionOf(store, trip.trackId, trip.version)
  const step = version.steps.find((s) => s.id === trip.current)
  const row = step && latestRow(store, trip.id, step.id)
  if (!step || step.kind !== 'gate' || row?.status !== 'working') throw new Refused(409, 'This trip is not waiting at a gate')
  const request = requestOr404(store, trip.requestId)
  const order = version.steps.map((s) => s.id)
  let action = String(body.action || '')
  // Comments on lines of the change go with the work as part of the note.
  if (Array.isArray(body.comments) && body.comments.length) body = { ...body, note: commentsNote(body.comments, body.note) }
  if (action === 'stop') {
    // Reject: the request stops here and nothing is merged.
    const said = words(body.note, VALUE_CHARS).trim() || 'Rejected at the gate'
    settleCard(store, request.jobId, row.cardId, 'reject', { reason: said }, { now, actor })
    putRow(store, { ...row, status: 'failed', snapshot: { verdict: 'fail', leaves: {}, findings: said, gate: { stop: true } }, finishedAt: iso(now) }, now)
    putTrip(store, stopped(store, tripOr404(store, tripId), version, said, now), now)
    return tripOr404(store, tripId)
  }
  if (action === 'approve' || (action === 'answer' && body.yes === true)) {
    settleCard(store, request.jobId, row.cardId, 'accept', {}, { now, actor })
    return tripOr404(store, tripId)
  }
  // The card's own answers, as its buttons say them: a no that stops the request needs no note.
  if (action === 'answer') {
    const card = store.object('SELECT raw FROM cards WHERE id = ?', row.cardId)
    if (card?.payload?.no?.act === 'stop') {
      settleCard(store, request.jobId, row.cardId, 'reject', { reason: words(body.note, VALUE_CHARS).trim() }, { now, actor })
      return tripOr404(store, tripId)
    }
    body = { ...body, action: 'context' }
    action = 'context'
  }
  if (action !== 'back' && action !== 'context') throw new Refused(400, 'At a gate: approve, answer (yes or no, as the card says), back (to a step, with a note or line comments), context (a note, and the step before the gate runs again) or stop (reject it)')
  const said = words(body.note, VALUE_CHARS).trim()
  if (!said) throw new Refused(400, 'Say what to change: a note goes with the work')
  // At the look before landing, "back" with no step named goes to the step that made the work, as its card says.
  const backTo = step.landReview ? store.object('SELECT raw FROM cards WHERE id = ?', row.cardId)?.payload?.no?.backTo : ''
  const to = action === 'context' ? body.to || order[order.indexOf(step.id) - 1] : body.to || backTo
  if (!order.includes(to) || order.indexOf(to) >= order.indexOf(step.id)) throw new Refused(400, `Send the work back to a step before the gate: ${order.slice(0, order.indexOf(step.id)).join(', ') || 'there is none'}`)
  settleCard(store, request.jobId, row.cardId, 'reject', { reason: said }, { now, actor })
  putRow(store, { ...row, status: 'failed', snapshot: { verdict: 'fail', leaves: {}, findings: said, sentBackTo: to, ...(/^[\w-]{1,80}$/.test(String(body.reviewId || '')) ? { reviewId: String(body.reviewId) } : {}) }, finishedAt: iso(now) }, now)
  // Work sent back from a look at the change goes back as findings, so the builder carries on in its own job and branch.
  const next = goTo(store, tripOr404(store, tripId), version, to, step.landReview && action === 'back' ? { findings: said } : { note: said }, now)
  putTrip(store, { ...next, status: 'running' }, now)
  return tripOr404(store, tripId)
}

// ── reading ───────────────────────────────────────────────────────────────────────

const trackShown = (store, track, version = track.version) => ({ ...track, current: versionOf(store, track.id, version) })

export const listTracks = (store, companyId) => {
  ensureBuiltIns(store)
  return store.objects("SELECT raw FROM tracks WHERE company_id = ? AND status = 'active' ORDER BY key", companyId).map((t) => trackShown(store, t))
}

export function getTrack(store, ref, query = {}) {
  const track = store.object('SELECT raw FROM tracks WHERE id = ?', ref) || store.object('SELECT raw FROM tracks WHERE key = ?', ref)
  if (!track) throw new Refused(404, 'Track not found')
  const version = Number(query.version) || track.version
  if (!versionOf(store, track.id, version)) throw new Refused(404, 'That version of the track does not exist')
  return { ...trackShown(store, track, version), versions: store.rows('SELECT version, created_at AS createdAt FROM track_versions WHERE track_id = ? ORDER BY version', track.id) }
}

/** A trip as the run view draws it: each step with its newest try, earlier tries, and cost. */
export function tripView(store, tripId) {
  const trip = tripOr404(store, tripId)
  const version = versionOf(store, trip.trackId, trip.version)
  const rows = rowsOf(store, trip.id).map((row) => ({ ...row, cost: costOfRow(store, row) }))
  const steps = version.steps.map((step) => {
    const tries = rows.filter((r) => r.stepId === step.id)
    const live = tries.filter((r) => r.status !== 'stale' && r.status !== 'retried').at(-1) || null
    return { ...step, state: live?.status || (trip.current === step.id && trip.status === 'running' ? 'waiting' : 'not-started'), latest: live, tries, cost: tries.reduce((sum, r) => addCost(sum, r.cost), { ...ZERO }) }
  })
  const children = store.rows('SELECT id FROM trips WHERE parent_trip_id = ?', trip.id).map((r) => r.id)
  return { ...trip, track: { id: trip.trackId, key: trip.trackKey, version: trip.version, title: version.title, delivers: version.delivers, main: version.main, lines: version.lines }, steps, cost: costOfTrip(store, trip.id), innerTrips: children }
}

/**
 * What a look at the whole change needs (docs/diff-review.md): the commit, the project's folder and main line to
 * compare it in, the brief, and what each check said on this work. The diff itself is read by the service with git.
 */
export function tripWork(store, tripId) {
  const trip = tripOr404(store, tripId)
  const version = versionOf(store, trip.trackId, trip.version)
  const request = requestOr404(store, trip.requestId)
  const values = valuesOf(store, trip)
  const rows = rowsOf(store, trip.id).filter((r) => r.status !== 'stale')
  const newest = (id) => rows.filter((r) => r.stepId === id).at(-1) || null
  const step = version.steps.find((s) => s.id === trip.current)
  const waiting = trip.status === 'running' && step?.kind === 'gate' && newest(step.id)?.status === 'working' ? newest(step.id) : null
  // The checks on the work: scripts that do not make or land it (tests, lints), and the bots that judge it.
  const checks = version.steps.filter((s) => (s.kind === 'script' ? !landsWork(s) && !s.leaves.includes('commit') : s.kind === 'bot' && (isCheck(s) || s.onlyFor === 'public' || s.landReview))).map((s) => {
    const row = newest(s.id)
    const snap = row?.snapshot || {}
    return { id: s.id, title: s.title, kind: s.kind, state: row ? (snap.skipped ? 'skipped' : row.status) : 'not-started', summary: words(snap.summary, 2000), findings: words(snap.findings, 4000), verdict: words(snap.leaves?.verdict, 2000), exitCode: snap.exitCode ?? null, job: row?.jobCode || '' }
  })
  return {
    tripId: trip.id, status: trip.status, title: request.title, job: request.jobCode || '', jobId: request.jobId, projectId: request.projectId || '',
    folder: requestFolder(store, request), main: version.main || 'main', commit: commitIn(values.commit), brief: words(values.brief || request.words || '', VALUE_CHARS),
    // Work sent back from here goes to the step that made it: the last one before the gate that leaves a commit.
    gate: waiting ? { step: step.id, title: step.title, landReview: Boolean(step.landReview), cardId: waiting.cardId || '', backTo: version.steps.slice(0, version.steps.indexOf(step)).filter((s) => s.leaves.includes('commit')).at(-1)?.id || '' } : null,
    checks,
  }
}

const requestShown = (store, request) => {
  const trips = store.objects('SELECT raw FROM trips WHERE request_id = ? AND parent_trip_id IS NULL ORDER BY created_at', request.id)
  const trip = trips.at(-1) || null
  const version = trip ? versionOf(store, trip.trackId, trip.version) : null
  const step = version?.steps.find((s) => s.id === trip.current)
  // Who is on the step now: the bot its job went to. A script, a gate or a track inside names nobody.
  const live = trip && step?.kind === 'bot' ? store.objects('SELECT raw FROM trip_steps WHERE trip_id = ? AND step_id = ? ORDER BY created_at DESC, try_number DESC LIMIT 1', trip.id, step.id)[0] : null
  const job = live?.jobId && live.status !== 'stale' ? store.object('SELECT raw FROM jobs WHERE id = ?', live.jobId) : null
  // Whether a run is going on that job this minute: a step given to a bot that has not started is waiting, not worked on.
  const running = Boolean(job && store.row("SELECT id FROM runs WHERE job_id = ? AND status IN ('running', 'queued') LIMIT 1", job.id))
  return { ...request, cost: costOfRequest(store, request.id), trip: trip ? { id: trip.id, status: trip.status, current: trip.current, currentTitle: step?.title || '', currentKind: step?.kind || '', currentBotId: job?.assigneeAgentId || '', currentRunning: running, currentRuling: Boolean(step?.ruling), reason: trip.reason || '', refusal: trip.refusal || null, rounds: trip.rounds || {} } : null }
}

export function listRequests(store, companyId, query = {}) {
  const where = ['company_id = ?']
  const params = [companyId]
  if (query.status) { where.push('status = ?'); params.push(String(query.status)) }
  if (query.projectId) { where.push('project_id = ?'); params.push(String(query.projectId)) }
  const most = Math.min(500, Math.max(1, Number(query.limit) || 100))
  return store.objects(`SELECT raw FROM requests WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT ${most}`, ...params).map((r) => requestShown(store, r))
}

export function getRequest(store, ref) {
  const request = store.object('SELECT raw FROM requests WHERE id = ?', ref)
    || store.object('SELECT r.raw AS raw FROM requests r JOIN jobs j ON j.id = r.job_id WHERE j.id = ? OR j.identifier = ? ORDER BY r.created_at DESC LIMIT 1', ref, ref)
  if (!request) throw new Refused(404, 'Request not found')
  const trips = store.rows('SELECT id FROM trips WHERE request_id = ? AND parent_trip_id IS NULL ORDER BY created_at', request.id).map((t) => tripView(store, t.id))
  return { ...requestShown(store, request), trips }
}

// ── the API ───────────────────────────────────────────────────────────────────────

const one = '([^/]+)'
const route_ = (method, pattern, act) => [method, new RegExp(`^${pattern}$`), act]

/** The paths that change tracks, requests and trips: (store, parts, body, ctx) → [status, answer]. */
export const TRACK_WRITES = [
  route_('POST', `/companies/${one}/tracks`, (s, p, b, c) => [201, saveTrack(s, p[0], b, c)]),
  route_('POST', `/companies/${one}/requests`, (s, p, b, c) => [201, startRequest(s, p[0], b, c)]),
  route_('POST', `/trips/${one}/pause`, (s, p, b, c) => [200, pauseTrip(s, p[0], c)]),
  route_('POST', `/trips/${one}/resume`, (s, p, b, c) => [200, resumeTrip(s, p[0], c)]),
  route_('POST', `/trips/${one}/stop`, (s, p, b, c) => [200, stopTrip(s, p[0], { ...c, reason: b.reason })]),
  route_('POST', `/trips/${one}/rerun`, (s, p, b, c) => [200, rerunTrip(s, p[0], b, c)]),
  route_('POST', `/requests/${one}/replay`, (s, p, b, c) => [200, replayRequest(s, p[0], b, c)]),
  route_('POST', `/trips/${one}/gate`, (s, p, b, c) => [200, answerGate(s, p[0], b, c)]),
]

const READS = [
  [`/companies/${one}/tracks`, (s, p) => listTracks(s, p[0])],
  [`/tracks/${one}`, (s, p, q) => getTrack(s, p[0], q)],
  [`/companies/${one}/requests`, (s, p, q) => listRequests(s, p[0], q)],
  [`/requests/${one}`, (s, p) => getRequest(s, p[0])],
  [`/trips/${one}`, (s, p) => tripView(s, p[0])],
  // The step journal and the side effects a trip had, by key (journal.mjs).
  [`/trips/${one}/journal`, (s, p) => ({ journal: journalOf(s, p[0]), effects: effectsOf(s, p[0]) })],
  [`/trips/${one}/work`, (s, p) => tripWork(s, p[0])],
].map(([pattern, act]) => [new RegExp(`^${pattern}$`), act])

/** The answer for a track path, or null when it is not one. */
export function readTracks(store, where, query = {}) {
  for (const [pattern, act] of READS) {
    const match = pattern.exec(where)
    if (match) return { status: 200, body: act(store, match.slice(1).map((part) => decodeURIComponent(part)), query) }
  }
  return null
}
