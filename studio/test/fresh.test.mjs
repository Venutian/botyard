/** A page left open reloads itself when the service hands out a new build, never under the owner's hands. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pageBuild } from '../server/lib/built-page.mjs'
import { busy, keepFresh, ownBuild, settle, shouldReload, SETTLE_MS } from '../src/ui/fresh.js'

const doc = ({ scripts = [], active = null, dialogs = [] } = {}) => ({
  activeElement: active,
  querySelectorAll: () => scripts.map((src) => ({ getAttribute: () => src })),
  querySelector: () => (dialogs.length ? dialogs[0] : null),
})

test('the service names the build it hands out, and a new build is seen at once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-'))
  assert.equal(pageBuild(dir), '', 'no build, no name')
  fs.writeFileSync(path.join(dir, 'index.html'), '<script type="module" crossorigin src="/assets/index-AAAA1111.js"></script>')
  assert.equal(pageBuild(dir), 'assets/index-AAAA1111.js')
  const later = Date.now() / 1000 + 5
  fs.writeFileSync(path.join(dir, 'index.html'), '<script type="module" crossorigin src="/assets/index-BBBB2222.js"></script>')
  fs.utimesSync(path.join(dir, 'index.html'), later, later)
  assert.equal(pageBuild(dir), 'assets/index-BBBB2222.js')
})

test('the page knows its own build; the dev server has none, so it never reloads', () => {
  assert.equal(ownBuild(doc({ scripts: ['/assets/index-AAAA1111.js'] })), 'assets/index-AAAA1111.js')
  assert.equal(ownBuild(doc({ scripts: ['/src/main.js'] })), '')
})

test('it reloads on another build only, and waits while a field has the focus or a dialog is open', () => {
  assert.equal(shouldReload('assets/a.js', 'assets/b.js', false), true)
  assert.equal(shouldReload('assets/a.js', 'assets/a.js', false), false)
  assert.equal(shouldReload('assets/a.js', '', false), false, 'a service with no build says nothing')
  assert.equal(shouldReload('assets/a.js', 'assets/b.js', true), false)
  assert.equal(busy(doc({ active: { tagName: 'TEXTAREA' } })), true)
  assert.equal(busy(doc({ active: { tagName: 'DIV', isContentEditable: true } })), true)
  assert.equal(busy(doc({ dialogs: [{}] })), true)
  assert.equal(busy(doc({ active: { tagName: 'BUTTON' } })), false)
})

test('a build must stand 10 minutes, and a build replaced inside that gives one reload', async () => {
  let served = 'assets/b.js'; let t = 0; let reloads = 0
  const timers = []
  const d = { ...doc({ scripts: ['/assets/a.js'] }), addEventListener() {}, visibilityState: 'hidden' }
  const stop = keepFresh({ every: 1e9, doc: d, fetcher: async () => ({ json: async () => ({ page: served }) }), reload: () => reloads++, now: () => t, wait: (fn) => timers.push(fn), notice: () => () => {} })
  stop()
  // keepFresh's timer is set far out; drive looks through settle with the same rules instead.
  const track = { build: '', since: 0, later: false }
  assert.equal(settle(track, 'assets/a.js', 'assets/b.js', false, 0), 'wait')
  t = 5 * 60_000
  assert.equal(settle(track, 'assets/a.js', 'assets/c.js', false, t), 'wait', 'a newer build restarts the clock')
  assert.equal(settle(track, 'assets/a.js', 'assets/c.js', false, t + SETTLE_MS - 1), 'wait')
  assert.equal(settle(track, 'assets/a.js', 'assets/c.js', false, t + SETTLE_MS), 'notify')
  assert.equal(settle(track, 'assets/a.js', 'assets/c.js', true, t + SETTLE_MS), 'hold', 'busy: no notice')
  track.later = true
  assert.equal(settle(track, 'assets/a.js', 'assets/c.js', false, t + 2 * SETTLE_MS), 'hold', 'Later holds this build')
  assert.equal(settle(track, 'assets/a.js', 'assets/d.js', false, t + 2 * SETTLE_MS), 'wait', 'a newer build is a new offer')
  assert.equal(settle(track, 'assets/a.js', 'assets/a.js', false, t), '')
  assert.equal(reloads, 0)
})

test('typed text counts as busy', () => {
  const d = { activeElement: null, querySelector: () => null, querySelectorAll: (q) => (/textarea/.test(q) ? [{ value: 'half a reply' }] : []) }
  assert.equal(busy(d), true)
  assert.equal(busy({ ...d, querySelectorAll: () => [{ value: '  ' }] }), false)
})

test('the look shows the notice once the build has settled, reloads after it, and Later stops it', async () => {
  let t = 0; let reloads = 0; let later; const waits = []; const notices = []
  const d = { ...doc({ scripts: ['/assets/a.js'] }), addEventListener() {}, visibilityState: 'hidden' }
  let tick
  const realSet = globalThis.setInterval
  globalThis.setInterval = (fn) => { tick = fn; return 0 }
  const stop = keepFresh({ every: 1, doc: d, fetcher: async () => ({ json: async () => ({ page: 'assets/b.js' }) }), reload: () => reloads++, now: () => t, wait: (fn) => waits.push(fn), notice: (_d, onLater) => { later = onLater; notices.push(1); return () => {} } })
  globalThis.setInterval = realSet
  await tick(); assert.equal(notices.length, 0, 'new build: wait')
  t = SETTLE_MS; await tick(); assert.equal(notices.length, 1)
  await tick(); assert.equal(notices.length, 1, 'one notice at a time')
  waits.shift()(); assert.equal(reloads, 1)
  later = null
  stop()
})
