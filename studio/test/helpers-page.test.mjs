/**
 * The helper list on the Routines page, as the map reads it: a timer switched off after its failures
 * says so in plain words, with since when and why, and has a button to turn it on again.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { helperAct, helperTimetable } from '../server/lib/shape.mjs'
import { startTimetable, stopTimetable, timetableAct, timetableState } from '../server/lib/timetable.mjs'
import { helpersTable } from '../src/ui/studio-shape.js'

test('a timer switched off after its failures is shown so, with the way to turn it on again', async () => {
  const yard = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-helpers-'))
  const before = process.env.BOTYARD_HOME
  process.env.BOTYARD_HOME = yard
  fs.writeFileSync(path.join(yard, 'broken.mjs'), 'console.error("the folder is gone"); process.exit(1)')
  fs.writeFileSync(path.join(yard, 'timetable.json'), JSON.stringify({ jobs: [
    { name: 'broken', what: 'Fails on purpose', command: ['{node}', path.join(yard, 'broken.mjs')], every: '1h', offAfter: 2 },
    { name: 'fine', what: 'Does nothing', command: ['{node}', '-e', '0'], every: '1h' },
  ] }))
  try {
    startTimetable({ file: path.join(yard, 'timetable.json'), force: 'on', log: () => {} })
    for (let n = 0; n < 2; n++) {
      assert.equal(timetableAct({ action: 'run', name: 'broken' })[0], 200)
      const end = Date.now() + 8000
      while (timetableState().jobs[0].running && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20))
    }
    const h = await helperTimetable()
    const broken = h.jobs.find((j) => j.name === 'broken')
    assert.equal(broken.on, false)
    assert.equal(broken.offBy, 'failures')
    assert.equal(broken.failing, 2)
    assert.equal(broken.offAfter, 2)
    assert.equal(broken.offWhy, 'Exit code 1: the folder is gone')
    assert.ok(broken.offSince)
    assert.deepEqual(h.notices.map((n) => n.kind), ['first-failure', 'switched-off'])
    const fine = h.jobs.find((j) => j.name === 'fine')
    assert.deepEqual([fine.failing, fine.offBy, fine.offAfter], [0, '', 10])

    const html = helpersTable(h)
    assert.match(html, /Switched off/)
    assert.match(html, /after 2 failures in a row\. Fix what the last error says, then turn it on again\./)
    assert.match(html, /data-do="on" data-name="broken" aria-label="Turn on again broken">Turn on again</)
    assert.match(html, /Exit code 1: the folder is gone/)

    // Turned on from the page: on, and the count starts over.
    const on = await helperAct({ action: 'on', name: 'broken' })
    const again = on.jobs.find((j) => j.name === 'broken')
    assert.deepEqual([again.on, again.offBy, again.failing], [true, '', 0])
    assert.doesNotMatch(helpersTable(on), /Switched off/)
  } finally {
    await stopTimetable()
    if (before === undefined) delete process.env.BOTYARD_HOME; else process.env.BOTYARD_HOME = before
  }
})

test('a timer failing several times in a row says how many, and when it will be switched off', () => {
  const row = { name: 'flaky', kind: 'timer', what: '', when: 'every hour', on: true, ready: true, running: false, lastAt: 1, lastOk: false, lastError: 'Exit code 1', failing: 4, offAfter: 10, offBy: '' }
  assert.match(helpersTable({ available: true, state: 'on', jobs: [row] }), /Failed 4 times in a row\. It is switched off after 10\./)
  assert.match(helpersTable({ available: true, state: 'on', jobs: [{ ...row, offAfter: 0 }] }), /Failed 4 times in a row\.<\/small>/)
  assert.doesNotMatch(helpersTable({ available: true, state: 'on', jobs: [{ ...row, failing: 1 }] }), /in a row/)
})
