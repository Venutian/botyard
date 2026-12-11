/** The bay build's shim: recorded /api GETs are answered, everything else is refused like a missing engine. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { shim, READS } from '../tools/bay-build.mjs'

test('the shim answers a recorded GET, and refuses an unrecorded one and every write', async () => {
  const src = shim({ '/api/studio': { on: true } }).replace(/^<script>/, '').replace(/<\/script>$/, '')
  const real = async () => new Response('real')
  const window = { fetch: real }
  new Function('window', 'location', 'Response', 'URL', src)(window, { href: 'http://x/bay/r/game/index.html' }, Response, URL)
  assert.deepEqual(await (await window.fetch('/api/studio')).json(), { on: true })
  assert.equal((await window.fetch('/api/studio/other')).status, 404)
  assert.equal((await window.fetch('/api/studio', { method: 'POST' })).status, 404)
  assert.equal(await (await window.fetch('/assets/a.js')).text(), 'real')
  assert.ok(READS.includes('/api/studio/brain') && READS.includes('/api/studio/settings'))
})
