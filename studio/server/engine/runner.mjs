/**
 * The runner: turns a wake into a run, and a finished run into its record.
 *
 * `tick` is called every few seconds. It first books every run whose keeper has ended (status,
 * tokens, the session to resume, the log), then starts the wakes that may start now: the bot is not
 * paused, it has room for another run, and the job is one this engine owns with nothing running on
 * it. A run is started through its own keeper (`run-one.mjs`), so it outlives a restart of the
 * engine; after a restart `tick` simply finds the keepers still going and the results left behind.
 *
 * Everything outside the store goes through `io`, so the tests run it without starting anything.
 */
import { execFile, spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { AdapterError, canRun, commandFor, inlinesInstructions, providerOf, readOutput, sessionIsGone } from './adapters.mjs'
import { envForRun } from './bots.mjs'
import { FREE_REFUSED, FREE_REFUSED_WHY, autoFreeModel, pathOf, stopTree, windowsEnv } from './start-tool.mjs'
import { scrub } from '../lib/run-feed.mjs'
import { lastPrinted, ownShare } from './run-usage.mjs'
import { addComment, patchJob } from './write.mjs'
import { rootOfJob } from './projects.mjs'
import { overlapHold } from './overlap.mjs'
import { fileOf } from './files.mjs'
import { instructionsOf, wakePrompt } from './prompt.mjs'
import { noteRunStart } from './record.mjs'
import { hiddenFor, limitsOf, maxRunsOf, runSettings, shownTo } from './boundary.mjs'
import { crewScripts } from '../lib/home.mjs'
import { noteRefusedInRun } from './refusals.mjs'
import { noteLeft } from './left-in-git.mjs'
import { sandboxSettings } from './sandbox.mjs'
import { codexWritableRoots, openCodePermission, rulesForRun } from './key-rules.mjs'
import { identityEnv, yardIdentity } from './git-identity.mjs'
import { budgetHold, quietRuns, quietStopsOn } from './watch.mjs'
import { careHold, guardRun } from './guard.mjs'
import { breakerHold, measureRun, noteBreaker } from './breaker.mjs'
import { forReplay } from './evals.mjs'
import { claimHold } from './claims.mjs'
import { MOST_OFFLINE_RETRIES, createReach, noNetworkSign } from './reach.mjs'
import { MOST_NO_MODEL_RETRIES, noModelInARow } from './model-wait.mjs'
import { limitWaitOf } from './limit-wait.mjs'
import { MOST_LIMIT_RETRIES, aiNamed, limitRefusal, limitWaitLine, refusedUntil, retryAfterLimit } from './limit-refusal.mjs'
import { MAY_NOT_VAR, NO_FREE_MODEL, PASS_PREFIX, PROVIDER_QUOTA, PROVIDER_KEYS, isHidden, keysDir, runLogsDir, runVars, runsDir, worktreeDir, STOP_ASKED, RUN_CLOSED, YARD_FOLDER } from './names.mjs'
import { PACE_ASKED_VAR, createPaceAsker, paceGateOf, MODEL_LOOK_BACK_MS, modelRest, paceKind } from './free-pace.mjs'
import { listCost, readPrices } from './prices.mjs'
import { gitArgs } from '../lib/safe-git.mjs'
import { enter, workingIn } from './repositories.mjs'
import { whyBotWaits } from '../lib/repositories.mjs'

const run = promisify(execFile)
const here = path.dirname(fileURLToPath(import.meta.url))
const iso = (now) => new Date(now).toISOString()
const EXCERPT = 4000
const DEFAULT_TIMEOUT_SEC = 3600

const slugOf = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
const hashOf = (token) => createHash('sha256').update(token).digest('hex')

/**
 * The files a bot is woken with: those tied to the words it is shown, and those someone else attached
 * to the job since its last run. Each is copied into the run's own folder, where every kind of bot may
 * read it, so a Claude or OpenCode bot can open a screenshot the owner sent. A file whose bytes are
 * gone is named as missing rather than left out.
 */
export function filesForRun(store, job, agent, comments, since, into, { dataDir } = {}) {
  const shown = new Set(comments.map((c) => c.id))
  const all = store.objects('SELECT raw FROM attachments WHERE job_id = ? ORDER BY position', job.id)
  const wanted = all.filter((a) => (a.issueCommentId ? shown.has(a.issueCommentId) : a.createdByAgentId !== agent.id && (!since || a.createdAt > since)))
  return wanted.slice(-20).map((a, n) => {
    const name = `${n + 1}-${String(a.originalFilename || 'file').replace(/[^\w.\- ]+/g, '_').replace(/\s+/g, '_').slice(0, 100)}`
    const place = path.join(into, name)
    try {
      fs.mkdirSync(into, { recursive: true })
      fs.copyFileSync(fileOf(store, a.id, { dataDir }).path, place)
      return { id: a.id, commentId: a.issueCommentId || '', name: a.originalFilename || 'file', type: a.contentType || '', path: place }
    } catch {
      return { id: a.id, commentId: a.issueCommentId || '', name: a.originalFilename || 'file', type: a.contentType || '', path: '' }
    }
  })
}

/** What the runner does outside the store. Replaced in tests. */
export const realIo = {
  /** Start a run's keeper and let go of it. */
  startKeeper(specFile) {
    const keeper = spawn(process.execPath, [path.join(here, 'run-one.mjs'), specFile], { detached: true, stdio: 'ignore', windowsHide: true })
    keeper.unref()
    return keeper.pid
  },
  alive(pid) {
    if (!pid) return false
    try { process.kill(pid, 0); return true } catch { return false }
  },
  // Windows has no signals: the keeper and its tool are ended as one tree.
  stop(pid) { if (process.platform === 'win32') stopTree(pid); else try { process.kill(pid, 'SIGTERM') } catch { /* already gone */ } },
  // async, so a git that waits for the owner (lib/repositories.mjs) is a refusal like any other, never a throw.
  git: async (cwd, args, { timeout = 60_000 } = {}) => run('git', gitArgs(['-C', cwd, ...args]), { timeout }).then((r) => r.stdout.trim()),
  /** Is this computer on the internet (reach.mjs)? Asked only after a run failed with a sign that it is not. */
  online: createReach(),
  /** May a free run of this kind start now (free-pace.mjs)? '' to go, else why the pace holds it. */
  paceAsk: createPaceAsker(),
}

// ── who is calling ──────────────────────────────────────────────────────────────────

/** A run's own pass, given to the bot as its API key. Only its hash is kept. */
export function issueToken(store, runId, agentId) {
  const token = `${PASS_PREFIX}${randomBytes(24).toString('base64url')}`
  store.setMeta(`run-token:${hashOf(token)}`, JSON.stringify({ runId, agentId }))
  return token
}
/** The run and bot behind a pass, while that run is live. */
export function whoHolds(store, token) {
  const found = token ? store.meta(`run-token:${hashOf(token)}`) : null
  if (!found) return null
  try { return JSON.parse(found) } catch { return null }
}
const dropToken = (store, runId) => {
  for (const row of store.rows("SELECT key, value FROM meta WHERE key LIKE 'run-token:%'")) {
    try { if (JSON.parse(row.value).runId === runId) store.db.prepare('DELETE FROM meta WHERE key = ?').run(row.key) } catch { /* not ours */ }
  }
}

// ── where a job is worked ───────────────────────────────────────────────────────────

/**
 * The run this one tries again: a job whose newest earlier run ended failed or timed out is being run again
 * (whoever woke it), so the link is kept and retries can be counted. Null for a first run or a run after a good one.
 */
export function retryOf(store, jobId, now) {
  const last = store.row('SELECT id, status FROM runs WHERE job_id = ? AND started_at <= ? ORDER BY started_at DESC, created_at DESC LIMIT 1', jobId, new Date(now + 1000).toISOString())
  return last && ['failed', 'timed_out'].includes(last.status) ? last.id : null
}

/** Every project's repository folder the store knows (primary and named workspaces), once each, that is there. */
export function projectRepos(store) {
  const out = new Set()
  const add = (cwd) => { if (cwd && typeof cwd === 'string' && fs.existsSync(cwd)) out.add(path.resolve(cwd)) }
  for (const p of store.objects('SELECT raw FROM projects')) {
    add(p?.primaryWorkspace?.cwd)
    for (const w of p?.workspaces || []) add(w?.cwd)
  }
  for (const r of store.rows('SELECT cwd FROM project_workspaces')) add(r.cwd)
  return [...out]
}

/**
 * The folder a job is worked in: its own git worktree on its own branch, cut from the project's
 * main line, kept between runs. A project that is not a git repository is worked in place, and so is one whose
 * repository a run may have made, until the owner accepts it (repositories.mjs).
 */
/** How long a job's folder may take to be checked out: a project of some gigabytes, on a computer that is busy. */
export const FOLDER_SETUP_MS = 15 * 60_000

export async function workspaceFor(store, job, { io = realIo, now = Date.now() } = {}) {
  let known = job.executionWorkspaceId ? store.object('SELECT raw FROM workspaces WHERE id = ?', job.executionWorkspaceId) : null
  let root = rootOfJob(store, job)
  // A job that names one of its project's folders is worked there: a worktree it still holds in another repository
  // (it was moved while a run was queued on it, which keeps the old one) is left behind, never run in again.
  // (A landing moved to its own repository must not be woken in the old repository's worktree.)
  if (known && job.projectWorkspaceId && root && fs.existsSync(root)) {
    const under = (place, top) => path.resolve(place) === path.resolve(top) || path.resolve(place).startsWith(`${path.resolve(top)}${path.sep}`)
    if (!under(known.cwd, root)) known = null
  }
  if (known && fs.existsSync(known.cwd)) {
    if (known.mode === 'shared_workspace') workingIn(store, known.cwd, { now })
    return known
  }
  if (!root || !fs.existsSync(root)) return null
  const name = `${job.identifier}-${slugOf(job.title)}`
  let cwd = root
  let branch = ''
  let baseRef = ''
  let missedStart = ''
  let isRepo = false
  try { isRepo = (await io.git(root, ['rev-parse', '--is-inside-work-tree'])) === 'true' } catch { isRepo = false }
  if (isRepo) {
    // A job told which commit to start from (a fix round goes on from the build's own commit) has its
    // branch cut there. A commit this repository does not have cannot be started from, and the run does
    // not start: a round on the main line instead would build (and be judged) on the wrong code.
    let from = 'HEAD'
    if (job.startFrom) {
      const has = (repo) => io.git(repo, ['rev-parse', '--verify', '--quiet', `${job.startFrom}^{commit}`]).then(() => true, () => false)
      // A job that itself names one of its project's other folders is worked there, whatever its start commit: a
      // landing moved to its own repository still named a commit of the first one, and was cut there again on every
      // run. Its branch is cut from that folder's main line and the run is told the commit is not here.
      const namesOwn = Boolean(job.projectWorkspaceId && store.row('SELECT 1 AS n FROM project_workspaces WHERE id = ? AND project_id = ? AND is_primary = 0', job.projectWorkspaceId, job.projectId))
      if (!(await has(root)) && namesOwn) missedStart = job.startFrom
      else if (!(await has(root))) {
        // The commit may be in another of the studio's repositories: work for one repository filed under a project that
        // serves another (fix rounds for it could never start otherwise). A commit names its repository;
        // when exactly one other project repository has it, the job is worked there.
        const others = []
        for (const repo of projectRepos(store)) if (repo !== path.resolve(root) && await has(repo)) others.push(repo)
        if (others.length !== 1) throw new FolderGone(`This job must start from ${job.startFrom}, but this repository has no such commit${others.length ? ` (and ${others.length} other project repositories have it: ${others.join(', ')})` : ', nor does any other project repository'}. The run did not start: it would have been cut from the main line.`)
        root = others[0]
      }
      if (!missedStart) from = job.startFrom
    }
    cwd = worktreeDir(root, name)
    branch = name
    baseRef = await io.git(root, ['rev-parse', '--short', from]).catch(() => '')
    if (!fs.existsSync(cwd)) {
      fs.mkdirSync(path.dirname(cwd), { recursive: true })
      await keepOutOfTheRepo(root, io)
      const has = await io.git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).then(() => true, () => false)
      try {
        // A large project takes minutes to check out on a busy computer: git's usual minute here cut it short, and
        // every run on such a project then failed before it started.
        await io.git(root, has ? ['worktree', 'add', '-q', cwd, branch] : ['worktree', 'add', '-q', '-b', branch, cwd, from], { timeout: FOLDER_SETUP_MS })
      } catch (err) {
        // What a cut-short checkout left is half a folder, which the next try would take for a whole one (it is
        // there, so nothing is checked out again): it is taken away, with the branch this try made, before the fault is said.
        await io.git(root, ['worktree', 'remove', '--force', cwd]).catch(() => {})
        fs.rmSync(cwd, { recursive: true, force: true })
        await io.git(root, ['worktree', 'prune']).catch(() => {})
        if (!has) await io.git(root, ['branch', '-D', branch]).catch(() => {})
        throw err
      }
    }
  }
  // Not a repository Botyard runs git in: worked in place, and one that turns up from now on waits for the owner.
  if (!isRepo) workingIn(store, root, { now })
  const workspace = {
    id: known?.id || randomUUID(), companyId: job.companyId, projectId: job.projectId || null, sourceIssueId: job.id,
    mode: isRepo ? 'isolated_workspace' : 'shared_workspace', strategyType: isRepo ? 'git_worktree' : 'project_primary', name, status: 'active',
    cwd, baseRef, startFrom: job.startFrom || null, startFromMissing: missedStart || null, branchName: branch, repoUrl: null, openedAt: known?.openedAt || iso(now), lastUsedAt: iso(now), createdAt: known?.createdAt || iso(now), updatedAt: iso(now),
  }
  store.put('workspaces', workspace)
  store.put('jobs', { ...job, executionWorkspaceId: workspace.id })
  return workspace
}

/**
 * OpenCode asks before each tool unless its settings say otherwise, and a bot has nobody to ask. So a
 * run gets its own copy of the owner's OpenCode settings with every tool allowed, as a bot needs
 * gave it; the bot's own settings file (its skills, its connectors) still applies on top, and what a
 * bot may not do is refused by the crew's guards, not by a prompt nobody answers.
 */
function openCodeSettings(scratch, env, guarded = []) {
  const home = path.join(scratch, 'config')
  const mine = path.join(home, 'opencode')
  fs.mkdirSync(mine, { recursive: true })
  const source = path.join(env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), '.config'), 'opencode')
  // The settings are copied; their installed packages (tens of MB) are linked, not copied on every run.
  try { fs.cpSync(source, mine, { recursive: true, force: true, filter: (from) => from !== path.join(source, 'node_modules') }) } catch { /* the owner has no OpenCode settings */ }
  try { fs.symlinkSync(path.join(source, 'node_modules'), path.join(mine, 'node_modules')) } catch { /* none, or linked already */ }
  const file = path.join(mine, 'opencode.json')
  let had = {}
  try { had = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { /* none, or not JSON */ }
  // Everything allowed without a prompt, except Botyard's keys and settings folders (key-rules.mjs).
  fs.writeFileSync(file, `${JSON.stringify({ ...(had && typeof had === 'object' && !Array.isArray(had) ? had : {}), permission: openCodePermission(guarded, { home: env.HOME || os.homedir() }) }, null, 2)}\n`)
  return home
}

/**
 * The bot's own variables from its settings. A value that reads as the hidden marker (a secret with
 * nothing held for it) is left out rather than passed on as nonsense. The bot's PATH goes in front of this computer's, never instead of it.
 */
export function botEnv(given = {}, env = process.env) {
  const out = {}
  for (const [name, raw] of Object.entries(given || {})) {
    const value = raw && typeof raw === 'object' ? raw.value : raw
    if (value === undefined || value === null || isHidden(value)) continue
    out[name] = String(value)
  }
  if (out.PATH) out.PATH = [...new Set([...out.PATH.split(path.delimiter), ...String(pathOf(env) || '/usr/local/bin:/usr/bin:/bin').split(path.delimiter)])].filter(Boolean).join(path.delimiter)
  return out
}

/**
 * The bot as this job wants it run. A job may name another model, and how hard to think, for its bot: as
 * `assigneeAdapterOverrides.adapterConfig` (what scripts write) or as a bare `model` there (what a track's step and a
 * replay write). Only the model and the thinking settings are taken, never a command or a right. A script's choice made for a
 * bot on another tool is left out: the job was handed on since, and a Claude model named to OpenCode would only fail.
 */
export function forJob(agent, job) {
  const asked = job?.assigneeAdapterOverrides
  if (!agent || !asked) return agent
  const want = { ...(asked.adapterConfig || {}), ...(asked.model ? { model: asked.model } : {}) }
  const model = String(want.model || '')
  const others = agent.adapterType === 'claude_local' ? /\/|^(gpt|gemini|codex)-/ : agent.adapterType === 'gemini_local' ? /^gpt-/ : /^claude-/
  if (!asked.model && others.test(model)) return agent
  const config = { ...(agent.adapterConfig || {}) }
  for (const key of ['model', 'effort', 'modelReasoningEffort', 'variant']) if (typeof want[key] === 'string' && want[key]) config[key] = want[key]
  return { ...agent, adapterConfig: config }
}

/** What a bot can be kept from. `push` covers everything that leaves this computer; `edit` means no commit either. */
export const MAY_NOT = ['push', 'commit', 'edit']
export const mayNotOf = (agent) => (Array.isArray(agent?.adapterConfig?.mayNot) ? MAY_NOT.filter((word) => agent.adapterConfig.mayNot.includes(word)) : [])

/**
 * The git config a run's git reads as its global one: a copy, in the run's own scratch folder, of the bots' shared
 * sandbox gitconfig (GIT_CONFIG_GLOBAL). A bot's own `git config --global` changes only its copy and goes with the run.
 * A bot that ran `git config --global user.email someone@users.noreply.github.com` before a test would otherwise
 * credit every bot's commits to that stranger's GitHub account. With no file there, the variable is left as given.
 */
export function runGitConfig(scratch, shared) {
  if (!shared || !fs.existsSync(shared) || !fs.statSync(shared).isFile()) return shared
  const copy = path.join(scratch, 'gitconfig')
  fs.copyFileSync(shared, copy)
  fs.chmodSync(copy, 0o600)
  return copy
}

/**
 * A guard in front of git for a bot that is kept from something: a small `git` that refuses `push`
 * (and `commit`, for a bot that may not commit or edit) and hands everything else to the real one,
 * and a `gh` that refuses outright, since everything it changes is on GitHub. It stands first on the
 * run's PATH. It is a floor under every kind of bot, beside whatever the tool's own settings refuse.
 */
export function gitGuard(scratch, mayNot) {
  const dir = path.join(scratch, 'guard')
  fs.mkdirSync(dir, { recursive: true })
  const refused = ['push', ...(mayNot.includes('commit') || mayNot.includes('edit') ? ['commit'] : [])]
  const next = (tool) => `self="${dir}"
real=""
old_ifs=$IFS; IFS=:
for d in $PATH; do
  if [ "$d" != "$self" ] && [ -x "$d/${tool}" ]; then real="$d/${tool}"; break; fi
done
IFS=$old_ifs`
  fs.writeFileSync(path.join(dir, 'git'), `#!/bin/sh
# Written by Botyard's engine for this run: this bot may not ${refused.join(' or ')}.
sub=""; skip=0
for a in "$@"; do
  if [ "$skip" = 1 ]; then skip=0; continue; fi
  case "$a" in
    -C|-c|--git-dir|--work-tree|--namespace|--exec-path|--config-env|--super-prefix) skip=1;;
    -*) ;;
    *) sub="$a"; break;;
  esac
done
case " ${refused.join(' ')} " in
  *" $sub "*) echo "Botyard: this bot may not run git $sub. Leave it to the owner and say so in your report." >&2; exit 1;;
esac
${next('git')}
[ -n "$real" ] || { echo "git is not installed" >&2; exit 127; }
exec "$real" "$@"
`, { mode: 0o755 })
  fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh
# Written by Botyard's engine for this run: what gh changes is on GitHub, which this bot may not touch.
case "$1 $2" in
  "pr view"|"pr list"|"pr diff"|"pr checks"|"pr status"|"issue view"|"issue list"|"repo view"|"run view"|"run list"|"auth status") ;;
  *) echo "Botyard: this bot may not change anything on GitHub (gh $1 $2). Leave it to the owner and say so in your report." >&2; exit 1;;
esac
${next('gh')}
[ -n "$real" ] || { echo "gh is not installed" >&2; exit 127; }
exec "$real" "$@"
`, { mode: 0o755 })
  return dir
}

/** Where a push is sent instead, for a bot that may not push: an address no git can reach. */
export const NO_PUSH = 'botyard-may-not-push://'
const PUSH_STARTS = ['https://', 'http://', 'ssh://', 'git://', 'git@', 'file://', '/']

/**
 * The same refusal inside git itself, for a bot that is kept from something: git settings carried in the run's
 * environment (GIT_CONFIG_COUNT and its keys) that send every push to an address git cannot use. The guard on the
 * PATH is a `git` in front of the real one, so the real one called by its full path, or `push` behind an alias
 * made on the command line, went past it. These settings are read by every git the run starts, whatever it is
 * called as; fetching and everything else are untouched. Settings already in the environment are kept.
 */
export function noPushEnv(env = {}) {
  const from = Number.parseInt(env.GIT_CONFIG_COUNT, 10) || 0
  const out = { GIT_CONFIG_COUNT: String(from + PUSH_STARTS.length) }
  PUSH_STARTS.forEach((start, i) => {
    out[`GIT_CONFIG_KEY_${from + i}`] = `url.${NO_PUSH}.pushInsteadOf`
    out[`GIT_CONFIG_VALUE_${from + i}`] = start
  })
  return out
}

/**
 * The free-model providers' keys that are in the keys folder, under the names their tools read. The providers are the
 * ones the setup page offers (crew/free-providers.json), read at each start: a run cannot read the keys folder itself,
 * so a provider left out here refuses every run while the same key answers outside one. No other key is handed over.
 */
export function providerKeys(dataDir, list = path.join(crewScripts(), 'free-providers.json')) {
  let files = PROVIDER_KEYS
  try {
    const named = JSON.parse(fs.readFileSync(list, 'utf8')).providers.filter((p) => /^[a-z0-9-]+$/.test(p?.id || '') && p.env)
    if (named.length) files = Object.fromEntries(named.map((p) => [`${p.id}.key`, [p.env, ...(Array.isArray(p.envAlso) ? p.envAlso : [])].filter((name) => /^[A-Z][A-Z0-9_]*$/.test(name))]))
  } catch { /* the list cannot be read: the two providers every yard knows */ }
  const out = {}
  for (const [file, names] of Object.entries(files)) {
    try {
      const key = fs.readFileSync(path.join(keysDir(dataDir), file), 'utf8').split('\n')[0].trim()
      if (key) for (const name of names) out[name] = key
    } catch { /* no such key was given */ }
  }
  return out
}

// ── starting ────────────────────────────────────────────────────────────────────────

export const limitOf = (agent) => Math.min(50, Math.max(1, Number(agent.runtimeConfig?.heartbeat?.maxConcurrentRuns) || 1))
const liveRuns = (store, where, ...params) => store.objects(`SELECT raw FROM runs WHERE status IN ('running', 'queued') AND ${where}`, ...params)
/** A run on a job that is not the owner's chat with a bot. */
const NOT_A_CHAT = 'job_id NOT IN (SELECT id FROM jobs WHERE conversation_agent_id IS NOT NULL)'
const liveCount = (store, where, ...params) => store.row(`SELECT COUNT(*) AS n FROM runs WHERE status IN ('running', 'queued') AND ${where}`, ...params).n

/** Why this wake cannot start now, or '' when it can. `skip` means it never will. */
/** How many runs in a row may end well and leave nothing before the job is stopped (a job can otherwise be woken again and again for nothing). */
export const MOST_EMPTY_RUNS = 4

/**
 * True when the job's last runs all "succeeded" and left nothing: no comment, no document, no card,
 * and nobody has written to the job since. Waking it again only spends a run. (A person's new
 * comment ends the streak, and so does anything a run leaves.)
 */
export function spinning(store, job) {
  if (job.conversationAgentId || ['done', 'cancelled', 'blocked'].includes(job.status)) return false
  const runs = store.objects('SELECT raw FROM runs WHERE job_id = ? AND finished_at IS NOT NULL ORDER BY started_at DESC LIMIT ?', job.id, MOST_EMPTY_RUNS)
  // A run whose progress was measured (breaker.mjs) is judged there, where a commit counts too: this older check
  // only speaks for runs from before runs were measured.
  if (runs.length < MOST_EMPTY_RUNS || runs.some((r) => r.status !== 'succeeded' || r.progress)) return false
  const first = runs.at(-1).startedAt
  if (store.row('SELECT COUNT(*) AS n FROM comments WHERE job_id = ? AND created_at >= ? AND deleted_at IS NULL', job.id, first).n) return false
  if (store.row('SELECT COUNT(*) AS n FROM document_versions WHERE job_id = ? AND created_at >= ?', job.id, first).n) return false
  if (store.row('SELECT COUNT(*) AS n FROM cards WHERE job_id = ? AND created_at >= ?', job.id, first).n) return false
  // A status poked back to todo by a script is a re-wake, not news: only words, documents and cards count.
  return true
}

/** `ctx.look`: asked only to say why (start-line.mjs); nothing is written, the runaway guard's card included. */
export function hold(store, wake, agent, job, ctx = {}) {
  if (!agent) return { skip: 'That bot no longer exists' }
  if (agent.status === 'terminated') return { skip: 'That bot was removed' }
  if (!canRun(agent)) return { skip: `Botyard's engine cannot start a ${agent.adapterType} bot yet` }
  if (!job) return { skip: 'A wake needs a job' }
  // A chat with a bot is never closed, so a word in it always reaches the bot.
  if (!job.conversationAgentId && ['done', 'cancelled'].includes(job.status)) return { skip: 'The job is closed' }
  if (spinning(store, job)) return { spin: `The last ${MOST_EMPTY_RUNS} runs on this job left nothing` }
  if (agent.status === 'paused') return { wait: 'The bot is paused' }
  if ((job.blockedBy || []).length) return { wait: 'The job waits on another job' }
  if (liveCount(store, 'job_id = ?', job.id)) return { wait: 'A run is already going on this job' }
  // Its paid AI is out of its limit with no backup that has room, or resets soon (limit-wait.mjs): a run now would be refused.
  const limited = job.conversationAgentId ? null : limitWaitOf(agent, ctx.now ?? Date.now())
  if (limited) return { wait: limited.why, limit: limited }
  // A run its paid AI refused for its limit left this wake to start after the reset (finishRun). It goes at once when
  // the owner asked with Retry, or when the bot was moved to another AI since (crew/fallback.py moves Codex bots).
  const notBefore = Date.parse(wake?.payload?.notBefore || '')
  const at = ctx.now ?? Date.now()
  // Any other wake for the bot (a scan, a send-back, a new job) waits for the reset its newest refusal named.
  const [last] = job.conversationAgentId || wake?.payload?.ownerAsked ? [] : store.objects('SELECT raw FROM runs WHERE agent_id = ? AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1', agent.id)
  const refusedTill = refusedUntil(last, agent, at)
  if (refusedTill && refusedTill > (notBefore || 0)) {
    const why = limitWaitLine(aiNamed(last.error, agent.adapterType), refusedTill, at)
    return { wait: why, limit: { why, until: new Date(refusedTill).toISOString() } }
  }
  if (!job.conversationAgentId && notBefore > at && !wake.payload.ownerAsked && (!wake.payload.limitOn || wake.payload.limitOn === agent.adapterType)) {
    const why = limitWaitLine(wake.payload.limitAi, notBefore, at)
    return { wait: why, limit: { why, until: new Date(notBefore).toISOString() } }
  }
  // The owner's chat with a bot is not held by the bot's own work, and does not take its room: a word to the lead
  // waited behind its long plan. One chat run at a time is the rule above (one run a job).
  if (!job.conversationAgentId && liveCount(store, `agent_id = ? AND ${NOT_A_CHAT}`, agent.id) >= limitOf(agent)) return { wait: 'The bot has no room for another run' }
  // A chat is never held by the runaway guard (guard.mjs); every other run counts against the bot's hour.
  const runaway = job.conversationAgentId ? '' : guardRun(store, agent, ctx.now ?? Date.now(), { look: ctx.look === true })
  if (runaway) return { wait: runaway }
  const frozen = careHold(store, job)
  if (frozen) return { wait: frozen, care: true }
  // A budget pauses the work instead of only saying so (watch.mjs): the wake waits until the reason is gone.
  const over = ctx.dataDir ? budgetHold(store, agent, job, { dataDir: ctx.dataDir, settings: ctx.settings, now: ctx.now }) : null
  if (over) return { wait: over.why, budget: over }
  // Last, so only a wake that would start is judged: runs that change nothing, and wakes that bring nothing new (breaker.mjs).
  return breakerHold(store, wake, agent, job, ctx) || {}
}

/**
 * The yard's own folder in a project repository (names.mjs YARD_FOLDER: the worktrees of its jobs) is never part of the project:
 * unless the repository already ignores it, it is named in the repository's own `info/exclude`, which no commit carries.
 * A bot's `git add -A` in the main folder otherwise commits every worktree as a link to nowhere, and a clone of that
 * (GitHub's CI among them) cannot be checked out.
 */
export async function keepOutOfTheRepo(root, io = realIo) {
  try {
    if (await io.git(root, ['check-ignore', '-q', `${YARD_FOLDER}/x`]).then(() => true, () => false)) return false
    const common = (await io.git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim()
    if (!common) return false
    const file = path.join(common, 'info', 'exclude')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const had = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    fs.writeFileSync(file, `${had}${had && !had.endsWith('\n') ? '\n' : ''}# Botyard's own folder (its jobs' worktrees): never part of the project.\n${YARD_FOLDER}/\n`)
    return true
  } catch { return false }
}

/** A run that cannot start because the folder it needs is not there. */
export class FolderGone extends Error {}

/** The folder a job's project names when it is not on disk (so the job would be worked in another folder), else ''. */
function projectFolderMissing(store, job) {
  const root = rootOfJob(store, job)
  return root && !fs.existsSync(root) ? root : ''
}

/** Everything a run needs on disk, and its row in the store. @returns the run */
/** `paceAsked`: the free pace was asked for this start (or does not hold it), so the run does not ask it again. */
export async function startRun(store, wake, options = {}) {
  const held = []
  try { return await startHeld(store, wake, options, (cwd) => held.push(enter(cwd))) } finally { for (const leave of held) leave() }
}

/** `hold` keeps the owner from accepting a repository in the folder until this run's row says it works there. */
async function startHeld(store, wake, { dataDir, apiUrl, io = realIo, now = Date.now(), env = process.env, paceAsked = false }, hold) {
  const job = store.object('SELECT raw FROM jobs WHERE id = ?', wake.payload?.issueId || '')
  // A replay (evals.mjs) runs with the instructions it names and may not push; every other run gets its bot as it is.
  let agent = forReplay(store.object('SELECT raw FROM agents WHERE id = ?', wake.agentId), job)
  const company = store.object('SELECT raw FROM company LIMIT 1') || {}
  // The session this bot left this job in is looked at before the folder is made: a folder that was removed and is cut again
  // is a new checkout, and the conversation about the old one would talk of files that are not there.
  const kept = store.objects('SELECT raw FROM sessions WHERE agent_id = ? AND task_key = ?', agent.id, job.id).at(-1)
  const keptFolder = kept?.sessionParamsJson?.sessionId ? kept.sessionParamsJson.cwd || '' : ''
  const sessionFolderGone = Boolean(keptFolder) && !fs.existsSync(keptFolder)
  const workspace = await workspaceFor(store, job, { io, now })
  const cwd = workspace?.cwd || agent.adapterConfig?.cwd || os.homedir()
  hold(cwd)
  const wrongBase = workspace ? '' : projectFolderMissing(store, job)
  if (wrongBase) throw new FolderGone(`The project's folder does not exist: ${wrongBase}. The run did not start, so the bot is not left to work in another folder.`)
  if (!fs.existsSync(cwd)) throw new FolderGone(`The folder this run would start in does not exist: ${cwd}.`)
  // What the job asks for in place of its bot's own settings: its model, and how hard it thinks.
  agent = forJob(agent, store.object('SELECT raw FROM jobs WHERE id = ?', job.id))
  const config = agent.adapterConfig || {}
  let model = config.model || ''
  // A free bot on OpenCode itself (no crew launcher, as on Windows): "auto" is the best free model listed now.
  const bareOpenCode = agent.adapterType === 'opencode_local' && /^opencode(\.cmd|\.exe)?$/i.test(path.basename(String(config.command || 'opencode')))
  if (bareOpenCode && (!model || model === 'auto')) model = (await autoFreeModel(config.command || 'opencode', { ...env, ...windowsEnv(env) }).catch(() => null)) || ''

  // It is carried on unless a fresh one was asked for, the folder moved, or the folder it was in is gone: then the run starts a
  // fresh session in the current folder and is told so.
  const session = !wake.payload?.forceFreshSession && keptFolder && !sessionFolderGone && keptFolder === cwd && kept.adapterType === agent.adapterType ? kept.sessionParamsJson.sessionId : ''
  const freshBecauseGone = sessionFolderGone && !wake.payload?.forceFreshSession ? keptFolder : ''

  const runId = randomUUID()
  const runDir = path.join(runsDir(dataDir), runId)
  fs.mkdirSync(runDir, { recursive: true })
  const logRef = path.join(company.id || 'studio', agent.id, `${runId}.ndjson`)
  const logFile = path.join(runLogsDir(dataDir), logRef)
  fs.mkdirSync(path.dirname(logFile), { recursive: true })

  // What was said and settled since this bot's last run here: the news it is woken for.
  const last = store.objects("SELECT raw FROM runs WHERE job_id = ? AND agent_id = ? AND status NOT IN ('running', 'queued') ORDER BY created_at DESC LIMIT 1", job.id, agent.id)[0]
  const since = last?.startedAt || ''
  const comments = store.objects('SELECT raw FROM comments WHERE job_id = ? ORDER BY position', job.id).filter((c) => !c.deletedAt && (c.authorAgentId !== agent.id || c.origin === 'greeting') && (!since || c.createdAt > since)).slice(-20)
  const cards = store.objects('SELECT raw FROM cards WHERE job_id = ? ORDER BY position', job.id).filter((c) => since && c.resolvedAt && c.resolvedAt > since)
  const names = new Map(store.rows('SELECT id, name FROM agents').map((a) => [a.id, a.name]))
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `botyard-run-${job.identifier.toLowerCase()}-`))
  const files = filesForRun(store, job, agent, comments, since, path.join(scratch, 'files'), { dataDir })
  const prompt = wakePrompt({ agent, company, job, wake, branch: workspace?.branchName || '', startFrom: workspace?.startFrom || '', startMissing: workspace?.startFromMissing || '', noGit: workspace?.mode === 'shared_workspace' ? whyBotWaits(cwd) : '', comments, cards, files, resumed: Boolean(session), sessionFolderGone: freshBecauseGone, inline: inlinesInstructions(agent), names, folder: workspace ? cwd : '', projectFolder: workspace ? rootOfJob(store, job) || '' : '' })
  const promptFile = path.join(runDir, 'prompt.txt')
  fs.writeFileSync(promptFile, prompt)
  const mcpConfig = path.join(runDir, 'mcp.json')
  fs.writeFileSync(mcpConfig, JSON.stringify({ mcpServers: {} }))

  const token = issueToken(store, runId, agent.id)
  const mayNot = mayNotOf(agent)
  // Each tool's own rules against reading Botyard's keys and settings (key-rules.mjs): the floor under the sandbox.
  const guard = rulesForRun({ agent, dataDir, runDir, env })
  const { command, args: toolArgs, heldArgs, env: toolEnv = {} } = commandFor(agent, { model, session, cwd, instructionsFile: instructionsOf(agent).file, mcpConfig, mayNot, guard, readDirs: files.length ? [path.join(scratch, 'files')] : [] })
  // OpenCode's own log on stderr is how a used-up free allowance is seen (it then retries in silence).
  const args = bareOpenCode ? [...toolArgs.slice(0, 1), '--print-logs', ...toolArgs.slice(1)] : toolArgs
  const runEnv = {
    // Windows programs need their own variables too (where the user's files and the system are).
    ...windowsEnv(env),
    HOME: env.HOME || (process.platform === 'win32' ? env.USERPROFILE : undefined), PATH: pathOf(env) || undefined, LANG: env.LANG || 'C.UTF-8', USER: env.USER, SHELL: env.SHELL, SSH_AUTH_SOCK: env.SSH_AUTH_SOCK, XDG_RUNTIME_DIR: env.XDG_RUNTIME_DIR, DISPLAY: env.DISPLAY, WAYLAND_DISPLAY: env.WAYLAND_DISPLAY, DBUS_SESSION_BUS_ADDRESS: env.DBUS_SESSION_BUS_ADDRESS,
    // Git wrapper configuration (read by crew/agy-bin/git).
    BOTYARD_GIT_ALLOW: env.BOTYARD_GIT_ALLOW, BOTYARD_GIT_MAIN_ONLY: env.BOTYARD_GIT_MAIN_ONLY,
    // Who its commits are signed as: its first name and the yard's address, through the environment only, never a
    // `git config` (git-identity.mjs). A bot's own settings may name another.
    ...identityEnv(agent.name, yardIdentity({ env })),
    ...toolEnv,
    // A free-model bot gets the providers' keys the owner pasted on the setup page; its own variables win.
    ...(agent.adapterType === 'opencode_local' ? providerKeys(dataDir) : {}),
    ...botEnv(envForRun(dataDir, agent), env),
    TMPDIR: scratch, TMP: scratch, TEMP: scratch,
    // The names the crew's rules and scripts already use, pointing at this engine.
    ...runVars({ apiUrl, apiKey: token, runId, jobId: job.id, botId: agent.id, chat: job.conversationAgentId ? '1' : '', studioId: company.id, wakeReason: wake.reason, wakeCommentId: wake.payload?.commentId, cwd, branch: workspace?.branchName, scratch, command }),
    BOTYARD_PACE_STOPPED_FILE: path.join(dataDir, 'pace-stopped'),
    ...(paceAsked ? { [PACE_ASKED_VAR]: '1' } : {}),
    ...(agent.adapterType === 'opencode_local' ? { OPENCODE_DISABLE_PROJECT_CONFIG: 'true' } : {}),
    // In the desktop app, Node.js is the app's own program run as plain Node: a run started with it has to be told so.
    ...(process.versions.electron && command === process.execPath ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
  }
  if (agent.adapterType === 'opencode_local') runEnv.XDG_CONFIG_HOME = openCodeSettings(scratch, env, guard.places)
  if (runEnv.GIT_CONFIG_GLOBAL) runEnv.GIT_CONFIG_GLOBAL = runGitConfig(scratch, runEnv.GIT_CONFIG_GLOBAL)
  if (mayNot.length) {
    runEnv[MAY_NOT_VAR] = mayNot.join(',')
    runEnv.PATH = `${gitGuard(scratch, mayNot)}${path.delimiter}${runEnv.PATH || '/usr/local/bin:/usr/bin:/bin'}`
    Object.assign(runEnv, noPushEnv(runEnv))
  }
  for (const key of Object.keys(runEnv)) if (runEnv[key] === undefined) delete runEnv[key]

  const settings = runSettings(dataDir)
  const spec = {
    runId, command, args, cwd, env: runEnv, promptFile, logFile,
    // The arguments for a run this engine's sandbox holds, when the tool's own sandbox is then left off (adapters.mjs).
    ...(heldArgs ? { argsWhenHeld: heldArgs } : {}),
    resultFile: path.join(runDir, 'result.json'), pidFile: path.join(runDir, 'pid.json'),
    timeoutSec: Number(config.timeoutSec) || DEFAULT_TIMEOUT_SEC, graceSec: Number(config.graceSec) || 15,
    // The run's boundary (boundary.mjs): what it may take, and what it must not see.
    limits: limitsOf(settings, config.limits), hide: hiddenFor({ dataDir, adapterType: agent.adapterType, agentName: agent.name, settings, home: runEnv.HOME }), bounded: settings.bounded !== false,
    // Its sandbox (sandbox.mjs): the owner's settings, the bot's own, and this run's network ("closed" for a check).
    sandbox: { ...sandboxSettings(settings, config.sandbox, agent.adapterType), ...(wake.payload?.network === 'closed' ? { network: 'closed' } : {}), adapterType: agent.adapterType, dataDir, extraRead: [instructionsOf(agent).file, ...shownTo({ settings, agentName: agent.name, home: runEnv.HOME })].filter(Boolean), ...(heldArgs ? { heldWrite: codexWritableRoots(config, { env }) } : {}) },
    ...(bareOpenCode ? { refuseOn: FREE_REFUSED, refuseWhy: FREE_REFUSED_WHY } : {}),
  }
  const specFile = path.join(runDir, 'spec.json')
  fs.writeFileSync(specFile, JSON.stringify(spec), { mode: 0o600 })

  const made = {
    id: runId, companyId: company.id || null, agentId: agent.id, scopeKind: 'issue', issueId: job.id,
    invocationSource: wake.source, triggerDetail: wake.reason, wakeupRequestId: wake.id, status: 'running',
    startedAt: iso(now), finishedAt: null, error: null, errorCode: null, exitCode: null, signal: null, usageJson: null, resultJson: null,
    sessionIdBefore: session || null, sessionIdAfter: null, logStore: 'local_file', logRef, logBytes: 0, stdoutExcerpt: '', stderrExcerpt: '',
    retryOfRunId: wake.payload?.failedRunId || retryOf(store, job.id, now), contextSnapshot: { issueId: job.id, wakeReason: wake.reason, wakeSource: wake.source, model, cwd, command, args: args.map((a) => (a.length > 300 ? `${a.slice(0, 300)}…` : a)) },
    createdAt: iso(now), updatedAt: iso(now),
  }
  store.tx(() => {
    store.put('runs', made)
    store.put('job_runs', { runId }, { job_id: job.id, position: store.row('SELECT COUNT(*) AS n FROM job_runs WHERE job_id = ?', job.id).n })
    store.put('wakes', { ...wake, status: 'claimed', runId, claimedAt: iso(now), updatedAt: iso(now) })
    const fresh = store.object('SELECT raw FROM jobs WHERE id = ?', job.id)
    if (fresh.status === 'todo' || fresh.status === 'backlog') store.put('jobs', { ...fresh, status: 'in_progress', startedAt: fresh.startedAt || iso(now), updatedAt: iso(now) })
    store.put('agents', { ...store.object('SELECT raw FROM agents WHERE id = ?', agent.id), lastHeartbeatAt: iso(now) })
    noteRunStart(store, made, wake, now)
  })
  const keeper = io.startKeeper(specFile)
  // Known from this moment, also while its Node is still starting; the keeper's own note takes this one's place.
  if (keeper) { try { fs.writeFileSync(spec.pidFile, JSON.stringify({ keeper, startedAt: made.startedAt }), { flag: 'wx' }) } catch { /* the keeper was first */ } }
  return made
}

// ── ending ──────────────────────────────────────────────────────────────────────────

/** The tool's own output lines out of a run's log, and the tail of each stream. */
function readLog(logFile) {
  const out = { lines: [], stdout: '', stderr: '' }
  let text = ''
  try { text = fs.readFileSync(logFile, 'utf8') } catch { return out }
  let pending = ''
  for (const row of text.split('\n')) {
    if (!row) continue
    let e
    try { e = JSON.parse(row) } catch { continue }
    if (e.stream === 'stderr') { out.stderr = (out.stderr + e.chunk).slice(-EXCERPT); continue }
    out.stdout = (out.stdout + e.chunk).slice(-EXCERPT)
    pending += e.chunk
    const parts = pending.split('\n')
    pending = parts.pop()
    out.lines.push(...parts.filter(Boolean))
  }
  if (pending) out.lines.push(pending)
  return out
}

/** Book a run that has ended: its status, tokens and session, and the wake that asked for it. */
export function finishRun(store, made, result, { dataDir, now = Date.now() } = {}) {
  const agent = store.object('SELECT raw FROM agents WHERE id = ?', made.agentId) || {}
  const log = readLog(path.join(runLogsDir(dataDir), made.logRef || ''))
  const read = readOutput(agent.adapterType, log.lines)
  const status = made.quietStop ? 'cancelled' : result.cancelled ? 'cancelled' : result.timedOut ? 'timed_out' : result.exitCode === 0 && !read.failed ? 'succeeded' : 'failed'
  const held = /Held by the free pace/i.test(log.stderr)
  // The tool never reached its service: the computer was off the network (reach.mjs), which is no fault of the job.
  // No free model answered (crew/free-runner.py, or OpenCode itself refusing): the bot never got a model to work on.
  const noFree = status === 'failed' && !held && NO_FREE_SIGN.test(`${read.why || ''}\n${result.error || ''}\n${log.stderr.slice(-2000)}`)
  const offline = status === 'failed' && !held && noNetworkSign(`${read.why || ''}\n${result.error || ''}\n${log.stderr.slice(-2000)}\n${log.stdout.slice(-2000)}`)
  // A paid AI (Claude, Codex, Gemini) refused the run because its limit is used up (limit-refusal.mjs): no fault of the job.
  const quota = status === 'failed' && !held && !noFree && !offline ? limitRefusal(`${read.why || ''}\n${result.error || ''}\n${log.stderr.slice(-2000)}`, agent.adapterType) : null
  const why = status === 'succeeded' ? null
    : noFree && noFreeBlock(log.stderr) ? noFreeBlock(log.stderr)
    : made.quietStop ? `Stopped: no sign of life for ${made.quietStop.minutes} minutes (no output, no work on the processor)`
    : result.cancelled ? 'Cancelled'
      : result.timedOut ? 'It was stopped at its time limit'
        : read.why || result.error || (log.stderr.trim().split('\n').at(-1) || '').slice(0, 400) || (result.lost ? 'Its keeper stopped without leaving a result' : `The tool ended with code ${result.exitCode}`)
  // `partial` says the tool never added its tokens up (the run was cut): the counts are what its messages reported, at least.
  const reported = { model: read.model || made.contextSnapshot?.model || '', inputTokens: read.inputTokens, cachedInputTokens: read.cachedInputTokens, outputTokens: read.outputTokens, ...(read.models.length > 1 ? { models: read.models } : {}), ...(read.partial ? { partial: true } : {}), costUsd: read.costUsd, billingType: 'subscription_included' }
  // A resumed session's tool may print the session's running total: the run is booked with its own share (run-usage.mjs).
  const usage = ownShare(agent.adapterType, reported, made.sessionIdBefore ? lastPrinted(store, made.agentId, made.sessionIdBefore, made.createdAt) : null)
  const done = {
    ...made, status, finishedAt: result.finishedAt || iso(now), exitCode: result.exitCode ?? null, signal: result.signal || null,
    error: why, errorCode: made.quietStop ? 'quiet' : status === 'timed_out' ? 'timeout' : status === 'failed' ? (held ? 'pace_hold' : offline ? OFFLINE : noFree ? NO_FREE_MODEL : quota ? PROVIDER_QUOTA : 'adapter_failed') : null,
    usageJson: usage, resultJson: { summary: read.said.slice(0, 2000) }, sessionIdAfter: read.session || made.sessionIdBefore || null,
    logBytes: result.logBytes || 0, stdoutExcerpt: log.stdout, stderrExcerpt: noFree ? scrub(log.stderr) : log.stderr, updatedAt: iso(now),
    // How the run was held (run-one.mjs): one line the map shows.
    ...(result.sandbox ? { sandbox: result.sandbox } : {}),
  }
  const job = store.object('SELECT raw FROM jobs WHERE id = ?', made.issueId)
  // Said to the run's keeper, should it still be getting ready: a run that is over starts no tool (run-one.mjs).
  try { fs.writeFileSync(path.join(runsDir(dataDir), made.id, RUN_CLOSED), '') } catch { /* no folder: no keeper to tell */ }
  store.tx(() => {
    store.put('runs', done)
    const wake = store.object('SELECT raw FROM wakes WHERE id = ?', made.wakeupRequestId || '')
    if (wake) store.put('wakes', { ...wake, status: status === 'succeeded' ? 'completed' : status === 'timed_out' ? 'timed_out' : status === 'cancelled' ? 'cancelled' : 'failed', finishedAt: iso(now), error: why, updatedAt: iso(now) })
    if (read.session) {
      const before = store.objects('SELECT raw FROM sessions WHERE agent_id = ? AND task_key = ?', made.agentId, made.issueId).at(-1)
      store.put('sessions', {
        ...(before || { id: randomUUID(), companyId: made.companyId, agentId: made.agentId, taskKey: made.issueId, createdAt: iso(now) }),
        adapterType: agent.adapterType, sessionParamsJson: { sessionId: read.session, cwd: made.contextSnapshot?.cwd || '' }, sessionDisplayId: read.session, lastRunId: made.id, lastError: why, updatedAt: iso(now),
      }, { position: before ? store.row('SELECT position FROM sessions WHERE id = ?', before.id).position : store.row('SELECT COUNT(*) AS n FROM sessions WHERE agent_id = ?', made.agentId).n })
    }
    if (usage.inputTokens || usage.outputTokens || usage.cachedInputTokens) {
      // costCents is money billed: none, on a subscription. What the tokens would cost at list price is kept beside it (prices.mjs).
      store.put('usage', { id: randomUUID(), companyId: made.companyId, heartbeatRunId: made.id, agentId: made.agentId, issueId: made.issueId, projectId: job?.projectId || null, provider: providerOf(agent.adapterType), biller: providerOf(agent.adapterType), billingType: 'subscription_included', model: usage.model, costStatus: 'unpriced', inputTokens: usage.inputTokens, cachedInputTokens: usage.cachedInputTokens, outputTokens: usage.outputTokens, costCents: 0, occurredAt: iso(now), ...listCost(usage, readPrices({ dataDir }), iso(now)) })
    }
    store.put('activity', { id: randomUUID(), action: `heartbeat.${status}`, entityType: 'heartbeat_run', entityId: made.id, actorType: 'system', actorId: 'engine', agentId: made.agentId, runId: made.id, details: { issueId: made.issueId }, createdAt: iso(now) })
  })
  dropToken(store, made.id)
  // A push, a commit or a change on GitHub the guards refused this run is written down for the owner (refusals.mjs).
  noteRefusedInRun(store, made, log.lines, now)
  answerInChat(store, made, job, status, read.said, now)
  if (made.quietStop) afterQuietStop(store, made, job, now)
  // A run that failed for want of the network is started again by itself; its wake waits in `tick` until the network is back.
  if (offline && job && (job.conversationAgentId || !['done', 'cancelled', 'blocked'].includes(job.status)) && offlineInARow(store, made.issueId) <= MOST_OFFLINE_RETRIES) {
    store.put('wakes', {
      id: randomUUID(), companyId: made.companyId, agentId: made.agentId, source: 'automation', reason: 'retry_after_offline', status: 'queued', coalescedCount: 0,
      payload: { issueId: made.issueId, failedRunId: made.id }, requestedByActorType: 'system', requestedByActorId: 'engine',
      runId: null, requestedAt: iso(now), claimedAt: null, finishedAt: null, error: null, createdAt: iso(now), updatedAt: iso(now),
    })
    return done
  }
  // A run that found no free model leaves one wake, which the rest in the tick holds (free-pace.mjs modelRest) and then
  // lets one go first. After MOST_NO_MODEL_RETRIES in a row it leaves none: the job says it needs the owner's Retry.
  if (noFree && job && !job.conversationAgentId && !['done', 'cancelled', 'blocked'].includes(job.status) && noModelInARow(store, made.issueId) <= MOST_NO_MODEL_RETRIES
    && !store.objects("SELECT raw FROM wakes WHERE agent_id = ? AND status = 'queued'", made.agentId).some((w) => w.payload?.issueId === made.issueId)) {
    store.put('wakes', {
      id: randomUUID(), companyId: made.companyId, agentId: made.agentId, source: 'automation', reason: 'retry_after_no_free_model', status: 'queued', coalescedCount: 0,
      payload: { issueId: made.issueId, failedRunId: made.id }, requestedByActorType: 'system', requestedByActorId: 'engine',
      runId: null, requestedAt: iso(now), claimedAt: null, finishedAt: null, error: null, createdAt: iso(now), updatedAt: iso(now),
    })
    return done
  }
  if (quota && job) afterLimitRefusal(store, made, job, agent, quota, `${read.why || ''}\n${result.error || ''}\n${log.stderr.slice(-2000)}`, now)
  if (quota) return done
  // A run that failed because the session it was to carry on is gone is tried once more from a fresh one.
  if (status === 'failed' && made.sessionIdBefore && !read.session && sessionIsGone(`${why}\n${log.stderr}\n${log.stdout}`) && job && !['done', 'cancelled'].includes(job.status)) {
    store.tx(() => {
      for (const kept of store.objects('SELECT raw FROM sessions WHERE agent_id = ? AND task_key = ?', made.agentId, made.issueId)) store.drop('sessions', kept.id)
      store.put('wakes', {
        id: randomUUID(), companyId: made.companyId, agentId: made.agentId, source: 'automation', reason: 'retry_failed_run', status: 'queued', coalescedCount: 0,
        payload: { issueId: made.issueId, forceFreshSession: true, failedRunId: made.id }, requestedByActorType: 'system', requestedByActorId: 'engine',
        runId: null, requestedAt: iso(now), claimedAt: null, finishedAt: null, error: null, createdAt: iso(now), updatedAt: iso(now),
      })
    })
  }
  return done
}

/** A failed run's code when the tool could not reach its service because the computer was off the network. */
export const OFFLINE = 'offline'
/** What a free run says when it ends because no free model answered: the runner's two lines, and the engine's own for OpenCode alone. */
const NO_FREE_SIGN = /No free model answers now|Every free model is out now/i
const NO_FREE_MOST = 2600

/** What a run that found no free model said, from its first sentence to the end: the sentence and then one line for each
 * model asked (crew/free-runner.py). Keys are hidden (run-feed.mjs); whole lines only, so nothing is cut mid-word. */
export function noFreeBlock(stderr) {
  const found = NO_FREE_SIGN.exec(String(stderr || ''))
  if (!found) return ''
  const text = String(stderr).slice(String(stderr).lastIndexOf('\n', found.index) + 1)
  const out = []
  let size = 0
  for (const line of scrub(text).split('\n').map((l) => l.trimEnd()).filter(Boolean)) {
    if (size + line.length + 1 > NO_FREE_MOST && out.length) break
    out.push(line)
    size += line.length + 1
  }
  return out.join('\n')
}

/**
 * The free pace holds this wake (free-pace.mjs): it stays queued, with why and since when on it, so the map and
 * the health check can say so. Written only when the reason changes, not on every turn.
 */
function notePaceHold(store, wake, kind, why, now, waitsFor = 'pace', retryAt = null) {
  if (wake.paceHold?.why === why && !wake.paceHold.until && (wake.paceHold.retryAt || null) === retryAt) return
  store.put('wakes', { ...wake, paceHold: { since: wake.paceHold?.since || iso(now), kind, why, ...(waitsFor === 'pace' ? {} : { for: waitsFor }), ...(retryAt ? { retryAt } : {}) }, updatedAt: iso(now) })
}

/**
 * The free-model bots' runs of the last hour, by the kind of start each bot's runs are (build, check, scout):
 * what modelRest (free-pace.mjs) reads to rest a kind after a "no free model" ending.
 */
function freeRunsByKind(store, { dataDir, env, now }) {
  const kinds = new Map()
  // Read by when the run was made (the index), six times as far back: a run that worked for hours can end this way too.
  const since = iso(now - 6 * MODEL_LOOK_BACK_MS)
  for (const bot of store.objects("SELECT raw FROM agents WHERE adapter_type = 'opencode_local'")) {
    const kind = paceKind(botEnv(envForRun(dataDir, bot), env))
    const runs = store.rows('SELECT started_at AS startedAt, finished_at AS finishedAt, status, error_code AS code FROM runs WHERE agent_id = ? AND created_at >= ?', bot.id, since)
    kinds.set(bot.id, kind)
    kinds.set(kind, [...(kinds.get(kind) || []), ...runs])
  }
  return kinds
}

/** How many of the job's newest ended runs, counted from the newest, failed for want of the network. */
function offlineInARow(store, jobId) {
  const codes = store.rows('SELECT error_code AS code FROM runs WHERE job_id = ? AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT ?', jobId, MOST_OFFLINE_RETRIES + 1)
  const first = codes.findIndex((r) => r.code !== OFFLINE)
  return first < 0 ? codes.length : first
}

/** How many of the job's newest ended runs, counted from the newest, a paid AI refused for its limit. */
function limitInARow(store, jobId) {
  const codes = store.rows('SELECT error_code AS code FROM runs WHERE job_id = ? AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT ?', jobId, MOST_LIMIT_RETRIES + 2)
  const first = codes.findIndex((r) => r.code !== PROVIDER_QUOTA)
  return first < 0 ? codes.length : first
}

/**
 * A run its paid AI refused for its limit leaves one wake for the job, held until the limit resets (`hold`): the time
 * the refusal names, else the bot's own limit wait, else half an hour. Not for a closed or blocked job or the owner's
 * chat, and not when a wake already waits for the job. After MOST_LIMIT_RETRIES in a row it leaves none, and the job
 * says once that it waits for a Retry.
 */
function afterLimitRefusal(store, made, job, agent, quota, text, now) {
  if (job.conversationAgentId || ['done', 'cancelled', 'blocked'].includes(job.status)) return
  const inARow = limitInARow(store, made.issueId)
  if (inARow > MOST_LIMIT_RETRIES) {
    if (inARow === MOST_LIMIT_RETRIES + 1) {
      addComment(store, job.id, { body: `${quota.ai || 'Its AI'} refused the last ${inARow} runs of this job because its limit was used up. Botyard no longer starts it by itself: press Retry when ${quota.ai || 'the AI'} has room again, or give the job to a bot on another AI.` }, { now, actor: { user: 'engine:runs' }, quiet: true })
    }
    return
  }
  if (store.objects("SELECT raw FROM wakes WHERE agent_id = ? AND status = 'queued'", made.agentId).some((w) => w.payload?.issueId === made.issueId)) return
  const notBefore = retryAfterLimit(text, { now, waitUntil: agent.metadata?.limitWait?.until })
  store.put('wakes', {
    id: randomUUID(), companyId: made.companyId, agentId: made.agentId, source: 'automation', reason: 'retry_after_limit', status: 'queued', coalescedCount: 0,
    payload: { issueId: made.issueId, failedRunId: made.id, notBefore: iso(notBefore), limitAi: quota.ai, limitOn: agent.adapterType }, requestedByActorType: 'system', requestedByActorId: 'engine',
    runId: null, requestedAt: iso(now), claimedAt: null, finishedAt: null, error: null, createdAt: iso(now), updatedAt: iso(now),
  })
}

/** True when the newest ended run of a bot on this kind of tool failed for want of the network. */
function kindWasOffline(store, adapterType) {
  const last = store.rows('SELECT r.error_code AS code FROM runs r JOIN agents a ON a.id = r.agent_id WHERE a.adapter_type = ? AND r.finished_at IS NOT NULL ORDER BY r.finished_at DESC LIMIT 1', adapterType || '')
  return last[0]?.code === OFFLINE
}

/**
 * A run stopped for being quiet is started again once on the same job (same folder, same session); a second quiet
 * stop on the job within a day blocks it with the reason, so the lead gives it to another bot or decides.
 */
function afterQuietStop(store, made, job, now) {
  if (!job || ['done', 'cancelled', 'blocked'].includes(job.status)) return
  const actor = { user: 'engine:runs' }
  if (quietStopsOn(store, job.id, now) <= 1) {
    addComment(store, job.id, { body: `${made.error}. Started again once on this job, in the same folder and session.` }, { now, actor, quiet: true })
    store.put('wakes', {
      id: randomUUID(), companyId: made.companyId, agentId: made.agentId, source: 'automation', reason: 'restart_quiet_run', status: 'queued', coalescedCount: 0,
      payload: { issueId: job.id, quietRunId: made.id }, requestedByActorType: 'system', requestedByActorId: 'engine',
      runId: null, requestedAt: iso(now), claimedAt: null, finishedAt: null, error: null, createdAt: iso(now), updatedAt: iso(now),
    })
    return
  }
  addComment(store, job.id, { body: `${made.error}, the second time on this job today. Not started again: blocked so the lead gives it to another bot or decides. Set it to todo to try once more.` }, { now, actor, quiet: true })
  patchJob(store, job.id, { status: 'blocked' }, { now, actor })
}

/** A job held by a budget says so once per reason, and says nothing more until the reason changes or is gone. */
function noteBudget(store, job, over, now) {
  if (!job || job.budgetHold?.kind === over.kind) return
  addComment(store, job.id, { body: `${over.why} It starts by itself when that is no longer so; the limits are in config/runs.json ("budgets").` }, { now, actor: { user: 'engine:runs' }, quiet: true })
  store.put('jobs', { ...store.object('SELECT raw FROM jobs WHERE id = ?', job.id), budgetHold: { kind: over.kind, why: over.why, at: iso(now) } })
}

/**
 * In a chat, what the bot said at the end of its run is its answer: it is put in the conversation as the
 * bot's message, unless the bot already wrote there itself during the run.
 */
function answerInChat(store, made, job, status, said, now) {
  if (status !== 'succeeded' || !job || job.conversationAgentId !== made.agentId || !String(said || '').trim()) return
  const wrote = store.row('SELECT COUNT(*) AS n FROM comments WHERE job_id = ? AND created_by_run_id = ?', job.id, made.id).n
  if (wrote) return
  addComment(store, job.id, { body: said }, { now, actor: { agent: made.agentId, run: made.id } })
}

/** Ask a live run to stop. Its keeper ends the tool and leaves the result, which the next tick books. */
export function cancelRun(store, runId, { dataDir, io = realIo } = {}) {
  const made = store.object('SELECT raw FROM runs WHERE id = ?', runId)
  if (!made || made.status !== 'running') return false
  const dir = path.join(runsDir(dataDir), runId)
  try {
    const { keeper } = JSON.parse(fs.readFileSync(path.join(dir, 'pid.json'), 'utf8'))
    // A keeper still starting up is ended by the signal itself and leaves no result: the tick reads this instead.
    fs.writeFileSync(path.join(dir, STOP_ASKED), '')
    io.stop(keeper)
  } catch { return false }
  return true
}

/**
 * Stop the runs still going on a job that was just cancelled: its work is not wanted. The run that cancelled
 * it, if a bot closed its own job from inside its run, is left to end by itself.
 */
export function stopRunsOfCancelled(store, jobId, { dataDir, io = realIo, actor } = {}) {
  const job = store.object('SELECT raw FROM jobs WHERE id = ?', jobId)
  if (!job || job.status !== 'cancelled') return []
  const stopped = []
  for (const { id } of store.rows("SELECT id FROM runs WHERE job_id = ? AND status = 'running'", job.id)) {
    if (id !== actor?.run && cancelRun(store, id, { dataDir, io })) stopped.push(id)
  }
  return stopped
}

// ── the tick ────────────────────────────────────────────────────────────────────────

const START_RANK = { critical: 0, high: 1, medium: 2, low: 3 }
/** A wake that has waited this long counts one priority higher, so a low job is never left waiting for good. */
export const WAIT_LIFTS_MS = 30 * 60_000

/**
 * Where a waiting wake stands in the order runs are started in: its job's priority (critical first), one step
 * better for each half hour it has waited. Equal ones keep the order they were asked for in.
 */
export function startOrder({ wake, job }, now = Date.now()) {
  const waited = Math.max(0, now - (Date.parse(wake?.requestedAt || '') || now))
  return (START_RANK[job?.priority] ?? START_RANK.medium) - Math.floor(waited / WAIT_LIFTS_MS)
}

/** How long after its start a run with no living keeper and no result is called lost. A living keeper never is. */
const LOST_AFTER_MS = 20_000

/** `stopped`: the owner's Pace is at Stop (pace.mjs), so no new run starts but the owner's own chats. */
export async function tick(store, { dataDir, apiUrl, io = realIo, now = Date.now(), env = process.env, stopped = false, memory = '' } = {}) {
  const report = { finished: [], started: [], skipped: [] }
  for (const made of liveRuns(store, "status = 'running'")) {
    const dir = path.join(runsDir(dataDir), made.id)
    const resultNow = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8')) } catch { return null } }
    let result = resultNow()
    if (!result) {
      let pid = 0
      try { pid = JSON.parse(fs.readFileSync(path.join(dir, 'pid.json'), 'utf8')).keeper } catch { /* not written yet */ }
      if (io.alive(pid) || now - Date.parse(made.startedAt) < LOST_AFTER_MS) continue
      // Looked at again: a keeper may have written its result and ended between the two looks.
      result = resultNow() || { exitCode: null, lost: true, cancelled: fs.existsSync(path.join(dir, STOP_ASKED)), finishedAt: iso(now) }
    }
    // What the run left is measured as it is booked (breaker.mjs): a commit, a new status, a document, a card.
    const booked = finishRun(store, made, result, { dataDir, now })
    // It asks git, so the turn does not wait for it (left-in-git.mjs).
    noteLeft(store, booked, result, now)
    report.finished.push(await measureRun(store, booked, { io, dataDir }))
  }
  const settings = runSettings(dataDir)
  // A run with no sign of life for the quiet minutes is stopped; its booking on a later turn starts it again once.
  for (const { run: quiet, quietMinutes } of quietRuns(store, { dataDir, settings, now, io })) {
    if (!cancelRun(store, quiet.id, { dataDir, io })) continue
    store.put('runs', { ...quiet, quietStop: { at: iso(now), minutes: quietMinutes }, updatedAt: iso(now) })
    ;(report.quiet ||= []).push(quiet.id)
  }
  // The owner's conversation with a bot goes first: a message from the owner is not left behind the bot's queued
  // jobs (a question must not wait behind queued crew jobs). Then the job's priority, then oldest
  // first (startOrder): when runs are short, a critical job is not left behind forty medium ones asked for earlier.
  const most = maxRunsOf(settings)
  let net = null
  const online = async () => (net ??= io.online ? await io.online() : true)
  let freeRuns = null
  const queued = store.objects("SELECT raw FROM wakes WHERE status = 'queued' ORDER BY requested_at")
    .map((wake) => ({ wake, job: store.object('SELECT raw FROM jobs WHERE id = ?', wake.payload?.issueId || '') }))
    .sort((a, b) => Number(Boolean(b.job?.conversationAgentId)) - Number(Boolean(a.job?.conversationAgentId)) || startOrder(a, now) - startOrder(b, now))
  for (let { wake, job } of queued) {
    const agent = store.object('SELECT raw FROM agents WHERE id = ?', wake.agentId)
    const held = hold(store, wake, agent, job, { dataDir, settings, now })
    if (held.breaker) noteBreaker(store, wake, job, held.breaker, now)
    if (held.skip) { store.put('wakes', { ...wake, status: 'skipped', error: held.skip, finishedAt: iso(now), updatedAt: iso(now) }); report.skipped.push({ id: wake.id, why: held.skip }); continue }
    if (held.spin) {
      // The job is stopped, with the reason where its step (or its owner) reads it, instead of running a fifth time.
      store.put('wakes', { ...wake, status: 'skipped', error: held.spin, finishedAt: iso(now), updatedAt: iso(now) })
      addComment(store, job.id, { body: held.say || `${held.spin}: no comment, no document, no card. Blocked so that it is not run again for nothing. Say what is missing (or what to do differently), then set it to todo.` }, { now, actor: { user: 'engine:runs' }, quiet: true })
      patchJob(store, job.id, { status: 'blocked' }, { now, actor: { user: 'engine:runs' } })
      report.skipped.push({ id: wake.id, why: held.spin })
      continue
    }
    if (held.budget) { noteBudget(store, job, held.budget, now); (report.held ||= []).push({ id: wake.id, why: held.budget.why }) }
    if (held.care) (report.held ||= []).push({ id: wake.id, why: held.wait })
    // A bot out of its limit: the wake says so and why, as a free bot's says it waits for a model; gone once it is over.
    if (held.limit) { notePaceHold(store, wake, 'limit', held.limit.why, now, 'limit', held.limit.until); (report.limitHeld ||= []).push({ id: wake.id, why: held.limit.why }) }
    else if (wake.paceHold?.for === 'limit' && !wake.paceHold.until) { const { paceHold, ...rest } = wake; store.put('wakes', { ...rest, updatedAt: iso(now) }); wake = rest }
    if (held.wait) continue
    if (stopped && !job?.conversationAgentId) { report.paced = (report.paced || 0) + 1; continue }
    // The whole crew's limit (config/runs.json, maxRuns): a wake past it waits its turn. The owner's chats are never held by it.
    if (most > 0 && !job?.conversationAgentId && liveCount(store, '1 = 1') >= most) { report.waiting = (report.waiting || 0) + 1; continue }
    // The computer's memory is short (memory.mjs, `memory` is why): a run started now would push it into stalling. The
    // wake stays queued and starts by itself when there is room again. The owner's chats are never held by it.
    if (memory && !job?.conversationAgentId) { report.memoryWaiting = (report.memoryWaiting || 0) + 1; continue }
    // A job that will change the same files as one under way waits for that one to be in main (overlap.mjs): a wait, not a run.
    if (await overlapHold(store, wake, job, { settings, io, now, report })) continue
    // A build of a piece somebody else holds waits until they are done with it (claims.mjs).
    if (claimHold(store, wake, store.object('SELECT raw FROM jobs WHERE id = ?', job?.id || ''), agent, { settings, now, report })) continue
    // After a run failed for want of the network, no run on that kind of tool starts until a name answers again:
    // it would fail the same way within the minute. The wake stays queued and starts by itself (reach.mjs).
    if (kindWasOffline(store, agent.adapterType) && !(await online())) { report.offline = (report.offline || 0) + 1; continue }
    // The free pace is asked before a free run is made, not from inside it: while it holds, the wake stays queued and
    // costs nothing (free-pace.mjs). The owner's chats are not held by it, like every other limit above.
    // After a run ended because no free model answered, free runs of that kind rest, and then one goes first
    // (free-pace.mjs modelRest). Before the pace, so that a start that waits is not counted by it.
    // A wake the owner asked for with Retry now (retryJob) goes ahead of the rest.
    if (agent?.adapterType === 'opencode_local' && !job?.conversationAgentId && !wake.payload?.ownerAsked) {
      const kind = (freeRuns ??= freeRunsByKind(store, { dataDir, env, now })).get(agent.id)
      const why = modelRest(freeRuns.get(kind) || [], now)
      if (why) { notePaceHold(store, wake, kind, why, now, 'model'); (report.modelHeld ||= []).push({ id: wake.id, why }); continue }
    }
    const paced = io.paceAsk ? paceGateOf(agent, botEnv(envForRun(dataDir, agent), env)) : null
    if (paced && !job?.conversationAgentId) {
      const why = await io.paceAsk(paced.gate, paced.kind, now)
      if (why) { notePaceHold(store, wake, paced.kind, why, now); (report.paceHeld ||= []).push({ id: wake.id, why }); continue }
    }
    if (job?.budgetHold) { const fresh = store.object('SELECT raw FROM jobs WHERE id = ?', job.id); delete fresh.budgetHold; store.put('jobs', fresh) }
    // A wake the pace held keeps how long it waited (health.mjs paceWaits measures it).
    const starting = wake.paceHold ? { ...wake, paceHold: { ...wake.paceHold, until: iso(now) } } : wake
    try {
      report.started.push(await startRun(store, starting, { dataDir, apiUrl, io, now, env, paceAsked: Boolean(paced) }))
      freeRuns = null
    } catch (err) {
      const why = err instanceof AdapterError ? err.message : `The run could not be set up: ${err.message}`
      store.put('wakes', { ...wake, status: 'failed', error: why, finishedAt: iso(now), updatedAt: iso(now) })
      report.skipped.push({ id: wake.id, why })
    }
  }
  return report
}
