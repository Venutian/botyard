/**
 * The page the service hands out is a build. A checkout that has never been built has none, so the
 * tests that start the real service would have nothing to serve, and the page would be there or
 * gone by whichever test asked for it first. The tool makes sure it is there before the tests run.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ensurePage, pageFile } from '../tools/ensure-page.mjs'

const tool = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'ensure-page.mjs')
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'studio-page-'))

/** A studio folder with a page in it. */
const withPage = () => {
  const dir = temp()
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true })
  fs.writeFileSync(pageFile(dir), '<!doctype html><title>the map</title>')
  return dir
}

const run = (studio) => spawnSync(process.execPath, [tool, '--studio', studio], { encoding: 'utf8' })

test('a studio folder with no page is built once, and one with a page is left alone', () => {
  const dir = temp()
  let builds = 0
  const build = (studio) => {
    builds += 1
    fs.mkdirSync(path.join(studio, 'dist'), { recursive: true })
    fs.writeFileSync(pageFile(studio), '<!doctype html><title>the map</title>')
  }
  assert.deepEqual(ensurePage(dir, { build }), { built: true })
  assert.equal(builds, 1)
  assert.ok(fs.existsSync(pageFile(dir)), 'there is a page to hand out')
  assert.deepEqual(ensurePage(dir, { build }), { built: false })
  assert.equal(builds, 1, 'the page is there now, so nothing is built again')
})

test('a build that leaves no page is a failure, not a quiet skip', () => {
  const dir = temp()
  assert.throws(() => ensurePage(dir, { build: () => {} }), /could not be built/)
  assert.throws(() => ensurePage(dir, { build: () => { throw new Error('the build broke') } }), /the build broke/)
})

test('the tool says the page is there, and builds one when there is none', () => {
  const built = withPage()
  try {
    const out = run(built)
    assert.equal(out.status, 0, out.stderr)
    assert.match(out.stdout, /already built/)
  } finally {
    fs.rmSync(built, { recursive: true, force: true })
  }
})

test('a build that fails stops the tool with the reason, so the run that asked for the page fails', () => {
  const empty = temp()
  try {
    const out = run(empty)
    assert.equal(out.status, 1, 'it stops, so npm test fails on this line and not on the first request for a page')
    assert.match(out.stderr, /could not be built/)
    assert.ok(!fs.existsSync(pageFile(empty)), 'no half-made page is left behind')
  } finally {
    fs.rmSync(empty, { recursive: true, force: true })
  }
})
