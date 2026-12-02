/**
 * The one-tap marketing kit (src/ui/studio-work.js kitJob): one job for the job-adding API, given to the bot that makes
 * marketing kits, else left to the lead; a paused artist is passed over.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { kitJob } from '../src/ui/studio-work.js'

const bots = [
  { id: 'lead', name: 'Lead Bot', title: 'Runs the crew', status: 'idle' },
  { id: 'art', name: 'Ari', title: 'Marketing artist', status: 'idle' },
]

test('the kit job goes to the marketing artist, for the project, naming the kit skills and the gates', () => {
  const { artist, body } = kitJob(bots, 'p1', 'Lighthouse')
  assert.equal(artist.id, 'art')
  assert.deepEqual({ ...body, description: undefined }, { action: 'add', projectId: 'p1', botId: 'art', title: 'Make the marketing kit for Lighthouse', description: undefined })
  assert.match(body.description, /kit-\* skills/)
  assert.match(body.description, /review gate/)
  assert.match(body.description, /owner's card/)
})

test('with no artist, or only a paused one, the lead gets it', () => {
  assert.equal(kitJob([bots[0]], 'p1', 'X').body.botId, undefined)
  assert.equal(kitJob([bots[0], { ...bots[1], status: 'paused' }], 'p1', 'X').artist, null)
})
