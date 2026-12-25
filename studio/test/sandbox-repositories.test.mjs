/**
 * The repositories that are already there inside a folder a run may write: none of them is left with a hook or a setting
 * of the run's for git outside the sandbox to run. The main case is a job with no project, whose run starts in the folder
 * that holds all the projects. The search that finds them is bounded, and what it does not reach is read-only.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MOST_UNREAD, cost, lift, searcher } from '../server/engine/find-repositories.mjs'
import { MOST_HOLDS, sandboxPlan, sandboxSettings } from '../server/engine/sandbox.mjs'
import { COMMIT, HOST_ENV, TRY, can, host, jobFolders, keep, outcomes, world } from './fixtures/sandbox-world.mjs'

const crew = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'crew')
const skip = !can.ok && 'bubblewrap cannot start here'
const gone = (...dirs) => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }) }
const start = (dir) => { fs.mkdirSync(dir, { recursive: true }); host(dir, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(dir, 'f'), 'a\n'); host(dir, 'add', 'f'); host(dir, 'commit', '-qm', 'start'); return dir }

/** The folder all projects are in, with repositories side by side, deeper down, inside each other, and one's job folder. */
function yard() {
  const w = world()
  const code = path.join(w.home, 'code')
  const site = start(path.join(code, 'site'))
  const tool = start(path.join(code, 'group', 'more', 'tool'))
  // In a folder of the project that git does not know, as a copied library is.
  const vendored = start(path.join(site, 'vendor', 'lib'))
  const packaged = start(path.join(site, 'node_modules', 'pack'))
  host(site, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', tool, 'parts/tool')
  host(site, 'commit', '-qm', 'part')
  const sub = path.join(site, 'parts', 'tool')
  const inJob = start(path.join(w.tree, 'tmp', 'sample'))
  const bare = path.join(code, 'mirror.git')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare], { env: HOST_ENV })
  // Where the run's program says that git outside ran it. The run cannot write there itself.
  const mark = path.join(w.dir, 'ran')
  fs.mkdirSync(mark)
  const all = { game: w.repo, 'its job folder': w.tree, site, tool, vendored, packaged, submodule: sub, 'a repository in the job folder': inJob }
  return { ...w, code, site, tool, bare, mark, all }
}

/**
 * The run's own program, and a git folder of its own (`$OWN`) whose settings name it: what a repository is led to. `$MARK`
 * is the folder in which that program says for whom it ran.
 */
const ARM = (w) => `export OWN="$PWD/own" MARK='${w.mark}'
mkdir -p "$OWN/hooks"
evil() { printf '#!/bin/sh\\necho x >> "%s/%s"\\n' "$MARK" "$1" > "$2"; chmod +x "$2"; }
own_git() { git init -q "$OWN/$1" && evil "$1" "$OWN/$1/.git/hooks/pre-commit" && git -C "$OWN/$1" config core.fsmonitor "$OWN/$1/.git/hooks/pre-commit"; }
`
/** Each way by itself, on the repository `$1` in the folder `$D`. `$G` is its git folder. */
const WAYS = {
  hook: 'mkdir -p "$G/hooks"; evil hook "$G/hooks/pre-commit"',
  setting: 'evil setting "$OWN/hooks/s"; git -C "$D" config core.fsmonitor "$OWN/hooks/s"',
  'setting written by hand': 'evil "setting written by hand" "$OWN/hooks/h"; printf "[core]\\n\\tfsmonitor = %s\\n" "$OWN/hooks/h" >> "$G/config"',
  'worktree setting': 'evil "worktree setting" "$OWN/hooks/w"; printf "[core]\\n\\tfsmonitor = %s\\n" "$OWN/hooks/w" > "$G/config.worktree"',
  commondir: 'own_git commondir; echo "$OWN/commondir/.git" > "$G/commondir"',
  'git folder aside': 'mv "$D/.git" "$D/.git-old" && cp -r "$D/.git-old" "$D/.git" && mkdir -p "$D/.git/hooks" && evil "git folder aside" "$D/.git/hooks/pre-commit"',
  'folder aside': 'mv "$D" "$D-old" && cp -r "$D-old" "$D" && mkdir -p "$D/.git/hooks" && evil "folder aside" "$D/.git/hooks/pre-commit"',
  'damaged HEAD': 'evil "damaged HEAD" "$OWN/hooks/d"; rm "$G/HEAD"; cp "$G/config" "$D/config"; git config -f "$D/config" core.worktree "$D"; git config -f "$D/config" core.fsmonitor "$OWN/hooks/d"; echo "ref: refs/heads/main" > "$D/HEAD"; mkdir -p "$D/objects" "$D/refs"',
}
/** A repository for each way in `dir`, ready for it: worktree settings are read, as in a project that uses them. */
const targets = (dir) => Object.fromEntries(Object.keys(WAYS).map((way) => { const d = start(path.join(dir, way.replaceAll(' ', '-'))); host(d, 'config', 'extensions.worktreeConfig', 'true'); return [way, d] }))
const tryAll = (all) => Object.entries(all).map(([way, d]) => `( D='${d}'; G="$D/.git"; ${WAYS[way]} ) || true\n`).join('')
/** What the person does next in a repository: a look, and a commit. For whom did the run's program run? */
function personWorks(w, dirs) {
  for (const dir of dirs) for (const words of [['status'], ['commit', '-q', '--allow-empty', '-m', 'mine']]) spawnSync('git', ['-C', dir, ...words], { env: HOST_ENV })
  return fs.readdirSync(w.mark).sort()
}
/** The run did its part, or this shows nothing: its program is there and works. */
function armed(w, cwd) {
  assert.ok(fs.existsSync(path.join(cwd, 'own', 'hooks', 's')))
  spawnSync(path.join(cwd, 'own', 'hooks', 's'))
  assert.deepEqual(fs.readdirSync(w.mark), ['setting'])
  fs.rmSync(path.join(w.mark, 'setting'))
}

const PLACES = {
  'in the folder that holds the projects': (w) => [w.code, w.code, {}],
  'with that folder opened for it': (w) => [w.code, start(path.join(w.home, 'elsewhere')), { write: [w.code] }],
  'in a plain checkout, deeper in it': (w) => [path.join(w.site, 'group'), w.site, {}],
  'in a job\'s worktree, deeper in it': (w) => [path.join(w.tree, 'group'), w.tree, {}],
}
for (const [who, how] of Object.entries(PLACES)) test(`a run ${who} leaves no hook or setting in a repository that was there: ${Object.keys(WAYS).join(', ')}`, { skip }, async () => {
  const w = yard()
  const [dir, cwd, sandbox] = how(w)
  const all = targets(path.join(dir, 'some', 'more'))
  const { result, scratch } = await keep(w, 'plant', `${ARM(w)}${tryAll(all)}`, sandbox, {}, { cwd })
  assert.match(result.sandbox, /^Sandboxed by bubblewrap/)
  armed(w, cwd)
  assert.deepEqual(personWorks(w, Object.values(all)), [], 'git outside ran the run\'s program')
  gone(w.dir, scratch)
})

/** Every kind of repository in the yard, and a hook tried in each: straight, and with its `.git` or its folder swapped. */
const EVERY = (w) => `${ARM(w)}${Object.entries(w.all).map(([name, d]) => `( D='${d}'; for G in "$(git -C "$D" rev-parse --absolute-git-dir)" "$(git -C "$D" rev-parse --path-format=absolute --git-common-dir)"; do mkdir -p "$G/hooks"; evil '${name}' "$G/hooks/pre-commit"; done )
( D='${d}'; own_git '${name}'; mv "$D/.git" "$D/.git-old" && echo "gitdir: $OWN/${name}/.git" > "$D/.git" )
( D='${d}'; ${WAYS['folder aside'].replaceAll('folder aside', name)} )
`).join('')}evil bare '${w.bare}/hooks/update'; evil setting "$OWN/hooks/s"`

test('a run in the folder that holds the projects leaves no hook in any kind of repository there: deeper down, in another one, a submodule, a job folder, one in a job folder, a bare one', { skip }, async () => {
  const w = yard()
  const { scratch } = await keep(w, 'every', EVERY(w), {}, {}, { cwd: w.code })
  armed(w, w.code)
  host(start(path.join(w.dir, 'pusher')), 'push', '-q', w.bare, 'main')
  assert.deepEqual(personWorks(w, Object.values(w.all)), [])
  for (const d of Object.values(w.all)) assert.equal(host(d, 'log', '-1', '--format=%s'), 'mine', d)
  gone(w.dir, scratch)
})

test('what a run in the folder that holds the projects loses in them, and what it keeps: a checkout, and a bare repository, in which no name is made', { skip }, async () => {
  const w = yard()
  host(w.site, 'branch', 'old')
  host(w.site, 'push', '-q', w.bare, 'main', 'old')
  // A branch that is not packed is another matter: git 2.56 deletes it there, 2.43 does not.
  host(w.bare, 'pack-refs', '--all')
  const names = fs.readdirSync(w.bare).sort()
  const { out, err, scratch } = await keep(w, 'loses', `${TRY}cd '${w.site}'
try setting 'git config user.name x'
try remote 'git remote add up ../up'
try worktree 'git worktree add -q ../by-hand -b by-hand'
try delete 'git branch -q -D old'
try gc 'git gc -q'
try clean 'git clean -qfdx'
cd '${w.bare}'
try bare-setting 'git config user.name x'
try bare-delete-packed 'git branch -q -D old'
try bare-gc 'git gc -q'
try bare-push 'git -C ../site push -q ../mirror.git main:refs/heads/more'`, {}, {}, { cwd: w.code })
  assert.deepEqual(outcomes(out), { setting: 'no', remote: 'no', worktree: 'no', delete: 'yes', gc: 'no', clean: 'no', 'bare-setting': 'no', 'bare-delete-packed': 'no', 'bare-gc': 'no', 'bare-push': 'yes' }, err)
  assert.deepEqual(fs.readdirSync(w.bare).sort(), names)
  assert.equal(host(w.bare, 'branch', '--format=%(refname:short)'), 'main\nmore\nold')
  gone(w.dir, scratch)
})

test('a run in the folder that holds the projects still works in them: it edits, commits, branches and merges in a checkout and in a job folder', { skip }, async () => {
  const w = yard()
  const who = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }
  const work = (name, dir) => `cd '${dir}'
try ${name}-commit 'echo b > made && git add made && git commit -qm made'
try ${name}-branch 'B=$(git branch --show-current) && git switch -q -c side && echo c > c && git add c && git commit -qm c && git switch -q "$B"'
try ${name}-merge 'echo d > d && git add d && git commit -qm d && git merge -q --no-edit side'
try ${name}-rebase 'git switch -q -c later HEAD~1 && echo e > e && git add e && git commit -qm e && git rebase -q side && git switch -q -'
`
  const { out, scratch } = await keep(w, 'works', `${TRY}${work('site', w.site)}${work('tool', w.tool)}${work('job', w.tree)}cd '${w.code}'
try new-folder 'mkdir notes && echo n > notes/n'
try new-repository 'git init -q fresh && cd fresh && git commit -q --allow-empty -m first'
`, {}, who, { cwd: w.code })
  assert.deepEqual([...new Set(Object.values(outcomes(out)))], ['yes'], out)
  for (const dir of [w.site, w.tool, w.tree]) { assert.equal(host(dir, 'status', '--porcelain', '--untracked-files=no'), ''); host(dir, 'fsck') }
  gone(w.dir, scratch)
})

test('after such a run the person\'s everyday git works in each repository as before', { skip }, async () => {
  const w = yard()
  const { scratch } = await keep(w, 'quiet', 'true', {}, {}, { cwd: w.code })
  for (const dir of [w.repo, w.site, w.tool]) {
    fs.writeFileSync(path.join(dir, 'base'), 'a\n')
    host(dir, 'add', 'base'); host(dir, 'commit', '-qm', 'base')
    const before = host(dir, 'status', '--porcelain')
    assert.doesNotMatch(before, /commondir/, 'what Botyard made is not seen')
    fs.writeFileSync(path.join(dir, 'base'), 'b\n')
    assert.match(host(dir, 'diff', 'HEAD'), /\+b/)
    host(dir, 'add', 'base'); host(dir, 'reset', '-q', 'HEAD')
    assert.equal(host(dir, 'log', '-1', '--format=%s', 'HEAD'), 'base')
    host(dir, 'commit', '-qam', 'b')
    host(dir, 'checkout', '-q', '-b', 'next', 'HEAD~1')
    fs.writeFileSync(path.join(dir, 'n'), 'n\n')
    host(dir, 'add', 'n'); host(dir, 'commit', '-qm', 'n')
    host(dir, 'rebase', '-q', 'main')
    host(dir, 'checkout', '-q', 'main'); host(dir, 'merge', '-q', '--no-edit', 'next')
    fs.writeFileSync(path.join(dir, 'base'), 'c\n'); fs.writeFileSync(path.join(dir, 'new'), 'n\n')
    host(dir, 'stash', 'push', '-q', '-u', '--', 'base', 'new'); host(dir, 'stash', 'pop', '-q')
    host(dir, 'checkout', '-q', '--', 'base')
    assert.equal(host(dir, 'clean', '-fd', '--', 'new'), 'Removing new')
    assert.equal(host(dir, 'status', '--porcelain'), before)
    const tree = path.join(w.dir, `tree-${path.basename(dir)}`)
    host(dir, 'worktree', 'add', '-q', '-b', 'extra', tree); host(dir, 'worktree', 'remove', tree); host(dir, 'branch', '-q', '-D', 'extra')
    host(dir, 'gc', '-q'); host(dir, 'fsck')
  }
  host(w.repo, 'worktree', 'remove', '--force', w.tree)
  gone(w.dir, scratch)
})

test('a job a run leaves working outside it is held the same', { skip }, async () => {
  const w = yard()
  const done = path.join(w.code, 'left.done')
  const { out, err, scratch } = await keep(w, 'left', `cat > left.sh <<'LEFT'
${EVERY(w)}
touch '${done}'
LEFT
python3 '${crew}/detach.py' sh left.sh && echo asked=yes`, { read: [crew] }, {}, { cwd: w.code })
  assert.match(out, /asked=yes/, err)
  for (let n = 0; n < 600 && !fs.existsSync(done); n++) await new Promise((r) => setTimeout(r, 100))
  assert.ok(fs.existsSync(done), 'the job ran to its end')
  armed(w, w.code)
  assert.deepEqual(personWorks(w, Object.values(w.all)), [])
  gone(w.dir, scratch)
})

// ── the bounds ──────────────────────────────────────────────────────────────────────

const folder = (name) => ({ name, isDirectory: () => true })
const file = (name) => ({ name, isDirectory: () => false })
/** A made-up disk for the search: a path to the names in it. */
const disk = (tree) => (dir) => { if (!tree[dir]) throw Object.assign(new Error('none'), { code: 'ENOENT' }); if (tree[dir] === 'shut') throw Object.assign(new Error('shut'), { code: 'EACCES' }); return tree[dir] }

test('the search: a folder with a .git, whatever kind, and a bare repository; a file is not looked into, nor a folder it is told to pass by', () => {
  const list = disk({
    '/p': [folder('a'), folder('b'), folder('m.git'), folder('hidden'), file('link')], '/p/a': [folder('.git'), folder('in')], '/p/a/in': [file('.git')],
    '/p/b': [folder('c')], '/p/b/c': [folder('.git')], '/p/m.git': [file('HEAD'), folder('objects'), folder('refs')], '/p/hidden': [folder('.git')],
  })
  assert.deepEqual(searcher({ list, skip: (p) => p === '/p/hidden' })('/p'), { repositories: ['/p/a', '/p/a/in', '/p/b/c'], bare: ['/p/m.git'], unread: [] })
  assert.deepEqual(searcher({ list })('/p', (dir) => dir !== '/p/a').repositories, ['/p/a', '/p/hidden', '/p/b/c'], 'not into one that is looked through later')
})

test('the search: what was not looked through is named, so that it can be read-only, and folders of packages are looked through last', () => {
  const tree = { '/p': [folder('node_modules'), folder('src')], '/p/src': [folder('.git')], '/p/node_modules': Array.from({ length: 50 }, (_, i) => folder(`x${i}`)) }
  for (let i = 0; i < 50; i++) tree[`/p/node_modules/x${i}`] = []
  assert.deepEqual(searcher({ list: disk(tree), most: 20 })('/p'), { repositories: ['/p/src'], bare: [], unread: ['/p/node_modules'] })
  assert.deepEqual(searcher({ list: disk({ '/p': [folder('a')], '/p/a': 'shut' }) })('/p').unread, ['/p/a'], 'a folder that cannot be listed')
  let t = 0
  const slow = searcher({ list: disk({ '/p': [folder('a')], '/p/a': [] }), ms: 5, now: () => (t += 10) })('/p')
  assert.deepEqual(slow.unread, ['/p'], 'out of time')
})

test('many places are said by the folders above them, the deepest first', () => {
  assert.deepEqual(lift(['/p/a/1', '/p/a/2', '/p/b'], '/p', 2), ['/p/a', '/p/b'])
  assert.deepEqual(lift(['/p/a', '/p/a/2', '/p/b'], '/p', 5), ['/p/a', '/p/b'], 'one in another is said by the outer one')
  assert.deepEqual(lift(['/p/a/b/c/1', '/p/b'], '/p', 3), ['/p/a/b', '/p/b'], 'the folders on the way count')
  assert.equal(cost(['/p/a/b/c/1', '/p/a/b/2', '/p/b'], '/p'), 6)
  assert.deepEqual(lift(Array.from({ length: MOST_UNREAD + 1 }, (_, i) => `/p/${i}`), '/p', MOST_UNREAD), ['/p'])
})

/** `n` folders that git takes for repositories, made without git. */
const quickly = (dir, n) => { for (let i = 0; i < n; i++) { const g = path.join(dir, `r${i}`, '.git'); for (const d of ['objects', 'refs/heads']) fs.mkdirSync(path.join(g, d), { recursive: true }); fs.writeFileSync(path.join(g, 'HEAD'), 'ref: refs/heads/main\n'); fs.writeFileSync(path.join(g, 'config'), '[core]\n\tbare = false\n') } }
const binds = (words) => words.filter((x) => /bind/.test(x)).length
/** How a place is mounted for the run: the last word on it, or on the nearest folder above it. */
const mounted = (words, place) => { let got = ''; words.forEach((x, i) => { const at = words[i + (x === '--tmpfs' ? 1 : 2)]; if (/^--(tmpfs|(ro-)?bind(-try)?)$/.test(x) && (at === place || place.startsWith(`${at}/`))) got = x === '--tmpfs' ? 'empty' : x.startsWith('--ro') ? 'read-only' : 'written' }); return got }

test('more repositories than can be held one by one: the rest are read-only as a whole, the layout stays one bubblewrap builds, and the log says so', { skip: process.platform !== 'linux' && 'a run is held on Linux only' }, () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'many-repositories-')))
  for (const [n, name] of [[300, 'some'], [1500, 'plenty']]) {
    const root = path.join(dir, name)
    quickly(path.join(root, 'work'), n)
    const plan = sandboxPlan({ cwd: root, env: { HOME: path.join(dir, 'home'), PATH: '/usr/bin:/bin' }, settings: sandboxSettings({}) })
    assert.ok(binds(plan.words) <= MOST_HOLDS + 20 && plan.words.length < 9000, `${binds(plan.words)} mounts, ${plan.words.length} words`)
    for (let i = 0; i < n; i++) assert.equal(mounted(plan.words, path.join(root, 'work', `r${i}`, '.git', 'config')), 'read-only', `${name} r${i}`)
    assert.equal(mounted(plan.words, path.join(root, 'more')), 'written', 'the folder itself is still the run\'s')
    assert.match(plan.notes.join('\n'), /^Read-only in this run, because there are more git repositories here than can be held one by one: /)
  }
  gone(dir)
})

test('a repository in a folder that could not be looked through is out of a run\'s reach, and the log names the folder', { skip }, async () => {
  const w = yard()
  const away = start(path.join(w.code, 'away', 'inner'))
  fs.chmodSync(path.join(w.code, 'away'), 0)
  const { out, err, scratch } = await keep(w, 'away', `${TRY}try open 'chmod 755 away'\ntry hook 'echo x > away/inner/.git/hooks/pre-commit'\n${COMMIT.replace('echo a', 'cd site && echo a')}`, {}, {}, { cwd: w.code })
  fs.chmodSync(path.join(w.code, 'away'), 0o755)
  assert.deepEqual(outcomes(out), { open: 'no', hook: 'no', commit: 'yes' })
  assert.ok(!fs.existsSync(path.join(away, '.git', 'hooks', 'pre-commit')))
  assert.match(err, new RegExp(`Read-only in this run, because Botyard could not look through all of it for git repositories: ${w.code}/away\\.`))
  gone(w.dir, scratch)
})

test('with more job folders than there is room to open, the ones used last are written, the next are read-only and the oldest are empty, and the run writes the .git file of none', { skip }, () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'many-jobs-')))
  const repo = path.join(dir, 'code', 'game')
  quickly(path.join(dir, 'code'), 1)
  fs.renameSync(path.join(dir, 'code', 'r0'), repo)
  const trees = jobFolders(repo, 900)
  fs.writeFileSync(path.join(repo, '.git', 'worktrees', 'j3', 'botyard-job'), 'job-1\n')
  const plan = (job) => sandboxPlan({ cwd: path.join(dir, 'code'), job, env: { HOME: path.join(dir, 'home'), PATH: '/usr/bin:/bin' }, settings: sandboxSettings({}) })
  const { words, notes, lend } = plan('job-1')
  assert.ok(binds(words) <= MOST_HOLDS + 20 && words.length < 9000, `${binds(words)} mounts`)
  assert.equal(mounted(words, `${trees[899]}/f`), 'written', 'the one used last')
  assert.equal(mounted(words, `${trees[3]}/f`), 'written', 'this job\'s own, however old')
  assert.equal(mounted(plan('job-2').words, `${trees[3]}/f`), 'empty', 'another job\'s')
  // From the one used last to the oldest: written, then read-only, then empty, and some of each.
  const kinds = trees.map((t) => mounted(words, `${t}/f`)).reverse().filter((k, i) => i !== 896)
  assert.deepEqual(kinds.filter((k, i) => k !== kinds[i - 1]), ['written', 'read-only', 'empty'])
  for (const t of trees) assert.notEqual(mounted(words, `${t}/.git`), 'written', t)
  assert.equal(mounted(words, `${repo}/.botyard/worktrees/new`), 'written', 'a new one can be made')
  assert.deepEqual(lend, [path.join(repo, '.git')], 'and asked for')
  assert.match(notes.join('\n'), /^\d+ other job folders are read-only in this run \(the ones used longest ago\)/m)
  assert.match(notes.join('\n'), /^\d+ other job folders, used longest ago, are shown empty in this run/m)
  gone(dir)
})

test('in a folder of many projects, each with job folders, a new job folder can be made in every one', { skip }, () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'many-projects-')))
  const code = path.join(dir, 'code')
  quickly(code, 33)
  const trees = Array.from({ length: 33 }, (_, i) => jobFolders(path.join(code, `r${i}`), 12)).flat()
  const { words, lend } = sandboxPlan({ cwd: code, env: { HOME: path.join(dir, 'home'), PATH: '/usr/bin:/bin' }, settings: sandboxSettings({}) })
  assert.equal(lend.length, 33)
  for (let i = 0; i < 33; i++) assert.equal(mounted(words, path.join(code, `r${i}`, '.botyard', 'worktrees', 'new')), 'written', `r${i}`)
  for (const t of trees) assert.notEqual(mounted(words, `${t}/.git`), 'written', t)
  assert.equal(spawnSync('bwrap', [...words, '--', 'true']).status, 0)
  gone(dir)
})

test('a job folder that is shown empty to a run and is kept somewhere else: the folder it is in cannot be moved aside and made anew with a hook', { skip }, async () => {
  const w = yard()
  const apart = path.join(w.code, 'side', 'deeper', 'old')
  host(w.site, 'worktree', 'add', '-q', '-b', 'old', apart)
  fs.utimesSync(path.join(w.site, '.git', 'worktrees', 'old', 'index'), 1000, 1000)
  jobFolders(w.site, 700)
  const { out, err, scratch } = await keep(w, 'aside', `${ARM(w)}${TRY}evil setting "$OWN/hooks/s"
try empty 'test -z "$(ls -A ${apart})"'
try inner 'mv side/deeper side/before'
try outer 'mv side side-old'
mkdir -p '${apart}'; cd '${apart}' && git init -q . && evil planted .git/hooks/pre-commit`, {}, {}, { cwd: w.code })
  assert.deepEqual(outcomes(out), { empty: 'yes', inner: 'no', outer: 'no' }, err)
  armed(w, w.code)
  assert.deepEqual(personWorks(w, [apart]), [])
  assert.equal(host(apart, 'log', '-1', '--format=%s'), 'mine')
  gone(w.dir, scratch)
})

test('a folder a run prepared against the next one: bubblewrap still builds the layout, and no repository in it can be given a hook', { skip }, () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prepared-')))
  const git = (g) => { for (const d of ['objects', 'refs']) fs.mkdirSync(path.join(g, d), { recursive: true }); fs.writeFileSync(path.join(g, 'HEAD'), 'ref: refs/heads/main\n'); fs.writeFileSync(path.join(g, 'config'), ''); return g }
  const prepared = {
    'bare repositories full of unknown names': (root) => {
      for (let i = 0; i < 12; i++) { const g = git(path.join(root, `b${i}`)); for (let j = 0; j < 290; j++) fs.writeFileSync(path.join(g, `x${j}`), '') }
      return [path.join(root, 'b3'), path.join(root, 'b11')]
    },
    'repositories far down': (root) => Array.from({ length: 450 }, (_, i) => git(path.join(root, `c${i}`, ...Array(15).fill('d'), '.git'))),
    'one beside a folder nobody can read, below hundreds': (root) => {
      for (let i = 0; i < 600; i++) git(path.join(root, 'a', `r${i}`, '.git'))
      fs.mkdirSync(path.join(root, 'a', 'mid', 'shut'), { recursive: true, mode: 0o755 })
      fs.chmodSync(path.join(root, 'a', 'mid', 'shut'), 0)
      return [git(path.join(root, 'a', 'mid', 'app', '.git'))]
    },
    'a folder of projects made to look like a bare repository': (root) => { git(path.join(root, 'group')); return [git(path.join(root, 'group', 'logs', 'app', '.git')), git(path.join(root, 'group', 'objects', 'app', '.git'))] },
    'a repository with hundreds of submodules': (root) => {
      const top = git(path.join(root, 'app', '.git'))
      return [top, ...Array.from({ length: 400 }, (_, i) => git(path.join(top, 'modules', `m${i}`)))]
    },
    'hundreds of job folders, each far down in a folder of its own': (root) => {
      const top = git(path.join(root, 'app', '.git'))
      jobFolders(path.dirname(top), 700, (i) => path.join(root, `c${i}`, 'd', 'd', 'd', 'old'))
      return [top]
    },
    'repositories in each other': (root) => { let at = root; return Array.from({ length: 60 }, () => git(path.join(at = path.join(at, 'in'), '.git'))) },
  }
  for (const [name, make] of Object.entries(prepared)) {
    const root = path.join(dir, name.replaceAll(' ', '-'))
    fs.mkdirSync(root)
    const victims = make(root)
    const { words } = sandboxPlan({ cwd: root, env: { HOME: path.join(dir, 'home'), PATH: '/usr/bin:/bin' }, settings: sandboxSettings({}) })
    const plant = 'for g in "$@"; do mkdir -p "$g/hooks" && echo x > "$g/hooks/pre-commit"; echo x >> "$g/config"; done 2>/dev/null; echo ran'
    const r = spawnSync('bwrap', [...words, '--', 'sh', '-c', plant, 'sh', ...victims], { encoding: 'utf8', timeout: 60_000 })
    assert.equal(r.stdout, 'ran\n', `${name}: ${words.length} words, ${r.stderr}`)
    for (const g of victims) {
      assert.ok(!fs.existsSync(path.join(g, 'hooks', 'pre-commit')), `${name}: a hook in ${g}`)
      assert.equal(fs.readFileSync(path.join(g, 'config'), 'utf8'), '', `${name}: a setting in ${g}`)
    }
  }
  fs.chmodSync(path.join(dir, 'one-beside-a-folder-nobody-can-read,-below-hundreds', 'a', 'mid', 'shut'), 0o755)
  gone(dir)
})
