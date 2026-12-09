/**
 * The yard's throttle tool (config/pc-load.json) answers `show` and `show --json` as one contract: the pace bar and
 * every bot read them. The real tool runs against a temporary settings file, so no level on this PC is ever set
 * (show only reads). Skipped when the yard names no tool.
 * The line "ngen-heavy: running at the full level with 1 threads" (release-check: allow) is what the heavy-job runner
 * prints on stderr when it starts a job; `show` never prints it, and a caller that read that line instead has no pace.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { throttleState, throttleTool } from '../server/lib/throttle.mjs'

/** The tool this yard names (BOTYARD_THROTTLE_TOOL or config/pc-load.json); falls back to the variable alone when the config folder cannot be read. */
const found = (() => { try { return throttleTool() } catch { return throttleTool({ settingsFile: path.join(os.tmpdir(), 'no-pc-load.json') }) } })()
const skip = !found && 'this yard names no throttle tool'
/** The tool reads its settings and writes its log where these variables say (this yard's tool, set up by its owner). */
const SETTINGS_VAR = 'NGEN_THROTTLE_JSON' // release-check: allow
const LOG_VAR = 'NGEN_THROTTLE_LOG' // release-check: allow
const sandbox = (cfg, dir) => ({ ...process.env, [SETTINGS_VAR]: cfg, [LOG_VAR]: path.join(dir, 'log') })

function show(day, night, ...args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pace-contract-'))
  const cfg = path.join(dir, 'throttle.json')
  fs.writeFileSync(cfg, JSON.stringify({ day, night }))
  const r = spawnSync(found, ['show', ...args], { encoding: 'utf8', timeout: 30_000, env: sandbox(cfg, dir) })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout
}

/** The contract for the text: a day line, a night line, then the now line. Returns what it read, or throws. */
export function readText(out) {
  const lines = out.split('\n').filter(Boolean)
  const day = lines.find((l) => /^day\s+\S+\s+(\d+ slots, \d+ threads|nothing starts)/.test(l))
  const night = lines.find((l) => /^night\s+\S+\s+(\d+ slots, \d+ threads|nothing starts)/.test(l))
  const now = lines.find((l) => /^now: (sprint|run|jog|walk|crawl|stop) \(day 09:00-01:00, night 01:00-09:00 or PC idle 10 min\)$/.test(l))
  assert.ok(day, `no day line in: ${out}`)
  assert.ok(night, `no night line in: ${out}`)
  assert.ok(now, `no now line in: ${out}`)
  return { day: day.split(/\s+/)[1], night: night.split(/\s+/)[1], now: now.split(/\s+/)[1] }
}

test('show prints the day, night and now lines, and not the heavy runner line', { skip }, () => {
  const out = show('run', 'jog')
  assert.deepEqual([readText(out).day, readText(out).night], ['run', 'jog'])
  assert.match(out, /^day\s+run\s+4 slots, 4 threads$/m)
  assert.doesNotMatch(out, /ngen-heavy:/) // release-check: allow
})

test('the contract fails when the now line, or the day line, is missing', () => {
  const full = 'day   run     4 slots, 4 threads\nnight run     4 slots, 4 threads\nnow: run (day 09:00-01:00, night 01:00-09:00 or PC idle 10 min)'
  assert.equal(readText(full).now, 'run')
  assert.throws(() => readText(full.split('\n').slice(0, 2).join('\n')), /no now line/)
  assert.throws(() => readText(full.split('\n').slice(1).join('\n')), /no day line/)
  assert.throws(() => readText('ngen-heavy: running at the full level with 1 threads'), /no day line/) // release-check: allow
})

test('show --json agrees with the text, and Stop says nothing starts', { skip }, () => {
  const text = readText(show('walk', 'crawl'))
  const data = JSON.parse(show('walk', 'crawl', '--json'))
  assert.deepEqual([data.day, data.night, data.now], [text.day, text.night, text.now])
  for (const key of ['limits', 'note', 'paused', 'heldMB']) assert.ok(key in data, key)
  assert.deepEqual(data.levels.map((l) => l.id), ['sprint', 'run', 'jog', 'walk', 'crawl', 'stop'])
  assert.match(show('stop', 'stop'), /nothing starts, running heavy work paused/)
})

test('the pace bar reads the real tool: Run says its meaning, and a caller that gets only the runner line says unknown', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pace-bar-'))
  const cfg = path.join(dir, 'throttle.json')
  fs.writeFileSync(cfg, JSON.stringify({ day: 'run', night: 'run' }))
  const real = await throttleState({ tool: found, env: sandbox(cfg, dir) })
  assert.equal(real.now, 'run')
  assert.match(real.line, /^Run: /)
  const runnerOnly = path.join(dir, 'runner.sh')
  fs.writeFileSync(runnerOnly, "#!/bin/sh\necho 'ngen-heavy: running at the full level with 1 threads'\n", { mode: 0o755 }) // release-check: allow
  const lost = await throttleState({ tool: runnerOnly })
  assert.equal(lost.unknown, true)
  assert.equal(lost.line, "Pace unknown: can't read the setting")
})
