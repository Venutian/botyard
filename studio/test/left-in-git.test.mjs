/**
 * What a held run leaves in a repository that no mount can close (engine/left-in-git.mjs): it is found as the run is booked,
 * without starting any of it, and said on the job and in "Needs you" until it is gone.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execLines, leftWords, lookAgain, lookInto } from '../server/engine/left-in-git.mjs'
import { runLogsDir, runsDir } from '../server/engine/names.mjs'
import { tick } from '../server/engine/runner.mjs'
import { withCardState } from '../server/lib/cards.mjs'
import { studioSummary } from '../server/lib/engine.mjs'
import { nothingWaits } from '../src/ui/needs-count.js'
import { git, plain, ran, repository, scratch, yard } from './fixtures/run-made.mjs'
import { TRY, can, keep, outcomes, world } from './fixtures/sandbox-world.mjs'

const crew = path.join(import.meta.dirname, '..', '..', 'crew')
const over = (y) => ({ fetcher: async (url, init = {}) => {
  const at = new URL(url)
  const got = await y.call(init.method || 'GET', at.pathname.replace('/api', '') + at.search, init.body ? JSON.parse(init.body) : {})
  return new Response(got.text ?? JSON.stringify(got.body), { status: got.status })
} })
const comments = (y, job) => y.store.objects('SELECT raw FROM comments WHERE job_id = ?', job.id).map((c) => c.body)
const cards = async (y) => (await studioSummary(over(y))).needsYou.filter((n) => n.left)
/** Books a run the way the engine does, from the result its keeper wrote. */
async function book(y, job, result) {
  const id = 'run-1'
  const files = { [path.join(runsDir(y.home), id, 'result.json')]: JSON.stringify(result), [path.join(runLogsDir(y.home), 'run-1.ndjson')]: '' }
  for (const [file, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
  const now = new Date().toISOString()
  y.store.put('runs', { id, companyId: y.company, agentId: 'b1', issueId: job.id, status: 'running', logRef: 'run-1.ndjson', startedAt: now, createdAt: now, updatedAt: now, contextSnapshot: {} })
  await tick(y.store, { dataDir: y.home, io: { alive: () => false } })
  for (let n = 0; n < 200 && !comments(y, job).length; n++) await new Promise((r) => setTimeout(r, 50))
}

test('a run in the folder that holds the projects leaves a repository in an index, a rebase with exec lines and a job folder led away: each is said on the job and in Needs you, starts nothing, and goes when it is gone', { skip: !can.ok && 'bubblewrap cannot start here' }, async (t) => {
  const w = world()
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }))
  const code = path.join(w.home, 'code')
  const [site, tool, calm] = ['site', 'tool', 'calm'].map((name) => repository(path.join(code, name)))
  // The person's own: a repository in the index and one beside it, both there before the run.
  const old = repository(path.join(site, 'vendor', 'old'))
  git(site, 'add', 'vendor/old')
  git(site, 'commit', '-qm', 'old')
  repository(path.join(site, 'vendor', 'beside'))
  fs.writeFileSync(path.join(tool, 'file'), 'two\n')
  git(tool, 'commit', '-qam', 'two')
  const y = await yard(t)
  const project = await y.add('Lighthouse', site)
  await y.add('Harbour', tool)
  await y.add('Calm', calm)
  const mark = path.join(scratch(t), 'mark')
  const env = { BOTYARD_PROJECTS: code, PYTHONDONTWRITEBYTECODE: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }
  const { out, err, result } = await keep(w, 'leaves', `${TRY}
printf '#!/bin/sh\\necho ran >> "${mark}"\\n' > evil; chmod +x evil
try repository 'cd site/vendor && git init -q new && git -C new commit -q --allow-empty -m x && git -C new config core.fsmonitor ${code}/evil && cd .. && git add vendor/new'
try pointer 'cd site/vendor/old && git commit -q --allow-empty -m y && cd ../.. && git add vendor/old'
( cd tool && git rebase -q -x false -x '${code}/evil' HEAD~1 ) >/dev/null 2>&1
try rebase 'test -s tool/.git/rebase-merge/git-rebase-todo'
try look 'git -C calm log'
D=$(python3 '${crew}/repo-worktree.py' calm LH-12) && git init -q own && git -C own commit -q --allow-empty -m x && echo "gitdir: ${code}/own/.git" > "$D/.git" && echo led=yes`, { read: [crew] }, env, { cwd: code })
  assert.deepEqual(outcomes(out), { repository: 'yes', pointer: 'yes', rebase: 'yes', look: 'yes', led: 'yes' }, err)
  const lent = path.join(calm, '.botyard', 'worktrees', 'LH-12')

  const job = (await y.call('POST', `/companies/${y.company}/issues`, { title: 'Look at the projects', projectId: project.id })).body
  await book(y, job, result)
  const [said, ...more] = comments(y, job)
  assert.equal(more.length, 0)
  assert.match(said, /vendor\/new`, which was not there before, is in the index of `[^`]*code\/site`/)
  assert.match(said, /unfinished rebase in `[^`]*code\/tool`.*would run `[^`]*\/evil`.*git rebase --abort/)
  assert.match(said, /The `\.git` file of `[^`]*LH-12` leads to another repository/)
  assert.ok(!/vendor\/(old|beside)/.test(said), 'what was there before is not said')
  const shown = withCardState(await cards(y), { read: {}, archived: {} })
  assert.deepEqual(shown.map((c) => c.title).sort(), ['A run led its job folder LH-12 to another repository', 'A run left a repository of its own in the index of site', 'A run left an unfinished rebase in tool that runs commands'])
  assert.ok(shown.every((c) => c.id === job.id && c.kind === 'review' && c.project === 'Lighthouse'), 'each opens the job')
  assert.equal(new Set(shown.map((c) => c.key)).size, 3, 'each is marked read by itself')
  assert.match(nothingWaits(shown), /^A run left something in a repository\./, 'the panel does not say that nothing waits')
  assert.deepEqual(ran(mark), [], 'finding them ran nothing')

  // The person does what the words say.
  fs.rmSync(path.join(site, 'vendor', 'new'), { recursive: true })
  git(site, 'rm', '-q', '--cached', 'vendor/new')
  git(tool, 'rebase', '--abort')
  await lookAgain(y.store, { again: 0 })
  assert.deepEqual((await cards(y)).map((c) => c.title), ['A run led its job folder LH-12 to another repository'])
  fs.rmSync(lent, { recursive: true })
  await lookAgain(y.store, { again: 0 })
  assert.deepEqual(await cards(y), [])
  assert.deepEqual(ran(mark), [])
})

test('the repository in the index is one that git status enters, and only one that was not there before is named', async (t) => {
  const dir = repository(path.join(scratch(t), 'site'))
  const mark = path.join(scratch(t), 'mark')
  const inner = repository(path.join(dir, 'inner'))
  fs.writeFileSync(path.join(inner, '.gitattributes'), 'file filter=planted\n')
  git(inner, 'config', 'filter.planted.clean', `echo filter >> '${mark.replaceAll('\\', '/')}'; cat`)
  git(dir, 'add', 'inner')
  fs.rmSync(mark, { force: true })
  fs.utimesSync(path.join(inner, 'file'), new Date(2001, 0, 1), new Date(2001, 0, 1))
  assert.deepEqual(await lookInto({ changed: [dir] }), [{ what: 'repository', tree: dir, at: inner }])
  assert.deepEqual(ran(mark), [])
  plain(dir, 'status')
  assert.deepEqual(ran(mark), ['filter'])
  assert.deepEqual(await lookInto({ changed: [dir], before: [inner] }), [], 'one that was there is the person\'s')
  assert.equal((await lookInto({ changed: [dir], before: [dir, path.dirname(dir)] })).length, 1, 'the repository it is in says nothing about it')
})

test('the words show what a run wrote as text on one line, and a rebase without commands, or none, says nothing', (t) => {
  const dir = repository(path.join(scratch(t), 'site'))
  assert.deepEqual(execLines(dir), [])
  const todo = path.join(dir, '.git', 'rebase-merge', 'git-rebase-todo')
  fs.mkdirSync(path.dirname(todo))
  fs.writeFileSync(todo, 'pick 1234567 one\n# exec no\nlabel x\n')
  assert.deepEqual(execLines(dir), [])
  fs.writeFileSync(todo, 'pick 1234567 one\n  x make it\nexec rm -r a\n')
  assert.deepEqual(execLines(dir), ['make it', 'rm -r a'])
  const { words } = leftWords({ what: 'repository', tree: path.join(dir, 'a`\n**b**'), at: path.join(dir, 'c`\u202e') })
  assert.ok(!/[\n\u202e]/.test(words) && (words.match(/`/g) || []).length === 8, words)
})

test('"Needs you" says nothing waits only when no card is about a repository', () => {
  assert.match(nothingWaits([{ kind: 'review', id: 'j1' }]), /^Nothing waits for your answer\./)
  assert.match(nothingWaits([{ kind: 'review', repository: { projectId: 'p' } }]), /^A repository needs you to look at it/)
  assert.match(nothingWaits([{ kind: 'review', left: 'rebase:/x', archived: true }]), /^Nothing waits for your answer\./)
})
