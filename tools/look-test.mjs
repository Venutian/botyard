/** The phone app's look (src/theme/plates.ts) keeps its promises by day and by night: text reads on every surface, and the edge of what you work shows. */
import assert from 'node:assert/strict'
import { contrast } from '../src/theme/color.ts'
import { DAY, NIGHT } from '../src/theme/plates.ts'

const TEXT = 4.5
const EDGE = 3

for (const look of [DAY, NIGHT]) {
  const surfaces = { app: look.app, panel: look.panel, card: look.card, raised: look.raised, control: look.control, composer: look.composer }
  const reads = (what, ink, grounds, least) => {
    for (const [name, ground] of Object.entries(grounds)) {
      const is = contrast(ink, ground)
      assert.ok(is >= least, `${look.id}: ${what} on ${name} is ${is.toFixed(2)} to 1, and needs ${least}`)
    }
  }

  // Text, main to quiet, and every colour that is also read as text, on every surface.
  for (const name of ['ink', 'ink2', 'ink3', 'accentText', 'good', 'warn', 'bad', 'info']) reads(name, look[name], surfaces, TEXT)
  // The outline of a field, a switch that is off, a choice not picked, a step not reached.
  reads('edge', look.edge, surfaces, EDGE)

  // A state's word on its own soft ground (a chip, a banner), and plain text on each of those grounds.
  const soft = { goodSoft: look.goodSoft, warnSoft: look.warnSoft, badSoft: look.badSoft, infoSoft: look.infoSoft, accentSoft: look.accentSoft, yours: look.yours }
  for (const name of ['good', 'warn', 'bad', 'info']) reads(name, look[name], { [`${name}Soft`]: look[`${name}Soft`] }, TEXT)
  reads('ink', look.ink, soft, TEXT)
  reads('ink2', look.ink2, soft, TEXT)
  reads('accentText', look.accentText, { accentSoft: look.accentSoft }, TEXT)

  // The words on a fill: the main action, what waits for the owner, what is picked, the owner's own message.
  reads('goInk', look.goInk, { go: look.go }, TEXT)
  reads('yoursInk', look.yoursInk, { yours: look.yours }, TEXT)
  reads('accentInk', look.accentInk, { accent: look.accent }, TEXT)
  reads('mineInk', look.mineInk, { mine: look.mine }, TEXT)
  // A picked filter chip is the ink turned over: the app's ground as its text.
  reads('app as text', look.app, { ink: look.ink }, TEXT)

  // The owner's yellow is the same paint by day and by night, as on the PC page.
  assert.equal(look.go, '#ffc61a', `${look.id}: the main action is the owner's yellow`)
}

console.log('look: ok')
