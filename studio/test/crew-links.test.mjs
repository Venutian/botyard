/**
 * The crew's script links stay on the checkout Botyard runs from (server/lib/crew-links.mjs, crew/install.sh):
 * a run that installs the crew from its job's folder takes them, the service puts them back, and the installer of
 * this commit refuses to do it in the first place. On real git repositories, with the real installer.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { crewLinksSeen, jobFolderOf, keepCrewLinks, lookAtCrewLinks } from '../server/lib/crew-links.mjs'
import { crewLinksProbe } from '../server/lib/health.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const temp = (name) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `crew-links-${name}-`)))
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', env: { ...process.env, BOTYARD_GIT_ALLOW: '1' } })

/** A small checkout with the real installer and what it sources, two scripts, the launchers' folder, and a job's folder beside it. */
function yard() {
  const main = path.join(temp('repo'), 'botyard')
  for (const rel of ['crew/install.sh', 'crew/botyard-home.sh', 'crew/skills/botyard/scripts/run-vars.sh']) {
    fs.mkdirSync(path.dirname(path.join(main, rel)), { recursive: true })
    fs.copyFileSync(path.join(repo, rel), path.join(main, rel))
  }
  fs.writeFileSync(path.join(main, 'crew', 'botyard_home.py'), 'WHO = "main"\n')
  fs.writeFileSync(path.join(main, 'crew', 'detach.py'), 'print("main")\n')
  fs.writeFileSync(path.join(main, 'crew', 'botyard-wait.py'), 'print("main")\n')
  fs.writeFileSync(path.join(main, 'crew', 'bot-settings.json'), '{}\n')
  fs.mkdirSync(path.join(main, 'crew', 'agy-bin'))
  fs.writeFileSync(path.join(main, 'crew', 'agy-bin', 'git'), '#!/bin/sh\n')
  git(main, 'init', '-q', '-b', 'main')
  git(main, 'add', '-A')
  git(main, 'commit', '-q', '-m', 'the crew')
  const job = path.join(main, '.botyard', 'worktrees', 'JOB-1')
  git(main, 'worktree', 'add', '-q', '-b', 'JOB-1', job)
  return { main, job, source: path.join(main, 'crew') }
}
/** Run a checkout's installer for a home of its own: HOME is a temp folder, so the computer's own commands are never touched. */
function install(checkout, homeDir, ...args) {
  return spawnSync('sh', [path.join(checkout, 'crew', 'install.sh'), ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: path.dirname(homeDir), BOTYARD_HOME: homeDir } })
}
const pointsAt = (dir, name) => fs.readlinkSync(path.join(dir, name))

test('a job\'s folder is told from a checkout by its .git', () => {
  const { main, job } = yard()
  assert.equal(jobFolderOf(path.join(job, 'crew', 'detach.py')), job)
  assert.equal(jobFolderOf(path.join(main, 'crew', 'detach.py')), '')
  assert.equal(jobFolderOf(path.join(temp('plain'), 'crew', 'detach.py')), '')
})

test('the installer refuses to take a live crew over from a job\'s folder, and installs there for a home of its own', () => {
  const { main, job, source } = yard()
  const homeDir = path.join(temp('home'), '.botyard')
  const crew = path.join(homeDir, 'crew')
  const first = install(main, homeDir)
  assert.equal(first.status, 0, first.stderr)
  assert.equal(pointsAt(crew, 'botyard_home.py'), path.join(source, 'botyard_home.py'))

  const taken = install(job, homeDir)
  assert.equal(taken.status, 1)
  assert.match(taken.stderr, /not installed\. .*JOB-1\/crew is a job's folder, and the crew in .* runs from /)
  assert.match(taken.stderr, /BOTYARD_HOME=/)
  assert.equal(pointsAt(crew, 'botyard_home.py'), path.join(source, 'botyard_home.py'), 'nothing was changed')
  assert.equal(install(job, homeDir, '--copy').status, 1, 'copying over it is refused the same way')
  assert.equal(fs.lstatSync(path.join(crew, 'detach.py')).isSymbolicLink(), true)

  // A job that tries its installer gives it a home of its own, as the refusal says: that works.
  const own = path.join(temp('trial'), '.botyard')
  const trial = install(job, own)
  assert.equal(trial.status, 0, trial.stderr)
  assert.equal(pointsAt(path.join(own, 'crew'), 'detach.py'), path.join(job, 'crew', 'detach.py'))
  // The checkout that installed the crew installs again, and from a job's folder it is the same crew's again.
  assert.equal(install(main, homeDir).status, 0)
  assert.equal(install(job, own).status, 0)
})

test('links a job\'s folder took are put back on the checkout, while the folder is there and after it is gone', () => {
  const { main, job, source } = yard()
  const homeDir = path.join(temp('home'), '.botyard')
  const crew = path.join(homeDir, 'crew')
  assert.equal(install(main, homeDir).status, 0)
  // What is not the installer's is never looked at: the yard's own folder, a state file, a link of the owner's.
  const mine = temp('own')
  fs.symlinkSync(mine, path.join(crew, 'own'))
  fs.writeFileSync(path.join(crew, 'pace.json'), '{}')
  const file = path.join(homeDir, 'state', 'crew-links.json')
  const lines = []
  const keep = () => keepCrewLinks({ dir: crew, source, file, log: (line) => lines.push(line), now: () => 1_800_000_000_000 })
  assert.deepEqual(keep(), { healed: [], other: [], failed: [] })
  assert.equal(lookAtCrewLinks({ dir: crew, source }).looked, 6)

  // An older commit's installer has no refusal: it does what this one does when told to all the same.
  assert.equal(install(job, homeDir, '--from-job-folder').status, 0)
  assert.equal(pointsAt(crew, 'botyard_home.py'), path.join(job, 'crew', 'botyard_home.py'))
  const first = keep()
  assert.deepEqual(first.healed.map((w) => w.name).sort(), ['agy-bin', 'bot-settings.json', 'botyard-home.sh', 'botyard-wait.py', 'botyard_home.py', 'detach.py'])
  assert.ok(first.healed.every((w) => w.why === 'job'))
  for (const name of ['agy-bin', 'bot-settings.json', 'botyard-home.sh', 'botyard-wait.py', 'botyard_home.py', 'detach.py']) assert.equal(pointsAt(crew, name), path.join(source, name))
  assert.equal(pointsAt(crew, 'own'), mine)
  assert.match(lines[0], /6 of the crew's script links pointed at a job's folder \(.*JOB-1\/crew\) and were put back on /)
  assert.deepEqual(keep().healed, [], 'nothing is left to put back')

  // The same, found only after the job's folder was removed: the links point at nothing.
  assert.equal(install(job, homeDir, '--from-job-folder').status, 0)
  git(main, 'worktree', 'remove', '--force', job)
  assert.equal(fs.existsSync(path.join(crew, 'botyard_home.py')), false, 'the crew cannot be loaded')
  const second = keep()
  assert.equal(second.healed.length, 6)
  assert.ok(second.healed.every((w) => w.why === 'gone'))
  assert.equal(fs.readFileSync(path.join(crew, 'botyard_home.py'), 'utf8'), 'WHO = "main"\n')

  // Both heals are kept, and the Health row counts them.
  const seen = crewLinksSeen({ dir: crew, source, file, now: () => 1_800_000_000_000 + 60_000 })
  assert.deepEqual(seen.heals.map((h) => [h.count, h.gone]), [[6, 0], [6, 6]])
  return crewLinksProbe({ seen: () => seen }).run().then((row) => {
    assert.equal(row.state, 'ready')
    assert.match(row.detail, /All 6 links .* In seven days they were put back 2 times \(12 links\)/)
  })
})

test('links to another whole clone are left alone and named; a crew of copies is not looked at', async () => {
  const { main, source } = yard()
  const other = yard()
  const homeDir = path.join(temp('home'), '.botyard')
  const crew = path.join(homeDir, 'crew')
  assert.equal(install(other.main, homeDir).status, 0)
  const kept = keepCrewLinks({ dir: crew, source, file: path.join(homeDir, 'state', 'crew-links.json'), log: () => {} })
  assert.deepEqual(kept.healed, [])
  assert.equal(kept.other.length, 6)
  assert.equal(pointsAt(crew, 'detach.py'), path.join(other.source, 'detach.py'))
  const row = await crewLinksProbe({ seen: () => crewLinksSeen({ dir: crew, source, file: path.join(homeDir, 'state', 'crew-links.json') }) }).run()
  assert.equal(row.state, 'needs_setup')
  assert.match(row.detail, /6 of the crew's script links point at another copy of Botyard/)
  assert.match(row.fix, /install\.sh/)

  const copies = path.join(temp('copies'), '.botyard')
  assert.equal(install(main, copies, '--copy').status, 0)
  assert.equal(lookAtCrewLinks({ dir: path.join(copies, 'crew'), source }).looked, 0)
  // A copied crew is another checkout's too: a job's folder does not copy over it.
  const { job } = other
  assert.equal(install(job, copies, '--copy').status, 1)
})
