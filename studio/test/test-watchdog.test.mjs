/** No test file runs for ever (tools/test-watchdog.mjs): a file that never ends is stopped, named, and the run goes on. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const studio = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// As an address: Windows takes a full path to --import only as a file:// one.
const watchdog = pathToFileURL(path.join(studio, 'tools', 'test-watchdog.mjs')).href

/** Run `node --test` over made-up files as a fresh run would: not as a file of this run. */
function runTests(dir, files, minutes) {
  const env = { ...process.env, BOTYARD_TEST_FILE_MINUTES: String(minutes) }
  delete env.NODE_TEST_CONTEXT
  const started = Date.now()
  const out = spawnSync(process.execPath, ['--import', watchdog, '--test', ...files], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 })
  return { status: out.status, text: `${out.stdout}${out.stderr}`, ms: Date.now() - started }
}

test('a file whose call never returns and a file that leaves a timer running are stopped and named; the others still run', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-watchdog-'))
  fs.writeFileSync(path.join(dir, 'stuck.test.mjs'), "import test from 'node:test'\ntest('never returns', () => { for (;;) { /* stuck */ } })\n")
  fs.writeFileSync(path.join(dir, 'left-on.test.mjs'), "import test from 'node:test'\ntest('passes and leaves a timer', () => { setInterval(() => {}, 1000) })\n")
  fs.writeFileSync(path.join(dir, 'fine.test.mjs'), "import test from 'node:test'\ntest('fine', () => {})\n")
  const run = runTests(dir, ['stuck.test.mjs', 'left-on.test.mjs', 'fine.test.mjs'], 0.05)
  assert.equal(run.status, 1, run.text)
  assert.ok(run.ms < 45_000, `the run ended by itself, in ${run.ms} ms`)
  assert.match(run.text, /✖ stuck\.test\.mjs/)
  assert.match(run.text, /✖ left-on\.test\.mjs/)
  assert.match(run.text, /✔ fine/)
  assert.match(run.text, /stuck\.test\.mjs did not end within 0\.05 minutes and was stopped/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a file that ends is not held back or touched, and the suite is run with the watchdog', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-watchdog-'))
  fs.writeFileSync(path.join(dir, 'fine.test.mjs'), "import test from 'node:test'\ntest('fine', () => {})\n")
  const run = runTests(dir, ['fine.test.mjs'], 5)
  assert.equal(run.status, 0, run.text)
  assert.ok(run.ms < 30_000, 'the thread that waits does not keep the file alive')
  assert.doesNotMatch(run.text, /did not end within/)
  fs.rmSync(dir, { recursive: true, force: true })
  const scripts = JSON.parse(fs.readFileSync(path.join(studio, 'package.json'), 'utf8')).scripts
  assert.match(scripts.test, /--import \.\/tools\/test-watchdog\.mjs --test/)
  assert.match(fs.readFileSync(path.join(studio, 'tools', 'other-os-tests.mjs'), 'utf8'), /'--import', '\.\/tools\/test-watchdog\.mjs', '--test'/)
})
