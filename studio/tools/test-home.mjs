/**
 * A test file never writes in the owner's own Botyard folder, and never reads its company.
 *
 * Code that is not handed a folder looks for `~/.botyard` (server/lib/home.mjs): the phone's devices, the previews, the
 * guard's settings, the first-run notes. A test that calls it without a folder of its own then made and wrote files in the
 * real home, and failed on a computer whose home may not be written (a build sandbox, a read-only home).
 *
 * This is loaded into every test process (`node --import ./tools/test-home.mjs --import ./tools/test-watchdog.mjs --test ...`).
 * In a test file's own process it points BOTYARD_HOME at a folder of that file's own, made on first use under the
 * temp folder and removed when the file ends. A file or run that sets BOTYARD_HOME itself keeps its own.
 *
 * A bot runs `npm test` inside its own run, and the run's environment names the real yard's company in BOTYARD_ID. Left in,
 * everything that asks "which company" (lib/engine.mjs companyId) answers with that one, not the test's own studio, and a test
 * reads a yard with no jobs in it. The variable is dropped here; a test that wants one sets it itself.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

if (process.env.NODE_TEST_CONTEXT) delete process.env.BOTYARD_ID

if (process.env.NODE_TEST_CONTEXT && !process.env.BOTYARD_HOME) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-test-home-'))
  process.env.BOTYARD_HOME = dir
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* left for the system's temp sweep */ } })
}
