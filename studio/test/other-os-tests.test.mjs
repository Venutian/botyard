/** The list of test files the macOS and Windows jobs leave out (tools/other-os-tests.json) stays true. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LEFT_OUT, testsFor } from '../tools/other-os-tests.mjs'

const dir = path.dirname(fileURLToPath(import.meta.url))
const files = fs.readdirSync(dir).filter((name) => name.endsWith('.test.mjs'))

test('every file left out on another system is a real test file, with a reason in words', () => {
  for (const system of ['darwin', 'win32']) {
    for (const [name, why] of Object.entries(LEFT_OUT[system])) {
      assert.ok(files.includes(name), `${system}: ${name} is not a test file here`)
      assert.ok(typeof why === 'string' && why.trim().length > 10, `${system}: ${name} has no reason`)
    }
  }
})

test('Linux runs every file; the others run all but the ones left out, and always something', () => {
  assert.deepEqual(testsFor('linux', files), [...files].sort())
  for (const system of ['darwin', 'win32']) {
    const run = testsFor(system, files)
    assert.equal(run.length, files.length - Object.keys(LEFT_OUT[system]).length)
    assert.ok(run.length > files.length / 2, `${system} runs most of the files`)
  }
})
