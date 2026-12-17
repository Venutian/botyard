#!/usr/bin/env node
/**
 * Tests that work takes away, no AI: a landing refuses work that deletes a test file and does not say so.
 *
 * A builder that deletes a test file by mistake leaves a suite that still passes: the tests are simply gone. One yard,
 * 15 Dec 2026: a build deleted a 1,104-line test file (43 tests) with a commit message about something else, the
 * landing ran no suite that missed it, and only CI after the push turned red. Tests are taken out on purpose only, and
 * then the work's own commit messages name each file (its path or its file name) and say why.
 *
 *   node land-tests.mjs --repo DIR --base main --commit SHA
 *   node land-tests.mjs --repo DIR --check SHA     a commit or merge already on main (no base needed)
 *
 * A floor lowered with no test file taken out goes back too. One yard, 17 Dec 2026: a builder whose sandbox could not
 * run some tests lowered the studio floor from 1505 to 1495 to make its own run pass; every test was still there, so
 * the floor only stopped guarding them. The floor file says it is lowered only when tests are taken out on purpose.
 *
 * prints `{ removed, unnamed, lowered }` as JSON and ends with status 1 when a removed test file is not named or a floor
 * is lowered with no test file removed, 2 when git could not answer. The landing step (land.mjs) and any other landing (a yard's own scripts) call the same check.
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** A test file, by the names the common runners look for: `x.test.mjs`, `x.spec.ts`, `test_x.py`, `x_test.go`. */
const TEST_FILE = [/\.(?:test|spec)\.[a-z0-9]+$/i, /^test_[^/]+\.(?:py|gd)$/i, /_test\.(?:py|go|gd)$/i]

export function isTestFile(file) {
  const name = path.posix.basename(String(file || '').replace(/\\/g, '/'))
  return TEST_FILE.some((shape) => shape.test(name))
}

/**
 * The words that say a test file was taken out. "back", "test" and "file" are not among them: a message that says a test
 * "is back" while its file is deleted (one yard, 16 Dec 2026) must not pass for one that owns up to the deletion.
 */
const TAKEN_OUT = /\b(?:delet\w*|remov\w*|dropp\w*|moved?|go|goes|gone|folded|merged|replaced|retired|split)\b/i

/**
 * Of the removed test files, the ones the messages do not name: a file counts as named when one line of a message holds
 * its path or its file name together with a word that says it was taken out (deleted, removed, dropped, moved ...). Pure.
 */
export function unnamedOf(removed, messages) {
  const lines = String(messages || '').split('\n').filter((line) => TAKEN_OUT.test(line))
  return removed.filter((file) => !lines.some((line) => line.includes(file) || line.includes(path.posix.basename(file))))
}

/** The test floor file, the fewest tests each suite must pass (tools/test-floor.mjs reads it). */
export const FLOOR_FILE = 'tools/test-floor.json'

/** The suites whose floor number is lower in `after` than in `before` (both the floor file's JSON text): `[{ suite, from, to }]`. Pure. */
export function loweredOf(before, after) {
  const read = (text) => { try { const value = JSON.parse(text); return value && typeof value === 'object' ? value : {} } catch { return {} } }
  const was = read(before)
  const now = read(after)
  return Object.keys(now)
    .filter((suite) => typeof was[suite] === 'number' && typeof now[suite] === 'number' && now[suite] < was[suite])
    .map((suite) => ({ suite, from: was[suite], to: now[suite] }))
}

/**
 * The test files the work deletes (a rename is no delete), those its commit messages do not name, and the floors it
 * lowers while it deletes no test file: `{ removed, unnamed, lowered }`, or `{ error }` when git could not answer.
 */
export function removedTests({ repo, base = 'main', commit }) {
  const git = (...args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const gone = git('diff', '--name-only', '--diff-filter=D', '-M', `${base}...${commit}`)
  if (gone.status !== 0) return { error: String(gone.stderr || '').trim().slice(-400) || `git diff ended with ${gone.status}` }
  const removed = gone.stdout.split('\n').map((l) => l.trim()).filter((f) => f && isTestFile(f))
  if (!removed.length) {
    const from = git('merge-base', base, commit)
    const floor = (at) => { const shown = git('show', `${at}:${FLOOR_FILE}`); return shown.status === 0 ? shown.stdout : '' }
    const lowered = from.status === 0 ? loweredOf(floor(from.stdout.trim()), floor(commit)) : []
    return { removed, unnamed: [], lowered }
  }
  const log = git('log', '--format=%B', `${base}..${commit}`)
  if (log.status !== 0) return { error: String(log.stderr || '').trim().slice(-400) || `git log ended with ${log.status}` }
  return { removed, unnamed: unnamedOf(removed, log.stdout), lowered: [] }
}

/**
 * The same check for a commit already on a branch, for a person to catch a direct commit or a merge that never went
 * through the landing step: a merge commit is checked as its second parent against its first, any other commit against
 * its parent. Returns what removedTests returns.
 */
export function removedByCommit({ repo, commit }) {
  const parents = spawnSync('git', ['-C', repo, 'rev-list', '--parents', '-n', '1', commit], { encoding: 'utf8' })
  if (parents.status !== 0) return { error: String(parents.stderr || '').trim().slice(-400) || `git rev-list ended with ${parents.status}` }
  const [, first, second] = parents.stdout.trim().split(/\s+/)
  if (!first) return { removed: [], unnamed: [], lowered: [] }
  return second ? removedTests({ repo, base: first, commit: second }) : removedTests({ repo, base: first, commit })
}

/** The words for a builder whose work deletes tests without saying so. Pure. */
export function removedWords(unnamed, main = 'main') {
  return `The work deletes test files and its commit messages do not say so: ${unnamed.slice(0, 20).join(', ')}${unnamed.length > 20 ? ` and ${unnamed.length - 20} more` : ''}.\n`
    + `Nothing was merged into ${main}. If the deletion is a mistake, bring the files back from ${main}. If the tests are taken out on purpose, `
    + 'add a commit whose message names each file and says why, and lower the test floor in the same commit when the repository keeps one.'
}

/** The words for a builder whose work lowers a test floor while every test is still there. Pure. */
export function loweredWords(lowered, main = 'main') {
  return `The work lowers the test floor in ${FLOOR_FILE} (${lowered.map((l) => `${l.suite} ${l.from} to ${l.to}`).join(', ')}) and takes out no test file.\n`
    + `Nothing was merged into ${main}. A floor is lowered only when tests are taken out on purpose. If some tests fail or do not run where you work, `
    + 'fix them or run the suite where it can run; keep the floor as it is.'
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2)
  const value = (flag) => { const at = args.indexOf(flag); return at >= 0 ? String(args[at + 1] || '') : '' }
  const repo = value('--repo')
  const checked = value('--check')
  const commit = value('--commit')
  if (!repo || !(commit || checked)) {
    console.error('Usage: node land-tests.mjs --repo DIR --base main --commit SHA | --repo DIR --check SHA')
    process.exit(2)
  }
  const found = checked ? removedByCommit({ repo, commit: checked }) : removedTests({ repo, base: value('--base') || 'main', commit })
  console.log(JSON.stringify(found))
  process.exit(found.error ? 2 : found.unnamed.length || found.lowered?.length ? 1 : 0)
}
