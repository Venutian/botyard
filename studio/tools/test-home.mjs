/**
 * A test file never writes to the owner's real ~/.botyard.
 *
 * Several library calls (the config folder, the devices file, the previews folder, the guard's folder list) default to
 * the home folder when a test has not pointed BOTYARD_HOME elsewhere, so a test that forgot to would create and
 * change files in the real home: it passed on a computer whose home is writable and failed where it is not.
 * Loaded into every test process (`node --import ./tools/test-home.mjs --test ...`): when BOTYARD_HOME is not
 * set, the file gets its own empty folder, removed when it ends. A test that sets BOTYARD_HOME itself is not changed.
 *
 * The same for the temp folder: each test file gets its own TMPDIR, removed when it ends, so the folders tests make
 * with mkdtemp and do not remove themselves are gone with it. Without it they piled up in /tmp (about a million
 * entries in 26 days), and the boot's emptying of /tmp took over a minute.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** A folder for this test file, removed when the process ends or is stopped. */
function ownFolder(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const remove = () => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* left to the temp folder's own cleaning */ } }
  process.on('exit', remove)
  return dir
}

if (process.env.NODE_TEST_CONTEXT && !process.env.BOTYARD_TEST_TMP) {
  const dir = ownFolder('botyard-test-tmp-')
  process.env.BOTYARD_TEST_TMP = dir
  process.env.TMPDIR = dir
  process.env.TMP = dir
  process.env.TEMP = dir
  // A stop by the test runner's timeout or Ctrl+C ends the process without 'exit'; exit so the folder still goes.
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(sig, () => process.exit(128 + os.constants.signals[sig]))
}

if (process.env.NODE_TEST_CONTEXT && !process.env.BOTYARD_HOME) process.env.BOTYARD_HOME = ownFolder('botyard-test-home-')
