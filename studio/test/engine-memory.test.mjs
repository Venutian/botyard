/**
 * The computer's memory as the engine reads it (server/engine/memory.mjs): when a new run must wait, when it may
 * start again, what the health page is told, and who holds the swap.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULTS, heldFile, memoryReader, memorySettings, memoryShort, noteMemoryHold, parseMeminfo, parsePressure, readMemory, swapHolders, yardUnit } from '../server/engine/memory.mjs'

const GB = 1024 ** 3
const kB = (gb) => Math.round(gb * 1024 * 1024)
const meminfo = ({ total = 32, available = 10, swapTotal = 20, swapFree = 10 } = {}) => `MemTotal:       ${kB(total)} kB\nMemFree:         ${kB(1)} kB\nMemAvailable:    ${kB(available)} kB\nSwapTotal:      ${kB(swapTotal)} kB\nSwapFree:        ${kB(swapFree)} kB\n`
const pressure = (full10 = 0, some60 = 0) => `some avg10=0.00 avg60=${some60.toFixed(2)} avg300=0.00 total=1\nfull avg10=${full10.toFixed(2)} avg60=0.00 avg300=0.00 total=1\n`
const now = (m = {}, p = [0, 0]) => readMemory({ platform: 'linux', read: (f) => (f.endsWith('meminfo') ? meminfo(m) : pressure(...p)) })

test('the memory and its pressure are read from /proc on Linux, and not at all elsewhere', () => {
  assert.deepEqual(parseMeminfo('MemTotal: 1024 kB\nSwapFree:   2 kB\nHugePages_Total: 0\n'), { MemTotal: 1024 * 1024, SwapFree: 2048 })
  assert.deepEqual(parsePressure(pressure(12.5, 3.25)), { full10: 12.5, some60: 3.25 })
  assert.deepEqual(parsePressure(''), { full10: 0, some60: 0 }, 'a kernel that does not count pressure reads as none')
  assert.deepEqual(now(), { total: 32 * GB, available: 10 * GB, swapTotal: 20 * GB, swapFree: 10 * GB, full10: 0, some60: 0 })
  assert.equal(readMemory({ platform: 'darwin', read: () => { throw new Error('not read') } }), null)
  assert.equal(readMemory({ platform: 'linux', read: () => '' }), null)
  assert.equal(memoryShort(null), '', 'nothing read, nothing held')
})

test('a full swap alone holds nothing: what counts is room left to give', () => {
  // 14 Dec 2026: 20 of 20 GB swap in use, 11 GB of it one desktop program's leak nobody touched, 9.4 GB available.
  assert.equal(memoryShort(now({ available: 9.4, swapFree: 0 })), '')
  // The same full swap with little memory left: nothing can be pushed out any more.
  assert.match(memoryShort(now({ available: 4, swapFree: 0.5 })), /^the swap is full \(19\.5 GB of 20\.0 GB\) and only 4\.0 GB of 32\.0 GB memory available: there is nothing left to push out$/)
  // Under the floor (2 GB or 8%, whichever is more), whatever the swap.
  assert.match(memoryShort(now({ available: 2.2 })), /^2\.2 GB of 32\.0 GB memory available, under the 2\.6 GB a new run needs left over$/)
  assert.equal(memoryShort(now({ available: 3 })), '')
  assert.match(memoryShort(now({ total: 8, available: 1.5, swapTotal: 0, swapFree: 0 })), /under the 2\.0 GB/, 'on a small computer the 2 GB floor holds')
  // Programs standing still on memory, by the kernel's own count.
  assert.match(memoryShort(now({}, [22, 5])), /^programs stood still waiting for memory 22% of the last ten seconds/)
  assert.equal(memoryShort(now({}, [9, 40])), '')
})

test('once holding it lets go only with a quarter more room, and the owner\'s file moves or drops the lines', () => {
  const edge = now({ available: 3 })   // over the 2.56 GB floor, under 3.2 GB
  assert.equal(memoryShort(edge, {}, false), '')
  assert.match(memoryShort(edge, {}, true), /under the 3\.2 GB/)
  assert.equal(memoryShort(now({ available: 3.5 }), {}, true), '')
  assert.equal(memoryShort(now({ available: 0.5 }), { memory: { hold: false } }), '', 'switched off')
  assert.match(memoryShort(now({ available: 5 }), { memory: { minFreeGb: 6 } }), /under the 6\.0 GB/)
  assert.deepEqual(memorySettings({ memory: { minFreeGb: 'x', stallPercent: 500, minFreeShare: -1 } }), DEFAULTS, 'anything odd keeps the default')
  // The reader asks at most every few seconds and remembers that it holds.
  let have = now({ available: 1 })
  let reads = 0
  const why = memoryReader({ read: () => { reads += 1; return have }, everyMs: 5000 })
  assert.match(why(0), /under the 2\.6 GB/)
  have = now({ available: 3 })
  assert.match(why(1000), /under the 2\.6 GB/, 'not read again within five seconds')
  assert.match(why(6000), /under the 3\.2 GB/, 'holding: a quarter more is asked for')
  have = now({ available: 4 })
  assert.equal(why(12000), '')
  assert.equal(reads, 3)
})

test('the hold is noted for the health page when it starts, changes and ends, not on every turn', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-held-'))
  const t0 = Date.parse('2026-12-14T07:20:00Z')
  assert.deepEqual(noteMemoryHold(dir, { why: '' }, t0), {}, 'nothing held, nothing written')
  assert.equal(fs.existsSync(heldFile(dir)), false)
  noteMemoryHold(dir, { why: 'short', waiting: 2 }, t0)
  const first = fs.statSync(heldFile(dir)).mtimeMs
  noteMemoryHold(dir, { why: 'short', waiting: 2 }, t0 + 1000)
  assert.equal(fs.statSync(heldFile(dir)).mtimeMs, first, 'the same hold is not written again')
  noteMemoryHold(dir, { why: 'short', waiting: 5 }, t0 + 2000)
  assert.deepEqual(JSON.parse(fs.readFileSync(heldFile(dir), 'utf8')), { since: '2026-12-14T07:20:00.000Z', why: 'short', waiting: 5, most: 5 })
  noteMemoryHold(dir, { why: '' }, t0 + 600_000)
  assert.deepEqual(JSON.parse(fs.readFileSync(heldFile(dir), 'utf8')), { since: '', last: { from: '2026-12-14T07:20:00.000Z', until: '2026-12-14T07:30:00.000Z', why: 'short', most: 5 } })
})

test('who holds the swap: the largest first, each with the unit it runs in', () => {
  const proc = fs.mkdtempSync(path.join(os.tmpdir(), 'proc-'))
  const add = (pid, name, swapKb, group) => {
    fs.mkdirSync(path.join(proc, String(pid)))
    fs.writeFileSync(path.join(proc, String(pid), 'status'), `Name:\t${name}\nVmRSS:\t    2048 kB\n${swapKb === null ? '' : `VmSwap:\t ${swapKb} kB\n`}`)
    fs.writeFileSync(path.join(proc, String(pid), 'cgroup'), `0::${group}\n`)
  }
  add(2066, 'desktop-session', 11 * 1024 * 1024, '/user.slice/user-1000.slice/session-4.scope')
  add(300, 'node', 600 * 1024, '/user.slice/user-1000.slice/user@1000.service/botyard-runs.slice/botyard-run-ab.scope')
  add(301, 'tiny', 1024, '/user.slice/x.scope')
  add(302, 'kernel-thread', null, '/')
  fs.mkdirSync(path.join(proc, 'self'))
  const got = swapHolders({ proc })
  assert.deepEqual(got.map((h) => [h.pid, h.name, h.unit, Math.round(h.swap / GB * 10) / 10]), [[2066, 'desktop-session', 'session-4.scope', 11], [300, 'node', 'botyard-run-ab.scope', 0.6]])
  assert.equal(got[0].rss, 2048 * 1024)
  assert.equal(yardUnit('botyard-run-ab.scope'), true)
  assert.equal(yardUnit('botyard.service'), true)
  assert.equal(yardUnit('session-4.scope'), false)
  assert.deepEqual(swapHolders({ proc: path.join(proc, 'none') }), [])
})
