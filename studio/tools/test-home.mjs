/**
 * A test file never writes in the owner's own Botyard folder, and never takes the identity of the run that started it.
 *
 * Code that is not handed a folder looks for `~/.botyard` (server/lib/home.mjs): the phone's devices, the previews, the
 * guard's settings, the first-run notes. A test that calls it without a folder of its own then made and wrote files in the
 * real home, and failed on a computer whose home may not be written (a build sandbox, a read-only home).
 *
 * This is loaded into every test process (`node --import ./tools/test-home.mjs --import ./tools/test-watchdog.mjs --test ...`).
 * In a test file's own process it points BOTYARD_HOME at a folder of that file's own, made on first use under the
 * temp folder and removed when the file ends. A file or run that sets BOTYARD_HOME itself keeps its own.
 *
 * A bot runs `npm test` inside its own run, and the run's environment names it (BOTYARD_API_KEY, BOTYARD_JOB_ID, the keys
 * and config folders of the real yard...). Left in, the engine a test starts takes the test for that bot, answers "this is
 * the owner's, not a bot's" and reads the real yard's folders. Every BOTYARD_* variable but the home and BOTYARD_TEST_* ones is
 * dropped here; a test that wants one sets it itself.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

if (process.env.NODE_TEST_CONTEXT) {
  for (const key of Object.keys(process.env)) if (/^BOTYARD_/.test(key) && key !== 'BOTYARD_HOME' && !/^BOTYARD_TEST_/.test(key)) delete process.env[key]
}

if (process.env.NODE_TEST_CONTEXT && !process.env.BOTYARD_HOME) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-test-home-'))
  process.env.BOTYARD_HOME = dir
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* left for the system's temp sweep */ } })
}
