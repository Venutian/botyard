/**
 * The crew's script links stay on the checkout Botyard runs from.
 *
 * `crew/install.sh` links each of the crew's scripts into the crew's folder (`~/.botyard/crew`): the bots' launchers
 * and hooks, and what a yard's own helpers import, are found there by name. A bot's run can write that folder (its
 * state is kept there), and a job's folder holds its own copy of `install.sh`. So a run that installs from its job's
 * folder points every link at that folder: the whole crew then runs the code of one unfinished job, and when the
 * job's folder is removed the links point at nothing. (One yard, one morning: a bot replaying an old job ran that
 * commit's installer; 24 helpers failed and 4 were switched off before anyone saw it.)
 *
 * This is looked at every few seconds, which costs a few dozen `readlink` calls. A link to one of this checkout's
 * own scripts that points at nothing, or into a job's folder (a linked git worktree), is put back on this checkout
 * and the heal is recorded. A link that points at another whole clone is left alone and named on the Health page:
 * that is a choice someone may have made. A crew folder that holds copies (`install.sh --copy`) is not looked at.
 */
import fs from 'node:fs'
import path from 'node:path'
import { crewDir, crewScripts, home } from './home.mjs'

const KEPT = 50
const WEEK_MS = 7 * 86_400_000
/** What `crew/install.sh` links: every script, the bots' settings and the launchers' folder. Nothing else is looked at. */
const installed = (name) => /\.(py|sh)$/.test(name) || name === 'bot-settings.json' || name === 'agy-bin'

/** The folder a path would be in a job's folder of: the nearest folder above it with a `.git` file (a linked worktree), or ''. */
export function jobFolderOf(target) {
  let at = path.dirname(target)
  for (;;) {
    let stat = null
    try { stat = fs.lstatSync(path.join(at, '.git')) } catch { /* no repository here */ }
    if (stat) return stat.isFile() ? at : ''
    const up = path.dirname(at)
    if (up === at) return ''
    at = up
  }
}

/**
 * Look at every link in the crew's folder that carries the name of one of this checkout's scripts.
 * → { looked, wrong: [{ name, to, why: 'gone' | 'job' }], other: [{ name, to }] }
 */
export function lookAtCrewLinks({ dir = crewDir(), source = crewScripts() } = {}) {
  const out = { looked: 0, wrong: [], other: [] }
  if (!fs.existsSync(source) || fs.existsSync(path.join(dir, '.repo'))) return out
  let names = []
  try { names = fs.readdirSync(dir) } catch { return out }
  for (const name of names.filter(installed)) {
    const link = path.join(dir, name)
    const mine = path.join(source, name)
    let to = ''
    try { to = fs.readlinkSync(link) } catch { continue }
    if (!fs.existsSync(mine)) continue
    out.looked += 1
    to = path.resolve(dir, to)
    if (to === mine) continue
    if (!fs.existsSync(to)) out.wrong.push({ name, to, why: 'gone' })
    else if (jobFolderOf(to)) out.wrong.push({ name, to, why: 'job' })
    else out.other.push({ name, to })
  }
  return out
}

/** Put one link on this checkout's script, in one step: a reader never finds the name missing. */
function relink(dir, source, name) {
  const fresh = path.join(dir, `.${name}.relink-${process.pid}`)
  try { fs.rmSync(fresh, { force: true }) } catch { /* nothing left over */ }
  fs.symlinkSync(path.join(source, name), fresh)
  fs.renameSync(fresh, path.join(dir, name))
}

const stateFile = () => path.join(home(), 'state', 'crew-links.json')
function readState(file) {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return { heals: Array.isArray(j?.heals) ? j.heals : [] } } catch { return { heals: [] } }
}

/**
 * Look, and put back what a job's folder took: → { healed: [{ name, to, why }], other: [{ name, to }], failed: [{ name, error }] }.
 * A heal is written to the log and kept (the last 50) for the Health page.
 */
export function keepCrewLinks({ dir = crewDir(), source = crewScripts(), file = stateFile(), log = console.log, now = Date.now } = {}) {
  const seen = lookAtCrewLinks({ dir, source })
  const healed = []
  const failed = []
  for (const w of seen.wrong) {
    try { relink(dir, source, w.name); healed.push(w) } catch (err) { failed.push({ name: w.name, error: String(err?.message || err).slice(0, 200) }) }
  }
  if (healed.length) {
    const from = [...new Set(healed.map((w) => path.dirname(w.to)))]
    log(`[crew-links] ${healed.length} of the crew's script links pointed at ${healed[0].why === 'gone' ? 'nothing' : "a job's folder"} (${from.join(', ')}) and were put back on ${source}`)
    try {
      const state = readState(file)
      state.heals = [...state.heals, { at: now(), count: healed.length, from: from.slice(0, 3), gone: healed.filter((w) => w.why === 'gone').length }].slice(-KEPT)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, JSON.stringify(state))
    } catch (err) { log(`[crew-links] the heal could not be recorded: ${err.message}`) }
  }
  if (failed.length) log(`[crew-links] ${failed.length} links could not be put back: ${failed[0].name}: ${failed[0].error}`)
  return { healed, other: seen.other, failed }
}

/** What the Health page says: how the links stand now, and the heals of the last seven days. */
export function crewLinksSeen({ dir = crewDir(), source = crewScripts(), file = stateFile(), now = Date.now } = {}) {
  const seen = lookAtCrewLinks({ dir, source })
  const heals = readState(file).heals.filter((h) => now() - Number(h.at) < WEEK_MS)
  return { ...seen, heals, source }
}
