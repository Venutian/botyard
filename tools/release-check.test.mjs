/** release-check's version rule: package.json, app.json and src/door.ts (APP_VERSION) must say the same version. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { checkVersions } from './release-check.mjs'

const make = (pkg, app, door) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ver-'))
  fs.mkdirSync(path.join(dir, 'src'))
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: pkg }))
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({ expo: { version: app } }))
  fs.writeFileSync(path.join(dir, 'src/door.ts'), `export const APP_VERSION = '${door}'\n`)
  return dir
}

assert.deepEqual(checkVersions(make('1.2.3', '1.2.3', '1.2.3')), [])
for (const [p, a, d] of [['1.2.2', '1.2.3', '1.2.3'], ['1.2.3', '1.2.2', '1.2.3'], ['1.2.3', '1.2.3', '1.2.2']]) {
  const hits = checkVersions(make(p, a, d))
  assert.equal(hits.length, 1)
  assert.equal(hits[0].kind, 'version')
}
// The real repo agrees with itself.
assert.deepEqual(checkVersions(path.resolve(import.meta.dirname, '..')), [])
console.log('release-check.test ok')
