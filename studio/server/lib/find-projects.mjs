/**
 * "Find projects" on the Projects page: runs the crew's find-projects.py, which lists the git repos in the
 * project folders and on the signed-in GitHub account that look like projects and are not ones yet, with a
 * reason for each one left out. The owner adds them all, one, or keeps one out for good. The sign-in stays
 * inside gh; only repo names, folders, descriptions and visibility come back.
 *
 * The daily run asks on one card instead ("Found 2 new projects: add?"); an answer to that card is acted on at
 * once (settleFound), from the page or the phone.
 */
import { execFile } from 'node:child_process'
import path from 'node:path'
import { crewDir } from './home.mjs'

const SCRIPT = () => path.join(process.env.BOTYARD_CREW_FOLDER || crewDir(), 'find-projects.py')
const KEY = /^(local:\/|[a-z0-9.-]+\/)[^\s]{1,400}$/i

const run = (args, timeout = 180_000) => new Promise((resolve, reject) => {
  execFile('python3', ['-I', SCRIPT(), '--json', ...args], { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
    try {
      resolve(JSON.parse(stdout))
    } catch {
      reject(Object.assign(new Error(err ? 'The projects could not be read. Is gh signed in on this computer?' : 'The search gave no list'), { status: 502 }))
    }
  })
})

const keysOf = (keys) => (Array.isArray(keys) ? keys.map(String).filter((k) => KEY.test(k)).slice(0, 100) : [])

/** action: 'dry' (list only), 'add' (all, or `keys`), 'ignore' (`keys`, kept out for good). */
export async function findProjects({ action = 'dry', keys } = {}) {
  const chosen = keysOf(keys)
  if (action === 'ignore' && !chosen.length) throw Object.assign(new Error('Say which repo is not a project'), { status: 400 })
  const args = action === 'add' ? ['--add', ...chosen] : action === 'ignore' ? ['--ignore', ...chosen] : []
  const out = await run(args)
  return { add: out.add || [], drop: out.drop || [], have: out.have || [], link: out.link || [], suggest: out.suggest || [], summary: out.summary, added: out.added || [], did: out.did || [], action }
}

/** A card was answered: if it is the find-projects card, its answer is acted on now. Never throws, never waits long. */
export function settleFound(cardId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(cardId || ''))) return Promise.resolve(null)
  return run(['--settle', '--card-id', String(cardId)], 60_000).catch(() => null)
}
