/** The PC's screen view (lib/screen.mjs): reading the capture's header, and one picture shared by phones asking at once. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readShot, screenView } from '../server/lib/screen.mjs'

test('the capture header gives the size and the pixel format, and the pixels after it', () => {
  const shot = readShot(Buffer.concat([Buffer.from('2 1 8 bgr0\n'), Buffer.alloc(8, 7), Buffer.from('extra')]))
  assert.deepEqual([shot.width, shot.height, shot.stride, shot.format, shot.pixels.length], [2, 1, 8, 'bgr0', 8])
  assert.throws(() => readShot(Buffer.from('nonsense')))
})

test('phones asking at once share one picture, and the view can be turned off', async () => {
  let grabs = 0
  const view = screenView({ grab: async () => { grabs += 1; await new Promise((r) => setTimeout(r, 10)); return Buffer.from('jpeg') }, env: {} })
  const [a, b] = await Promise.all([view.frame(), view.frame()])
  assert.equal(a, b)
  await view.frame()
  assert.equal(grabs, 1, 'a picture younger than a moment is handed out again')
  assert.equal(view.on, true)
  assert.equal(screenView({ env: { BOTYARD_SCREEN: 'off' } }).on, false)
})
