#!/usr/bin/env node
/**
 * A worktree has no node_modules: git worktrees share only the .git directory, so every folder a
 * bot works in would have to install Botyard's dependencies again, and a test or a build there
 * dies on the first import with "Cannot find package 'three'". This runs before the studio's own
 * scripts (npm test, npm run build) and links the folders that need packages to the main checkout's
 * ones when they are missing: the studio folder's own, and the app folder beside it (the phone
 * app's packages, which the studio's pairing test and the tools beside it use). It never installs
 * anything: `npm ci` in a worktree is refused, and a link to the checkout beside it is the whole cost.
 *
 *   node tools/link-node-modules.mjs             the studio folder this file sits in
 *   node tools/link-node-modules.mjs --studio PATH   another studio folder (a test's worktree)
 *
 * Nothing happens when node_modules is already there, real or linked. When the main checkout's
 * studio packages cannot be found it says how to install and stops with status 1: running on without
 * them only gives one "Cannot find package" per import. The app's own packages are wanted by a few
 * tools only, so a missing one is said and the studio's own tests still run.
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
const app = path.dirname(studio)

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

const isLink = (folder) => {
  try {
    return fs.lstatSync(folder).isSymbolicLink()
  } catch {
    return false
  }
}

/** Put a link at `link` to `target`, unless there is already a folder (or link) there. */
const linkTo = (link, target, what) => {
  if (hasDeps(link)) {
    say(`ok ${what} already in ${link}`)
    return
  }
  // A link left behind by a checkout that has gone keeps the name, so it comes off first.
  if (isLink(link)) fs.unlinkSync(link)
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
}

/** The main checkout: the folder the shared .git lives in. A worktree points at the one beside it. */
const mainCheckout = () => {
  const run = (args) => execFileSync('git', args, { cwd: studio, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  try {
    return path.dirname(run(['rev-parse', '--path-format=absolute', '--git-common-dir']))
  } catch {
    /* an older git, or none: try the plain name */
  }
  try {
    return path.dirname(path.resolve(studio, run(['rev-parse', '--git-common-dir'])))
  } catch {
    return null
  }
}

const main = mainCheckout()
const studioLink = path.join(studio, 'node_modules')

if (!main) {
  if (!hasDeps(studioLink)) stop(`no git here to find the main checkout with: run \`npm install\` in ${studio}`)
  say('no git here, so only what is already in this folder is used')
} else if (hasDeps(studioLink)) {
  // Its own packages, installed here (a landing's trial tree does that): the main checkout's are not needed.
  say(`ok node_modules already in ${studioLink}`)
} else {
  const studioTarget = path.join(main, 'studio', 'node_modules')
  if (!hasDeps(studioTarget)) stop(`the main checkout has no node_modules yet: run \`npm install\` in ${path.join(main, 'studio')}, then run this again`)
  linkTo(studioLink, studioTarget, 'node_modules')
}

// The app folder beside the studio: the phone app's own packages. The studio's pairing test and
// the tools beside it need them, so a worktree gets them the same way.
const appLink = path.join(app, 'node_modules')
if (!fs.existsSync(path.join(app, 'package.json'))) {
  say(`no app folder beside the studio: ${app} has no package.json, so there is nothing to link there`)
} else if (!main) {
  say(`the app's packages are not linked: there is no main checkout to take them from`)
} else if (!hasDeps(path.join(main, 'node_modules'))) {
  say(`the main checkout has no app packages: run \`npm install\` in ${main} for the tools that need them`)
} else {
  linkTo(appLink, path.join(main, 'node_modules'), "the app's node_modules")
}
