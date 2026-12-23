/** Claims (engine/claims.mjs, docs/pieces.md): one owner a piece, held by a request, a job or a session outside the board. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../server/engine/store.mjs'
import { answer } from '../server/engine/api.mjs'
import { claimHold, claimMode, claimNumbers, claimRows, claimWaitShown, claimsHeld, areaNamed, holdClaim, pieceKey, pieceNamed, seeSessions, shareInside } from '../server/engine/claims.mjs'
import { saveTrack, startRequest } from '../server/engine/tracks.mjs'
import { claimBlocks } from '../server/lib/status-crew.mjs'

const NOW = Date.parse('2026-12-23T12:00:00Z')
const OWNER = { user: 'local-board' }
const BLOCK = { claims: { mode: 'block' } }
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } }).trim()
const io = { git: async (cwd, args) => git(cwd, ...args) }
const TRACK = {
  key: 'crew', title: 'Build and land', inputs: [],
  steps: [{ id: 'build', kind: 'bot', bot: 'Builder', words: 'Build it.', leaves: ['commit'] }, { id: 'stop', kind: 'gate', title: 'Owner' }],
  lines: [{ from: 'build', to: 'stop', on: 'always' }],
}

function yard() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'claims-')))
  const repo = path.join(root, 'repo')
  for (const d of ['src/render/sky', 'src/audio', 'data/look', 'docs']) fs.mkdirSync(path.join(repo, d), { recursive: true })
  git(root, 'init', '-q', '-b', 'main', repo)
  for (const f of ['src/render/sky/haze.ts', 'src/render/light.ts', 'src/audio/bells.ts', 'data/look/palette.json', 'docs/notes.md']) fs.writeFileSync(path.join(repo, f), 'one\n')
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'start')
  const store = openStore(':memory:')
  store.put('company', { id: 'co', name: 'Works', issuePrefix: 'LH', issueCounter: 0 })
  store.put('projects', { id: 'p1', companyId: 'co', name: 'Lighthouse', status: 'in_progress' }, { position: 0 })
  store.put('project_workspaces', { id: 'w1', projectId: 'p1', name: 'main', cwd: repo, isPrimary: true })
  store.put('agents', { id: 'b1', companyId: 'co', name: 'Builder', role: 'engineer', status: 'idle', adapterType: 'claude_local', adapterConfig: {} })
  saveTrack(store, 'co', TRACK, { now: NOW, actor: OWNER })
  const ask = (title, words, more = {}, settings = BLOCK) => startRequest(store, 'co', { track: 'crew', title, words, projectId: 'p1', ...more }, { now: NOW, actor: { agent: 'b1' }, settings })
  return { root, repo, store, ask }
}
const said = (store, action) => store.objects('SELECT raw FROM activity WHERE action = ?', action)

test('a brief names its piece and its folders in plain lines', () => {
  const { repo } = yard()
  assert.equal(pieceNamed('OUTCOME\nBetter.\n- PIECE: the look at dusk\nAREA: src/render, data/look/'), 'the look at dusk')
  assert.deepEqual(areaNamed('AREA: src/render, data/look/', { root: repo }), ['src/render', 'data/look'])
  // Words that are no folder name nothing; without an AREA line, the folders of the files it names.
  assert.deepEqual(areaNamed('AREA: the sky and all', { root: repo }), [])
  assert.deepEqual(areaNamed('Change `src/render/sky/haze.ts`.', { root: repo }), ['src/render/sky'])
  assert.equal(pieceKey('The Look at dusk (round 3)'), pieceKey('the look, at dusk'))
  assert.equal(shareInside(['src/render/sky', 'src/audio'], ['src/render']), 0.5)
  assert.equal(shareInside([], ['src/render']), 0)
})

test('a piece somebody holds is not started twice: the ask goes to its owner, whatever it is called', () => {
  const { store, ask } = yard()
  const first = ask('Dusk: every line of light is right', 'PIECE: the look at dusk\nAREA: src/render, data/look')
  assert.equal(claimsHeld(store, { projectId: 'p1', now: NOW })[0].jobCode, first.jobCode)
  // Another title, the same folders: words alone missed this.
  assert.throws(() => ask('Haze over the bay reads at Far', 'Change `src/render/sky/haze.ts` and `src/render/light.ts`.'), (err) => err.status === 409 && err.message.includes(first.jobCode) && /written down/.test(err.message))
  // The same piece named, no folder said.
  assert.throws(() => ask('Another go at dusk', 'PIECE: The look at dusk (round 2)'), /same piece/)
  const notes = store.objects('SELECT raw FROM comments WHERE job_id = ?', first.jobId).map((c) => c.body).join('\n')
  assert.match(notes, /Haze over the bay reads at Far/)
  assert.match(notes, /Another go at dusk/)
  // Asked again under the same title, it is not written down twice.
  assert.throws(() => ask('Another go at dusk', 'PIECE: The look at dusk'))
  assert.equal(claimsHeld(store, { projectId: 'p1', now: NOW })[0].notes.length, 2)
  // No job was made for what was refused.
  assert.equal(store.row('SELECT COUNT(*) AS n FROM jobs').n, 1)
})

test('work beside the piece, critical work, an ask somebody decided, and work that names no file all start', () => {
  const { store, ask } = yard()
  ask('Dusk', 'PIECE: the look at dusk\nAREA: src/render')
  assert.ok(ask('Bells ring twice', 'Fix `src/audio/bells.ts`.'))
  assert.ok(ask('The page loads', 'It is slow. Find out why.'))
  assert.ok(ask('Haze trial', 'Change `src/render/light.ts`.', { alongside: 'The lead: a trial the holder asked for' }))
  store.put('jobs', { id: 'c1', companyId: 'co', identifier: 'LH-90', title: 'Crash in light', description: 'Fix `src/render/light.ts`.', status: 'todo', priority: 'critical', projectId: 'p1', createdAt: new Date(NOW).toISOString() })
  assert.ok(startRequest(store, 'co', { track: 'crew', jobId: 'c1' }, { now: NOW, actor: OWNER, settings: BLOCK }))
  assert.equal(said(store, 'claim.alongside').length, 1)
})

test('watching writes down what it would have held and holds nothing; a project can be ahead of the yard', () => {
  const { store, ask } = yard()
  ask('Dusk', 'PIECE: the look at dusk\nAREA: src/render', {}, {})
  assert.ok(ask('Haze', 'Change `src/render/light.ts`.', {}, {}))
  assert.equal(said(store, 'claim.would_hold').length, 1)
  assert.deepEqual(claimNumbers((sql, ...p) => store.rows(sql, ...p), { now: NOW + 1000 }), { held: 0, would: 1, alongside: 0, taken: 1 })
  assert.equal(claimMode({}, 'Lighthouse'), 'watch')
  assert.equal(claimMode({ claims: { mode: 'watch', projects: { lighthouse: 'block' } } }, 'Lighthouse'), 'block')
  assert.equal(claimMode({ claims: { mode: 'nonsense' } }, 'Lighthouse'), 'watch')
})

test('a claim ends with its request, and the piece is free again', () => {
  const { store, ask } = yard()
  const first = ask('Dusk', 'PIECE: the look at dusk\nAREA: src/render')
  store.put('requests', { ...store.object('SELECT raw FROM requests WHERE id = ?', first.id), status: 'done' })
  assert.ok(ask('Dusk, more light', 'PIECE: the look at dusk'))
  assert.equal(claimsHeld(store, { projectId: 'p1', now: NOW }).length, 1)
})

test('a session outside the board is seen by its worktree, keeps the crew off its piece, and ends when it goes quiet', async () => {
  const { root, repo, store, ask } = yard()
  const mine = path.join(root, 'my-look')
  git(repo, 'worktree', 'add', '-q', '-b', 'look', mine)
  const yards = path.join(repo, '.botyard', 'worktrees', 'LH-5-x')
  git(repo, 'worktree', 'add', '-q', '-b', 'LH-5-x', yards)
  const now = Date.now()
  assert.deepEqual(await seeSessions(store, { io, now }), [], 'a worktree with no change holds nothing')
  fs.writeFileSync(path.join(mine, 'src/render/light.ts'), 'two\n')
  fs.writeFileSync(path.join(yards, 'src/audio/bells.ts'), 'two\n')
  const [claim] = await seeSessions(store, { io, now: now + 6 * 60_000 })
  assert.equal(claim.kind, 'session')
  assert.deepEqual(claim.areas, ['src/render'])
  assert.equal(claimsHeld(store, { projectId: 'p1', now }).length, 1, 'the yard\'s own worktree is a job\'s, not a session\'s')
  assert.throws(() => startRequest(store, 'co', { track: 'crew', title: 'Light at Far', words: 'Change `src/render/light.ts`.', projectId: 'p1' }, { now, actor: OWNER, settings: BLOCK }), /a session in my-look \(look\) already holds/)
  assert.equal(claimsHeld(store, { now })[0].notes[0].title, 'Light at Far')
  // A checkout of a commit with nothing changed in it is a trial, not somebody at work.
  git(mine, 'commit', '-qam', 'light')
  git(repo, 'worktree', 'add', '-q', '--detach', path.join(root, 'trial'), 'look')
  assert.equal((await seeSessions(store, { io, now: now + 12 * 60_000 })).length, 1)
  // Quiet for longer than the hours: nobody is there any more.
  assert.equal(claimsHeld(store, { projectId: 'p1', now: now + 13 * 3_600_000 }).length, 0)
  assert.ok(ask('Bells', 'Change `src/audio/bells.ts`.'))
})

test('a plain build waits for the holder of its piece, says why, and starts when the piece is free', () => {
  const { store } = yard()
  const agent = store.object('SELECT raw FROM agents WHERE id = ?', 'b1')
  const claim = holdClaim(store, { companyId: 'co', projectId: 'p1', kind: 'session', holderId: 's1', who: 'Ada', piece: 'the look', areas: ['src/render'], hours: 2 }, { now: NOW })
  const job = { id: 'j1', companyId: 'co', identifier: 'LH-7', title: 'Light at Near', description: 'Change `src/render/light.ts`.', status: 'todo', projectId: 'p1', createdAt: new Date(NOW).toISOString() }
  store.put('jobs', job)
  const at = (settings, now = NOW) => claimHold(store, { id: 'w' }, store.object('SELECT raw FROM jobs WHERE id = ?', 'j1'), agent, { settings, now })
  assert.equal(at({}), '')
  assert.equal(claimWaitShown(store.object('SELECT raw FROM jobs WHERE id = ?', 'j1'), NOW), null, 'watching shows no wait')
  assert.match(at(BLOCK), /^Waits: Ada holds this piece/)
  at(BLOCK)
  assert.match(claimWaitShown(store.object('SELECT raw FROM jobs WHERE id = ?', 'j1'), NOW).why, /Ada/)
  assert.equal(said(store, 'claim.held').length, 1, 'said once, not on every look')
  // A check of a job, a bot that makes nothing, and a job with a folder of its own are not builds that start.
  for (const [change, who] of [[{ title: 'Check LH-3: light' }, agent], [{}, { ...agent, role: 'qa' }], [{ executionWorkspaceId: 'x' }, agent]]) assert.equal(claimHold(store, { id: 'w' }, { ...job, ...change }, who, { settings: BLOCK, now: NOW }), '')
  const rows = claimBlocks((sql, ...p) => store.rows(sql, ...p), NOW)
  assert.match(JSON.stringify(rows), /the look/)
  assert.match(JSON.stringify(rows), /1 ask handed to it/)
  answer(store, { method: 'POST', url: `/api/claims/${claim.id}/release`, body: { why: 'done' } }, { now: NOW, actor: OWNER })
  assert.equal(at(BLOCK), '')
  assert.equal(claimWaitShown(store.object('SELECT raw FROM jobs WHERE id = ?', 'j1'), NOW), null)
  assert.equal(claimRows((sql, ...p) => store.rows(sql, ...p), NOW).length, 0)
})

test('the owner takes a piece by hand, not a bot, and not over somebody else without saying so', () => {
  const { store } = yard()
  const post = (body, actor = OWNER) => answer(store, { method: 'POST', url: '/api/companies/co/claims', body }, { now: NOW, actor })
  assert.equal(post({ project: 'Lighthouse', piece: 'the sea', areas: 'src/render' }, { agent: 'b1' }).status, 403)
  assert.equal(post({ project: 'Nowhere', piece: 'the sea' }).status, 400)
  const mine = post({ project: 'lighthouse', piece: 'the sea', areas: 'src/render, data/look/', who: 'Ada', hours: 3 })
  assert.equal(mine.status, 201)
  assert.deepEqual(mine.body.areas, ['src/render', 'data/look'])
  assert.equal(mine.body.until, new Date(NOW + 3 * 3_600_000).toISOString())
  assert.equal(post({ project: 'Lighthouse', piece: 'the sea', hours: 5 }).body.id, mine.body.id, 'taking it again renews it')
  const other = { project: 'Lighthouse', piece: 'the foam', areas: ['src/render'], who: 'Bo' }
  assert.equal(post(other).status, 409)
  assert.equal(post({ ...other, over: true }).status, 201)
  const list = answer(store, { method: 'GET', url: '/api/companies/co/claims?project=Lighthouse' }, { now: NOW, actor: OWNER }).body
  assert.deepEqual(list.map((c) => [c.piece, c.holder, c.project]), [['the foam', 'Bo', 'Lighthouse']])
})
