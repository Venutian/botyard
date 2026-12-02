#!/usr/bin/env node
/**
 * The map is a build: `npm run build` leaves it in dist/. A checkout that has never been built has
 * no page, and the tests that start the real service would then have nothing to hand out (the
 * service builds the page for itself when it starts, but a test that starts the service would wait
 * for a build inside the test, and the page would be there or gone by whichever test asked for it
 * first). This makes sure the page is there before the tests run: if dist/index.html is missing it
 * builds it, the way the server does on its first start, and says what it did.
 *
 *   node tools/ensure-page.mjs                 the studio folder this file sits in
 *   node tools/ensure-page.mjs --studio PATH   another studio folder
 *
 * A build that fails is a failure, not a quiet skip: the tool says what went wrong and stops with
 * status 1, so the run that asked for the page fails on this line and not on the first request for
 * a page that is not there.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const at = (flag) => {
  const i = process.argv.indexOf(flag)
  return i === -1 ? null : process.argv[i + 1]
}

/** Where the built page is. */
export const pageFile = (studio) => path.join(studio, 'dist', 'index.html')

/** Build the map with the studio's own build script. */
export function buildPage(studio, { log = () => {} } = {}) {
  log('Building the map: this happens once, on the first build.')
  const built = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], {
    cwd: studio,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  if (built.status !== 0) {
    throw new Error(`The map could not be built (npm run build said ${built.status}). Run \`npm install\`, then \`npm run build\`, and read what it says.`)
  }
}

/** Make sure there is a page to hand out: build it when there is none. */
export function ensurePage(studio, { build = buildPage, log = () => {} } = {}) {
  if (fs.existsSync(pageFile(studio))) return { built: false }
  build(studio, { log })
  if (!fs.existsSync(pageFile(studio))) {
    throw new Error(`The map could not be built: ${pageFile(studio)} is still missing. Run \`npm install\`, then \`npm run build\`, and read what it says.`)
  }
  return { built: true }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const studio = path.resolve(at('--studio') || path.join(here, '..'))
  try {
    const out = ensurePage(studio, { log: (line) => console.log(line) })
    console.log(out.built ? `built the map in ${studio}` : `the map is already built in ${studio}`)
  } catch (err) {
    console.error(err.message)
    process.exit(1)
  }
}
