#!/usr/bin/env node
/**
 * How many run temp folders (botyard-run-*) are in the temp folder, and how much they hold: the measure for
 * scratch.mjs, which removes each one when its run is over.
 *
 *   node studio/tools/run-folders.mjs [--json] [--top 5] [--no-size] [--data <Botyard's folder>] [--clear-old]
 *
 * --no-size counts the folders only (sizing hundreds of GB takes minutes).
 *
 * --clear-old removes every run folder whose run is no longer going and that is older than ten minutes, including
 * the ones older engines left. Only when the owner says so: the engine's own sweep leaves those alone.
 * A run counts as going while its folder in <data>/runs has no result.json, or a job it detached still runs.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { listDetachedUnits } from '../server/engine/detached.mjs'
import { defaultDataDir, runsDir } from '../server/engine/names.mjs'
import { LEFT_FOR_MS, foldersOver, removeRunFolder, runFolders, scratchOfRun } from '../server/engine/scratch.mjs'

const argv = process.argv.slice(2)
const has = (name) => argv.includes(`--${name}`)
const opt = (name, fallback) => { const at = argv.indexOf(`--${name}`); return at >= 0 && argv[at + 1] ? argv[at + 1] : fallback }
const tmp = os.tmpdir()
const dataDir = path.resolve(opt('data', process.env.BOTYARD_DATA_DIR || defaultDataDir()))
const top = Number(opt('top', '5')) || 0

/** Bytes on disk per folder, by du where there is one (much faster on big trees), else by walking. */
function sizes(dirs) {
  const out = new Map()
  for (let i = 0; i < dirs.length; i += 400) {
    const part = dirs.slice(i, i + 400)
    const got = process.platform === 'win32' ? null : spawnSync('du', ['-s', '-B1', '--', ...part], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    if (got && !got.error && got.stdout) {
      for (const line of got.stdout.split('\n')) { const m = /^(\d+)\t(.+)$/.exec(line); if (m) out.set(m[2], Number(m[1])) }
    } else for (const dir of part) out.set(dir, walk(dir))
  }
  return out
}
function walk(dir) {
  let n = 0
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return 0 }
  for (const e of entries) {
    const full = path.join(dir, e.name)
    try { n += e.isDirectory() ? walk(full) : fs.lstatSync(full).size } catch { /* gone */ }
  }
  return n
}

const GB = 1024 ** 3
const folders = runFolders(tmp)
const bytes = has('no-size') ? new Map() : sizes(folders.map((f) => f.dir))
const total = [...bytes.values()].reduce((a, b) => a + b, 0)
const born = folders.map((f) => f.born).sort((a, b) => a - b)
const report = {
  tmp, folders: folders.length, gb: has('no-size') ? null : Math.round((total / GB) * 100) / 100,
  oldest: born.length ? new Date(born[0]).toISOString() : null, newest: born.length ? new Date(born.at(-1)).toISOString() : null,
  largest: [...bytes].sort((a, b) => b[1] - a[1]).slice(0, top).map(([dir, b]) => ({ dir, gb: Math.round((b / GB) * 100) / 100 })),
}

if (has('clear-old')) {
  const live = new Set()
  let ids = []
  try { ids = fs.readdirSync(runsDir(dataDir)) } catch { /* no runs */ }
  for (const id of ids) if (!fs.existsSync(path.join(runsDir(dataDir), id, 'result.json'))) live.add(scratchOfRun(dataDir, id, tmp))
  for (const { runId } of await listDetachedUnits()) live.add(scratchOfRun(dataDir, runId, tmp))
  live.delete('')
  const ours = new Set(ids.map((id) => scratchOfRun(dataDir, id, tmp)))
  const over = foldersOver({ folders, live, ours, now: Date.now(), since: 0, tmp })
  let removed = 0, freed = 0
  for (const dir of over) if (await removeRunFolder(dir, { tmp })) { removed++; freed += bytes.get(dir) || 0 }
  report.cleared = { removed, gbFreed: Math.round((freed / GB) * 100) / 100, kept: folders.length - removed, keptBecause: `a run or detached job still uses it, or it is under ${LEFT_FOR_MS / 60_000} minutes old` }
}

if (has('json')) console.log(JSON.stringify(report, null, 2))
else {
  console.log(`${report.folders} run folder(s) in ${tmp}${report.gb === null ? '' : `, ${report.gb} GB`}${report.oldest ? `, oldest ${report.oldest}, newest ${report.newest}` : ''}`)
  for (const l of report.largest) console.log(`  ${l.gb} GB  ${l.dir}`)
  if (report.cleared) console.log(`cleared: ${report.cleared.removed} removed, ${report.cleared.gbFreed} GB freed, ${report.cleared.kept} kept (${report.cleared.keptBecause})`)
}
