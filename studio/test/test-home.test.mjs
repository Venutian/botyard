/** A test file never writes in the owner's own Botyard folder (tools/test-home.mjs). */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { places } from '../server/lib/home.mjs'

const studio = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const preload = pathToFileURL(path.join(studio, 'tools', 'test-home.mjs')).href

const asTestFile = (extra = {}) => {
  const env = { ...process.env, NODE_TEST_CONTEXT: 'child-v8', ...extra }
  if (!extra.BOTYARD_HOME) delete env.BOTYARD_HOME
  const run = spawnSync(process.execPath, ['--import', preload, '-e', 'process.stdout.write(process.env.BOTYARD_HOME || "")'], { encoding: 'utf8', env })
  return run.stdout
}

test('a test file is given a Botyard home of its own under the temp folder, and the folder goes when it ends', () => {
  const home = asTestFile()
  assert.ok(home.startsWith(path.join(os.tmpdir(), 'botyard-test-home-')), home)
  assert.equal(fs.existsSync(home), false)
})

test('a home that was set is kept, and a process that is not a test file is left alone', () => {
  assert.equal(asTestFile({ BOTYARD_HOME: '/tmp/own-yard' }), '/tmp/own-yard')
  const plain = spawnSync(process.execPath, ['--import', preload, '-e', 'process.stdout.write(process.env.BOTYARD_HOME || "")'], { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: '', BOTYARD_HOME: '' } })
  assert.equal(plain.stdout, '')
})

test('the tests of this run are inside that home, and the package scripts load it', () => {
  assert.ok(places().home.startsWith(os.tmpdir()) || process.env.BOTYARD_HOME, places().home)
  const scripts = JSON.parse(fs.readFileSync(path.join(studio, 'package.json'), 'utf8')).scripts
  assert.match(scripts.test, /--import \.\/tools\/test-home\.mjs/)
})

test('the identity of the run that started the tests is not carried into a test file', () => {
  const env = { ...process.env, NODE_TEST_CONTEXT: 'child-v8', BOTYARD_API_KEY: 'a-bots-key', BOTYARD_JOB_ID: 'x', BOTYARD_TEST_FILE_MINUTES: '3' }
  const run = spawnSync(process.execPath, ['--import', preload, '-e', 'process.stdout.write([process.env.BOTYARD_API_KEY, process.env.BOTYARD_JOB_ID, process.env.BOTYARD_TEST_FILE_MINUTES].join(","))'], { encoding: 'utf8', env })
  assert.equal(run.stdout, ',,3')
})
