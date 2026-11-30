/** findings.mjs: the engine's side of crew/findings.py. A check's finding blocks only with its proof (a failing test, or the command and what it printed). */
import test from 'node:test'
import assert from 'node:assert/strict'
import { proven, readFindings } from '../server/engine/findings.mjs'

test('a FAIL whose items carry a command and its output, or a failing test, blocks', () => {
  assert.equal(readFindings('BLOCKING\n1. Saving crashes.\n   RUN: python3 -m game.save\n   GOT: ValueError: empty name\nVERDICT: FAIL').effective, 'fail')
  assert.equal(readFindings('## Blocking\n1. tests/test_save.py::test_empty FAILED: AssertionError\nVERDICT: FAIL').effective, 'fail')
  assert.equal(readFindings('BLOCKING\n- blank page:\n```\n$ node shot.mjs\nerror: #app has no children\n```\nVERDICT: FAIL').effective, 'fail')
  assert.equal(readFindings('VERDICT: FAIL. The lamp does not light.\nRUN: node test/lamp.test.mjs\nGOT: 1 failed').effective, 'fail', 'the proof may follow the verdict line')
})

test('a FAIL that proves none of its items is read as notes, and says why', () => {
  const found = readFindings('BLOCKING\n1. I think it may not handle a full disk.\n2. The tests fail.\n\nNOTES\n- none\n\nVERDICT: FAIL')
  assert.equal(found.verdict, 'fail')
  assert.equal(found.effective, 'notes')
  assert.equal(found.unproven.length, 2)
  assert.match(found.why, /none of its 2 blocking item\(s\)/)
})

test('only the proven items block when some carry proof; a pass stays a pass; no verdict line is unfinished', () => {
  const found = readFindings('BLOCKING\n1. crash\n   RUN: node a.mjs\n   GOT: exit code 3\n2. it feels slow\nVERDICT: FAIL')
  assert.deepEqual([found.effective, found.proven.length, found.unproven.length], ['fail', 1, 1])
  assert.equal(readFindings('BLOCKING\nnone\nVERDICT: PASS').effective, 'pass')
  assert.equal(readFindings('BLOCKING\n1. broken').effective, null)
  assert.equal(proven('Note that `npm test` -> 2 failed'), true)
})
