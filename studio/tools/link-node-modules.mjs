#!/usr/bin/env node
/**
 * A worktree has no node_modules: git worktrees share only the .git directory, so every folder a
 * bot works in would have to install Botyard's dependencies again, and a test or a build there
 * dies on the first import with "Cannot find package 'three'". This runs before the studio's own
 * scripts (npm test, npm run build) and links the studio folder's node_modules to the main
 * checkout's one when it is missing. It never installs anything: `npm ci` in a worktree is
 * refused, and a link to the checkout beside it is the whole cost.
 *
 *   node tools/link-node-modules.mjs             the studio folder this file sits in
 *   node tools/link-node-modules.mjs --studio PATH   another studio folder (a test's worktree)
 *
 * Nothing happens when node_modules is already there, real or linked. When the main checkout's
 * node_modules cannot be found it says how to install and stops with status 1: running on without
 * it only gives one "Cannot find package" per import.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const at = (flag) => {
  const i = process.argv.indexOf(flag)
  return i === -1 ? null : process.argv[i + 1]
}
const studio = path.resolve(at('--studio') || path.join(here, '..'))
const link = path.join(studio, 'node_modules')

const say = (line) => console.log(line)
const stop = (line) => {
  console.error(line)
  process.exit(1)
}

const hasDeps = (folder) => {
  try {
    return fs.statSync(folder).isDirectory()
  } catch {
    return false
  }
}

if (hasDeps(link)) {
  say(`ok node_modules already in ${studio}`)
  process.exit(0)
}

// A link left behind by a checkout that has gone keeps the name, so it comes off first.
try {
  if (fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link)
} catch {
  /* nothing there to take off */
}

let common = null
try {
  const out = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: studio, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  common = path.resolve(studio, out.trim())
} catch {
  stop(`no git here to find the main checkout with: run \`npm install\` in ${studio}`)
}

const main = path.dirname(common)
const target = path.join(main, 'studio', 'node_modules')
if (!hasDeps(target)) {
  stop(`the main checkout has no node_modules yet: run \`npm install\` in ${path.join(main, 'studio')}, then run this again`)
}

try {
  fs.symlinkSync(target, link, 'junction')
} catch {
  try {
    fs.symlinkSync(target, link, 'dir')
  } catch (err) {
    stop(`could not link ${link} to ${target} (${err.code || err.message}): link it by hand, or install in this folder with \`npm install\``)
  }
}
say(`linked ${path.relative(process.cwd(), link) || link} -> ${target}`)