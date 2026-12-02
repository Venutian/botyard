/**
 * The Status page (lib/status.mjs, src/ui/studio-status.js, docs/status.md): one row per project read by its
 * reader script, a row with no reader or a reader that failed says why, and the card never invents a number.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readerFile, readersDir, runReader, slugOf, statusRow, statusRows } from '../server/lib/status.mjs'
import { statusScreen } from '../src/ui/studio-status.js'

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'status-'))

test('a project name becomes its reader\'s file name the way the engine names its address', () => {
  assert.equal(slugOf('Lamp'), 'lamp')
  assert.equal(slugOf('Garden Wall'), 'garden-wall')
  assert.equal(slugOf('ACME website'), 'acme-website')
  assert.equal(slugOf(''), 'project')
})

test('the readers folder is the yard\'s own status folder, or one named by the environment', () => {
  assert.equal(readersDir({ BOTYARD_HOME: '/tmp/yard' }), path.join('/tmp/yard', 'status'))
  assert.equal(readersDir({ BOTYARD_HOME: '/tmp/yard', BOTYARD_STATUS_READERS: '/opt/readers' }), '/opt/readers')
})

test('a reader is run and what it prints is read as JSON', async () => {
  const folder = dir()
  fs.writeFileSync(path.join(folder, 'lamp.mjs'), `process.stdout.write(JSON.stringify({ project: 'Lamp', percent: 50, percentHow: '1 of 2 checks', headline: 'half', done: ['a'], left: [{ what: 'checks', number: 1 }], nextStep: 'b', waits: 'crew', updated: '2026-12-01T09:00:00Z' }))`)
  const read = await runReader(path.join(folder, 'lamp.mjs'), { project: 'Lamp', doneWhen: 'DONE WHEN: (1) a (2) b' })
  assert.equal(read.ok, true)
  assert.equal(read.data.percent, 50)
  assert.equal(readerFile(folder, 'Lamp'), path.join(folder, 'lamp.mjs'))
  assert.equal(readerFile(folder, 'Nothing here'), '')
})

test('a reader that fails, prints nothing readable or is not a script the page can run says why', async () => {
  const folder = dir()
  fs.writeFileSync(path.join(folder, 'lamp.mjs'), 'console.error("boom"); process.exit(1)')
  assert.match((await runReader(path.join(folder, 'lamp.mjs'))).why, /stopped/)
  fs.writeFileSync(path.join(folder, 'site.mjs'), 'console.log("not json")')
  assert.equal((await runReader(path.join(folder, 'site.mjs'))).why, 'its reader printed no JSON the page can read')
  // A reader that prints JSON and exits 1 did not finish: its output is not measured progress, at any percent.
  fs.writeFileSync(path.join(folder, 'liar.mjs'), 'process.stdout.write(JSON.stringify({ percent: 100 })); process.exit(1)')
  const liar = await runReader(path.join(folder, 'liar.mjs'), { project: 'Lamp' })
  assert.equal(liar.ok, false)
  assert.match(liar.why, /stopped/)
  assert.equal(liar.data, undefined)
  fs.writeFileSync(path.join(folder, 'slow.mjs'), 'setTimeout(() => {}, 60000)')
  assert.match((await runReader(path.join(folder, 'slow.mjs'), { timeout: 300 })).why, /stopped/)
  fs.writeFileSync(path.join(folder, 'other.sh'), 'true')
  assert.match((await runReader(path.join(folder, 'other.sh'))).why, /\.mjs, \.js or \.py/)
})

test('a row keeps what its reader printed, clamps the percent, and says why a number is missing', () => {
  const row = statusRow({ name: 'Lamp', rank: 2, description: 'A lamp. GOAL: a light. DONE WHEN: a, b. FIRST: c.' }, {
    ok: true, data: { percent: 240, percentHow: '3 of 4 checks', headline: 'h', done: ['a', 'b'], left: [{ what: 'checks', number: 2 }, { what: '' }], nextStep: 'do it', waits: 'owner', updated: '2026-12-01T09:00:00Z' },
  })
  assert.equal(row.percent, 100)
  assert.equal(row.percentHow, '3 of 4 checks')
  assert.deepEqual(row.left, [{ what: 'checks', number: 2 }])
  assert.equal(row.waits, 'owner')
  assert.equal(row.goal, 'a light.')
  const noReader = statusRow({ name: 'Lamp', rank: 0 }, { ok: false, why: 'no reader' })
  assert.equal(noReader.percent, null)
  assert.equal(noReader.why, 'no reader')
  const noPercent = statusRow({ name: 'Lamp', rank: 0 }, { ok: true, data: { headline: 'h' } })
  assert.equal(noPercent.percent, null)
  assert.equal(noPercent.why, 'its reader did not say a percent')
})

test('every project gets a row in the owner\'s ranking, and the ones with no reader are named', async () => {
  const folder = dir()
  fs.writeFileSync(path.join(folder, 'lamp.mjs'), 'process.stdout.write(JSON.stringify({ project: "Lamp", percent: 88, headline: "19 of 152 rows", left: [{ what: "rows", number: 19 }], nextStep: "fix", waits: "crew" }))')
  const rows = await statusRows([
    { name: 'Lamp', description: 'GOAL: g. DONE WHEN: d.' },
    { name: 'Shed' },
    { name: 'Archived', archivedAt: '2026-11-01T00:00:00Z' },
  ], { dir: folder })
  assert.deepEqual(rows.map((r) => r.name), ['Lamp', 'Shed'])
  assert.equal(rows[0].percent, 88)
  assert.equal(rows[1].why, 'no reader')
  assert.equal(rows[1].headline, '')
})

test('the card shows the percent with how it was computed, the counts, the next step and who it waits on', () => {
  const html = statusScreen({
    readers: '/opt/readers',
    checkedAt: Date.parse('2026-12-01T10:00:00Z'),
    noReader: ['Shed'],
    rows: [
      { name: 'Lamp', rank: 0, percent: 88, percentHow: '133 of 152 rows', headline: '19 of 152 rows not met', done: ['first load within limits'], left: [{ what: 'rows not met', number: 19 }], nextStep: 'Fix the 19 rows', waits: 'crew', updated: '2026-11-28T09:00:00Z' },
      { name: 'Shed', rank: 1, percent: null, why: 'no reader', headline: '', done: [], left: [], nextStep: '', waits: '', updated: '' },
    ],
  })
  assert.match(html, /Lamp/)
  assert.match(html, /88%/)
  assert.match(html, /133 of 152 rows/)
  assert.match(html, /rows not met <b>19<\/b>/)
  assert.match(html, /waits for the crew/)
  assert.match(html, /Measured Sat/)
  assert.match(html, /No reader yet: Shed/)
  // The unread row never shows a percent bar that was not measured.
  assert.match(html, /not measured/)
  assert.match(html, /<i style="width:88%"><\/i>/)
  assert.match(html, /Read again/)
})
test('the demo has a sample reader for each of its sample projects, so its Status page and pictures show progress', async () => {
  const dir = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'tools', 'sample-status')
  const names = ['Harbour Shop', 'Tide Tables', 'Lighthouse Site', 'Signal Kit']
  for (const name of names) {
    const file = readerFile(dir, name)
    assert.ok(file, `${name} has a sample reader`)
    const read = await runReader(file, { project: name })
    assert.equal(read.ok, true)
    assert.equal(typeof read.data.percent, 'number')
  }
})
