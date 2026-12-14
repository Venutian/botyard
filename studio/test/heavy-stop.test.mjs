/**
 * The Running list's Stop button (server/lib/heavy-stop.mjs): the owner ends a heavy job whose run is over.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { stopHeavyJob } from '../server/lib/heavy-stop.mjs'
import { whose } from '../server/studio.mjs'

const RUN = '11111111-2222-3333-4444-555555555555'
const OTHER = '99999999-2222-3333-4444-555555555555'
const units = [{ unit: `botyard-detached-${RUN}-1.scope`, runId: RUN }, { unit: `botyard-detached-${RUN}-2.scope`, runId: RUN }, { unit: `botyard-detached-${OTHER}-1.scope`, runId: OTHER }]

function setup(status) {
  const ended = []
  const said = []
  const go = (id) => stopHeavyJob(id, { runOf: async (r) => (r === RUN ? { status } : null), list: async () => units, end: async (unit) => { ended.push(unit); return 3 }, log: (l) => said.push(l) })
  return { go, ended, said }
}

test('every scope of that run is ended and no other run\'s', async () => {
  const { go, ended, said } = setup('succeeded')
  assert.deepEqual(await go(RUN), [200, { ok: true, scopes: 2, programs: 6 }])
  assert.deepEqual(ended, [`botyard-detached-${RUN}-1.scope`, `botyard-detached-${RUN}-2.scope`])
  assert.match(said[0], /the owner stopped/)
})

test('a run still going, an unknown run, a run with no heavy job and a bad name are refused and nothing is ended', async () => {
  const live = setup('running')
  assert.equal((await live.go(RUN))[0], 409)
  const known = setup('succeeded')
  assert.equal((await known.go(OTHER))[0], 404, 'a run the store does not know')
  assert.equal((await known.go('../../etc'))[0], 400)
  assert.equal((await known.go(''))[0], 400)
  const none = await stopHeavyJob(RUN, { runOf: async () => ({ status: 'failed' }), list: async () => [], end: async () => { throw new Error('never') } })
  assert.equal(none[0], 404)
  assert.deepEqual([...live.ended, ...known.ended], [])
})

test('the stop is the owner\'s path: never the map\'s or the engine\'s, so a bot\'s call is refused before it is read', () => {
  assert.equal(whose('/api/studio/running/stop'), 'mine')
  assert.equal(whose('/api/studio/running'), 'map')
})
