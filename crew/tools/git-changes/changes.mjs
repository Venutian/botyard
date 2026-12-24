/**
 * The changed files of a folder. The folder is one a bot may have written, and this runs outside any sandbox, so git
 * goes through Botyard's one way of running it (studio/server/lib/safe-git.mjs): nothing the folder's settings or a
 * repository inside it name is started.
 */
import { gitSpawnSync, ownFilterNames } from '../../../studio/server/lib/safe-git.mjs'

const folder = process.argv[2]
try {
  const filters = ownFilterNames(folder)
  if (filters.length) console.log(`This folder's own filters (${filters.join(', ')}) are not run, so files that use them may show as changed.`)
  // No transport at all: a repository may name a program to fetch a missing object with. "none" is no protocol's name,
  // and unlike an empty value it reaches git the same way on every system.
  const done = gitSpawnSync(['-C', folder, 'status', '--short', '--branch'], { ownFilters: false, stdio: 'inherit', env: { ...process.env, GIT_ALLOW_PROTOCOL: 'none' } })
  if (done.error) throw done.error
  process.exitCode = done.status ?? 1
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
}
