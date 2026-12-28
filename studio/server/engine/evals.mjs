/**
 * Bot evals: a bot's quality measured on fixed past jobs instead of guessed (docs/evals.md).
 *
 * A case is a job the crew once finished and the owner kept: the commit it started from, its brief, and a
 * grader, the tests the real fix made pass (or a script). A replay gives the case to a bot again, with a
 * chosen model and instructions, as a hidden job on the normal engine path: its own worktree cut at the
 * case's commit, the run's boundary, the Pace (at Stop nothing starts). When the run ends, the grader runs in
 * that worktree, with the case's own test files laid over whatever the bot wrote, and the result is one line
 * in results.jsonl. No AI judges a replay.
 *
 * Everything lives in plain files in the crew folder, so any yard can read, copy or share a case:
 *
 *   <home>/crew/evals/cases/<id>/case.json     the case (format botyard-eval/1)
 *   <home>/crew/evals/cases/<id>/files/...     the grader's files, at their place in the repository
 *   <home>/crew/evals/requests/<id>.json       replays asked for (by a tool, the map or the auto trigger)
 *   <home>/crew/evals/results.jsonl            one graded replay a line, oldest first
 *   <home>/crew/evals/seen.json                each bot's model and instructions when last looked at
 *   <home>/crew/evals/settings.json            { "auto": [bot names], "most": 5 } (optional)
 *
 * The cost is capped: a small default set (cases marked "default", at most `most`), free bots run on their
 * own when their model or instructions change, and a bot on a paid engine (Claude and the rest) only when the
 * owner asks for it by name.
 */
import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { bounded, canBound, hiddenFor, limitsOf, runSettings } from './boundary.mjs'
import { createJob, wake } from './write.mjs'
import { evalBoard, readResultsAt } from './eval-board.mjs'
import { gitArgs } from '../lib/safe-git.mjs'

export const CASE_FORMAT = 'botyard-eval/1'
export const HARNESS = 'eval'
/** The most cases a set runs when nobody names them. */
export const DEFAULT_MOST = 5
/** A bot's auto replays start at most this often, however often its settings change. */
export const AUTO_EVERY_MS = 6 * 3600e3
/** A replay whose run never started is given up after this long (a bot paused for days, a Pace held at Stop). */
export const GIVE_UP_MS = 3 * 24 * 3600e3
/** A changed model or instructions must hold this long before its replays are asked for. */
export const SETTLE_MS = 3600e3
/** A grading claim older than this was left by an engine that stopped; another may take it. */
const CLAIM_MS = 2 * 3600e3
const GRADE_TIMEOUT_SEC = 900
const OUTPUT = 3000
const ENGINE = { user: 'engine:evals' }
const ID = /^[a-z0-9][a-z0-9._-]{0,79}$/
const iso = (ms) => new Date(ms).toISOString()

export const evalsDir = (dataDir) => path.join(dataDir, 'crew', 'evals')
export const casesDir = (dataDir) => path.join(evalsDir(dataDir), 'cases')
export const requestsDir = (dataDir) => path.join(evalsDir(dataDir), 'requests')
export const resultsFile = (dataDir) => path.join(evalsDir(dataDir), 'results.jsonl')
const seenFile = (dataDir) => path.join(evalsDir(dataDir), 'seen.json')
const settingsFile = (dataDir) => path.join(evalsDir(dataDir), 'settings.json')
const readJson = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback } }
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`)
  fs.renameSync(tmp, file)
}

/** A free bot runs on OpenCode's free models; every other engine is paid for and runs only when the owner asks. */
export const isFree = (agent) => agent?.adapterType === 'opencode_local'

/** A name for a case from its words: lower-case, dashes, short. */
export const caseIdOf = (ref, title) => `${String(ref || '').toLowerCase()}-${String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`.replace(/^-/, '').slice(0, 60).replace(/-$/, '')

// ── cases ───────────────────────────────────────────────────────────────────────────

const argv = (v) => Array.isArray(v) && v.length > 0 && v.every((w) => typeof w === 'string' && w.length > 0 && w.length < 2000)
/** Inside the repository: a plain relative path, never out of it. */
const inside = (p) => typeof p === 'string' && p.length > 0 && !path.isAbsolute(p) && !p.split(/[\\/]/).includes('..')

/** What is wrong with a case, or '' when it can be run. */
export function caseProblem(c) {
  if (!c || typeof c !== 'object') return 'A case is a JSON object'
  if (c.format !== CASE_FORMAT) return `A case says "format": "${CASE_FORMAT}"`
  if (!ID.test(String(c.id || ''))) return 'A case id is lower-case letters, digits, dots and dashes'
  if (!String(c.title || '').trim()) return 'A case needs a title'
  if (!String(c.brief || '').trim()) return 'A case needs its brief'
  if (!/^[0-9a-f]{7,40}$/.test(String(c.start || ''))) return 'A case starts from a commit (its hash)'
  if (!c.repo || typeof c.repo.path !== 'string' || !c.repo.path) return 'A case names its repository folder (repo.path)'
  const g = c.grader
  if (!g || !['tests', 'script'].includes(g.kind)) return 'A grader is "tests" or "script"'
  if (!argv(g.run)) return 'A grader has a command to run (run: [program, words...])'
  if (g.setup !== undefined && !(Array.isArray(g.setup) && g.setup.every(argv))) return 'A grader\'s setup is a list of commands'
  if (g.links !== undefined && !(Array.isArray(g.links) && g.links.every(inside))) return 'A grader\'s links are folders inside the repository'
  if (g.cwd !== undefined && g.cwd !== '.' && !inside(g.cwd)) return 'A grader runs inside the repository (cwd)'
  if (g.kind === 'tests' && !(Array.isArray(g.files) && g.files.length && g.files.every(inside))) return 'A tests grader lists its test files, inside the repository'
  return ''
}

/** Every case in the yard, the broken ones with what is wrong. */
export function listCases(dataDir) {
  const dir = casesDir(dataDir)
  let names = []
  try { names = fs.readdirSync(dir).sort() } catch { return [] }
  return names.map((name) => {
    const c = readJson(path.join(dir, name, 'case.json'))
    const problem = caseProblem(c) || (c.id !== name ? `The case's id (${c?.id}) is not its folder's name (${name})` : '')
    return { ...(c || { id: name }), dir: path.join(dir, name), problem }
  })
}

/** The default set: cases marked default (all of them when none is), at most `most`. */
export function defaultSet(cases, most = DEFAULT_MOST) {
  const good = cases.filter((c) => !c.problem)
  const marked = good.filter((c) => c.default)
  return (marked.length ? marked : good).slice(0, most)
}

/** Write a case and its grader's files. */
export function writeCase(dataDir, c, files = {}) {
  const problem = caseProblem(c)
  if (problem) throw new Error(problem)
  const dir = path.join(casesDir(dataDir), c.id)
  fs.mkdirSync(dir, { recursive: true })
  for (const [rel, content] of Object.entries(files)) {
    if (!inside(rel)) throw new Error(`A grader file must be inside the repository: ${rel}`)
    const at = path.join(dir, 'files', rel)
    fs.mkdirSync(path.dirname(at), { recursive: true })
    fs.writeFileSync(at, content)
  }
  writeJson(path.join(dir, 'case.json'), c)
  return dir
}

const git = promisify(execFile)
export const realGit = async (cwd, args) => (await git('git', gitArgs(['-C', cwd, ...args]), { maxBuffer: 64 * 1024 * 1024 })).stdout.trim()

/** How a test file is run, by its kind. */
export function testCommand(files) {
  const node = files.filter((f) => /\.test\.m?js$/.test(f) || /^tools\/.*-test\.mjs$/.test(f))
  const py = files.filter((f) => /(^|\/)test_[^/]*\.py$/.test(f))
  if (node.length && !py.length) {
    const studio = node.every((f) => f.startsWith('studio/'))
    return studio
      ? { cwd: 'studio', setup: [], links: ['studio/node_modules', 'node_modules'], run: ['node', '--test', ...node.map((f) => f.slice('studio/'.length))] }
      : { cwd: '.', setup: [], links: ['node_modules', 'studio/node_modules'], run: ['node', '--test', ...node] }
  }
  if (py.length && !node.length) return { cwd: '.', setup: [], links: [], run: ['python3', '-m', 'pytest', '-q', '-p', 'no:cacheprovider', ...py] }
  return null
}

/**
 * A case from a finished job: the job's brief, the commit its work started from, and the tests its merged
 * fix changed. The merge is found on the main line by the job's title ("Merge: <title>") or code, or named.
 */
export async function caseFromJob(store, ref, { merge = '', main = 'main', io = { git: realGit }, now = Date.now() } = {}) {
  const job = store.object('SELECT raw FROM jobs WHERE identifier = ? OR id = ?', String(ref).toUpperCase(), ref)
  if (!job) throw new Error(`No job ${ref} in this yard`)
  if (!['done', 'in_review'].includes(job.status)) throw new Error(`${job.identifier} is ${job.status}: only a job whose work was kept makes a case`)
  const project = job.projectId ? store.object('SELECT raw FROM projects WHERE id = ?', job.projectId) : null
  const repo = (project?.primaryWorkspace || project?.workspaces?.[0])?.cwd
    || store.row('SELECT cwd FROM project_workspaces WHERE project_id = ? ORDER BY is_primary DESC LIMIT 1', job.projectId || '')?.cwd
  if (!repo || !fs.existsSync(repo)) throw new Error(`${job.identifier}'s project has no folder on this computer`)
  let found = merge
  if (!found) {
    const lines = (await io.git(repo, ['log', main, '--merges', '--format=%H %s', '-2000'])).split('\n').filter(Boolean)
    const title = String(job.title || '').trim()
    const hit = lines.find((l) => l.slice(41) === `Merge: ${title}`) || lines.find((l) => l.includes(job.identifier))
    if (!hit) throw new Error(`No merge of ${job.identifier} on ${main}: name it with --merge`)
    found = hit.slice(0, 40)
  }
  const fix = await io.git(repo, ['rev-parse', `${found}^2`]).catch(() => '')
  if (!fix) throw new Error(`${found} is not a merge: name the merge commit that brought the job's work in`)
  const before = await io.git(repo, ['rev-parse', `${found}^1`])
  const start = await io.git(repo, ['merge-base', before, fix])
  const changed = (await io.git(repo, ['diff', '--name-only', start, fix])).split('\n').filter(Boolean)
  const tests = changed.filter((f) => testCommand([f]))
  if (!tests.length) throw new Error(`${job.identifier}'s fix changed no test file: write a script grader for it by hand`)
  // One kind of test per case: the kind most of its tests are.
  const node = tests.filter((f) => !f.endsWith('.py'))
  const picked = node.length >= tests.length - node.length ? node : tests.filter((f) => f.endsWith('.py'))
  const command = testCommand(picked)
  const files = {}
  for (const f of picked) files[f] = await io.git(repo, ['show', `${fix}:${f}`]).then((t) => `${t}\n`)
  const c = {
    format: CASE_FORMAT,
    id: caseIdOf(job.identifier, job.title),
    title: String(job.title).slice(0, 200),
    brief: String(job.description || '').trim() || String(job.title),
    project: project?.name || '',
    repo: { path: repo },
    start,
    fix,
    from: { job: job.identifier, merge: found },
    grader: { kind: 'tests', files: picked, cwd: command.cwd, links: command.links, setup: command.setup, run: command.run, timeoutSec: GRADE_TIMEOUT_SEC },
    changed: changed.length,
    default: true,
    addedAt: iso(now),
  }
  return { case: c, files }
}

// ── grading ─────────────────────────────────────────────────────────────────────────

/** Run one command, bounded like a run when this computer can (boundary.mjs). Never throws. */
export function runCommand(words, { cwd, env, timeoutSec = GRADE_TIMEOUT_SEC, dataDir = '', id = randomUUID() } = {}) {
  return new Promise((resolve) => {
    let command = words[0]
    let args = words.slice(1)
    if (dataDir && process.platform === 'linux') {
      const settings = runSettings(dataDir)
      if (settings.bounded !== false) {
        const inside = bounded(command, args, { runId: `eval-${id}`, limits: limitsOf(settings), hide: hiddenFor({ dataDir, settings }), can: canBound({ env }) })
        command = inside.command
        args = inside.args
      }
    }
    let out = ''
    const keep = (chunk) => { out = (out + chunk).slice(-OUTPUT * 4) }
    let child
    try { child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' }) } catch (err) { return resolve({ code: null, out: String(err.message), timedOut: false }) }
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try { process.kill(-child.pid, 'SIGKILL') } catch { try { child.kill('SIGKILL') } catch { /* gone */ } }
    }, timeoutSec * 1000)
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: null, out: `${out}\n${err.message}`, timedOut }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, timedOut }) })
  })
}

/** The plain variables a grader gets: no keys, no run's pass. */
export function graderEnv(env = process.env, scratch = os.tmpdir()) {
  const keep = ['PATH', 'HOME', 'LANG', 'USER', 'SHELL', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']
  const out = { CI: '1', TMPDIR: scratch }
  for (const k of keep) if (env[k] !== undefined) out[k] = env[k]
  out.LANG ||= 'C.UTF-8'
  return out
}

/**
 * Grade a worktree: lay the case's files over it, run the setup, then the grader. Passed when the grader ends with 0.
 * @returns {{ passed: boolean, why: string, output: string, seconds: number }}
 */
export async function gradeIn(cwd, c, { dataDir = '', run = runCommand, env = process.env, now = Date.now } = {}) {
  const t0 = now()
  const g = c.grader
  const caseDir = c.dir || (dataDir ? path.join(casesDir(dataDir), c.id) : '')
  for (const rel of g.files || []) {
    const from = path.join(caseDir, 'files', rel)
    const to = path.join(cwd, rel)
    if (!fs.existsSync(from)) return { passed: false, why: `The case is missing its file ${rel}`, output: '', seconds: 0 }
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(from, to)
  }
  // Installed packages are not in a fresh worktree: each folder `links` names is linked to the repository's own, when missing.
  for (const rel of g.links || []) {
    const from = path.join(c.repo.path, rel)
    const to = path.join(cwd, rel)
    if (fs.existsSync(from) && !fs.existsSync(to) && fs.existsSync(path.dirname(to))) fs.symlinkSync(from, to, 'dir')
  }
  const where = path.join(cwd, g.cwd && g.cwd !== '.' ? g.cwd : '')
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-eval-'))
  const vars = graderEnv(env, scratch)
  try {
    for (const words of g.setup || []) {
      const got = await run(words, { cwd: where, env: vars, timeoutSec: 300, dataDir })
      if (got.code !== 0) return { passed: false, why: `The grader's setup failed: ${words.join(' ')}`, output: tail(got.out), seconds: secs(t0, now()) }
    }
    const got = await run(g.run, { cwd: where, env: vars, timeoutSec: Number(g.timeoutSec) || GRADE_TIMEOUT_SEC, dataDir })
    const passed = got.code === 0
    const why = passed ? 'The grader passed' : got.timedOut ? 'The grader ran out of time' : `The grader failed (exit ${got.code ?? 'none'})`
    return { passed, why, output: tail(got.out), seconds: secs(t0, now()) }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}
const tail = (text) => String(text || '').slice(-OUTPUT)
const secs = (a, b) => Math.max(0, Math.round((b - a) / 1000))

/**
 * Prove a case grades what it should: its grader fails at the commit it starts from and passes on the real fix.
 * Each side is checked in a throwaway worktree of its own.
 */
export async function checkCase(c, { dataDir = '', io = { git: realGit }, grade = gradeIn } = {}) {
  const out = {}
  for (const [side, commit] of [['before', c.start], ['after', c.fix]]) {
    if (!commit) { out[side] = null; continue }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `botyard-evalcheck-${side}-`))
    fs.rmSync(dir, { recursive: true, force: true })
    try {
      await io.git(c.repo.path, ['worktree', 'add', '--detach', dir, commit])
      out[side] = await grade(dir, c, { dataDir })
    } finally {
      await io.git(c.repo.path, ['worktree', 'remove', '--force', dir]).catch(() => fs.rmSync(dir, { recursive: true, force: true }))
    }
  }
  return { ...out, good: Boolean(out.before && !out.before.passed && (!out.after || out.after.passed)) }
}

// ── asking for replays ─────────────────────────────────────────────────────────────

/**
 * Ask for a set of replays. The engine starts them on its next turn (or later, at Pace Stop).
 * @param request { bot (id or name), model?, instructionsFile?, lean?: true or false (a lean or a full start, crew/claude-bot.sh; the bot's own setting when not said), cases?: [ids], paid?: true when the owner asks for a paid bot, reason?, by? }
 */
export function askReplays(dataDir, request = {}, { now = Date.now() } = {}) {
  if (!request.bot) throw new Error('Say which bot to replay')
  if (request.cases !== undefined && !(Array.isArray(request.cases) && request.cases.every((id) => ID.test(String(id))))) throw new Error('Cases are named by their ids')
  if (request.instructionsFile && !fs.existsSync(request.instructionsFile)) throw new Error(`No instructions file at ${request.instructionsFile}`)
  const id = `${iso(now).replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`
  const made = { id, bot: String(request.bot), model: request.model ? String(request.model) : '', instructionsFile: request.instructionsFile || '', cases: request.cases || null, ...(typeof request.lean === 'boolean' ? { lean: request.lean } : {}), paid: request.paid === true, reason: request.reason || 'asked', by: request.by || 'owner', askedAt: iso(now) }
  writeJson(path.join(requestsDir(dataDir), `${id}.json`), made)
  return made
}

const hash = (text) => createHash('sha256').update(String(text || '')).digest('hex').slice(0, 12)
/** The bot's instructions as a short fingerprint, from the file it reads. */
export function instructionsHash(file) {
  if (!file) return 'none'
  try { return hash(fs.readFileSync(file, 'utf8')) } catch { return 'unreadable' }
}

const agentByName = (store, bot) => store.object('SELECT raw FROM agents WHERE id = ?', bot)
  || store.objects("SELECT raw FROM agents WHERE status <> 'terminated'").find((a) => a.name.toLowerCase() === String(bot).toLowerCase() || a.name.split(' ')[0].toLowerCase() === String(bot).toLowerCase())

const REPLAY_NOTE = [
  'This job is a replay: a job the crew once finished, given again to measure how well it is done. Tests you cannot see grade the result.',
  'Work only in this worktree. Do not push, merge, land, open other jobs or hand the work to another bot.',
  'When the work is done, commit it on this branch, say so on the job in a line or two, and stop.',
].join(' ')

/** The variable that gives a Claude bot a lean start (crew/claude-bot.sh). */
const LEAN_VAR = 'BOTYARD_LEAN'
const plainOf = (raw) => (raw && typeof raw === 'object' ? raw.value : raw)

/** The project a case's repository belongs to in this yard, and which of its folders it is; never one that was put away. */
function projectOf(store, repoPath) {
  const want = path.resolve(repoPath)
  const open = store.objects('SELECT raw FROM projects').filter((p) => !p.archivedAt)
  const row = store.rows('SELECT id, project_id, cwd FROM project_workspaces ORDER BY is_primary DESC').find((r) => r.cwd && path.resolve(r.cwd) === want && open.some((p) => p.id === r.project_id))
  if (row) return { projectId: row.project_id, folder: row.id }
  const found = open.find((p) => [p.primaryWorkspace, ...(p.workspaces || [])].some((w) => w?.cwd && path.resolve(w.cwd) === want))
  return found ? { projectId: found.id, folder: '' } : null
}

/**
 * The instructions part of a bot's setup on the board: the fingerprint of the file it reads, and "+lean" for a lean
 * start. How it starts is part of what is measured: a lean start is another setup, as other instructions are.
 */
export function setupInstructions(agent, { instructionsFile = '', lean = undefined } = {}) {
  const file = instructionsFile || agent?.adapterConfig?.instructionsFilePath || ''
  const isLean = lean ?? String(plainOf(agent?.adapterConfig?.env?.[LEAN_VAR])) === '1'
  return `${instructionsHash(file)}${isLean ? '+lean' : ''}`
}

/**
 * One replay: a hidden job for the bot, cut at the case's commit, on the normal wake queue.
 * @returns the job
 */
export function startReplay(store, { c, agent, model = '', instructionsFile = '', lean = undefined, batch, size = 1, reason = 'asked', now = Date.now() }) {
  const company = store.object('SELECT raw FROM company LIMIT 1')
  const at = projectOf(store, c.repo.path)
  if (!at) throw new Error(`No project in this yard works in ${c.repo.path}`)
  const made = createJob(store, company.id, {
    title: `Eval: ${c.title}`.slice(0, 300),
    description: `${REPLAY_NOTE}\n\n---\n\n${c.brief}`,
    projectId: at.projectId,
    ...(at.folder ? { projectWorkspaceId: at.folder } : {}),
    baseRef: c.start,
    status: 'todo',
  }, { now, actor: ENGINE })
  const usedModel = model || agent.adapterConfig?.model || ''
  const file = instructionsFile || agent.adapterConfig?.instructionsFilePath || ''
  const job = {
    ...made,
    hiddenAt: iso(now),
    harnessKind: HARNESS,
    assigneeAgentId: agent.id,
    assigneeAdapterOverrides: { ...(model ? { model } : {}), ...(instructionsFile ? { instructionsFilePath: instructionsFile } : {}) },
    evalReplay: { caseId: c.id, batch, size, reason, model: usedModel, instructions: setupInstructions(agent, { instructionsFile: file, lean }), instructionsFile: instructionsFile || '', ...(lean === undefined ? {} : { lean }), askedAt: iso(now) },
  }
  store.put('jobs', job)
  wake(store, agent.id, { issueId: job.id, source: 'assignment', reason: 'issue_assigned' }, { now, actor: ENGINE })
  return job
}

/**
 * The runner's one hook (runner.mjs startRun): a replay's bot runs with the instructions the replay names, and
 * may not push. Every other job's bot is given back as it is.
 */
export function forReplay(agent, job) {
  if (!agent || job?.harnessKind !== HARNESS) return agent
  const config = { ...(agent.adapterConfig || {}) }
  const file = job.assigneeAdapterOverrides?.instructionsFilePath
  if (file) config.instructionsFilePath = file
  if (typeof job.evalReplay?.lean === 'boolean') config.env = { ...(config.env || {}), [LEAN_VAR]: { type: 'plain', value: job.evalReplay.lean ? '1' : '0' } }
  config.mayNot = [...new Set([...(Array.isArray(config.mayNot) ? config.mayNot : []), 'push'])]
  return { ...agent, adapterConfig: config }
}

// ── results ─────────────────────────────────────────────────────────────────────────

export const readResults = (dataDir) => readResultsAt(resultsFile(dataDir))

function addResult(dataDir, result) {
  fs.mkdirSync(evalsDir(dataDir), { recursive: true })
  fs.appendFileSync(resultsFile(dataDir), `${JSON.stringify(result)}\n`)
}

/** What a replay's run cost and used, from its usage rows. */
function spendOf(store, runs) {
  const runIds = runs.map((r) => r.id)
  if (!runIds.length) return { cents: 0, tokens: 0, cached: 0, startTokens: 0, model: '' }
  const marks = runIds.map(() => '?').join(', ')
  const row = store.row(`SELECT SUM(CAST(cost_cents AS REAL)) AS cents, SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)) AS tokens, SUM(COALESCE(cached_input_tokens, 0)) AS cached FROM usage WHERE run_id IN (${marks})`, ...runIds) || {}
  const model = store.row(`SELECT model FROM usage WHERE run_id IN (${marks}) AND model IS NOT NULL ORDER BY occurred_at DESC LIMIT 1`, ...runIds)?.model || ''
  // A run paid by a subscription has no bill of its own: then its list price, as its tool printed it, so two setups can be compared.
  const listed = runs.reduce((n, r) => n + (Number(r.usageJson?.costUsd) || 0), 0) * 100
  // What it held before it read its job: its first call to the model.
  const first = store.row(`SELECT COALESCE(input_tokens, 0) + COALESCE(cached_input_tokens, 0) AS n FROM spans WHERE run_id = ? AND kind = 'model' ORDER BY started_at LIMIT 1`, runIds[0])
  return { cents: Math.round((Number(row.cents) || listed) * 100) / 100, tokens: Number(row.tokens) || 0, cached: Number(row.cached) || 0, startTokens: Number(first?.n) || 0, model }
}

/** Close a replay's job and throw its worktree and branch away. */
/** Whether the bot changed anything in its worktree: a commit past the case's start, or a changed file. */
async function touched(cwd, c, io) {
  try {
    const head = String(await io.git(cwd, ['rev-parse', 'HEAD'])).trim()
    if (head && head !== c.start) return true
    return Boolean(String(await io.git(cwd, ['status', '--porcelain'])).trim())
  } catch { return true }
}

async function closeReplay(store, job, { io, now }) {
  const fresh = store.object('SELECT raw FROM jobs WHERE id = ?', job.id) || job
  store.put('jobs', { ...fresh, status: 'cancelled', cancelledAt: fresh.cancelledAt || iso(now), updatedAt: iso(now) })
  for (const w of store.objects("SELECT raw FROM wakes WHERE status = 'queued'").filter((w) => w.payload?.issueId === job.id)) {
    store.put('wakes', { ...w, status: 'skipped', error: 'The replay is over', finishedAt: iso(now), updatedAt: iso(now) })
  }
  const ws = fresh.executionWorkspaceId ? store.object('SELECT raw FROM workspaces WHERE id = ?', fresh.executionWorkspaceId) : null
  if (!ws?.cwd || ws.strategyType !== 'git_worktree') return
  const root = store.row('SELECT cwd FROM project_workspaces WHERE project_id = ? ORDER BY is_primary DESC LIMIT 1', fresh.projectId || '')?.cwd
  if (root) {
    await io.git(root, ['worktree', 'remove', '--force', ws.cwd]).catch(() => {})
    if (ws.branchName) await io.git(root, ['branch', '-D', ws.branchName]).catch(() => {})
  }
  store.put('workspaces', { ...ws, status: 'archived', closedAt: iso(now), updatedAt: iso(now) })
}

/** Grade one replay whose run has ended, write its result, and close it. */
export async function finishReplay(store, job, { dataDir, io = { git: realGit }, grade = gradeIn, now = Date.now } = {}) {
  // Claim it first, so a second engine (or a second turn) never grades the same replay.
  const fresh = store.object('SELECT raw FROM jobs WHERE id = ?', job.id) || job
  const claim = fresh.evalReplay?.gradingAt
  if (fresh.evalReplay?.gradedAt || (claim && now() - Date.parse(claim) < CLAIM_MS)) return null
  job = { ...fresh, evalReplay: { ...(fresh.evalReplay || {}), gradingAt: iso(now()) } }
  store.put('jobs', job)
  const r = job.evalReplay || {}
  const c = listCases(dataDir).find((x) => x.id === r.caseId)
  const runs = store.objects('SELECT raw FROM runs WHERE job_id = ? ORDER BY created_at', job.id)
  const agent = store.object('SELECT raw FROM agents WHERE id = ?', job.assigneeAgentId) || {}
  const ws = job.executionWorkspaceId ? store.object('SELECT raw FROM workspaces WHERE id = ?', job.executionWorkspaceId) : null
  const last = runs.at(-1)
  let graded = { passed: false, why: '', output: '', seconds: 0 }
  if (!c) graded.why = `The case ${r.caseId} is gone`
  else if (c.problem) graded.why = c.problem
  else if (!last) graded.why = 'The run never started'
  else if (!ws?.cwd || !fs.existsSync(ws.cwd)) graded.why = 'The replay\'s worktree is gone'
  else if (!runs.some((x) => x.status === 'succeeded') && !(await touched(ws.cwd, c, io))) {
    // The run failed before the bot did anything (the engine missing, a sandbox fault): nothing to grade, and
    // not the bot's failure. It is written down but left out of the pass rate.
    graded = { passed: null, why: `The run could not start: ${String(last.error || last.status).slice(0, 200)}`, output: '', seconds: 0 }
  } else graded = await grade(ws.cwd, c, { dataDir })
  const spend = spendOf(store, runs)
  const ran = runs.reduce((s, x) => s + (Date.parse(x.finishedAt || '') - Date.parse(x.startedAt || '') || 0), 0)
  const result = {
    id: job.id, batch: r.batch || job.id, size: r.size || 1, caseId: r.caseId, jobRef: job.identifier,
    botId: agent.id || job.assigneeAgentId, bot: agent.name || '', engine: agent.adapterType || '', free: isFree(agent),
    // The bot's setup is the model it was set to; a free runner may hand the work to other models on the way.
    model: r.model || spend.model || '', ranOn: spend.model || '', instructions: r.instructions || '', reason: r.reason || 'asked',
    runStatus: last?.status || 'not_run', runs: runs.length,
    passed: Boolean(graded.passed), counted: graded.passed !== null, why: graded.why, output: graded.output,
    seconds: Math.round(ran / 1000), gradeSeconds: graded.seconds, cents: spend.cents, tokens: spend.tokens, cached: spend.cached, startTokens: spend.startTokens,
    askedAt: r.askedAt || job.createdAt, gradedAt: iso(now()),
  }
  addResult(dataDir, result)
  const after = store.object('SELECT raw FROM jobs WHERE id = ?', job.id) || job
  store.put('jobs', { ...after, evalReplay: { ...(after.evalReplay || {}), gradedAt: result.gradedAt } })
  await closeReplay(store, job, { io, now: now() })
  return result
}

// ── the engine's turn ───────────────────────────────────────────────────────────────

const grading = new Map()

/** The bots that replay the default set on their own when they change: the settings' list, else every free builder. */
export function autoBots(store, settings = {}) {
  const live = store.objects("SELECT raw FROM agents WHERE status <> 'terminated'")
  if (Array.isArray(settings.auto)) return live.filter((a) => settings.auto.includes(a.name) && isFree(a))
  return live.filter((a) => isFree(a) && a.role === 'engineer')
}

/**
 * Notice a change of model or instructions on a bot that replays on its own, and ask for its default set.
 * A bot seen for the first time is only written down. A change counts once it has held for SETTLE_MS (a model
 * swapped back and forth by the yard's own rotation asks for nothing), at most once per AUTO_EVERY_MS a bot,
 * and only when it differs from the setup last replayed. Paid bots are never asked for here.
 */
export function noticeChanges(store, dataDir, { now = Date.now(), settings = readJson(settingsFile(dataDir), {}) } = {}) {
  const seen = readJson(seenFile(dataDir), {})
  const asked = []
  for (const agent of autoBots(store, settings)) {
    const model = agent.adapterConfig?.model || ''
    const instructions = instructionsHash(agent.adapterConfig?.instructionsFilePath)
    const was = seen[agent.id]
    if (!was) { seen[agent.id] = { name: agent.name, model, instructions, at: iso(now) }; continue }
    const s = { ...was, name: agent.name }
    delete s.owed
    seen[agent.id] = s
    if (s.model === model && s.instructions === instructions) { s.next = null; continue }
    if (!s.next || s.next.model !== model || s.next.instructions !== instructions) { s.next = { model, instructions, since: iso(now) }; continue }
    if (now - Date.parse(s.next.since) < SETTLE_MS) continue
    if (s.autoAt && now - Date.parse(s.autoAt) < AUTO_EVERY_MS) continue
    const reason = s.model !== model ? 'model_change' : 'instructions_change'
    asked.push(askReplays(dataDir, { bot: agent.id, reason, by: 'engine' }, { now }))
    seen[agent.id] = { ...s, model, instructions, at: iso(now), autoAt: iso(now), next: null }
  }
  writeJson(seenFile(dataDir), seen)
  return asked
}

/** Whether results.jsonl changed since this was last asked, so the board is read again only after a new result. */
const lastResults = new Map()
function resultsChanged(dataDir) {
  let mark = ''
  try { const st = fs.statSync(resultsFile(dataDir)); mark = `${st.mtimeMs}:${st.size}` } catch { return false }
  if (lastResults.get(dataDir) === mark) return false
  lastResults.set(dataDir, mark)
  return true
}

/**
 * A bot that replays on its own and whose newest set looks worse only because of cases that failed once gets
 * those cases replayed once more, on the same setup, so one bad run is not taken for a worse bot. Asked once
 * per bot, setup and cases; never for a paid bot, nor when the bot has moved to another setup since.
 */
export function askRechecks(store, dataDir, { now = Date.now(), settings = readJson(settingsFile(dataDir), {}), results = readResults(dataDir) } = {}) {
  const unsure = evalBoard(results).unsure || []
  if (!unsure.length) return []
  const seen = readJson(seenFile(dataDir), {})
  const asked = []
  for (const agent of autoBots(store, settings)) {
    const w = unsure.find((x) => x.botId === agent.id)
    if (!w?.recheck?.length) continue
    if ((agent.adapterConfig?.model || '') !== (w.model || '') || setupInstructions(agent) !== (w.instructions || '')) continue
    const key = `${w.model || ''}\u0000${w.instructions || ''}\u0000${[...w.recheck].sort().join(',')}`
    // noticeChanges writes every such bot down first; one not written down yet waits a turn.
    const s = seen[agent.id]
    if (!s) continue
    if ((s.rechecked || []).includes(key)) continue
    asked.push(askReplays(dataDir, { bot: agent.id, cases: w.recheck, reason: 'recheck', by: 'engine' }, { now }))
    seen[agent.id] = { ...s, rechecked: [...(s.rechecked || []), key].slice(-20) }
  }
  if (asked.length) writeJson(seenFile(dataDir), seen)
  return asked
}

/** Turn the asked-for sets into replays. Paid bots need the owner's own ask. At Pace Stop the asks wait. */
export function takeRequests(store, dataDir, { now = Date.now(), log = () => {} } = {}) {
  const dir = requestsDir(dataDir)
  let names = []
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort() } catch { return [] }
  const cases = listCases(dataDir)
  const settings = readJson(settingsFile(dataDir), {})
  const started = []
  for (const name of names) {
    const file = path.join(dir, name)
    const req = readJson(file)
    const done = (why) => {
      fs.mkdirSync(path.join(dir, 'done'), { recursive: true })
      writeJson(path.join(dir, 'done', name), { ...req, why, doneAt: iso(now) })
      fs.rmSync(file, { force: true })
      if (why) log(`[evals] ${name}: ${why}`)
    }
    if (!req) { done('Not a JSON request'); continue }
    const agent = agentByName(store, req.bot)
    if (!agent) { done(`No bot ${req.bot}`); continue }
    if (!isFree(agent) && !(req.paid === true && req.by === 'owner')) { done(`${agent.name} runs on a paid engine: replays start only when the owner asks for them`); continue }
    const set = req.cases ? cases.filter((c) => req.cases.includes(c.id) && !c.problem) : defaultSet(cases, Number(settings.most) || DEFAULT_MOST)
    if (!set.length) { done('No case to replay'); continue }
    const batch = req.id || name.replace(/\.json$/, '')
    try {
      // One case that cannot be started leaves the others: its reason is kept with the request.
      const not = []
      for (const c of set) {
        try { started.push(startReplay(store, { c, agent, model: req.model, instructionsFile: req.instructionsFile, lean: typeof req.lean === 'boolean' ? req.lean : undefined, batch, size: set.length, reason: req.reason, now })) } catch (err) { not.push(`${c.id}: ${err.message}`) }
      }
      done(not.join('; '))
    } catch (err) { done(err.message) }
  }
  return started
}

/** The jobs whose bot ended its run to wait for something it started (crew/botyard-wait.py): it is woken when that is done. */
export function waitList(dataDir) {
  // Where the crew keeps the list, else where it was before the crew's wake pass moved it.
  const kept = dataDir ? readJson(path.join(dataDir, 'crew', 'bot-writes', 'waits.json'), null) ?? readJson(path.join(dataDir, 'crew', 'waits.json'), []) : []
  return (Array.isArray(kept) ? kept : []).filter((w) => w?.issueId)
}
const waitingJobs = (dataDir) => new Set(waitList(dataDir).map((w) => w.issueId))

/**
 * The replays whose run has ended (or never can start) and that are not graded yet. One whose bot waits for its own test
 * run is not over: graded then, half-done work was marked down as the bot's failure.
 */
export function replaysToGrade(store, now = Date.now(), { dataDir = '' } = {}) {
  const waits = waitingJobs(dataDir)
  // A replay the bot itself marked done is graded too; one cancelled (graded, or stopped by the owner) is not.
  const open = store.objects("SELECT raw FROM jobs WHERE harness_kind = ? AND status <> 'cancelled'", HARNESS)
  return open.filter((job) => {
    if (job.evalReplay?.gradedAt) return false
    if (job.evalReplay?.gradingAt && now - Date.parse(job.evalReplay.gradingAt) < CLAIM_MS) return false
    if (waits.has(job.id) && now - Date.parse(job.createdAt) < GIVE_UP_MS) return false
    if (store.row("SELECT COUNT(*) AS n FROM runs WHERE job_id = ? AND status IN ('running', 'queued')", job.id).n) return false
    if (store.row("SELECT COUNT(*) AS n FROM wakes WHERE status = 'queued' AND json_extract(raw, '$.payload.issueId') = ?", job.id).n) {
      return now - Date.parse(job.createdAt) > GIVE_UP_MS
    }
    // Ran at least once, or its wake was refused (the folder was missing, the bot removed).
    return Boolean(store.row('SELECT COUNT(*) AS n FROM runs WHERE job_id = ?', job.id).n
      || store.row("SELECT COUNT(*) AS n FROM wakes WHERE status IN ('failed', 'skipped') AND json_extract(raw, '$.payload.issueId') = ?", job.id).n)
  })
}

/**
 * One engine turn of evals: notice changed bots, start asked-for replays (not at Pace Stop), and grade the ones
 * whose run ended. Grading takes minutes, so it goes on in the background; `wait` makes the turn wait for it (tests).
 */
export async function tickEvals(store, { dataDir, stopped = false, now = Date.now(), log = () => {}, io, grade, wait = false } = {}) {
  const report = { asked: [], started: [], graded: [] }
  if (!fs.existsSync(casesDir(dataDir))) return report
  report.asked = noticeChanges(store, dataDir, { now })
  try { if (resultsChanged(dataDir)) report.asked.push(...askRechecks(store, dataDir, { now })) } catch (err) { log(`[evals] asking for a second run failed: ${err.message}`) }
  if (!stopped) report.started = takeRequests(store, dataDir, { now, log })
  for (const job of replaysToGrade(store, now, { dataDir })) {
    if (grading.has(job.id)) continue
    const work = finishReplay(store, job, { dataDir, io, grade })
      .then((r) => { if (!r) return; report.graded.push(r); log(`[evals] ${r.bot} on ${r.caseId}: ${r.passed ? 'passed' : r.counted ? `failed, ${r.why}` : r.why}`) })
      .catch((err) => log(`[evals] grading ${job.identifier} failed: ${err.message}`))
      .finally(() => grading.delete(job.id))
    grading.set(job.id, work)
  }
  if (wait) await Promise.all(grading.values())
  return report
}
