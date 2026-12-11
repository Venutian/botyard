/**
 * Who may shape projects, said in one place.
 *
 * Shaping a project is making one, changing or archiving it, and adding, changing or removing the
 * folders it is worked in. A folder on a project is a folder a bot can then be given work in, so a
 * bot that may shape projects can point the crew at any folder on the computer. That is a permission
 * on the bot, `permissions.shapeProjects`, which only the owner sets (a bot's settings, on the page
 * and the phone):
 *
 *   the owner, a crew script      always may
 *   a bot with the permission     may
 *   any other bot                 is refused, and told who to ask
 *
 * A bot made to lead the crew starts with it; every other bot starts without. A yard from before the
 * permission existed is brought over once (`keepShapers`): a bot that leads the crew, or that had
 * used these paths, keeps it, and the health page says who.
 *
 * And for every bot, permission or not: a project's folder is never Botyard's own data folder, its
 * keys folder, a folder inside either, or one that holds either. The one place inside the data
 * folder a project may live is its `projects` folder, where Botyard itself puts a project it fetched.
 */
import fs from 'node:fs'
import path from 'node:path'
import { Refused, note } from './write.mjs'
import { keysDir as keysIn } from './names.mjs'

/** What the record calls a change made through these paths, old names included. */
export const SHAPE_ACTIONS = ['project.created', 'project.updated', 'project.archived', 'project.workspace_added', 'project.workspace_created', 'project.workspace_updated', 'project.workspace_removed']
/** Where the upgrade's note is kept in the store, for the health page. */
export const UPGRADE_KEY = 'upgrade:shape-projects'

const agentOf = (store, id) => store.object('SELECT raw FROM agents WHERE id = ?', id)
const live = (bot) => Boolean(bot) && bot.status !== 'terminated'

/** Does this bot hold the permission? */
export const mayShape = (bot) => bot?.permissions?.shapeProjects === true

/** What a new bot starts with: the one made to lead the crew may shape projects, no other. */
export const startsShaping = (role) => role === 'ceo'

/** Who a refused bot is sent to: the nearest bot above it that may, else any bot that may, else nobody (the owner). */
function whoToAsk(store, bot) {
  for (let up = bot?.reportsTo ? agentOf(store, bot.reportsTo) : null, n = 0; up && n < 50; up = up.reportsTo ? agentOf(store, up.reportsTo) : null, n++) {
    if (live(up) && mayShape(up)) return up
  }
  const others = store.objects('SELECT raw FROM agents').filter((a) => a.id !== bot?.id && live(a) && mayShape(a))
  return others.find((a) => a.role === 'ceo') || others[0] || null
}

/** The words a refused bot reads: what it may not do, and who to ask. */
export function refusalFor(store, bot) {
  const lead = whoToAsk(store, bot)
  const ask = lead ? `Ask ${lead.name}, who may, in a comment on your job, or ask the owner on a card` : 'Ask the owner on a card'
  return `${bot?.name || 'This bot'} may not make or change projects or their folders. ${ask}, saying what should change and why. The owner can allow it in your settings, under "May shape projects"`
}

/** Let the owner, a script, or a bot that may shape projects through; refuse any other bot. */
export function shaperOnly(store, actor) {
  if (!actor?.agent) return
  const bot = agentOf(store, actor.agent)
  if (live(bot) && mayShape(bot)) return
  throw new Refused(403, refusalFor(store, bot))
}

/** A folder as it really is on disk, links followed; the path as given when it is not there. */
const real = (dir) => { try { return fs.realpathSync(dir) } catch { return path.resolve(dir) } }
/** Is `dir` the folder `root` or somewhere under it? (The top of the disk already ends in a separator.) */
const within = (dir, root) => dir === root || dir.startsWith(root.endsWith(path.sep) ? root : root + path.sep)

/**
 * Why a bot may not put this folder on a project, or '' when it may. The folders are compared as
 * they really are, so a link into the keys folder is the keys folder.
 */
export function yardFolderProblem(cwd, { dataDir = '', keysDir = '' } = {}) {
  if (!dataDir) return ''
  const folder = real(cwd)
  const data = real(dataDir)
  const keys = real(keysDir || keysIn(dataDir))
  if (within(folder, keys)) return 'That folder is where Botyard keeps its keys. A project\'s folder is never there'
  if (within(folder, data) && !(folder !== path.join(data, 'projects') && within(folder, path.join(data, 'projects')))) return 'That folder is inside Botyard\'s own data folder. A project\'s folder is never there, except under its projects folder'
  if (within(data, folder) || within(keys, folder)) return 'That folder holds Botyard\'s own data or keys. Give the project a folder of its own'
  return ''
}

/** Refuse, for any bot, a project folder that is Botyard's own. The owner's own choice is not checked here. */
export function notYardFolder(actor, cwd, places) {
  if (!actor?.agent || !cwd) return
  const problem = yardFolderProblem(cwd, places)
  if (problem) throw new Refused(403, problem)
}

/**
 * Bring a yard from before the permission over, once. Every bot that is not removed and has no answer
 * yet gets one: yes when it leads the crew or has used these paths, no otherwise. A bot whose settings
 * already say either way is left alone. Returns what was decided, or null when this was done before.
 */
export function keepShapers(store, { now = Date.now() } = {}) {
  if (store.meta(UPGRADE_KEY)) return null
  const used = new Map()
  const marks = SHAPE_ACTIONS.map(() => '?').join(', ')
  for (const row of store.rows(`SELECT agent_id AS id, COUNT(*) AS n, MAX(created_at) AS last FROM activity WHERE actor_type = 'agent' AND action IN (${marks}) GROUP BY agent_id`, ...SHAPE_ACTIONS)) {
    if (row.id) used.set(row.id, { times: row.n, last: row.last })
  }
  const kept = []
  let decided = 0
  const at = new Date(now).toISOString()
  store.tx(() => {
    for (const bot of store.objects('SELECT raw FROM agents')) {
      if (!live(bot) || typeof bot.permissions?.shapeProjects === 'boolean') continue
      const did = used.get(bot.id) || null
      const leads = startsShaping(bot.role)
      const keep = leads || Boolean(did)
      store.put('agents', { ...bot, permissions: { ...(bot.permissions || {}), shapeProjects: keep } })
      decided += 1
      if (keep) kept.push({ id: bot.id, name: bot.name, leads, times: did?.times || 0, last: did?.last || null })
    }
    // A fresh yard has no bot to decide for: the mark is written all the same, and there is nothing to say.
    store.setMeta(UPGRADE_KEY, JSON.stringify({ at, decided, kept }))
    if (decided) note(store, 'studio.shape_projects_kept', { type: 'company', id: store.meta('company_id') || 'studio' }, { user: 'engine:upgrade' }, { kept: kept.map((k) => k.name) }, now)
  })
  return { at, decided, kept }
}

/** What the upgrade decided, as it was written down; null when it has not run or decided for nobody. */
export function upgradeNote(store) {
  try {
    const kept = JSON.parse(store.meta(UPGRADE_KEY) || 'null')
    return kept && kept.decided ? kept : null
  } catch { return null }
}
