/**
 * Who a bot's commits are signed as, and keeping that out of the repositories' shared git config.
 *
 * Every run gets its identity through the environment only (GIT_AUTHOR_NAME/EMAIL, GIT_COMMITTER_NAME/EMAIL): its
 * bot's first name and the yard's commit address. Git reads these before any config, so a run never needs to write
 * one. A worktree shares the repository's `config` with the main checkout, so a bot's `git config user.name` inside
 * its worktree would change the identity of everyone working in that repository (a bot once set several
 * repos to its own name). So: inside the sandbox that file is read-only (sandbox.mjs); a run without the sandbox has
 * any user.* change it made put back when it ends (run-one.mjs); and the health checklist names any project repo
 * whose own user.name or user.email differs from the yard's. A run that wants a setting of its own gives it with the
 * command (`git -c name=value`): inside the sandbox its worktree's config (`git config --worktree`) is read-only too, since
 * `core.hooksPath` there would lead git outside the sandbox to hooks of the run's own.
 *
 * The yard's commit identity: BOTYARD_GIT_NOREPLY (or BOTYARD_GIT_EMAIL) for the address, else the owner's own global
 * user.email; the owner's global user.name for the name. Read from the owner's own ~/.gitconfig, never a config a bot
 * runs under (GIT_CONFIG_GLOBAL), which a bot or a test can write. With no address, nothing is set.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { gitFolderOf } from './sandbox.mjs'
import { gitArgs } from '../lib/safe-git.mjs'

export const IDENTITY_KEYS = ['user.name', 'user.email']
const KEEP_MS = 60_000

/** The environment with every variable that points git at another config left out. */
function ownerEnv(env) {
  const out = {}
  for (const [k, v] of Object.entries(env || {})) {
    if (v === undefined || /^GIT_CONFIG/.test(k) || k === 'GIT_DIR') continue
    out[k] = v
  }
  return out
}

const gitOut = (run, args, opts = {}) => {
  try {
    const done = run('git', gitArgs(args), { encoding: 'utf8', timeout: 10_000, ...opts })
    return done && done.status === 0 ? String(done.stdout || '').trim() : ''
  } catch { return '' }
}

let kept = null
/** The yard's commit identity `{ name, email }` (either may be ''). Kept a minute; a test hands in its own `run`. */
export function yardIdentity({ env = process.env, run = spawnSync, now = Date.now() } = {}) {
  const key = `${env.HOME}|${env.BOTYARD_GIT_NOREPLY || ''}|${env.BOTYARD_GIT_EMAIL || ''}`
  const own = run === spawnSync
  if (own && kept && kept.key === key && now - kept.at < KEEP_MS) return kept.value
  const clean = ownerEnv(env)
  const opts = { env: clean, cwd: clean.HOME && fs.existsSync(clean.HOME) ? clean.HOME : undefined }
  const email = String(env.BOTYARD_GIT_NOREPLY || env.BOTYARD_GIT_EMAIL || '').trim() || gitOut(run, ['config', '--global', '--get', 'user.email'], opts)
  const name = gitOut(run, ['config', '--global', '--get', 'user.name'], opts)
  const value = { name, email }
  if (own) kept = { key, at: now, value }
  return value
}

/** 'Ada The Tester' becomes 'Ada'; nothing usable becomes 'bot'. */
export const firstName = (name) => String(name || '').trim().split(/[^A-Za-z0-9]+/).filter(Boolean)[0] || 'bot'

/** The four variables a run signs its commits with: its bot's first name and the yard's address. {} with no address. */
export function identityEnv(botName, yard) {
  if (!yard?.email) return {}
  const name = firstName(botName)
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: yard.email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: yard.email }
}

/** The repository's shared config file for a folder in it (a worktree's is its main repository's), or ''. */
export function sharedConfigOf(cwd, deps) {
  const git = cwd ? gitFolderOf(cwd, deps) : ''
  return git ? path.join(git, 'config') : ''
}

/** The identity a config file itself sets: `{ 'user.name': [...], 'user.email': [...] }`. */
export function identityIn(file, { run = spawnSync } = {}) {
  const out = {}
  for (const key of IDENTITY_KEYS) {
    const got = gitOut(run, ['config', '--file', file, '--get-all', key])
    out[key] = got ? got.split('\n') : []
  }
  return out
}

/**
 * Sets a config file's identity back to `before` where it now differs, and returns what was put back, one line each.
 * Only user.* is touched: anything else changed meanwhile stays.
 */
export function putBack(file, before, { run = spawnSync } = {}) {
  if (!file || !before || !fs.existsSync(file)) return []
  const now = identityIn(file, { run })
  const changed = IDENTITY_KEYS.filter((k) => JSON.stringify(now[k]) !== JSON.stringify(before[k] || []))
  for (const key of changed) {
    run('git', gitArgs(['config', '--file', file, '--unset-all', key]), { encoding: 'utf8', timeout: 10_000 })
    for (const value of before[key] || []) run('git', gitArgs(['config', '--file', file, '--add', key, value]), { encoding: 'utf8', timeout: 10_000 })
  }
  return changed.map((k) => `${k} ${(now[k] || []).join(', ') || '(unset)'} → ${(before[k] || []).join(', ') || '(unset)'}`)
}

/**
 * The project repos whose own (shared) config sets a user.name or user.email other than the yard's, each as
 * `{ repo, file, name, email }`. A repo that sets none is fine: its commits take the owner's or the run's identity.
 */
export function driftedRepos(folders, yard, { run = spawnSync } = {}) {
  const seen = new Set()
  const out = []
  for (const folder of folders) {
    if (!folder || !fs.existsSync(folder)) continue
    const file = sharedConfigOf(folder)
    if (!file || seen.has(file) || !fs.existsSync(file)) continue
    seen.add(file)
    const set = identityIn(file, { run })
    const name = set['user.name'].at(-1) || ''
    const email = set['user.email'].at(-1) || ''
    const wrongName = Boolean(name && yard.name && name !== yard.name)
    const wrongMail = Boolean(email && yard.email && email.toLowerCase() !== yard.email.toLowerCase())
    // The repo is the folder its .git sits in; a bare repository is named by its own folder.
    const git = path.dirname(file)
    if (wrongName || wrongMail) out.push({ repo: path.basename(git) === '.git' ? path.dirname(git) : git, file, name, email })
  }
  return out
}
