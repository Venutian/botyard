/**
 * Index the projects' own files for the library, by script and with no AI at run time.
 *
 *   node studio/tools/scan-project-files.mjs [--quiet]
 *
 * It reads `$BOTYARD_ASSET_ROOTS` (or `asset-roots.json` in the crew folder) for which folders each
 * project's art, voice and sound live in, walks them, and writes one small index
 * (`$BOTYARD_HOME/project-files.json`) the server reads. Nothing is copied: the library answers the
 * bytes straight off the disk. The server re-walks a root by itself when the index is stale, so this
 * is for a first run and for anyone who wants to see what it found; it is also what a night scan calls.
 */
import { readRoots, scanWords } from '../server/lib/project-files.mjs'

const quiet = process.argv.includes('--quiet')
const roots = readRoots()
if (!roots.length && !quiet) {
  console.log('No project folders are named. Add each project\'s asset roots to asset-roots.json (BOTYARD_ASSET_ROOTS points at it).')
  process.exitCode = 1
} else {
  console.log(scanWords())
}