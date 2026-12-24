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
  // No fetch: status reads a missing object, and a repository may name a program to fetch it with. GIT_NO_LAZY_FETCH
  // stops that. A git too old to know it gets an allow list of one, "!", which such a git's aliases cannot be named
  // after. The list alone is not enough: a newer git takes any characters in an alias's name. An empty value or a word
  // like "none" would be a transport's name that a repository can use.
  const done = gitSpawnSync(['-C', folder, 'status', '--short', '--branch'], { ownFilters: false, stdio: 'inherit', env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '!' } })
  if (done.error) throw done.error
  process.exitCode = done.status ?? 1
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
}
