/**
 * Every name the engine gives to something outside itself, in one place: the variables a run is
 * told, the folder a job is worked in, and the folders under the engine's data folder. The rest of
 * the engine asks here and never writes one of these out by hand, so renaming them is a change to
 * this file alone.
 */
import os from 'node:os'
import path from 'node:path'

/** The start of every variable a run is told. */
const RUN_PREFIX = 'BOTYARD_'

/** The variables a run is told, by what each one is. */
export const RUN_VARS = {
  apiUrl: `${RUN_PREFIX}API_URL`,
  apiKey: `${RUN_PREFIX}API_KEY`,
  runId: `${RUN_PREFIX}RUN_ID`,
  jobId: `${RUN_PREFIX}JOB_ID`,
  botId: `${RUN_PREFIX}BOT_ID`,
  /** '1' when the run is the owner's chat with a bot (no work to finish), empty for a job. */
  chat: `${RUN_PREFIX}CHAT`,
  studioId: `${RUN_PREFIX}ID`,
  wakeReason: `${RUN_PREFIX}WAKE_REASON`,
  wakeCommentId: `${RUN_PREFIX}WAKE_COMMENT_ID`,
  cwd: `${RUN_PREFIX}WORKSPACE_CWD`,
  branch: `${RUN_PREFIX}WORKSPACE_BRANCH`,
  scratch: `${RUN_PREFIX}SCRATCH_DIR`,
  command: `${RUN_PREFIX}RESOLVED_COMMAND`,
  /** Where `botyard-detach` asks the run's keeper to start a job that outlives the run (detached.mjs); set by the keeper. */
  detachDir: `${RUN_PREFIX}DETACH_DIR`,
  /** Where crew/repo-worktree.py asks the run's keeper for a job folder in a second repository (second-worktree.mjs); set by the keeper. */
  worktreeDir: `${RUN_PREFIX}WORKTREE_DIR`,
  /** Where a detached job says when it waits in a queue and when it runs (detached.mjs); set for each such job. */
  detachState: `${RUN_PREFIX}DETACH_STATE`,
}

/** The folder in a run's temp folder where crew/repo-worktree.py leaves its requests for the run's keeper (second-worktree.mjs). */
export const WORKTREE_FOLDER = '.botyard-worktrees'
/** The folder in a run's temp folder where `botyard-detach` leaves its requests for the run's keeper (detached.mjs). */
export const DETACH_FOLDER = '.botyard-detach'
/** What a detached job's processes carry, so the leftover sweep gives them their time cap (leftovers.mjs). */
export const DETACHED_VAR = `${RUN_PREFIX}DETACHED`

/** The run's variables with their values: `{ apiUrl: 'http://…' }` → `{ <name>: 'http://…' }`. Anything not given is ''. */
export function runVars(values = {}) {
  const out = {}
  for (const [what, name] of Object.entries(RUN_VARS)) out[name] = values[what] === undefined || values[what] === null ? '' : String(values[what])
  // Says which engine woke the bot, for the crew's launchers.
  out.BOTYARD_ENGINE = '1'
  return out
}

/** How a run's own pass starts, so the engine knows its own at a glance. */
export const PASS_PREFIX = 'stu_'

/** The yard's own folder inside a project's repository, and a job's own folder in it. */
/** A failed run's code when no free model answered: the bot never got a model to work on, and is woken again when one answers. */
export const NO_FREE_MODEL = 'no_free_model'
/** A failed run's code when a paid AI (Claude, Codex, Gemini) refused it because its limit is used up: the job runs again when it resets (limit-refusal.mjs). */
export const PROVIDER_QUOTA = 'provider_quota'
/**
 * Codes of a failed run that the bot did not fail: the pace kept it from running, the computer was off the network,
 * no free model answered, or its paid AI was out of its limit. Not counted against the bot.
 */
export const KEPT_CODES = ['pace_hold', 'offline', NO_FREE_MODEL, PROVIDER_QUOTA]
/** The same codes as the inside of an SQL `IN (...)`, for the pages that count failures in the store itself. */
export const KEPT_CODES_SQL = KEPT_CODES.map((code) => `'${code}'`).join(', ')

export const YARD_FOLDER = '.botyard'
export const worktreeDir = (repo, name) => path.join(repo, YARD_FOLDER, 'worktrees', name)

/** Git's own folder for its linked worktrees, inside a repository's git folder. */
export const GIT_WORKTREES = 'worktrees'
/** In a job folder's own folder there: the job it was made for, when a run asked for it (second-worktree.mjs). */
export const JOB_MARK = 'botyard-job'
/** After the name of such a folder while the new one that takes its place is being made. */
export const NEXT_MARK = '.botyard-new'
/** In the git folder: what stands for that folder while a run has it open (second-worktree.mjs), with the name after it. */
export const OPEN_MARK = 'botyard-open-'

// ── the engine's own variables and folders ──────────────────────────────────────────

/** What the engine itself reads from its surroundings when started directly. */
export const ENGINE_VARS = { port: 'BOTYARD_ENGINE_PORT', dataDir: 'BOTYARD_HOME', runs: 'BOTYARD_ENGINE_RUNS' }
export const DEFAULT_PORT = 3210

/** The data folder when none is given: Botyard's home folder, `~/.botyard`. */
export const defaultDataDir = () => path.join(os.homedir(), '.botyard')

export const storeFile = (dataDir) => path.join(dataDir, 'studio.db')
export const runLogsDir = (dataDir) => path.join(dataDir, 'run-logs')
export const runsDir = (dataDir) => path.join(dataDir, 'runs')
/** In a run's folder: the engine was asked to stop the run. */
export const STOP_ASKED = 'stop-asked'
/** In a run's folder: the engine has booked the run as over, so its keeper starts no tool. */
export const RUN_CLOSED = 'closed'
export const filesDir = (dataDir) => path.join(dataDir, 'files')
/** Secret values: a folder only the owner can read. */
export const keysDir = (dataDir) => path.join(dataDir, 'keys')
export const botSecretsFile = (dataDir) => path.join(keysDir(dataDir), 'bot-env.json')
/** The instructions of bots that have no file of their own elsewhere. */
export const instructionsDir = (dataDir) => path.join(dataDir, 'instructions')
/** What a hidden value reads as. */
export const HIDDEN = '***REDACTED***'
export const isHidden = (value) => /^\*+REDACTED\*+$/.test(String(value ?? ''))

/** What a bot is kept from, told to its run as words (push, commit, edit), for the tool's own guards. */
export const MAY_NOT_VAR = 'BOTYARD_MAY_NOT'

/**
 * Keys for the free-model providers, pasted on the setup page: one line each in the keys folder.
 * A free-model bot's run is handed the ones that are there, under the names the provider's tools read. Which providers
 * there are is crew/free-providers.json (runner.mjs `providerKeys`); these two are for a yard where it cannot be read.
 */
export const PROVIDER_KEYS = { 'openrouter.key': ['OPENROUTER_API_KEY'], 'nvidia.key': ['NVIDIA_API_KEY'] }
