#!/usr/bin/env node
/**
 * Makes the build the phone test bay can play: node tools/bay-build.mjs OUT_FOLDER
 *
 * The bay serves a build as plain files under a prefix, with no Botyard engine behind it, so the page would sit on
 * "Botyard is not answering yet". This builds the page (relative asset paths, see vite.config.js), asks the demo
 * (the made-up sample yard) for what the pages read, and ships those answers beside the page with a small shim that
 * serves them for /api GETs. Nothing real is in it, and the product's own code is not changed: only the build
 * folder gets the shim.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startDemo } from './shots.mjs'

const studio = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
/** What the map, Engram and Settings read when they open. */
export const READS = ['/api/studio', '/api/studio/brain', '/api/studio/settings', '/api/studio/setup-rows', '/api/studio/connectors', '/api/studio/card-rules',
  '/api/studio/helpers', '/api/studio/throttle', '/api/studio/usage', '/api/studio/spend', '/api/studio/status', '/api/studio/tracks', '/api/studio/timers',
  '/api/studio/routines', '/api/studio/running', '/api/studio/runs', '/api/studio/skills', '/api/studio/ntfy', '/api/studio/tray', '/api/studio/first-run',
  '/api/studio/digest', '/api/studio/launch', '/api/studio/work', '/api/studio/flow?window=now', '/api/studio/flow?window=24h', '/api/studio/flow?window=7d']

/** The shim: the page's fetch answers a recorded /api GET, and refuses anything else the way a missing engine would. */
export const shim = (answers) => `<script>(() => {
  const answers = ${JSON.stringify(answers).replace(/</g, '\\u003c')}
  const real = window.fetch.bind(window)
  window.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href)
    if (!url.pathname.startsWith('/api/')) return real(input, init)
    const hit = (init?.method || 'GET') === 'GET' ? answers[url.pathname + url.search] ?? answers[url.pathname] : undefined
    return Promise.resolve(hit === undefined ? new Response('{"error":"not recorded"}', { status: 404, headers: { 'content-type': 'application/json' } })
      : new Response(JSON.stringify(hit), { status: 200, headers: { 'content-type': 'application/json' } }))
  }
})()</script>`

export async function makeBayBuild(out) {
  // Built where the demo looks for it too (a clone whose node_modules cannot be written needs the native config loader).
  const built = spawnSync('npx', ['vite', 'build', '--configLoader', 'native'], { cwd: studio, stdio: 'inherit' })
  if (built.status !== 0) throw new Error('the page did not build')
  fs.rmSync(out, { recursive: true, force: true })
  fs.cpSync(path.join(studio, 'dist'), out, { recursive: true })
  const demo = await startDemo(() => {})
  const answers = {}
  try {
    for (const p of READS) {
      const res = await fetch(demo.url + p, { headers: { accept: 'application/json' } }).catch(() => null)
      if (res?.ok) answers[p] = await res.json().catch(() => undefined)
    }
  } finally { await demo.stop() }
  if (!answers['/api/studio']) throw new Error('the demo did not answer /api/studio')
  const file = path.join(out, 'index.html')
  const html = fs.readFileSync(file, 'utf8')
  fs.writeFileSync(file, html.replace('<head>', `<head>\n${shim(answers)}`))
  return Object.keys(answers)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = path.resolve(process.argv[2] || '')
  if (!process.argv[2]) { console.error('usage: node tools/bay-build.mjs OUT_FOLDER'); process.exit(2) }
  makeBayBuild(out).then((got) => console.log(`bay build in ${out}: ${got.length} recorded answers`), (e) => { console.error(e.message); process.exit(1) })
}
