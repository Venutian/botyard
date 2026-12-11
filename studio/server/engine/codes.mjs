/**
 * How a job is shown. Its engine code (`YRD-326`, the yard's letters and the job's number) is the
 * stable key and never changes. The code people read is the project's own letters with the same
 * number (`QRY-326`); a job with no project reads `CREW-326`. Both forms name the same job.
 */
export const NO_PROJECT_CODE = 'CREW'
const SHAPE = /^([A-Za-z][A-Za-z0-9]*)-(\d+)$/
export const PROJECT_CODE = /^[A-Z]{2,6}$/

const companyPrefix = (store) => store.object('SELECT raw FROM company LIMIT 1')?.issuePrefix || ''

/** The letters a project's jobs are shown with, or null when it has none yet. */
export function codeOfProject(store, projectId) {
  if (!projectId) return NO_PROJECT_CODE
  return store.object('SELECT raw FROM projects WHERE id = ?', projectId)?.code || null
}

/** `QRY-326` for the job whose engine code is `YRD-326`; the engine code itself when its project has no letters. */
export function displayOf(store, identifier, cache = new Map()) {
  const found = SHAPE.exec(String(identifier ?? ''))
  if (!found) return null
  if (cache.has(identifier)) return cache.get(identifier)
  const row = store.row('SELECT project_id FROM jobs WHERE identifier = ?', identifier)
  const letters = row ? codeOfProject(store, row.project_id) : null
  const out = letters ? `${letters}-${found[2]}` : identifier
  cache.set(identifier, out)
  return out
}

/** Any form of a job's code → the engine's own (`qry-326` → `YRD-326`); anything else comes back as it was. */
export function engineCode(store, ref) {
  if (typeof ref !== 'string') return ref
  const found = SHAPE.exec(ref.trim())
  if (!found) return ref
  const letters = found[1].toUpperCase()
  const prefix = companyPrefix(store)
  if (!prefix) return ref
  if (letters === prefix.toUpperCase()) return `${prefix}-${found[2]}`
  const known = letters === NO_PROJECT_CODE || store.objects('SELECT raw FROM projects').some((p) => p.code === letters)
  return known ? `${prefix}-${found[2]}` : ref
}

/** Put `displayIdentifier` beside every `identifier` in an answer, however deep. */
export function withDisplay(store, value) {
  const prefix = companyPrefix(store).toUpperCase()
  if (!prefix) return value
  const cache = new Map()
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (!node || typeof node !== 'object') return
    for (const key of Object.keys(node)) walk(node[key])
    const id = node.identifier
    if (typeof id === 'string' && id.toUpperCase().startsWith(`${prefix}-`) && SHAPE.test(id)) node.displayIdentifier = displayOf(store, id, cache)
  }
  walk(value)
  return value
}

/**
 * The same as `withDisplay` for one job's list row kept as JSON text, without reading the text into an object:
 * `(text, identifier, projectId)` → the text with its `displayIdentifier`. A full job list is eight thousand such
 * rows; walking them as objects, with two store reads a job, took longer than reading the list itself.
 * A row that is not the plain shape (another `identifier` inside it, a `displayIdentifier` already) goes the long way.
 */
export function displayInText(store) {
  const prefix = companyPrefix(store).toUpperCase()
  if (!prefix) return (text) => text
  const letters = new Map(store.objects('SELECT raw FROM projects').map((p) => [p.id, p.code || null]))
  const NAME = '"identifier"'
  const longWay = (text) => JSON.stringify(withDisplay(store, JSON.parse(text)))
  return (text, identifier, projectId) => {
    const at = text.indexOf(NAME)
    if (at < 0) return text
    if (typeof identifier !== 'string' || text.indexOf(NAME, at + 1) >= 0 || text.includes('"displayIdentifier"') || !text.endsWith('}')) return longWay(text)
    const found = SHAPE.exec(identifier)
    if (!found || !identifier.toUpperCase().startsWith(`${prefix}-`)) return text
    const code = projectId ? letters.get(projectId) || null : NO_PROJECT_CODE
    return `${text.slice(0, -1)},"displayIdentifier":${JSON.stringify(code ? `${code}-${found[2]}` : identifier)}}`
  }
}

/** Rewrite the job codes a request names (`issueId`, `parentId`, the blockers) to the engine's own. */
export function engineBody(store, body) {
  if (!body || typeof body !== 'object') return body
  const out = Array.isArray(body) ? [...body] : { ...body }
  for (const key of Object.keys(out)) {
    const v = out[key]
    if (['issueId', 'parentId'].includes(key)) out[key] = engineCode(store, v)
    else if (key === 'blockedByIssueIds' && Array.isArray(v)) out[key] = v.map((x) => engineCode(store, x))
    else if (key === 'payload' && v && typeof v === 'object') out[key] = engineBody(store, v)
  }
  return out
}
