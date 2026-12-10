#!/usr/bin/env node
/**
 * Runs a suite the readers cannot wait for and keeps its pass and fail counts in the yard's status-results folder.
 * Started detached by a reader whose cached result is missing or old; it reads a product and writes only that file.
 *
 *   node _refresh.mjs botyard-studio | botyard-crew | <a key from suites.json>
 *
 * More suites come from `suites.json` in the readers folder (BOTYARD_STATUS_READERS, else the yard's `status` folder):
 *   { "my-tool": { "cwd": "my-tool", "cmd": ["bash", "test.sh"], "read": "passfail" } }
 * `cwd` is a project folder name under the projects root; `read` is tap, pytest or passfail.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { repo, resultsDir, readJson, yardHome } from './_kit.mjs'

const SUITES = {
  'botyard-studio': { cwd: () => path.join(repo('botyard'), 'studio'), cmd: ['node', '--test', 'test/**/*.test.mjs'], read: tap },
  'botyard-crew': { cwd: () => repo('botyard'), cmd: ['python3', '-m', 'pytest', '-q', '--no-header', 'crew/tests'], read: pytest },
}
const READERS = { tap, pytest, passfail: passFail }

/** The suites a set-up adds in the readers folder's suites.json. */
function extraSuites(env = process.env) {
  const dir = (env.BOTYARD_STATUS_READERS || '').trim() || path.join(yardHome(env), 'status')
  const j = readJson(path.join(dir, 'suites.json'))
  const out = {}
  for (const [key, v] of Object.entries(j && typeof j === 'object' ? j : {})) {
    if (v && Array.isArray(v.cmd) && v.cmd.length && READERS[v.read]) out[key] = { cwd: () => repo(String(v.cwd || key)), cmd: v.cmd.map(String), read: READERS[v.read] }
  }
  return out
}

function tap(out) {
  const n = (k) => Number((out.match(new RegExp(`^ℹ ${k} (\\d+)`, 'm')) || [])[1])
  return { pass: n('pass'), fail: n('fail') }
}
function pytest(out) {
  const p = Number((out.match(/(\d+) passed/) || [0, 0])[1])
  const f = Number((out.match(/(\d+) (?:failed|error)/) || [0, 0])[1])
  return { pass: p, fail: f }
}
/** test.sh prints one PASS or FAIL line per suite. */
function passFail(out) {
  const lines = out.split('\n')
  return { pass: lines.filter((l) => /^PASS [\w.-]+\s*$/.test(l)).length, fail: lines.filter((l) => /^FAIL [\w.-]+\s*$/.test(l)).length }
}

export function refresh(key) {
  const s = SUITES[key] || extraSuites()[key]
  if (!s) throw new Error(`unknown suite ${key}`)
  const r = spawnSync('nice', ['-n', '15', ...s.cmd], { cwd: s.cwd(), encoding: 'utf8', timeout: 20 * 60_000, maxBuffer: 50_000_000 })
  const counts = s.read(`${r.stdout || ''}\n${r.stderr || ''}`)
  if (!Number.isFinite(counts.pass) || !Number.isFinite(counts.fail) || counts.pass + counts.fail === 0) return null
  const dir = resultsDir()
  fs.mkdirSync(dir, { recursive: true })
  const result = { at: Date.now(), cmd: s.cmd.join(' '), ...counts }
  fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify(result))
  return result
}

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href) {
  for (const key of process.argv.slice(2)) { try { refresh(key) } catch (e) { console.error(String(e.message || e)) } }
}
