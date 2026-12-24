/**
 * The one way Botyard's own code runs git.
 *
 * A bot can write its job's folder, and git reads what is there: a repository made inside that folder and added to the
 * index like a submodule is entered by a plain `git status`, `git diff` or `git merge`, which then runs the programs
 * that repository's own settings name, outside any sandbox. So every git command of the service goes through
 * `gitArgs`: it pins off what leads to a program, keeps git out of nested repositories, and refuses a command nobody
 * has checked for this. A test (test/safe-git.test.mjs) fails on a git call that goes round it.
 *
 * Before any of that it asks whose repository this is (repositories.mjs): in a project folder whose repository is not the
 * one written down, no git is started at all. The pins are for the repositories that are yours.
 */
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { GitWaits, findGit, ledTo, mustBeKnown } from './repositories.mjs'

// Which repository git uses follows from the folder, and that is what is checked. These would lead it to another one: git
// sets them for a hook, and a shell may have left one.
for (const name of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE']) delete process.env[name]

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

/** A question to git about the folder a command is about to run in. It waits like the command itself. */
const ask = (cwd, args) => {
  mustBeKnown(cwd)
  return spawnSync('git', ['-C', cwd, '-c', PINNED[0], ...args], { encoding: 'utf8', timeout: 10_000 })
}
const listed = (got) => {
  if (got.status === 1) return [] // none is set
  if (got.status !== 0) throw new Error(`Botyard does not run git here: the folder's settings could not be read. ${String(got.stderr || got.error?.message || '').trim()}`)
  return text(got).split('\0').filter(Boolean)
}
/** What git said. A name that is not text here could not be handed back to git as it is, so it could not be switched off. */
const text = (got) => {
  if (String(got.stdout).includes('\uFFFD')) throw new Error('Botyard does not run git here: a name in the settings is not UTF-8 text, so what it stands for cannot be switched off. Rename it.')
  return String(got.stdout)
}

/**
 * The repository's settings files and every file they can include, whatever the condition of an `includeIf` says: a
 * condition can match the folder git is about to make and not this one.
 */
function settingsFiles(cwd) {
  const got = ask(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir'])
  if (got.status !== 0) return [] // no repository, so git has nothing to make a folder from
  const [common, gitDir] = String(got.stdout).split('\n')
  // A new folder gets a copy of config.worktree, in a folder of its own under worktrees/.
  const copy = path.join(common, 'worktrees', '_')
  const todo = [[path.join(common, 'config'), [common]], [path.join(gitDir, 'config.worktree'), [gitDir, copy]]]
  const seen = new Set()
  while (todo.length) {
    const [file, froms] = todo.pop()
    if (seen.has(file) || !fs.existsSync(file)) continue
    seen.add(file)
    for (const entry of listed(ask(cwd, ['config', '--file', file, '--no-includes', '--type=path', '-z', '--get-regexp', '^include(if)?\\.']))) {
      const value = entry.slice(entry.indexOf('\n') + 1)
      for (const from of froms) {
        const file = ledTo(from, value)
        todo.push([file, [path.dirname(file)]])
      }
    }
  }
  return [...seen]
}

/** The `<name>`s of the `<section>.<name>.<key>` settings in `entries`, the empty name among them. */
const namesIn = (section, keys) => keys.filter((key) => key.lastIndexOf('.') > section.length).map((key) => key.slice(section.length + 1, key.lastIndexOf('.')))

/**
 * The names of the filters that a folder's own settings define: programs git runs on the folder's files. Yours in the
 * settings of your account (git-lfs as usually installed) are not listed. `anyCondition` counts the files an
 * `includeIf` names too, whether or not it matches this folder.
 */
export function ownFilterNames(cwd, { anyCondition = false } = {}) {
  const words = listed(ask(cwd, ['config', '--show-scope', '--name-only', '-z', '--get-regexp', '^filter\\.']))
  const keys = words.filter((key, i) => i % 2 && ['local', 'worktree'].includes(words[i - 1]))
  if (anyCondition) for (const file of settingsFiles(cwd)) keys.push(...listed(ask(cwd, ['config', '--file', file, '--no-includes', '--name-only', '-z', '--get-regexp', '^filter\\.'])))
  return [...new Set(namesIn('filter', keys))]
}

/** The pins that switch those off. An empty program is none. */
function noOwnFilters(cwd, how) {
  return ownFilterNames(cwd, how).flatMap((name) => {
    if (name.includes('=')) throw new Error(`Botyard does not run git here: the filter name "${name}" in the folder's settings holds "=", so it cannot be switched off. Rename it.`)
    return ['clean=', 'smudge=', 'process=', 'required=false'].map((pin) => `filter.${name}.${pin}`)
  })
}

/**
 * Git 2.54 and later take hooks from settings too (`hook.<name>.command`), which `core.hooksPath` does not stop. Each
 * one is switched off by its name, wherever it is set. A folder git cannot read is left to the command itself to refuse.
 */
function noSetHooks(cwd, { anyCondition = false } = {}) {
  if (!fs.existsSync(cwd)) return []
  const list = ['--name-only', '-z', '--get-regexp', '^hook\\.']
  const got = ask(cwd, ['config', ...list])
  if (got.status !== 0 && got.status !== 1) return []
  const keys = listed(got)
  if (anyCondition) for (const file of settingsFiles(cwd)) keys.push(...listed(ask(cwd, ['config', '--file', file, '--no-includes', ...list])))
  return [...new Set(namesIn('hook', keys))].map((name) => {
    if (name.includes('=')) throw new Error(`Botyard does not run git here: the hook name "${name}" in the settings holds "=", so it cannot be switched off. Rename it.`)
    return `hook.${name}.enabled=false`
  })
}

/**
 * The names every .gitmodules of a folder gives (the file, the index and the last commit: git reads the first there is),
 * and those of each commit in `targets`, whose file is the one there after a switch or a merge to it.
 */
export function submoduleNames(cwd, targets = []) {
  const read = (args) => {
    const got = ask(cwd, args)
    return got.status === 0 ? text(got) : ''
  }
  const top = read(['rev-parse', '--show-toplevel']).trim()
  if (!top) return []
  const list = ['--name-only', '-z', '--get-regexp', '^submodule\\.']
  const found = [['--file', path.join(top, '.gitmodules')], ['--blob', ':.gitmodules'], ['--blob', 'HEAD:.gitmodules'], ...targets.map((target) => ['--blob', `${target}:.gitmodules`])]
    .flatMap((from) => read(['config', ...from, ...list]).split('\0'))
    .map((key) => key.slice('submodule.'.length, key.lastIndexOf('.')))
  return [...new Set(found.filter(Boolean))]
}

/** What may be asked of a repository that is in no project yet (a folder the owner names to add): these start nothing. */
const LOOKS = new Set(['rev-parse', 'remote'])
/** Does this command read no repository at all? The version, and settings in a file it names or in your account. */
const noRepository = (command, rest) => command === '--version' || (command === 'config' && rest.some((word) => ['--global', '--system', '-f', '--file'].includes(word)))

/**
 * `args` as git is to be given them. Throws GitWaits where the repository is not known to be yours. `cwd` is where the command runs when `args` does not say with -C. `ownerHooks` is
 * for the landing's merge and push alone, which run the project's own checks. `ownFilters: false` switches off the
 * filters the folder's own settings name; `worktree add` has them off always. `outside` lets the few commands in LOOKS
 * read a repository that is in no project. Throws on a command not listed above.
 */
export function gitArgs(args, { cwd = process.cwd(), ownerHooks = false, ownFilters = true, outside = false } = {}) {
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
  const alone = noRepository(command, rest)
  const looks = outside && LOOKS.has(command)
  if (command === 'init') { if (findGit(dir)) throw new GitWaits(`Botyard does not start git in ${dir}: there is a repository already.`) } else if (!alone) mustBeKnown(dir, { outside: looks })
  const pins = [...PINNED, ...(ownerHooks ? [] : [NO_HOOKS])]
  const adds = command === 'worktree' && rest[0] === 'add'
  if (!ownFilters || adds) pins.push(...noOwnFilters(dir, { anyCondition: adds }))
  if (!ownerHooks && !alone && !looks && command !== 'init') pins.push(...noSetHooks(dir, { anyCondition: adds }))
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
  const pins = [...PINNED, NO_HOOKS, ...noSetHooks(cwd), ...submoduleNames(cwd).map((name) => `submodule.${name}.ignore=dirty`)]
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

const split = ({ ownerHooks, ownFilters, outside, ...options } = {}) => [{ cwd: options.cwd, ownerHooks, ownFilters, outside }, options]
/** spawnSync, execFileSync and execFile of git, through gitArgs. A git that waits ends like one that failed, with the words for it. */
export function gitSpawnSync(args, options) {
  const [how, rest] = split(options)
  let words
  try { words = gitArgs(args, how) } catch (err) {
    if (!err.waits) throw err
    return { pid: 0, status: 128, signal: null, stdout: '', stderr: err.message, output: [null, '', err.message], error: err }
  }
  return spawnSync('git', words, rest)
}
export function gitExecSync(args, options) {
  const [how, rest] = split(options)
  return execFileSync('git', gitArgs(args, how), rest)
}
export function gitExecFile(args, options, done) {
  const [how, rest] = split(options)
  let words
  try { words = gitArgs(args, how) } catch (err) {
    if (!err.waits) throw err
    process.nextTick(done, err, '', err.message)
    return null
  }
  return execFile('git', words, rest, done)
}
