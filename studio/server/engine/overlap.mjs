/**
 * Two jobs that will change the same files: the one that starts later waits for the first to be in main, and then
 * starts from the new main. Without it, both are cut from the same main, both pass their checks, and the second
 * one to land does not merge. (docs/overlap.md has the measurement this is weighed against.)
 *
 * What a job will change is guessed before it starts, with no model:
 *
 *   likely   its brief names the file: a path in backticks, or on a FILES / AREA / TOUCHES / CHANGE EXPECTED line. A file the brief
 *            says to leave alone ("do not change `x`") is not counted.
 *   maybe    at least half of the finished jobs of its kind in the repository changed the file (its kind is its
 *            title with the codes and numbers taken out: "Check LH-12: ..." and "Check LH-40: ..." are one kind).
 *            On the record this was right for one file in five, so it never holds a job at the default confidence.
 *   nothing  its kind has changed no file so far (a check, a ruling): at least seven in ten of them left none
 *   sure     only for a job that has started: the file is changed in its folder already
 *
 * A file that many jobs of the repository change (a scorecard, a changelog, a list every job adds a line to) is
 * left out: holding on it would run the whole project one job at a time, and the cure for such a file is to merge
 * it by rule or keep it out of branches. The yard can name more of them (`shared`).
 *
 * The rule, asked once in the runner's tick for a wake that would otherwise start (`overlapHold`): a job that has
 * no folder yet (its first run: only then does waiting give it a newer main) waits when a file it will change, at
 * the confidence the settings name or better, is also claimed by a job under way in the same repository. Under way
 * means a run is going on it, or its last run ended less than `landMinutes` ago and its branch is not in main yet.
 * The wait ends when that job's work is in main, when it is closed, or after `waitMinutes` in all, whichever comes
 * first; a job that has waited its limit is never held again. Never held: a critical job, a landing step (its
 * title matches `never`), a job told which commit to start from (a fix round carries on from its own work), the
 * owner's chats, and a job whose brief names nothing. A job never waits for its own work: a check, a fix round or
 * a ruling of the job under way, or another step of the same request. A held wake stays queued: no run is made,
 * nothing is booked as failed, and the wakes behind it start in their order.
 *
 * The job says why it waits (`overlapWait: { since, on, path, sure, why }`), and the record keeps a line when a wait
 * starts and ends. What every finished job really changed is written on it (`changed`), with how many of the files
 * guessed for it were right, so the guess is scored on the yard's own work.
 *
 * Settings, in config/runs.json:  "overlap": { "on": false, "waitMinutes": 45, "landMinutes": 30,
 *   "confidence": "likely", "never": "^(Land|Merge)\\b", "shared": [], "off": [], "watch": true }
 * `on: false` (the default) holds nothing but still watches: it writes down what it would have held, so the health
 * page can say what switching it on would do. `off` lists projects (by name) the rule never holds in.
 */
import fs from 'node:fs'
import path from 'node:path'
import { rootOfJob } from './projects.mjs'
import { YARD_FOLDER } from './names.mjs'
import { note } from './write.mjs'

export const OVERLAP = { on: false, watch: true, waitMinutes: 45, landMinutes: 30, confidence: 'likely', recheckSec: 20, never: '^(Land|Merge)\\b', shared: [], off: [] }
/** How sure a guess is, weakest first. */
export const LEVELS = ['maybe', 'likely', 'sure']
const rank = (level) => LEVELS.indexOf(level)
const ENGINE = { user: 'engine:overlap' }
const MINUTE = 60_000
const iso = (ms) => new Date(ms).toISOString()

/** The limits in force: the owner's over the defaults. */
export function overlapSettings(settings = {}) {
  const own = settings?.overlap && typeof settings.overlap === 'object' ? settings.overlap : {}
  const minutes = (value, fallback) => (Number.isFinite(Number(value)) && Number(value) >= 0 && value !== '' && value !== null ? Number(value) : fallback)
  let never = null
  try { never = new RegExp(typeof own.never === 'string' ? own.never : OVERLAP.never, 'i') } catch { never = new RegExp(OVERLAP.never, 'i') }
  return {
    on: own.on === true, watch: own.watch !== false,
    waitMinutes: minutes(own.waitMinutes, OVERLAP.waitMinutes), landMinutes: minutes(own.landMinutes, OVERLAP.landMinutes),
    confidence: LEVELS.includes(own.confidence) ? own.confidence : OVERLAP.confidence,
    recheckSec: minutes(own.recheckSec, OVERLAP.recheckSec), never,
    shared: Array.isArray(own.shared) ? own.shared.map(String) : [], off: Array.isArray(own.off) ? own.off.map((n) => String(n).toLowerCase()) : [],
  }
}

// ── what kind of file, what kind of job ─────────────────────────────────────────────

/** What kind of file a path is, as far as a merge cares. */
export function kindOfFile(file) {
  const name = String(file || '').split('/').at(-1).toLowerCase()
  if (/^(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|cargo\.lock|poetry\.lock|uv\.lock|composer\.lock|gemfile\.lock)$/.test(name)) return 'lock file'
  if (/golden|snapshot|\.snap$|\.min\.(js|css)$|\.generated\.|^generated|\.map$/.test(name) || /(^|\/)(dist|build|generated|__snapshots__)\//.test(file)) return 'made from the code'
  if (/^(changelog|decisions|progress|scorecard|ledger|lessons|state|status|todo|journal|log|notes|history|index)\b[^/]*\.(md|json|jsonl|txt|csv|ya?ml)$/.test(name) || /\.(jsonl|csv|log)$/.test(name)) return 'a list every job adds to'
  if (/\.(test|spec)\.[a-z]+$|(^|\/)(tests?|__tests__)\//.test(file) || /^test_.*\.py$/.test(name)) return 'test'
  if (/\.(md|txt|rst)$/.test(name)) return 'document'
  if (/\.(json|ya?ml|toml|ini|cfg|tscn|tres|godot)$/.test(name)) return 'settings or data'
  if (/\.(png|jpe?g|webp|gif|glb|gltf|ogg|wav|mp3|blend|ttf|woff2?)$/.test(name)) return 'asset'
  return 'source'
}

/** A job's kind: its title with the codes and numbers taken out, cut to its head and its step ("check #", "game · build (round #)"). */
export function kindOfJob(title) {
  const plain = String(title || '').replace(/\b[A-Z]{2,6}-\d+\b/g, '#').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().toLowerCase()
  const step = plain.includes(' · ') ? ` · ${plain.split(' · ').at(-1)}` : ''
  const head = plain.split(' · ')[0]
  return `${head.includes(':') ? head.split(':')[0] : head.split(' ').slice(0, 3).join(' ')}${step}`.slice(0, 80)
}

// ── the files a brief names ─────────────────────────────────────────────────────────

const SCRATCH = new Set(['tmp', 'temp', 'node_modules', '.git', YARD_FOLDER])
const LEAVE = /\b(?:do not|don't|never|must not|may not|without|not to|no need to)\s+(?:\w+\s+){0,3}?(?:chang|touch|edit|modif|alter|rewrit|mov|delet|remov|regenerat)/i
const NAMED_LINE = /^[ \t]*(?:[-*][ \t]*)?(?:FILES?|AREA|TOUCHES|CHANGE EXPECTED)[ \t]*:[ \t]*(.+)$/gim

/** A word from a brief as a file of the repository, or '' when it is not one. */
function fileIn(word, root, exists) {
  let p = String(word || '').trim().replace(/^["'(<[]+|[)"'>\],;:.]+$/g, '').replace(/:\d+(?::\d+)?$/, '').replace(/#L?\d+.*$/, '')
  if (!p || p.length > 200 || /\s/.test(p) || /[*?$|<>{}=\\]|:\/\//.test(p) || /^[-~@]/.test(p)) return ''
  if (path.isAbsolute(p)) {
    if (!root) return ''
    const under = path.relative(root, p)
    if (!under || under.startsWith('..') || path.isAbsolute(under)) return ''
    // A path into a job's own folder names the same file of the repository.
    p = under.split(path.sep).join('/').replace(new RegExp(`^${YARD_FOLDER.replace('.', '\\.')}/worktrees/[^/]+/`), '')
  }
  p = p.replace(/^\.\//, '')
  if (!p || p.startsWith('../') || p.endsWith('/') || SCRATCH.has(p.split('/')[0])) return ''
  // A path, or a name with an ending: a bare word in backticks (`commit`, `report`) is a name for something else.
  const ending = /\.[A-Za-z]\w{0,7}$/.test(p)
  if (!p.includes('/') && !ending) return ''
  if (!root) return ending && p.includes('/') ? p : ''
  const full = path.join(root, p)
  // A file that is there; or one to be made, in a folder that is there. A name that is nowhere is not guessed at.
  if (exists(full) === 'file') return p
  if (ending && p.includes('/') && exists(path.dirname(full)) === 'folder') return p
  return ''
}
const onDisk = (p) => { try { const s = fs.statSync(p); return s.isFile() ? 'file' : s.isDirectory() ? 'folder' : '' } catch { return '' } }

/**
 * The files a brief names, in the order it names them: paths in backticks (a span that is one path, not a command),
 * and the paths on a FILES / AREA / TOUCHES / CHANGE EXPECTED line. A file named in a clause that says to leave it alone is left out.
 */
export function filesNamed(text, { root = '', exists = onDisk } = {}) {
  const words = String(text || '')
  const out = []
  const add = (word, at) => {
    const file = fileIn(word, root, exists)
    if (!file || out.includes(file)) return
    // The clause the name stands in: from the last full stop, line break or semicolon before it.
    const before = words.slice(Math.max(0, at - 240), at)
    const clause = before.slice(Math.max(before.lastIndexOf('. '), before.lastIndexOf('\n'), before.lastIndexOf(';')) + 1)
    if (!LEAVE.test(clause)) out.push(file)
  }
  for (const m of words.matchAll(/`([^`\n]{2,200})`/g)) add(m[1], m.index)
  for (const m of words.matchAll(NAMED_LINE)) for (const word of m[1].split(/[\s,]+/)) add(word.replace(/`/g, ''), m.index + m[0].indexOf(m[1]))
  return out
}

// ── what the jobs of a repository changed before ────────────────────────────────────

const seenKey = (root) => `overlap:seen:${root}`
const MOST_FILES = 150
/** What finished jobs of a repository changed: { all: { n, files }, kinds: { kind: { n, files } } }, counts of jobs. */
export function seenIn(store, root) {
  try { const got = JSON.parse(store.meta(seenKey(root)) || '{}'); return { all: got.all || { n: 0, files: {} }, kinds: got.kinds || {} } } catch { return { all: { n: 0, files: {} }, kinds: {} } }
}
/** Add one finished job's files to what its repository has seen. Counts are halved when they grow old, so the guess follows the work. */
export function addSeen(seen, kind, files) {
  for (const tally of [seen.all, (seen.kinds[kind] ||= { n: 0, files: {} })]) {
    tally.n += 1
    if (!files.length) tally.none = (tally.none || 0) + 1
    for (const f of files.slice(0, 60)) tally.files[f] = (tally.files[f] || 0) + 1
    if (tally.n > 60) { tally.n = Math.round(tally.n / 2); tally.none = Math.floor((tally.none || 0) / 2); for (const f of Object.keys(tally.files)) { tally.files[f] = Math.floor(tally.files[f] / 2); if (!tally.files[f]) delete tally.files[f] } }
    const names = Object.keys(tally.files)
    if (names.length > MOST_FILES) for (const f of names.sort((a, b) => tally.files[a] - tally.files[b]).slice(0, names.length - MOST_FILES)) delete tally.files[f]
  }
  return seen
}
/** A kind of job that changes no file (a check, a ruling, a report): at least seven in ten of the finished ones left none. */
export const changesNothing = (seen, kind) => { const alike = seen.kinds[kind]; return Boolean(alike && alike.n >= 4 && (alike.none || 0) / alike.n >= 0.7) }
/** A file so many of the repository's jobs change that holding on it would run them one at a time; or one the yard names. */
export function isShared(file, seen, named = []) {
  if (named.some((s) => s === file || (s.endsWith('/') && file.startsWith(s)) || (s.startsWith('*.') && file.endsWith(s.slice(1))))) return true
  const wrote = seen.all.n - (seen.all.none || 0)
  return wrote >= 20 && (seen.all.files[file] || 0) / wrote >= 0.15
}

/**
 * What a job is expected to change: `[{ path, sure, from }]`, the surest first. `from` is 'brief' or 'alike'.
 * `seen` is what the repository's finished jobs changed (seenIn); shared files are left out.
 */
export function predict(job, { root = '', seen = { all: { n: 0, files: {} }, kinds: {} }, shared = [], exists = onDisk } = {}) {
  const found = new Map()
  const kind = kindOfJob(job.title)
  // A kind of job that has changed no file so far is not expected to: its brief names files to read.
  if (changesNothing(seen, kind)) return { kind, files: [] }
  for (const file of filesNamed(`${job.title || ''}\n${job.description || ''}`, { root, exists })) found.set(file, { path: file, sure: 'likely', from: 'brief' })
  const alike = seen.kinds[kind]
  const wrote = alike ? alike.n - (alike.none || 0) : 0
  if (wrote >= 4) {
    for (const [file, n] of Object.entries(alike.files)) {
      const share = n / wrote
      if (share >= 0.5 && !found.has(file)) found.set(file, { path: file, sure: 'maybe', from: 'alike' })
    }
  }
  const files = [...found.values()].filter((f) => !isShared(f.path, seen, shared)).sort((a, b) => rank(b.sure) - rank(a.sure)).slice(0, 80)
  return { kind, files }
}

/** The surest file two claims share, or null: `{ path, sure }`, as sure as the less sure side. */
export function overlapOf(mine, theirs, least = 'maybe') {
  const other = new Map(theirs.map((f) => [f.path, f]))
  let best = null
  for (const f of mine) {
    const o = other.get(f.path)
    if (!o) continue
    const sure = rank(f.sure) <= rank(o.sure) ? f.sure : o.sure
    if (rank(sure) >= rank(least) && (!best || rank(sure) > rank(best.sure))) best = { path: f.path, sure }
  }
  return best
}

// ── the repositories ────────────────────────────────────────────────────────────────

/** The repository a job is worked in: where its folder was cut from, else its project's folder. */
function rootOf(store, job, space = spaceOf(store, job)) {
  const mark = `${path.sep}${YARD_FOLDER}${path.sep}worktrees${path.sep}`
  if (space?.cwd?.includes(mark)) return path.resolve(space.cwd.slice(0, space.cwd.indexOf(mark)))
  const root = rootOfJob(store, job)
  return root ? path.resolve(root) : ''
}
const spaceOf = (store, job) => (job?.executionWorkspaceId ? store.object('SELECT raw FROM workspaces WHERE id = ?', job.executionWorkspaceId) : null)
const lines = (out) => String(out || '').split('\n').map((l) => l.trim()).filter(Boolean)
const quiet = (promise, fallback) => promise.then((v) => v, () => fallback)

/** The files changed so far in a job's folder against where it left the main line, kept or not; null when git cannot say. */
async function changedSoFar(io, root, space) {
  if (!space?.cwd || !space.branchName || !fs.existsSync(space.cwd)) return null
  const head = await quiet(io.git(root, ['rev-parse', 'HEAD']), '')
  const base = head ? await quiet(io.git(space.cwd, ['merge-base', 'HEAD', head]), '') : ''
  return base ? quiet(io.git(space.cwd, ['diff', '--name-only', base]).then(lines), null) : null
}
/** The files a job's own commits changed, read from its branch (so it can be asked after the folder is gone, and after it landed). */
async function changedByBranch(io, root, space) {
  if (!space?.branchName || !space.baseRef) return null
  return quiet(io.git(root, ['log', '--no-merges', '--first-parent', '--name-only', '--format=', `${space.baseRef}..${space.branchName}`]).then((out) => [...new Set(lines(out))]), null)
}
/** Is the job's work in the main line (true), not yet (false), or is its branch gone (null)? */
async function inMain(io, root, space) {
  if (!space?.branchName) return null
  if (!(await quiet(io.git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${space.branchName}`]), ''))) return null
  return quiet(io.git(root, ['merge-base', '--is-ancestor', space.branchName, 'HEAD']).then(() => true), false)
}

// ── what finished jobs changed, and how right the guess was ─────────────────────────

const states = new WeakMap()   // per store: what was asked lately, so a tick does not ask git the same thing every few seconds
const stateOf = (store) => { if (!states.has(store)) states.set(store, { notedAt: -Infinity, held: new Map(), claims: new Map() }); return states.get(store) }

/**
 * Write on each job whose run ended since the last look what it changed (`changed: { files, n, at }`), score the
 * guess made for it, and count its files into what its repository has seen. A few jobs a turn, oldest first.
 */
export async function noteChanged(store, { io, now = Date.now(), most = 6 } = {}) {
  const from = store.meta('overlap:noted') || iso(now - 6 * 60 * MINUTE)
  const ended = store.rows("SELECT job_id AS id, MAX(finished_at) AS at FROM runs WHERE finished_at > ? AND finished_at <= ? AND job_id IS NOT NULL GROUP BY job_id ORDER BY at LIMIT ?", from, iso(now), most)
  for (const row of ended) {
    const job = store.object('SELECT raw FROM jobs WHERE id = ?', row.id)
    const space = job && !job.conversationAgentId ? spaceOf(store, job) : null
    const root = space?.strategyType === 'git_worktree' ? rootOf(store, job, space) : ''
    const files = root && fs.existsSync(root) ? await changedByBranch(io, root, space) : null
    if (files) {
      const fresh = store.object('SELECT raw FROM jobs WHERE id = ?', row.id)
      // A job is scored, and counted into what its repository has seen, once: when it is done.
      const first = fresh.status === 'done' && !fresh.changed?.scored
      const next = { ...fresh, changed: { files: files.slice(0, 300), n: files.length, at: row.at, ...(first || fresh.changed?.scored ? { scored: true } : {}) } }
      if (fresh.touches?.files) next.touches = { ...fresh.touches, right: fresh.touches.files.filter((f) => files.includes(f.path)).length }
      // Was a wait (or a wait it would have had) right: did it change a file the job it waited for changed too?
      const wait = fresh.overlapWait
      if (first && wait?.onId) {
        const theirs = store.object('SELECT raw FROM jobs WHERE id = ?', wait.onId)?.changed?.files
        if (theirs) next.overlapWait = { ...wait, right: files.some((f) => theirs.includes(f)) }
      }
      store.put('jobs', next)
      if (first) store.setMeta(seenKey(root), JSON.stringify(addSeen(seenIn(store, root), kindOfJob(fresh.title), files)))
      if (first && (next.touches || next.overlapWait)) note(store, 'job.files_noted', { type: 'issue', id: row.id }, ENGINE, { changed: files.length, guessed: next.touches?.files?.length || 0, right: next.touches?.right ?? null, waited: Boolean(wait), held: Boolean(wait && !wait.would), waitRight: next.overlapWait?.right ?? null }, now)
    }
    store.setMeta('overlap:noted', row.at)
  }
  return ended.length
}

// ── the rule ────────────────────────────────────────────────────────────────────────

/** What a job under way claims: what is changed in its folder already (sure), then what was guessed for it. */
async function claimOf(store, other, root, { io, now, seen, set, live }) {
  const state = stateOf(store)
  const kept = state.claims.get(other.id)
  if (kept && now - kept.at < 60_000 && now >= kept.at) return kept.files
  const space = spaceOf(store, other)
  const changed = live ? await changedSoFar(io, root, space) : other.changed?.files || await changedByBranch(io, root, space)
  const files = new Map((other.touches?.files || predict(other, { root, seen, shared: set.shared }).files).map((f) => [f.path, f]))
  for (const f of changed || []) if (!isShared(f, seen, set.shared)) files.set(f, { path: f, sure: 'sure', from: 'changed' })
  const out = [...files.values()]
  state.claims.set(other.id, { at: now, files: out })
  return out
}

/** The jobs under way in a repository, other than this one: a run is going, or one ended lately and the work is not in main yet. */
function underWay(store, root, job, set, now) {
  const live = new Set(store.rows("SELECT DISTINCT job_id AS id FROM runs WHERE status IN ('running', 'queued') AND job_id IS NOT NULL").map((r) => r.id))
  const lately = set.landMinutes > 0 ? store.rows('SELECT DISTINCT job_id AS id FROM runs WHERE finished_at >= ? AND job_id IS NOT NULL', iso(now - set.landMinutes * MINUTE)).map((r) => r.id) : []
  const out = []
  for (const id of new Set([...live, ...lately])) {
    if (id === job.id) continue
    const other = store.object('SELECT raw FROM jobs WHERE id = ?', id)
    if (!other || other.conversationAgentId || other.status === 'cancelled' || sameWork(job, other) || rootOf(store, other) !== root) continue
    out.push({ other, live: live.has(id) })
  }
  // The one that started first is the one waited for.
  return out.sort((a, b) => String(a.other.startedAt || '').localeCompare(String(b.other.startedAt || '')))
}

/**
 * Two jobs on the same piece of work: one names the other (a check of LH-12, a fix of it), one is the other's
 * parent, or both are steps of one request. Neither waits for the other: a check held until its build is in main
 * would hold the build out of main.
 */
export function sameWork(a, b) {
  if (!a || !b) return false
  if ((a.parentId && (a.parentId === b.parentId || a.parentId === b.id)) || (b.parentId && b.parentId === a.id)) return true
  const names = (job, code) => Boolean(code) && new RegExp(`\\b${String(code).replace(/[^\w-]/g, '')}\\b`).test(`${job.title || ''}\n${job.description || ''}`)
  return names(a, b.identifier) || names(b, a.identifier)
}

const waited = (wait, now) => (wait?.before || 0) + (wait?.since && !wait.until ? Math.max(0, now - Date.parse(wait.since)) : 0)

/** End a wait that is open: the job keeps how long it waited in all, and how the wait ended. */
function endWait(store, job, how, now) {
  const wait = job.overlapWait
  if (!wait || wait.until || wait.would) return
  const fresh = store.object('SELECT raw FROM jobs WHERE id = ?', job.id)
  store.put('jobs', { ...fresh, overlapWait: { ...wait, before: waited(wait, now), until: iso(now), ended: how } })
  note(store, 'job.wait_ended', { type: 'issue', id: job.id }, ENGINE, { on: wait.on, path: wait.path, minutes: Math.round(waited(wait, now) / MINUTE), how }, now)
}

/**
 * Why this wake does not start now, or '' when the rule does not hold it. Called once in the runner's tick, for a
 * wake that would otherwise start. `ctx`: `{ settings, io, now, report }` (the run settings, the runner's io, the
 * tick's report). Writes the wait on the job when it starts, changes or ends.
 */
export async function overlapHold(store, wake, job, ctx = {}) {
  // The rule may cost a wait, never the tick: when it cannot be asked (git, the disk), the job starts.
  try { return await heldBy(store, wake, job, ctx) } catch (err) { if (ctx.report) ctx.report.overlapError = String(err?.message || err); return '' }
}

async function heldBy(store, wake, job, { settings = {}, io, now = Date.now(), report = null } = {}) {
  const set = overlapSettings(settings)
  if (!job || job.conversationAgentId || !io?.git || (!set.on && !set.watch)) return ''
  const state = stateOf(store)
  // What ended runs changed is noted here, at most once a minute: the guess is scored and learns from it.
  if (now - state.notedAt >= MINUTE || now < state.notedAt) { state.notedAt = now; await noteChanged(store, { io, now }).catch(() => 0) }
  const free = (how) => { endWait(store, job, how, now); state.held.delete(job.id); return '' }
  // Only a job's first run can be given a newer main by waiting: one with a folder, or told where to start from, carries on from its own work.
  if (job.executionWorkspaceId || job.startFrom) return free('started')
  if (job.priority === 'critical' || set.never.test(job.title || '')) return free('never held')
  const wait = job.overlapWait
  if (wait?.ended === 'limit') return ''
  const kept = state.held.get(job.id)
  if (kept && now >= kept.at && now - kept.at < set.recheckSec * 1000) { if (kept.why) report && (report.overlap ||= []).push({ id: wake.id, why: kept.why }); return kept.why }
  const root = rootOf(store, job)
  if (!root || !fs.existsSync(root)) return free('no repository')
  const project = job.projectId ? store.row('SELECT name FROM projects WHERE id = ?', job.projectId)?.name || '' : ''
  const holds = set.on && !set.off.includes(project.toLowerCase())
  if (holds && waited(wait, now) >= set.waitMinutes * MINUTE) return free('limit')

  const seen = seenIn(store, root)
  const mine = job.touches?.files || predict(job, { root, seen, shared: set.shared }).files
  if (!job.touches && mine.length) { job = { ...store.object('SELECT raw FROM jobs WHERE id = ?', job.id), touches: { files: mine.slice(0, 40), kind: kindOfJob(job.title), at: iso(now) } }; store.put('jobs', job) }
  let found = null
  if (mine.some((f) => rank(f.sure) >= rank(set.confidence))) {
    for (const { other, live } of underWay(store, root, job, set, now)) {
      const both = overlapOf(mine, await claimOf(store, other, root, { io, now, seen, set, live }), set.confidence)
      if (!both) continue
      // A job whose runs have ended is waited for only until its work is in main; one whose branch is gone has nothing to wait for.
      if (!live && (await inMain(io, root, spaceOf(store, other))) !== false) continue
      found = { other, ...both }
      break
    }
  }
  if (!found) { state.held.set(job.id, { at: now, why: '' }); endWait(store, job, wait?.on ? 'in main' : 'clear', now); return '' }

  const why = `Waits for ${found.other.identifier}: both change \`${found.path}\``
  if (!holds) {
    // Watching only: what would have been held is written down once, and the job starts.
    endWait(store, job, 'switched off', now)
    if (!wait) { store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', job.id), overlapWait: { would: true, since: iso(now), on: found.other.identifier, onId: found.other.id, path: found.path, sure: found.sure } }); note(store, 'job.would_wait', { type: 'issue', id: job.id }, ENGINE, { on: found.other.identifier, path: found.path, sure: found.sure }, now) }
    return ''
  }
  if (!wait || wait.until || wait.would || wait.onId !== found.other.id || wait.path !== found.path) {
    const open = wait && !wait.until && !wait.would
    store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', job.id), overlapWait: { since: open ? wait.since : iso(now), before: wait?.would ? 0 : wait?.before || 0, on: found.other.identifier, onId: found.other.id, path: found.path, sure: found.sure, why, limit: set.waitMinutes } })
    if (!open) note(store, 'job.waits_for_job', { type: 'issue', id: job.id }, ENGINE, { on: found.other.identifier, path: found.path, sure: found.sure }, now)
  }
  state.held.set(job.id, { at: now, why })
  report && (report.overlap ||= []).push({ id: wake.id, why })
  return why
}

// ── what the pages and the health check read ────────────────────────────────────────

/** The wait a job's page shows, or null: only while the job has not started and the wait is open. */
export function waitShown(job, now = Date.now()) {
  const wait = job?.overlapWait
  if (!wait || wait.would || wait.until || !wait.since || job.executionWorkspaceId || !['todo', 'backlog', 'in_progress'].includes(job.status)) return null
  return { on: wait.on, onId: wait.onId || '', path: wait.path, sure: wait.sure, since: wait.since, minutes: Math.round(waited(wait, now) / MINUTE), limit: Number(wait.limit) || 0, why: wait.why || `Waits for ${wait.on}: both change \`${wait.path}\`` }
}

/**
 * The rule's numbers over the last `days`, from a store's own SQL (`q(sql, ...params)` returns rows): jobs waiting
 * now, waits that ended (how many, minutes in all, the longest, how they ended), jobs it would have held while it
 * only watched, and how right it was: the share of guessed files that were changed, and the share of waits where
 * the two jobs really changed a file in common.
 */
export function overlapNumbers(q, { now = Date.now(), days = 7 } = {}) {
  const since = iso(now - days * 24 * 60 * MINUTE)
  const out = { waiting: 0, longest: 0, waits: 0, minutes: 0, longestEnded: 0, ended: {}, would: 0, guessed: 0, right: 0, jobsScored: 0, waitsScored: 0, waitsRight: 0, wouldScored: 0, wouldRight: 0 }
  for (const row of q("SELECT json_extract(raw, '$.overlapWait.since') AS since FROM jobs WHERE status IN ('todo', 'backlog', 'in_progress') AND json_extract(raw, '$.overlapWait.since') IS NOT NULL AND json_extract(raw, '$.overlapWait.until') IS NULL AND json_extract(raw, '$.overlapWait.would') IS NULL AND json_extract(raw, '$.executionWorkspaceId') IS NULL")) {
    out.waiting += 1
    out.longest = Math.max(out.longest, Math.round((now - Date.parse(row.since)) / MINUTE))
  }
  for (const row of q("SELECT action, raw FROM activity WHERE action IN ('job.wait_ended', 'job.would_wait', 'job.files_noted') AND created_at >= ?", since)) {
    let d = {}
    try { d = JSON.parse(row.raw).details || {} } catch { /* a line this cannot read is not counted */ }
    if (row.action === 'job.would_wait') out.would += 1
    else if (row.action === 'job.wait_ended') {
      // A wait that ended because the job was never to be held, or had started, is not a wait the rule made.
      if (!['in main', 'limit', 'clear'].includes(d.how)) continue
      out.waits += 1; out.minutes += Number(d.minutes) || 0; out.longestEnded = Math.max(out.longestEnded, Number(d.minutes) || 0)
      out.ended[d.how] = (out.ended[d.how] || 0) + 1
    } else {
      if (d.guessed) { out.jobsScored += 1; out.guessed += d.guessed; out.right += Number(d.right) || 0 }
      if (d.waited && d.waitRight !== null && d.waitRight !== undefined) {
        if (d.held) { out.waitsScored += 1; out.waitsRight += d.waitRight ? 1 : 0 } else { out.wouldScored += 1; out.wouldRight += d.waitRight ? 1 : 0 }
      }
    }
  }
  return out
}
