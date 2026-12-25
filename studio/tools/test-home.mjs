/**
 * A test file never writes to the owner's real ~/.botyard.
 *
 * Several library calls (the config folder, the devices file, the previews folder, the guard's folder list) default to
 * the home folder when a test has not pointed BOTYARD_HOME elsewhere, so a test that forgot to would create and
 * change files in the real home: it passed on a computer whose home is writable and failed where it is not.
 * Loaded into every test process (`node --import ./tools/test-home.mjs --test ...`): when BOTYARD_HOME is not
 * set, or names a yard with a store in it (the service's own, inherited by a landing's test run), the file gets its own
 * empty folder, removed when it ends. A test that sets BOTYARD_HOME itself is not changed.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

if (process.env.NODE_TEST_CONTEXT && (!process.env.BOTYARD_HOME || fs.existsSync(path.join(process.env.BOTYARD_HOME, 'studio.db')))) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-test-home-'))
  process.env.BOTYARD_HOME = dir
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* left to the temp folder's own cleaning */ } })
}
