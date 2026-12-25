#!/usr/bin/env node
/**
 * A track's tests step, no AI: run the project's test command on the work, and send it back only for what it broke.
 * Usage in a script step: node "$BOTYARD_TRACK_TOOLS/tests.mjs"
 *
 * It runs the request's test command (BOTYARD_IN_TEST_COMMAND) where the step runs: the builder's own folder. With no
 * command it passes and says so. When the tests pass, the step passes.
 *
 * A folder with a lockfile and no packages gets its own first, as main's trial tree does. Without them Node looks further
 * up and finds what the project's main folder happens to hold: a half-finished install there failed two builds with "tsc:
 * not found", and main, which had installed its own, passed, so the builders were sent back for nothing.
 *
 * When they fail, the same command is run on main as it stands (BOTYARD_MAIN), apart from every folder, and the
 * result is kept per commit of main: the landing step asks the same and runs nothing twice (land-cause.mjs,
 * docs/landing.md). Main passes: the work broke it, and the failure goes back to the builder. Main fails the same
 * tests: the work adds nothing, the step passes and says which tests main fails. Main fails and the work fails more:
 * only the tests the work added are findings. When the two runs cannot be compared, the failure stays the work's.
 *
 * (30 days to 11 Dec 2026, one yard: 23 tries of this step failed, 11 of them the same way as for other work in the
 * project.)
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { causeWords, checkOnMain, installDependencies, whoseFailure } from './land-cause.mjs'
import { testLimitMs, testLimitWords } from './test-limit.mjs'
import { gitSpawnSync } from '../../lib/safe-git.mjs'

const env = process.env
const command = String(env.BOTYARD_IN_TEST_COMMAND || '').trim()
const main = env.BOTYARD_MAIN || 'main'
const here = process.cwd()

function done(out) {
  if (env.BOTYARD_STEP_OUT) fs.writeFileSync(env.BOTYARD_STEP_OUT, JSON.stringify(out))
  console.log(out.verdict === 'pass' ? out.summary : out.findings)
  process.exit(0)
}

if (!command) done({ verdict: 'pass', summary: 'No test command is set for this project.' })
const tests = (dir) => spawnSync('/bin/sh', ['-c', command], { cwd: dir, encoding: 'utf8', timeout: testLimitMs(env), maxBuffer: 256 * 1024 * 1024 })
const top = gitSpawnSync(['-C', here, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).stdout?.trim()
if (top) installDependencies(top, env)
const ran = tests(here)
const output = `${ran.stdout || ''}\n${ran.stderr || ''}`.trim()
if (ran.status === 0) done({ verdict: 'pass', summary: output.slice(-2000) || 'The tests passed.' })

const what = `The tests (${command})`
const failed = `${what} failed${ran.status === null ? ` (stopped: ${ran.error?.code === 'ETIMEDOUT' ? testLimitWords(env) : ran.signal || ran.error?.code || 'no exit code'})` : ''}:\n${output.slice(-3000)}`
// A run that was stopped says nothing about its tests, and a folder that is no repository has no main to ask.
if (ran.status === null || !top) done({ verdict: 'fail', findings: failed })

// Whose failure: the same command on main as it stands, in the same folder of the repository.
const inside = path.relative(fs.realpathSync(top), fs.realpathSync(here))
const onMain = checkOnMain({
  repo: top, main, what: [what, '-c', command].join('\n'), prepare: (dir) => installDependencies(dir, env),
  run: (dir) => tests(path.join(dir, inside)),
})
const cause = whoseFailure(onMain, { output: output.slice(-200_000) }, { strip: [fs.realpathSync(top), top] })
const words = causeWords(cause, what, main, 'on the work')
if (cause.whose !== 'main') done({ verdict: 'fail', findings: [failed, words].filter(Boolean).join('\n\n') })
done({
  verdict: 'pass', numbers: { mainFails: cause.already.length || 1 }, mainFails: { what, tests: cause.already },
  summary: `${words}\nThe work adds no failure, so it goes on: ${main} needs its own fix.`,
})
