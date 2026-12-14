/** The phone's Tools screens (src/tools.ts, src/screens/Tools.tsx): the route, the way in, and the form's sums. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cardNote, pickedWords, runLine, sendValues, sizeWords, startValues, tailOf, toolsByKind, took, OUTPUT_KEPT } from '../src/tools.ts'

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
const app = read('App.tsx')
const screen = read('src/screens/Tools.tsx')

// Tools is a dock id on the PC, a route the app draws, and a tile on the Studio tab; the door says it has it.
assert.match(read('studio/src/ui/studio.js'), /id: 'tools'/)
assert.ok(read('src/crew.ts').includes("{ name: 'tools' }"))
assert.ok(app.includes("route.name === 'tools'") && app.includes("route.name === 'tool'"))
assert.ok(read('src/screens/Studio.tsx').includes("route: { name: 'tools' }"))
assert.match(read('studio/server/lib/app-versions.mjs'), /'tools'/)
// Its own phone view: cards, a form, run, stop, what it prints and what it made, read from the door.
for (const call of ['getTools(', 'runTool(', 'stopTool(', 'getToolRun(', 'getToolFiles(', 'toolPicture(', 'fetchToolFile(']) assert.ok(screen.includes(call), call)
assert.doesNotMatch(screen, /open (it|this) on the PC/i)
// A run's page carries its files as a list; the one line about it counts them (it once read "[object Object] files").
assert.doesNotMatch(screen, /runLine\(view\.run\)/)

const card = (id, name, does, kind, more = {}) => ({ id, name, does, kind, note: '', own: false, inputs: [], reads: false, heavy: false, queued: false, outside: '', limit: '10 minutes', answer: false, many: false, runnable: true, why: '', blocked: '', running: [], last: null, ...more })
const list = {
  kinds: [{ id: 'pictures', name: 'Pictures' }, { id: 'video', name: 'Video' }, { id: 'checks', name: 'Checks' }],
  tools: [card('resize', 'Resize a picture', 'Makes a copy at another width.', 'pictures'), card('facts', 'Picture facts', 'Says a picture\'s size.', 'pictures'), card('clip', 'Cut a clip', 'Cuts a part out of a video.', 'video'), card('links', 'Check links', 'Finds broken links in a site folder.', 'checks')],
}
assert.deepEqual(toolsByKind(list).map((g) => [g.name, g.tools.length]), [['Pictures', 2], ['Video', 1], ['Checks', 1]])
assert.deepEqual(toolsByKind(list, 'PICTURE says').map((g) => g.tools.map((t) => t.id)), [['facts']])
// A kind's own name finds its tools; a group with no match is not shown.
assert.deepEqual(toolsByKind(list, 'video').map((g) => g.id), ['video'])
assert.deepEqual(toolsByKind(list, 'nothing like it'), [])

const inputs = [
  { name: 'file', type: 'file', label: 'Picture', hint: '', required: true },
  { name: 'width', type: 'number', label: 'Width', hint: '', required: true, default: 800, min: 16, max: 8000, whole: true },
  { name: 'ratio', type: 'number', label: 'Ratio', hint: '', required: false },
  { name: 'format', type: 'choice', label: 'Save as', hint: '', required: false, default: 'png', options: [{ value: 'png', label: 'PNG' }] },
  { name: 'keep', type: 'toggle', label: 'Keep sound', hint: '', required: false, default: true },
  { name: 'quiet', type: 'toggle', label: 'Quiet', hint: '', required: false },
  { name: 'words', type: 'text', label: 'Words', hint: '', required: false },
]
const start = startValues(inputs)
assert.deepEqual(start, { file: '', width: '800', ratio: '', format: 'png', keep: true, quiet: false, words: '' })
// Opened on an earlier run, the form shows what that run was given.
assert.deepEqual(startValues(inputs, { file: '/p/a.png', width: 320, keep: false }), { file: '/p/a.png', width: '320', ratio: '', format: 'png', keep: false, quiet: false, words: '' })
assert.equal(sendValues(inputs, start).problem, 'Picture is needed')
const filled = { ...start, file: '/p/a.png' }
// Empty optional inputs are not sent; a number goes as a number, a toggle as on or off.
assert.deepEqual(sendValues(inputs, { ...filled, ratio: '1,5', words: '  two words ' }), { inputs: { file: '/p/a.png', width: 800, ratio: 1.5, format: 'png', keep: true, quiet: false, words: 'two words' }, problem: '' })
assert.equal(sendValues(inputs, { ...filled, width: '' }).problem, 'Width is needed')
assert.equal(sendValues(inputs, { ...filled, width: 'wide' }).problem, 'Width is a number')
assert.equal(sendValues(inputs, { ...filled, width: '80.5' }).problem, 'Width is a whole number')
assert.equal(sendValues(inputs, { ...filled, width: '15' }).problem, 'Width is 16 at least')
assert.equal(sendValues(inputs, { ...filled, width: '8001' }).problem, 'Width is 8000 at most')

const run = { id: 'r', tool: 'resize', name: 'Resize a picture', by: 'owner (phone)', at: 1_000_000, endedAt: 1_042_000, state: 'done', says: '', results: 2 }
assert.equal(took(run), '42 s')
assert.equal(took({ at: 0, endedAt: 600_000 }), '10 min')
assert.equal(took({ at: 0, endedAt: 7_200_000 }), '2.0 h')
assert.equal(took({ at: 1_000_000, endedAt: null }, 1_005_000), '5 s')
assert.equal(runLine(run), 'Done in 42 s, 2 files')
assert.equal(runLine({ ...run, state: 'over', results: 0 }), 'Over its time limit in 42 s')
assert.equal(runLine({ ...run, state: 'running', endedAt: null, results: 0 }, 1_003_000), 'Running for 3 s')
assert.equal(cardNote(card('a', 'A', 'B', 'checks', { last: { ...run, results: 1 } })), 'Last run: done in 42 s, 1 file')
assert.equal(cardNote(card('a', 'A', 'B', 'checks', { running: ['r'] })), 'Running now')
assert.equal(cardNote(card('a', 'A', 'B', 'checks', { runnable: false, why: 'It sends something to other people, so it is not started from this page.' })), 'It sends something to other people, so it is not started from this page.')
assert.equal(cardNote(card('a', 'A', 'B', 'checks')), '')
assert.deepEqual([sizeWords(0), sizeWords(100), sizeWords(2048), sizeWords(3 * 2 ** 20)], ['0 KB', '1 KB', '2 KB', '3.0 MB'])
assert.deepEqual(pickedWords('/home/me/shop/art/hero.png'), { name: 'hero.png', where: 'shop/art' })
assert.deepEqual(pickedWords('/hero.png'), { name: 'hero.png', where: '' })
assert.equal(tailOf('abc', 'def'), 'abcdef')
const long = tailOf('x'.repeat(OUTPUT_KEPT), 'END')
assert.equal(long.length, OUTPUT_KEPT)
assert.ok(long.endsWith('xEND'))

console.log('tools tests pass')
