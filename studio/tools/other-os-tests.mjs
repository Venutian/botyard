#!/usr/bin/env node
/**
 * The studio's tests on macOS and Windows.
 *
 *   node tools/other-os-tests.mjs           run the files this system can run
 *   node tools/other-os-tests.mjs --list    print them, one a line
 *
 * Linux runs every file (`npm test`). On the other systems the files named in other-os-tests.json
 * are left out, each with its reason: a test that needs /proc, bubblewrap or systemd, runs a
 * #!/bin/sh script, checks Unix permission bits, or makes symbolic links has nothing to say on a
 * system without them. A test that can skip itself says so in its own code and is not listed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const studio = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TESTS = path.join(studio, 'test')
export const LEFT_OUT = JSON.parse(fs.readFileSync(path.join(studio, 'tools', 'other-os-tests.json'), 'utf8'))

/** The test files a system runs: all of them, less the ones it is excused from. */
export function testsFor(platform, files = fs.readdirSync(TESTS).filter((name) => name.endsWith('.test.mjs')), left = LEFT_OUT) {
  const excused = left[platform] || {}
  return files.filter((name) => !(name in excused)).sort()
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const files = testsFor(process.platform)
  if (process.argv.includes('--list')) { console.log(files.join('\n')); process.exit(0) }
  const left = Object.keys(LEFT_OUT[process.platform] || {}).length
  console.log(`${files.length} test files on ${process.platform}; ${left} left out (tools/other-os-tests.json says why)`)
  // Run through the checkout's own folder, with each file named: no shell, so no quoting to differ by system.
  // With the watchdog (tools/test-watchdog.mjs): a file that never ends is stopped and named, not left to the job's limit.
  const run = spawnSync(process.execPath, ['--import', './tools/test-home.mjs', '--import', './tools/test-watchdog.mjs', '--test', ...files.map((name) => path.join('test', name))], { cwd: studio, stdio: 'inherit' })
  process.exit(run.status ?? 1)
}
