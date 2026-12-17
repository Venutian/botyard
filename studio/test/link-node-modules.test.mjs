/**
 * A worktree shares only .git, so it has no node_modules and the studio's scripts die on the first
 * import ("Cannot find package 'three'"). The link tool runs before npm test and npm run build and
 * puts the main checkout's node_modules there: the studio folder's own, and the app folder beside
 * it, whose packages the pairing test and the tools beside it use. It never installs: a worktree is
 * only ever linked.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const tool = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'link-node-modules.mjs')
const git = (args, cwd) => {
  const out = spawnSync('git', ['-c', 'user.name=Tests', '-c', 'user.email=check@botyard.invalid', ...args], { cwd, encoding: 'utf8' })
  assert.equal(out.status, 0, `git ${args.join(' ')}: ${out.stderr}`)
  return out
}

/** A repository with one commit: an app folder at the root and a studio folder inside it. */
const makeWorktree = (root, { studioDeps = true, appDeps = true } = {}) => {
  const repo = path.join(root, 'repo')
  const worktree = path.join(root, 'wt')
  git(['init', '-q', '-b', 'main', repo], root)
  fs.mkdirSync(path.join(repo, 'studio'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'package.json'), '{"name":"botyard-app"}\n')
  fs.writeFileSync(path.join(repo, 'studio', 'package.json'), '{}\n')
  git(['add', '-A'], repo)
  git(['commit', '-q', '-m', 'start'], repo)
  git(['worktree', 'add', '-q', '--detach', worktree], repo)
  // Dependencies are never tracked: the checkout has no node_modules, exactly like a real worktree.
  if (studioDeps) {
    fs.mkdirSync(path.join(repo, 'studio', 'node_modules', 'three'), { recursive: true })
    fs.writeFileSync(path.join(repo, 'studio', 'node_modules', 'three', 'package.json'), '{"name":"three"}\n')
  }
  if (appDeps) {
    fs.mkdirSync(path.join(repo, 'node_modules', 'qrcode-terminal'), { recursive: true })
    fs.writeFileSync(path.join(repo, 'node_modules', 'qrcode-terminal', 'package.json'), '{"name":"qrcode-terminal"}\n')
  }
  return { repo, worktree }
}

const linkTool = (studio) =>
  spawnSync(process.execPath, [tool, '--studio', studio], { encoding: 'utf8' })

const inRoot = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `botyard-link-${name}-`))

test('a worktree studio folder is linked to the main checkout node_modules, and a second run changes nothing', () => {
  const root = inRoot('worktree')
  try {
    const { repo, worktree } = makeWorktree(root)
    const first = linkTool(path.join(worktree, 'studio'))
    assert.equal(first.status, 0, first.stderr)
    const link = path.join(worktree, 'studio', 'node_modules')
    assert.ok(fs.lstatSync(link).isSymbolicLink(), 'node_modules is a link, not a second install')
    assert.equal(fs.realpathSync(link), fs.realpathSync(path.join(repo, 'studio', 'node_modules')))
    assert.equal(fs.readFileSync(path.join(link, 'three', 'package.json'), 'utf8'), '{"name":"three"}\n')

    const again = linkTool(path.join(worktree, 'studio'))
    assert.equal(again.status, 0, again.stderr)
    assert.ok(fs.lstatSync(link).isSymbolicLink(), 'the link stands as it was')
    assert.equal(fs.realpathSync(link), fs.realpathSync(path.join(repo, 'studio', 'node_modules')))
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('the app folder beside the studio is linked too, so the tools that need the app\'s packages have them', () => {
  const root = inRoot('app')
  try {
    const { repo, worktree } = makeWorktree(root)
    const out = linkTool(path.join(worktree, 'studio'))
    assert.equal(out.status, 0, out.stderr)
    const link = path.join(worktree, 'node_modules')
    assert.ok(fs.lstatSync(link).isSymbolicLink(), "the app's node_modules is a link, not a second install")
    assert.equal(fs.realpathSync(link), fs.realpathSync(path.join(repo, 'node_modules')))
    assert.ok(fs.existsSync(path.join(link, 'qrcode-terminal')), 'the packages are there to be used')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a studio folder that already has node_modules of its own keeps it, linked or real', () => {
  const root = inRoot('own')
  try {
    const { worktree } = makeWorktree(root)
    const mine = path.join(worktree, 'studio', 'node_modules')
    fs.mkdirSync(mine, { recursive: true })
    fs.writeFileSync(path.join(mine, 'stamp.txt'), 'mine\n')
    const out = linkTool(path.join(worktree, 'studio'))
    assert.equal(out.status, 0, out.stderr)
    assert.equal(fs.readFileSync(path.join(mine, 'stamp.txt'), 'utf8'), 'mine\n')
    assert.ok(!fs.lstatSync(mine).isSymbolicLink(), 'a real node_modules stays real')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('with no node_modules to link to it says how to install and stops, rather than die on the first import', () => {
  const root = inRoot('none')
  try {
    const { worktree } = makeWorktree(root, { studioDeps: false })
    const out = linkTool(path.join(worktree, 'studio'))
    assert.equal(out.status, 1, 'it stops, so npm test fails on this line and not on the first import')
    assert.match(out.stderr, /npm install/)
    assert.ok(!fs.existsSync(path.join(worktree, 'studio', 'node_modules')), 'no empty link is left behind')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('with no app packages in the main checkout it says where to install them and still links the studio\'s', () => {
  const root = inRoot('no-app')
  try {
    const { worktree } = makeWorktree(root, { appDeps: false })
    const out = linkTool(path.join(worktree, 'studio'))
    assert.equal(out.status, 0, out.stderr)
    assert.match(out.stdout, /npm install/)
    assert.ok(fs.existsSync(path.join(worktree, 'studio', 'node_modules', 'three')), 'the studio has what it needs')
    assert.ok(!fs.existsSync(path.join(worktree, 'node_modules')), 'no empty link is left behind')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a worktree with packages of its own runs even when the main checkout has none (a landing\'s trial tree in a fresh clone)', () => {
  const root = inRoot('own-no-main')
  try {
    const { worktree } = makeWorktree(root, { studioDeps: false })
    const mine = path.join(worktree, 'studio', 'node_modules')
    fs.mkdirSync(mine, { recursive: true })
    const out = linkTool(path.join(worktree, 'studio'))
    assert.equal(out.status, 0, out.stderr)
    assert.match(out.stdout, /ok node_modules already in/)
    assert.ok(!fs.lstatSync(mine).isSymbolicLink())
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
