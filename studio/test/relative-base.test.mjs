/**
 * The built page must find its script and styles from wherever it is served. With the default absolute base the
 * phone test bay (which serves the build under /bay/<run>/) got a 404 for /assets/index.js and showed a blank dark
 * page for Map, Engram and Settings.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'vite'

test('the built index.html points at its assets with relative paths, so it renders under any prefix', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-base-'))
  try {
    await build({ configFile: false, root: path.resolve(import.meta.dirname, '..'), base: (await import('../vite.config.js')).default.base, logLevel: 'silent', build: { outDir: out, emptyOutDir: true, target: 'esnext' } })
    const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8')
    assert.match(html, /src="\.\/assets\/index-[^"]+\.js"/)
    assert.match(html, /href="\.\/assets\/index-[^"]+\.css"/)
    assert.doesNotMatch(html, /(src|href)="\/(assets|icon)/)
  } finally { fs.rmSync(out, { recursive: true, force: true }) }
})
