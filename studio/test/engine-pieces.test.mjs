/**
 * Whole pieces (server/engine/pieces.mjs): which piece owns a part of a project, how scattered the work on each part
 * was, and the replay that counts how many new pieces a "give it to the owner" rule would have sent to an earlier
 * piece. The measuring tool is run on a store file of its own, which it must leave exactly as it was.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { PIECES, areaOf, areasOf, commonAreas, ownerOf, pieceOf, replay, scatter, workOf } from '../server/engine/pieces.mjs'

const DAY = 86_400_000
const NOW = Date.parse('2026-06-30T12:00:00Z')
const at = (daysAgo) => new Date(NOW - daysAgo * DAY).toISOString()
let n = 0
/** A finished job of project Lighthouse that changed these files. */
const job = (title, bot, files, daysAgo, extra = {}) => ({
  id: `j${++n}`, identifier: `LH-${n}`, projectId: 'lighthouse', title, bot, status: 'done',
  completedAt: at(daysAgo), changed: { files, n: files.length, at: at(daysAgo) }, ...extra,
})

test('an area is the folder, cut to its depth; a top file is its own area', () => {
  assert.equal(areaOf('apps/game/src/render/terrain.ts'), 'apps/game/src/render')
  assert.equal(areaOf('apps/game/src/render/sky/haze.ts', 2), 'apps/game')
  assert.equal(areaOf('package.json'), 'package.json')
  assert.equal(areaOf(''), '')
})

test('lists every job adds to, lock files, tests and documents say nothing about the part a job was about', () => {
  const areas = areasOf(['docs/DECISIONS.md', 'CHANGELOG.md', 'package-lock.json', 'tests/sky.test.ts', 'reports/look.md', 'src/render/sky.ts'])
  assert.deepEqual(areas, ['src/render'])
})

test('rounds, checks and fixes of one goal are one piece', () => {
  const a = pieceOf({ projectId: 'lighthouse', title: 'Lighthouse: the shore reads as sand · Build (round 3)' })
  const b = pieceOf({ projectId: 'lighthouse', title: 'Fix 1 of Lighthouse: the shore reads as sand' })
  const c = pieceOf({ projectId: 'lighthouse', title: 'Check LH-12: Lighthouse: the shore reads as sand' })
  assert.equal(a, b); assert.equal(b, c)
  assert.notEqual(a, pieceOf({ projectId: 'other', title: 'Lighthouse: the shore reads as sand' }))
})

test('an area many pieces from several bots changed is scattered; one owner working in rounds is not', () => {
  const jobs = [
    job('Lighthouse: warmer noon light', 'Builder', ['src/render/light.ts'], 9),
    job('Lighthouse: ground reads as sand', 'Reviewer', ['src/render/ground.ts'], 8),
    job('Lighthouse: cooler shadows at noon', 'Builder', ['src/render/light.ts'], 6),
    job('Lighthouse: ground less saturated', 'Checker', ['src/render/ground.ts', 'src/render/palette.ts'], 3),
    job('Lighthouse: the harbour menu · Build', 'Builder', ['src/ui/menu.ts'], 7),
    job('Lighthouse: the harbour menu · Build (round 2)', 'Builder', ['src/ui/menu.ts'], 6),
    job('Lighthouse: the harbour menu · Build (round 3)', 'Builder', ['src/ui/menu.ts'], 5),
    job('Lighthouse: the harbour menu · Build (round 4)', 'Builder', ['src/ui/menu.ts'], 4),
    job('Lighthouse: long ago', 'Checker', ['src/render/light.ts'], 90),
    job('Lighthouse: given up', 'Checker', ['src/render/light.ts'], 2, { status: 'cancelled' }),
  ]
  const rows = scatter(jobs, { now: NOW, days: 30 })
  const render = rows.find((r) => r.area === 'src/render')
  const ui = rows.find((r) => r.area === 'src/ui')
  assert.deepEqual([render.pieces, render.bots, render.jobs, render.scattered], [4, 3, 4, true])
  assert.equal(render.days, 6)
  assert.deepEqual([ui.pieces, ui.bots, ui.jobs, ui.scattered], [1, 1, 4, false])
  assert.equal(rows[0].area, 'src/render', 'most scattered first')
})

test('the owner is the piece with the most work in the areas; the new round goes on its newest job', () => {
  const jobs = [
    job('Lighthouse: the look of the shore frame · Build', 'Builder', ['src/render/light.ts', 'src/render/ground.ts'], 6),
    job('Lighthouse: the look of the shore frame · Build (round 2)', 'Builder', ['src/render/ground.ts'], 2),
    job('Lighthouse: one warmer lamp', 'Checker', ['src/render/lamp.ts'], 1),
    job('Lighthouse: harbour menu', 'Reviewer', ['src/ui/menu.ts'], 1),
  ]
  const owner = ownerOf(['src/render/ground.ts'], jobs, { projectId: 'lighthouse', goal: 'Lighthouse: ground less saturated', now: NOW })
  assert.equal(owner.goal, 'lighthouse: the look of the shore frame')
  assert.equal(owner.job, 'LH-' + (n - 2), 'the newest job of the owning piece')
  assert.equal(owner.bot, 'Builder')
  assert.equal(owner.others, 1, 'the one-lamp piece also worked there')
  assert.equal(ownerOf(['src/ui/menu.ts'], jobs, { projectId: 'lighthouse', goal: 'Lighthouse: harbour menu', now: NOW }), null, 'a piece is never its own owner')
  assert.equal(ownerOf(['src/ui/menu.ts'], jobs, { projectId: 'other', goal: 'x', now: NOW }), null, 'another project owns nothing here')
  assert.equal(ownerOf(['src/render/ground.ts'], jobs, { projectId: 'lighthouse', goal: 'x', now: NOW + 40 * DAY }), null, 'old work owns nothing')
  assert.equal(ownerOf(['docs/notes.md'], jobs, { projectId: 'lighthouse', goal: 'x', now: NOW }), null)
})

test('an owner must have worked in at least half the areas a new job changes', () => {
  const jobs = [job('Lighthouse: the shore frame', 'Builder', ['src/render/ground.ts'], 2)]
  const files = ['src/render/ground.ts', 'src/sim/tide.ts', 'src/ui/menu.ts']
  assert.equal(ownerOf(files, jobs, { projectId: 'lighthouse', goal: 'x', now: NOW }), null)
  assert.equal(ownerOf(files, jobs, { projectId: 'lighthouse', goal: 'x', now: NOW, match: 0.3 }).goal, 'lighthouse: the shore frame')
})

test('a common area (a folder most pieces add to) is owned by nobody', () => {
  const jobs = ['tide', 'menu', 'lamp', 'sand', 'boat', 'gull'].map((name, i) => job(`Lighthouse: ${name}`, 'Builder', ['tools/run.sh', `src/${name}/main.ts`], 5 - i * 0.5))
  const work = workOf(jobs)
  assert.ok(commonAreas(work).has('tools'))
  assert.ok(!commonAreas(work).has('src/tide'))
  assert.equal(ownerOf(['tools/run.sh'], jobs, { projectId: 'lighthouse', goal: 'x', now: NOW }), null)
  assert.equal(commonAreas(work.slice(0, 4)).size, 0, 'fewer than five pieces: nothing is common yet')
})

test('the replay knows only what came before each new piece', () => {
  const jobs = [
    job('Lighthouse: warmer noon light', 'Builder', ['src/render/light.ts'], 9),
    job('Lighthouse: cooler shadows at noon', 'Reviewer', ['src/render/light.ts'], 6),
    job('Lighthouse: warmer noon light · Build (round 2)', 'Builder', ['src/render/light.ts'], 5),
    job('Lighthouse: harbour menu', 'Builder', ['src/ui/menu.ts'], 4),
    job('Lighthouse: ground reads as sand', 'Builder', ['src/render/ground.ts', 'src/render/light.ts'], 3),
  ]
  const [row] = replay(jobs, { days: 30 })
  assert.equal(row.newPieces, 4, 'a round of a piece is not a new piece')
  assert.equal(row.routed, 2, 'the shadows and the ground went where the light piece worked; the light and the menu had no owner')
  assert.equal(row.toAnotherBot, 1)
  assert.deepEqual(row.examples.map((e) => e.owner), ['lighthouse: warmer noon light', 'lighthouse: warmer noon light'], 'the light piece has two rounds there, more than the shadows')
  assert.equal(replay(jobs, { days: 30, from: NOW }).length, 0, 'pieces before `from` are known but not counted')
  assert.equal(PIECES.days, 30)
})

test('the measuring tool reads a store and leaves it exactly as it was', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pieces-measure-'))
  const file = path.join(dir, 'studio.db')
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE projects (id TEXT, name TEXT); CREATE TABLE agents (id TEXT, name TEXT); CREATE TABLE jobs (id TEXT, raw TEXT)')
  db.prepare('INSERT INTO projects VALUES (?, ?)').run('lighthouse', 'Lighthouse')
  for (const [id, name] of [['b1', 'Builder'], ['b2', 'Reviewer'], ['b3', 'Checker']]) db.prepare('INSERT INTO agents VALUES (?, ?)').run(id, name)
  const now = Date.now()
  const put = (title, bot, files, daysAgo) => {
    const when = new Date(now - daysAgo * DAY).toISOString()
    const raw = { id: `x${++n}`, identifier: `LH-${n}`, projectId: 'lighthouse', title, assigneeAgentId: bot, status: 'done', completedAt: when, changed: { files, n: files.length, at: when } }
    db.prepare('INSERT INTO jobs VALUES (?, ?)').run(raw.id, JSON.stringify(raw))
  }
  put('Lighthouse: warmer noon light', 'b1', ['src/render/light.ts'], 9)
  put('Lighthouse: ground reads as sand', 'b2', ['src/render/ground.ts'], 8)
  put('Lighthouse: cooler shadows', 'b1', ['src/render/light.ts'], 6)
  put('Lighthouse: ground less saturated', 'b3', ['src/render/ground.ts'], 3)
  db.prepare('INSERT INTO jobs VALUES (?, ?)').run('no-files', JSON.stringify({ id: 'no-files', title: 'Plan: Lighthouse', projectId: 'lighthouse' }))
  db.close()
  const before = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  const tool = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'pieces-measure.mjs')
  const json = JSON.parse(execFileSync(process.execPath, [tool, '--store', file, '--days', '30', '--json'], { encoding: 'utf8' }))
  assert.equal(json.jobsWithFiles, 4)
  const [project] = json.projects
  assert.equal(project.project, 'Lighthouse')
  assert.deepEqual([project.top[0].area, project.top[0].pieces, project.top[0].bots, project.top[0].scattered], ['src/render', 4, 3, true])
  assert.deepEqual([json.replay[0].newPieces, json.replay[0].routed], [4, 3])
  const text = execFileSync(process.execPath, [tool, '--store', file], { encoding: 'utf8' })
  assert.match(text, /Lighthouse: 1 of 1 areas scattered/)
  assert.match(text, /Lighthouse: 3 of 4 new pieces \(75%\)/)
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'), before, 'the store is not changed')
  assert.deepEqual(fs.readdirSync(dir), ['studio.db'], 'no journal or other file is left beside it')
  fs.rmSync(dir, { recursive: true, force: true })
})
