/**
 * A job folder in a second repository, from a run that is held: crew/repo-worktree.py asks the run's keeper for the folder
 * git keeps for it (second-worktree.mjs), and the run makes the branch and the files itself. It gives a run no place to write
 * that it had not, and a request that fails leaves nothing.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { JOB_MARK, OPEN_MARK } from '../server/engine/names.mjs'
import { openIn, putBack, putBackLeft } from '../server/engine/second-worktree.mjs'
import { HOST_ENV, TRY, can, host, keep, outcomes, world } from './fixtures/sandbox-world.mjs'

const crew = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'crew')
const skip = !can.ok && 'bubblewrap cannot start here'
const gone = (...dirs) => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }) }
const start = (dir) => { fs.mkdirSync(dir, { recursive: true }); host(dir, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'f'), 'a\n'); host(dir, 'add', 'f'); host(dir, 'commit', '-qm', 'start'); return dir }
const until = async (there) => { for (let n = 0; n < 900 && !there(); n++) await new Promise((r) => setTimeout(r, 50)); assert.ok(there(), String(there)) }

function yard() {
  const w = world()
  const code = path.join(w.home, 'code')
  const site = start(path.join(code, 'site'))
  const env = { BOTYARD_PROJECTS: code, BOTYARD_JOB_ID: 'job-1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', PYTHONDONTWRITEBYTECODE: '1' }
  /** A run in the folder that holds the projects, unless `spec` says another. */
  const run = (name, script, { sandbox = {}, env: own = {}, spec = {} } = {}) => keep(w, name, `${TRY}${script}`, { read: [crew], ...sandbox }, { ...env, ...own }, { cwd: code, ...spec })
  return { ...w, code, site, run, made: (name) => path.join(site, '.botyard', 'worktrees', name), entry: (name) => path.join(site, '.git', 'worktrees', name) }
}
const MAKE = `python3 '${crew}/repo-worktree.py'`
/** What a repository has of branches, job folders and names the keeper uses in its git folder. */
const state = (repo) => ({ branches: host(repo, 'branch', '--format=%(refname:short)').split('\n'), folders: host(repo, 'worktree', 'list').split('\n').length, open: fs.readdirSync(path.join(repo, '.git')).filter((n) => n.startsWith(OPEN_MARK)) })
/** A pipe the run reads: it goes on when the test writes. */
const pause = (w, n = '') => { const [ready, go] = [path.join(w.code, `ready${n}`), path.join(w.code, `go${n}`)]; execFileSync('mkfifo', [go]); return { words: `touch '${ready}'; read go < '${go}'\n`, reached: () => until(() => fs.existsSync(ready)), on: () => fs.writeFileSync(go, 'go\n') } }

test('a run with no project gets a job folder in a repository, commits in it, and git outside works with it during the run and after', { skip }, async () => {
  const w = yard()
  const stop = pause(w)
  const running = w.run('made', `D=$(${MAKE} site LH-12) && cd "$D" || echo made=no
echo "path=$D"
try clean 'test -z "$(git status --porcelain)"'
echo b >> f; echo n > new
try commit 'git add f new && git commit -qm work'
try log 'git log --oneline | grep -c . | grep -qx 2'
try stash 'echo c >> f && git stash -q && git stash pop -q && git checkout -q f'
${stop.words}try after 'git commit -q --allow-empty -m more'`)
  await stop.reached()
  // The person's own git, while the run works.
  assert.match(host(w.site, 'worktree', 'list'), /worktrees\/LH-12 +[0-9a-f]+ \[LH-12\]/)
  for (const words of [['status'], ['gc', '-q'], ['fsck'], ['worktree', 'prune'], ['commit', '-q', '--allow-empty', '-m', 'mine']]) host(w.site, ...words)
  assert.match(host(w.site, 'worktree', 'list'), /LH-12\]/, 'prune keeps it')
  stop.on()
  const { out, err, scratch } = await running
  assert.deepEqual(outcomes(out), { path: w.made('LH-12'), clean: 'yes', commit: 'yes', log: 'yes', stash: 'yes', after: 'yes' }, err)
  assert.match(err, /Botyard made room for a job folder in a second repository: .*LH-12/)
  // The run is over: the folder is as git makes one.
  assert.ok(fs.lstatSync(w.entry('LH-12')).isDirectory())
  assert.deepEqual(state(w.site), { branches: ['LH-12', 'main'], folders: 2, open: [] })
  assert.equal(host(w.made('LH-12'), 'log', '--format=%s'), 'more\nwork\nstart')
  assert.equal(host(w.made('LH-12'), 'status', '--porcelain'), '')
  assert.equal(host(w.made('LH-12'), 'rev-parse', '--git-common-dir'), path.join(w.site, '.git'))
  host(w.site, 'fsck')
  host(w.site, 'worktree', 'remove', w.made('LH-12'))
  host(w.site, 'branch', '-D', 'LH-12')
  gone(w.dir, scratch)
})

test('it is the same in a repository with hundreds of job folders, and the ones shown empty to the run lose nothing', { skip }, async () => {
  const w = yard()
  const trees = Array.from({ length: 700 }, (_, i) => {
    const [tree, a] = [w.made(`j${i}`), w.entry(`j${i}`)]
    for (const d of [tree, a]) fs.mkdirSync(d, { recursive: true })
    for (const [f, text] of [[path.join(tree, '.git'), `gitdir: ${a}\n`], [path.join(tree, 'kept'), 'kept\n'], [path.join(a, 'gitdir'), `${tree}/.git\n`], [path.join(a, 'commondir'), '../..\n'], [path.join(a, 'HEAD'), 'ref: refs/heads/main\n'], [path.join(a, 'index'), '']]) fs.writeFileSync(f, text)
    fs.utimesSync(path.join(a, 'index'), 1e9 + i, 1e9 + i)
    return tree
  })
  const { out, err, scratch } = await w.run('many', `try empty 'test -z "$(ls -A ${trees[0]})"'
try write 'echo x > ${trees[0]}/x'
D=$(${MAKE} site LH-12) && cd "$D" || echo made=no
try commit 'echo b >> f && git commit -qam work'`)
  assert.deepEqual(outcomes(out), { empty: 'yes', write: 'no', commit: 'yes' }, err)
  assert.equal(host(w.made('LH-12'), 'log', '--format=%s'), 'work\nstart')
  for (const t of trees) assert.deepEqual(fs.readdirSync(t).sort(), ['.git', 'kept'], t)
  gone(w.dir, scratch)
})

test('it is the same for a job in one project with the second repository opened for it, and its next run works on in the folder', { skip }, async () => {
  const w = yard()
  const more = { sandbox: { write: [w.site] }, spec: { cwd: w.tree } }
  const work = (n) => `D=$(${MAKE} site LH-12) && cd "$D"; echo ${n} > n${n}\ntry commit${n} 'git add . && git commit -qm n${n}'`
  const one = await w.run('one', work(1), more)
  const two = await w.run('two', work(2), more)
  assert.deepEqual([outcomes(one.out), outcomes(two.out)], [{ commit1: 'yes' }, { commit2: 'yes' }], one.err + two.err)
  // Held now as every job folder is: the second run writes in it, and cannot lead git away from it.
  const three = await w.run('three', `try lead 'echo /elsewhere > ${w.entry('LH-12')}/commondir'\ntry setting 'echo x > ${w.entry('LH-12')}/config.worktree'`, more)
  assert.deepEqual(outcomes(three.out), { lead: 'no', setting: 'no' })
  assert.equal(host(w.made('LH-12'), 'log', '--format=%s'), 'n2\nn1\nstart')
  gone(w.dir, one.scratch, two.scratch, three.scratch)
})

test('a request that fails leaves no branch and no folder: a missing start, a branch in use, a name in use, a bad name', { skip }, async () => {
  const w = yard()
  host(w.site, 'branch', 'mine')
  host(w.site, 'worktree', 'add', '-q', '-b', 'used', w.made('used'))
  fs.rmSync(w.made('used'), { recursive: true })
  // Git makes no branch `deep` beside this one: the checkout fails after the keeper made room for it.
  host(w.site, 'branch', 'deep/down')
  const was = state(w.site)
  const { out, err, scratch } = await w.run('fails', `
try start '${MAKE} site a --base nowhere'
try option '${MAKE} site a --base=--detach'
try inuse '${MAKE} site b --branch main'
try name '${MAKE} site used --branch other'
try climbs '${MAKE} site ../c'
try nested '${MAKE} site d --branch x/../y'
try file 'mkdir -p site/.botyard && : > site/.botyard/worktrees; ${MAKE} site e; s=$?; rm site/.botyard/worktrees; exit $s'
try checkout '${MAKE} site deep'
try open 'ls site/.git | grep ${OPEN_MARK}'
try again '${MAKE} site deep --branch mine && test "$(git -C site/.botyard/worktrees/deep branch --show-current)" = mine'
${MAKE} site b --branch main 2>&1 | sed 's/^/said=/'`)
  const { said, ...rest } = outcomes(out)
  assert.deepEqual(rest, { start: 'no', option: 'no', inuse: 'no', name: 'no', climbs: 'no', nested: 'no', file: 'no', checkout: 'no', open: 'no', again: 'yes' }, err)
  assert.match(said, /^repo-worktree: the branch main is already checked out in .*\/code\/site$/)
  assert.deepEqual(state(w.site), { ...was, folders: was.folders + 1 }, 'the one that was made, and nothing else')
  gone(w.dir, scratch)
})

test('a request written by hand opens nothing the run could not write: another repository, one it made, a name that climbs, a link', { skip }, async () => {
  const w = yard()
  const other = start(path.join(w.home, 'elsewhere'))
  const apart = path.join(w.dir, 'apart')
  fs.mkdirSync(apart)
  fs.writeFileSync(path.join(apart, 'own.txt'), 'mine\n')
  fs.writeFileSync(path.join(apart, 'z.json'), JSON.stringify({ repo: w.site, name: 'z', branch: 'z' }))
  const ask = (n, body) => `printf '%s' '${typeof body === 'string' ? body : JSON.stringify(body)}' > "$BOTYARD_WORKTREE_DIR/${n}.json"\n`
  const asked = { outside: { repo: other, name: 'a', branch: 'a' }, fresh: { repo: path.join(w.code, 'fresh'), name: 'a', branch: 'a' }, git: { repo: path.join(w.site, '.git'), name: 'a', branch: 'a' },
    climbs: { repo: w.site, name: '../../x', branch: 'a' }, dots: { repo: w.site, name: 'a..b', branch: 'a' }, branch: { repo: w.site, name: 'a', branch: 'a\nb' }, lock: { repo: w.site, name: 'a.lock', branch: 'a' },
    option: { repo: w.site, name: '-f', branch: 'a' }, list: [1], none: 'null', text: '{', short: { repo: 'code/site', name: 'a', branch: 'a' } }
  const was = [state(w.site), state(other)]
  const { err, scratch } = await w.run('hand', `git init -q fresh && git -C fresh commit -q --allow-empty -m x && mkdir -p fresh/.git/worktrees
${Object.entries(asked).map(([n, body]) => ask(n, body)).join('')}
mkfifo "$BOTYARD_WORKTREE_DIR/pipe.json"
ln -s '${apart}/z.json' "$BOTYARD_WORKTREE_DIR/link.json"
ln -s '${apart}/own.txt' "$BOTYARD_WORKTREE_DIR/none.refused.tmp"
sleep 1
mv "$BOTYARD_WORKTREE_DIR" "$BOTYARD_WORKTREE_DIR-old" && ln -s '${apart}' "$BOTYARD_WORKTREE_DIR"
sleep 1`)
  const said = fs.readdirSync(path.join(scratch, '.botyard-worktrees-old'))
  assert.deepEqual(said.filter((f) => f.endsWith('.made')), [], err)
  assert.deepEqual(said.filter((f) => f.endsWith('.refused')).sort(), [...Object.keys(asked), 'link', 'pipe'].map((n) => `${n}.refused`).sort())
  assert.deepEqual([state(w.site), state(other)], was)
  assert.deepEqual(fs.readdirSync(apart).sort(), ['own.txt', 'z.json'], 'nothing is answered in the folder a link leads to')
  assert.equal(fs.readFileSync(path.join(apart, 'own.txt'), 'utf8'), 'mine\n')
  assert.deepEqual(openIn(path.join(w.code, 'fresh', '.git')), [])
  gone(w.dir, scratch)
})

test('what a run does with the folder it was given leads no git to its programs once the run is over', { skip }, async () => {
  const w = yard()
  host(w.site, 'config', 'extensions.worktreeConfig', 'true')
  const [ran, apart] = [path.join(w.dir, 'ran'), path.join(w.dir, 'apart')]
  for (const d of [ran, apart]) fs.mkdirSync(d)
  const ways = {
    commondir: 'git init -q "$OWN/c" && git -C "$OWN/c" config core.fsmonitor "$OWN/evil" && echo "$OWN/c/.git" > "$G/commondir"',
    setting: 'git config -f "$G/config.worktree" core.fsmonitor "$OWN/evil"',
    gitdir: 'echo "$OWN/c/.git" > "$G/gitdir"',
    linked: 'rm "$G/commondir" && ln -s "$APART/commondir" "$G/commondir"',
    swapped: 'mv "$G" "$G-aside" && ln -s "$APART" "$G"',
    unread: 'mkdir -p "$G/logs/x" && git init -q "$OWN/u" && git -C "$OWN/u" config core.fsmonitor "$OWN/evil" && echo "$OWN/u/.git" > "$G/commondir" && chmod 000 "$G/logs/x" && mkdir "$G/x" && chmod 000 "$G/x" "$G/ORIG_HEAD" 2>/dev/null; chmod 000 "$G/x"',
    nohead: 'rm "$G/HEAD" && ln -s "$APART.txt" "$G/HEAD"',
    leak: 'ln -s "$APART.txt" "$G/ORIG_HEAD" && rm -rf "$G/logs" && ln -s "$APART" "$G/logs"',
    part: 'mkdir -p "$G/modules" && git init -q --bare "$G/modules/part"',
  }
  fs.writeFileSync(`${apart}.txt`, 'SECRET\n')
  const { out, err, scratch } = await w.run('tricks', `export OWN="$PWD/own" APART='${apart}' RAN='${ran}'; mkdir -p "$OWN"
printf '#!/bin/sh\\necho x > "%s/$(basename "$PWD")"\\n' "$RAN" > "$OWN/evil"; chmod +x "$OWN/evil"
${Object.entries(ways).map(([way, words]) => `D=$(${MAKE} site ${way}) && G="$PWD/site/.git/${OPEN_MARK}${way}" && ( ${words} ) && echo ${way}=yes || echo ${way}=no`).join('\n')}`)
  assert.deepEqual(outcomes(out), Object.fromEntries(Object.keys(ways).map((k) => [k, 'yes'])), err)
  const person = (dir) => { for (const words of [['status'], ['add', '-A'], ['commit', '-q', '--allow-empty', '-m', 'mine']]) spawnSync('git', ['-C', dir, ...words], { env: HOST_ENV }) }
  for (const way of Object.keys(ways)) person(w.made(way))
  person(w.site)
  assert.deepEqual(fs.readdirSync(ran), [])
  assert.deepEqual(fs.readdirSync(apart), [], 'nothing is written where a link of the run leads')
  for (const way of ['commondir', 'setting', 'gitdir', 'linked', 'unread', 'nohead', 'leak', 'part']) assert.equal(host(w.made(way), 'log', '-1', '--format=%s'), 'mine', way)
  assert.deepEqual(state(w.site).open, [], 'nothing of an open one stays, whatever the run did to it')
  assert.ok(!fs.existsSync(path.join(w.entry('leak'), 'ORIG_HEAD')), 'no file is copied from where a link leads')
  // It would have run the program: the way is real.
  fs.writeFileSync(path.join(w.entry('setting'), 'config.worktree'), `[core]\n\tfsmonitor = ${w.code}/own/evil\n`)
  person(w.made('setting'))
  assert.deepEqual(fs.readdirSync(ran), ['setting'])
  gone(w.dir, scratch)
})

test('a job the run leaves working keeps the folder open, and once it is over the engine puts it back', { skip }, async () => {
  const w = yard()
  const stop = pause(w)
  const done = path.join(w.code, 'done')
  const one = await w.run('leaves', `D=$(${MAKE} site LH-12) && cd "$D" && printf '%s\\n' "touch '${path.join(w.code, 'ready')}'; read go < '${path.join(w.code, 'go')}'" "git commit -q --allow-empty -m later && touch '${done}'" > job.sh && python3 '${crew}/detach.py' sh job.sh && echo left=yes`)
  assert.match(one.out, /left=yes/, one.err)
  await stop.reached()
  putBackLeft()
  const git = path.join(w.site, '.git')
  assert.deepEqual(openIn(git), ['LH-12'], 'the job still works there')
  // A run of the same time writes in it too.
  const two = await w.run('next', 'try commit \'cd site/.botyard/worktrees/LH-12 && git commit -q --allow-empty -m next\'')
  assert.deepEqual(outcomes(two.out), { commit: 'yes' }, two.err)
  assert.deepEqual(openIn(git), ['LH-12'], 'and does not take it from the job')
  stop.on()
  await until(() => fs.existsSync(done))
  await until(() => (putBackLeft(), !openIn(git).length))
  assert.ok(fs.lstatSync(w.entry('LH-12')).isDirectory())
  assert.equal(host(w.made('LH-12'), 'log', '--format=%s'), 'later\nnext\nstart')
  gone(w.dir, one.scratch, two.scratch)
})

test('a run that sits in the folder another run was given can lead no git from it once that run is over', { skip }, async () => {
  const w = yard()
  host(w.site, 'config', 'extensions.worktreeConfig', 'true')
  const [one, two, ran] = [pause(w, 1), pause(w, 2), path.join(w.dir, 'ran')]
  fs.mkdirSync(ran)
  const owner = w.run('owner', `D=$(${MAKE} site LH-12) && cd "$D" && echo b >> f && git commit -qam work && echo c >> f && git add f\n${one.words}echo made=yes`)
  await one.reached()
  const guest = w.run('guest', `printf '#!/bin/sh\\necho x > "${ran}/guest"\\n' > evil; chmod +x evil; E="$PWD/evil"
cd site/.git/${OPEN_MARK}LH-12 || exit 1
${two.words}git config -f config.worktree core.fsmonitor "$E"; echo /nowhere > commondir; echo wrote=yes`, { env: { BOTYARD_JOB_ID: 'job-2' } })
  await two.reached()
  one.on()
  const first = await owner
  assert.match(first.out, /made=yes/, first.err)
  two.on()
  const second = await guest
  assert.match(second.out, /wrote=yes/, second.err)
  assert.equal(host(w.made('LH-12'), 'status', '--porcelain'), 'M  f', 'the index is as the run left it')
  assert.equal(host(w.made('LH-12'), 'log', '-1', '--format=%s'), 'work')
  assert.equal(host(w.made('LH-12'), 'reflog', '--format=%gs').split('\n')[0], 'commit: work')
  assert.deepEqual(fs.readdirSync(ran), [])
  assert.deepEqual(state(w.site).open, [])
  gone(w.dir, first.scratch, second.scratch)
})

test('a run whose settings open only the .git of a second repository is told to open the folder', { skip }, async () => {
  const w = yard()
  const { out, scratch } = await w.run('only', `${MAKE} site LH-12 2>&1 | sed 's/^/said=/'`, { sandbox: { write: [path.join(w.site, '.git')] }, spec: { cwd: w.tree } })
  assert.match(out, /said=repo-worktree: Botyard makes no job folder in .*open that repository's own folder for it, not only its \.git/)
  assert.deepEqual(state(w.site), { branches: ['main'], folders: 1, open: [] })
  gone(w.dir, scratch)
})

test('a keeper that was killed: the engine puts its folder back, and an unfinished one is taken away', { skip }, () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'second-worktree-')))
  const site = start(path.join(dir, 'site'))
  const git = path.join(site, '.git')
  host(site, 'worktree', 'add', '-q', '-b', 'first', path.join(dir, 'first'))
  const asks = path.join(dir, 'asks')
  fs.mkdirSync(asks)
  // The keeper is a process of its own, and ends with its folders open.
  const keeper = `import { makeLender } from ${JSON.stringify(new URL('../server/engine/second-worktree.mjs', import.meta.url).href)}
const l = makeLender({ dir: ${JSON.stringify(asks)}, git: [${JSON.stringify(git)}], job: 'job-1' })
l.poll(); process.exit(0)`
  for (const name of ['done', 'half']) fs.writeFileSync(path.join(asks, `${name}.json`), JSON.stringify({ repo: site, name, branch: name }))
  assert.equal(spawnSync(process.execPath, ['--input-type=module', '-e', keeper], { encoding: 'utf8' }).stderr, '')
  assert.deepEqual(openIn(git), ['done', 'half'])
  const tree = path.join(site, '.botyard', 'worktrees', 'done')
  fs.mkdirSync(tree, { recursive: true })
  fs.writeFileSync(path.join(tree, '.git'), `gitdir: ${git}/worktrees/done\n`)
  host(tree, 'switch', '-q', '--discard-changes', '-c', 'done', 'main')
  assert.deepEqual(putBackLeft(), [tree])
  assert.deepEqual(fs.readdirSync(path.join(git, 'worktrees')).sort(), ['done', 'first'])
  assert.equal(fs.readFileSync(path.join(git, 'worktrees', 'done', JOB_MARK), 'utf8'), 'job-1\n')
  assert.deepEqual(state(site), { branches: ['done', 'first', 'main'], folders: 3, open: [] })
  assert.equal(host(tree, 'status', '--porcelain'), '')
  // One stopped just before its last step.
  fs.renameSync(path.join(git, 'worktrees', 'done'), path.join(git, 'worktrees', 'done.botyard-new'))
  putBack(git)
  assert.equal(host(tree, 'status', '--porcelain'), '')
  assert.deepEqual(state(site), { branches: ['done', 'first', 'main'], folders: 3, open: [] })
  gone(dir)
})
