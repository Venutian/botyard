/**
 * A repository that waits for the owner's yes, for the map and the phone: where one waits, what its settings name, and
 * the yes itself. The engine decides and writes it down (engine/repositories.mjs); this asks it as the owner.
 */
import { EngineError, call, companyId } from './engine.mjs'
import { homeShort } from './home.mjs'

const ID = /^[A-Za-z0-9-]{1,64}$/
const where = (projectId, folderId) => {
  if (!ID.test(String(projectId || '')) || !ID.test(String(folderId || ''))) throw new EngineError(400, 'That is not a folder of a project')
  return `/projects/${projectId}/workspaces/${folderId}/repository`
}

/** The folders Botyard runs no git in yet, in words. */
export async function waitingRepositories(options) {
  const list = await call(`/companies/${await companyId(options)}/waiting-repositories`, options)
  return (Array.isArray(list) ? list : []).map((r) => ({ ...r, folder: homeShort(r.folder), words: homeShort(r.words) }))
}

/** One card each for "Needs you" (one in all when the record itself cannot be read). It opens the page; the yes is given there, after looking, never on the card. */
export const repositoryNeeds = (list) => (Array.isArray(list) ? list : []).filter((r, i) => i === 0 || r.state !== 'unreadable').map((r) => ({
  kind: r.state === 'waiting' ? 'review' : 'blocked', id: '', project: r.project, repository: { projectId: r.projectId, folderId: r.folderId },
  title: r.state === 'unreadable' ? 'Botyard cannot read which repositories are yours' : r.state === 'waiting' ? `${r.project}: a repository waits for your yes` : `${r.project}: its repository is ${r.state}`,
  detail: homeShort(r.words),
}))

/** One card for each thing a run left in a repository that git would run (engine/left-in-git.mjs). It opens the run's job, where the words say what to do. */
export const leftNeeds = (list) => (Array.isArray(list) ? list : []).map((l) => ({ kind: 'review', id: l.issueId, left: l.key, project: l.project, title: l.title, detail: homeShort(l.words).replaceAll('`', '') }))

/** What the owner sees before the yes, with the home folder written short. */
export async function repositoryPage(projectId, folderId, options) {
  const page = await call(where(projectId, folderId), options)
  const short = (row) => ({ ...row, ...(row.value ? { value: homeShort(row.value) } : {}), file: homeShort(row.file) })
  return {
    ...page, folder: homeShort(page.folder), git: homeShort(page.git), words: homeShort(page.words),
    ...(page.programs ? { programs: page.programs.map(short), others: page.others.map(short), hooks: page.hooks.map(short), unread: page.unread.map((f) => homeShort(f)) } : {}),
  }
}

export const acceptRepository = (projectId, folderId, seen, options) =>
  call(where(projectId, folderId), { ...options, method: 'POST', body: { accept: true, seen: String(seen || '') } })
