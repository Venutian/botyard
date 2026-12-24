/**
 * The one way Botyard's own code runs git.
 *
 * A bot can write its job's folder, and git reads what is there: a repository made inside that folder and added to the
 * index like a submodule is entered by a plain `git status`, `git diff` or `git merge`, which then runs the programs
 * that repository's own settings name, outside any sandbox. So every git command of the service goes through
 * `gitArgs`: it pins off what leads to a program, keeps git out of nested repositories, and refuses a command nobody
 * has checked for this. A test (test/safe-git.test.mjs) fails on a git call that goes round it.
 */
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import path from 'node:path'

const PINNED = [
  'core.fsmonitor=false', // a program named by the repository, run by any command that reads the index
  'submodule.recurse=false',
  'diff.submodule=short', // the other forms run git inside the submodule
  'status.submoduleSummary=false',
  'diff.ignoreSubmodules=dirty', // the commit a submodule is at, never the files in it
  'log.showSignature=false',
]
// Hooks are off too: one found through a relative core.hooksPath is a file of the folder, which the bot writes.
const NO_HOOKS = 'core.hooksPath=/dev/null'

// Only a submodule's commit is compared. On the command line this beats `ignore = none` (and `all`) in a .gitmodules.
const STAY_OUT = ['--ignore-submodules=dirty']
/** What may be run, with what each needs added. Commands not here are refused: see the test before adding one. */
const COMMANDS = {
  status: STAY_OUT, diff: STAY_OUT, log: STAY_OUT, show: STAY_OUT,
  fetch: ['--no-recurse-submodules'], push: ['--recurse-submodules=no'],
  // No flag keeps these two out, only the setting of each submodule by name (submoduleNames).
  merge: [], switch: [],
  // These read commits, refs, settings and the index, and make folders of their own; none enters a nested repository.
  'rev-parse': [], 'rev-list': [], 'merge-base': [], 'merge-tree': [], 'commit-tree': [], 'cat-file': [], 'symbolic-ref': [],
  'for-each-ref': [], 'ls-files': [], 'ls-remote': [], 'check-ignore': [], branch: [], cherry: [], config: [], remote: [], init: [], clone: [],
  // `remove` without --force looks at the folder, and refuses one that holds a submodule before it enters it.
  worktree: [], '--version': [],
}
const WORKTREE = new Set(['add', 'remove', 'prune', 'list'])
const OVERRIDES = /^--(ignore-submodules|submodule|recurse-submodules)(=|$)/

/**
 * The names of the filters that a folder's own settings define: programs git runs on the folder's files. Yours in the
 * settings of your account (git-lfs as usually installed) are not listed.
 */
export function ownFilterNames(cwd) {
  const got = spawnSync('git', ['-C', cwd, '-c', PINNED[0], 'config', '--show-scope', '--name-only', '-z', '--get-regexp', '^filter\\.'], { encoding: 'utf8', timeout: 10_000 })
  if (got.status === 1) return [] // none is set
  if (got.status !== 0) throw new Error(`Botyard does not run git here: the folder's settings could not be read. ${String(got.stderr || got.error?.message || '').trim()}`)
  const words = String(got.stdout).split('\0')
  const names = words.filter((key, i) => i % 2 && ['local', 'worktree'].includes(words[i - 1])).map((key) => key.slice('filter.'.length, key.lastIndexOf('.')))
  return [...new Set(names.filter(Boolean))]
}

/** The pins that switch those off. An empty program is none. */
function noOwnFilters(cwd) {
  return ownFilterNames(cwd).flatMap((name) => {
    if (name.includes('=')) throw new Error(`Botyard does not run git here: the filter name "${name}" in the folder's settings holds "=", so it cannot be switched off. Rename it.`)
    return ['clean=', 'smudge=', 'process=', 'required=false'].map((pin) => `filter.${name}.${pin}`)
  })
}

/**
 * The names every .gitmodules of a folder gives (the file, the index and the last commit: git reads the first there is),
 * and those of each commit in `targets`, whose file is the one there after a switch or a merge to it.
 */
export function submoduleNames(cwd, targets = []) {
  const read = (args) => {
    const got = spawnSync('git', ['-C', cwd, '-c', PINNED[0], ...args], { encoding: 'utf8', timeout: 10_000 })
    return got.status === 0 ? String(got.stdout) : ''
  }
  const top = read(['rev-parse', '--show-toplevel']).trim()
  if (!top) return []
  const list = ['--name-only', '-z', '--get-regexp', '^submodule\\.']
  const found = [['--file', path.join(top, '.gitmodules')], ['--blob', ':.gitmodules'], ['--blob', 'HEAD:.gitmodules'], ...targets.map((target) => ['--blob', `${target}:.gitmodules`])]
    .flatMap((from) => read(['config', ...from, ...list]).split('\0'))
    .map((key) => key.slice('submodule.'.length, key.lastIndexOf('.')))
  return [...new Set(found.filter(Boolean))]
}

/**
 * `args` as git is to be given them. `cwd` is where the command runs when `args` does not say with -C. `ownerHooks` is
 * for the landing's merge and push alone, which run the project's own checks. `ownFilters: false` switches off the
 * filters the folder's own settings name; `worktree add` has them off always. Throws on a command not listed above.
 */
export function gitArgs(args, { cwd = process.cwd(), ownerHooks = false, ownFilters = true } = {}) {
  let at = 0
  let dir = cwd
  while (at < args.length && ['-C', '-c', '--no-pager'].includes(args[at])) {
    if (args[at] === '-C') dir = path.resolve(dir, args[at + 1])
    at += args[at] === '--no-pager' ? 1 : 2
  }
  const [command, ...rest] = args.slice(at)
  if (!Object.hasOwn(COMMANDS, command) || (command === 'worktree' && !WORKTREE.has(rest[0]))) {
    throw new Error(`Botyard does not run "git ${command === 'worktree' ? `worktree ${rest[0]}` : command}": it is not checked to stay out of a repository a bot made in the folder (studio/server/lib/safe-git.mjs).`)
  }
  const pins = [...PINNED, ...(ownerHooks ? [] : [NO_HOOKS])]
  // A project folder that was no repository can have been made into one by a run, filter and all.
  if (!ownFilters || (command === 'worktree' && rest[0] === 'add')) pins.push(...noOwnFilters(dir))
  if (command === 'merge' || command === 'switch') {
    const targets = rest.filter((word) => word === '-' || !word.startsWith('-')).map((word) => (word === '-' ? '@{-1}' : word))
    for (const name of submoduleNames(dir, targets)) {
      if (name.includes('=')) throw new Error(`Botyard does not run "git ${command}" here: the submodule name "${name}" in .gitmodules holds "=", so it cannot be kept out of. Rename it.`)
      pins.push(`submodule.${name}.ignore=dirty`)
    }
  }
  // What a caller says about submodules is dropped, up to "--", after which the words are names of files.
  const end = rest.indexOf('--')
  const kept = rest.filter((word, i) => (end >= 0 && i > end) || !OVERRIDES.test(word))
  return [...args.slice(0, at), ...pins.flatMap((pin) => ['-c', pin]), command, ...COMMANDS[command], ...kept]
}

/**
 * The same pins for a program that runs git itself (gh): git reads them from the environment of whatever starts it.
 */
export function gitEnv(cwd = process.cwd(), env = process.env) {
  const pins = [...PINNED, NO_HOOKS, ...submoduleNames(cwd).map((name) => `submodule.${name}.ignore=dirty`)]
  let n = Number(env.GIT_CONFIG_COUNT) || 0
  const out = {}
  for (const pin of pins) {
    const cut = pin.lastIndexOf('=')
    out[`GIT_CONFIG_KEY_${n}`] = pin.slice(0, cut)
    out[`GIT_CONFIG_VALUE_${n}`] = pin.slice(cut + 1)
    n++
  }
  return { ...out, GIT_CONFIG_COUNT: String(n) }
}

const split = ({ ownerHooks, ownFilters, ...options } = {}) => [{ cwd: options.cwd, ownerHooks, ownFilters }, options]
/** spawnSync, execFileSync and execFile of git, through gitArgs. */
export function gitSpawnSync(args, options) {
  const [how, rest] = split(options)
  return spawnSync('git', gitArgs(args, how), rest)
}
export function gitExecSync(args, options) {
  const [how, rest] = split(options)
  return execFileSync('git', gitArgs(args, how), rest)
}
export function gitExecFile(args, options, done) {
  const [how, rest] = split(options)
  return execFile('git', gitArgs(args, how), rest, done)
}
