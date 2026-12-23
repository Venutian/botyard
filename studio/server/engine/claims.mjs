/**
 * Claims: one owner per piece of a project, held by the engine (docs/pieces.md).
 *
 * A piece is something that is built and judged as one: a look, a game system, a page. While somebody holds it, new
 * work on the same piece does not start beside it; it is written down for the owner of the piece instead. Bugs and
 * chores stay small and are not pieces: they claim nothing and meet a claim only when most of what they change lies
 * inside one.
 *
 * Who holds one:
 *   request   work on a track whose brief names its piece (a line `PIECE: <name>`), until the request ends
 *   job       a build outside a track whose brief names its piece, until the job is closed
 *   session   somebody working outside the board: the owner's own coding session, or a person. It is taken by hand
 *             (`crew/claim.py take`), or by itself: a worktree of a project's repository that is not one of the
 *             yard's own and changed lately is somebody working there (`seeSessions`).
 *
 * What a claim covers: its name, and its area: the folders its brief names (`AREA: src/render, data/look`), else the
 * files the brief names, else what the holder has changed so far.
 *
 * When does new work meet a claim (`claimAgainst`)? Its brief names the same piece; or at least half of the folders it
 * will change are inside the claim's area. A guess that names no file meets nothing: a claim never holds work it
 * cannot show to be on the piece. Never held: critical work, a landing, a job of the holder itself (its steps, its
 * children, a check of it), and an ask that says who allowed it (`alongside`).
 *
 * Settings, in config/runs.json:  "claims": { "mode": "watch", "projects": { "Lighthouse": "block" },
 *   "sessionHours": 12, "off": [] }
 *   watch   writes down what it would have held (`claim.would_hold`) and lets it start. The default.
 *   block   a request for a held piece is refused with the holder's name, and lands as a note on the holder;
 *           a plain build waits, with the reason on it, until the claim ends.
 *   off     nothing is looked at.
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { YARD_FOLDER } from './names.mjs'
import { areasOf, areaOf } from './pieces.mjs'
import { filesNamed } from './overlap.mjs'
import { rootOfJob } from './projects.mjs'
import { Refused, addComment, note } from './write.mjs'

export const CLAIMS = { mode: 'watch', projects: {}, sessionHours: 12, off: [] }
export const MODES = ['off', 'watch', 'block']
const ENGINE = { user: 'engine:claims' }
const HOUR = 3_600_000
/** How often the engine looks for work outside the board. */
export const LOOK_MS = 5 * 60_000
const iso = (ms) => new Date(ms).toISOString()
const text = (value, most) => (value === null || value === undefined ? '' : String(value).slice(0, most))

/** The mode for a project: its own setting over the yard's. */
export function claimMode(settings = {}, project = '') {
  const own = settings?.claims && typeof settings.claims === 'object' ? settings.claims : {}
  const named = Object.entries(own.projects || {}).find(([name]) => name.toLowerCase() === String(project).toLowerCase())?.[1]
  return [named, own.mode, CLAIMS.mode].find((m) => MODES.includes(m))
}
const sessionHours = (settings) => { const n = Number(settings?.claims?.sessionHours); return Number.isFinite(n) && n > 0 ? n : CLAIMS.sessionHours }

// ── what a brief says ───────────────────────────────────────────────────────────────

const PIECE = /^[ \t]*(?:[-*#][ \t]*)*PIECE[ \t]*:[ \t]*(.+)$/im
const AREA = /^[ \t]*(?:[-*#][ \t]*)*AREA[ \t]*:[ \t]*(.+)$/gim
const CHANGED = /^[ \t]*(?:[-*#][ \t]*)*(?:CHANGE EXPECTED|WHERE)[ \t]*:?[ \t]*\n?(.+)$/gim
/** A piece's name as it is compared: its words, without case, codes and round numbers. */
export const pieceKey = (name) => String(name || '').toLowerCase().replace(/\b[a-z]{2,6}-\d+\b/g, ' ').replace(/\(?\bround \d+\)?/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
/** The piece a brief says it is, or ''. */
export const pieceNamed = (words) => text(PIECE.exec(String(words || ''))?.[1], 160).replace(/[`*]/g, '').trim()

/** The folders a brief's AREA lines name, else the folders of the files it names. */
export function areaNamed(words, { root = '' } = {}) {
  const out = new Set()
  for (const m of String(words || '').matchAll(AREA)) {
    for (const word of m[1].split(/[\s,]+/)) {
      const at = word.replace(/[`*"'()]/g, '').replace(/^\.\//, '').replace(/\/+$/, '').replace(/[.;:]+$/, '')
      if (!at || path.isAbsolute(at) || at.includes('..') || !/^[\w@.-]+(?:\/[\w@. -]+)*$/.test(at)) continue
      // A bare word is an area only when it is a folder there, or has a slash: "AREA: the sky" names nothing.
      if (!at.includes('/') && root && !isFolder(path.join(root, at))) continue
      out.add(/\.[A-Za-z]\w{0,7}$/.test(at) && !isFolder(path.join(root || '/', at)) ? areaOf(at) : at)
    }
  }
  if (out.size) return [...out]
  // No AREA line: the folders of the files it names, and the folders its CHANGE EXPECTED and WHERE lines name.
  const folders = []
  if (root) {
    for (const m of String(words || '').matchAll(CHANGED)) {
      for (const word of m[1].split(/[\s,;()]+/)) {
        const at = word.replace(/[`*"']/g, '').replace(/^\.\//, '').replace(/[/.:]+$/, '')
        if (at.includes('/') && !path.isAbsolute(at) && !at.includes('..') && isFolder(path.join(root, at))) folders.push(at)
      }
    }
  }
  return [...new Set([...areasOf(filesNamed(words, { root })), ...folders])]
}
const isFolder = (p) => { try { return fs.statSync(p).isDirectory() } catch { return false } }

const within = (a, b) => a === b || a.startsWith(`${b}/`)
/** The share of the folders in `want` that lie inside (or hold) one of `area`. */
export function shareInside(want = [], area = []) {
  if (!want.length || !area.length) return 0
  return want.filter((w) => area.some((a) => within(w, a) || within(a, w))).length / want.length
}

// ── the claims ──────────────────────────────────────────────────────────────────────

const requestOfJob = (store, jobId) => store.object("SELECT raw FROM requests WHERE job_id = ? ORDER BY created_at DESC LIMIT 1", jobId)

/** Whether a claim still stands: its request or job is open, or its session was seen lately. */
export function stands(store, claim, now = Date.now()) {
  if (!claim || claim.status !== 'held') return false
  if (claim.kind === 'session') return Date.parse(claim.until || '') > now
  if (claim.kind === 'request') {
    const request = store.object('SELECT raw FROM requests WHERE id = ?', claim.holderId)
    return Boolean(request) && !['done', 'stopped'].includes(request.status)
  }
  const job = store.object('SELECT raw FROM jobs WHERE id = ?', claim.holderId)
  return Boolean(job) && !['done', 'cancelled'].includes(job.status)
}

const put = (store, claim, now) => { const made = { ...claim, updatedAt: iso(now) }; store.put('claims', made); return made }

/** Every claim that stands in a project (or the yard), oldest first. One whose holder has ended is closed on the way. */
export function claimsHeld(store, { projectId = undefined, now = Date.now() } = {}) {
  const rows = projectId === undefined ? store.objects("SELECT raw FROM claims WHERE status = 'held' ORDER BY created_at") : store.objects("SELECT raw FROM claims WHERE project_id IS ? AND status = 'held' ORDER BY created_at", projectId || null)
  return rows.filter((claim) => {
    if (stands(store, claim, now)) return true
    put(store, { ...claim, status: 'ended', endedAt: iso(now), why: claim.kind === 'session' ? 'not seen any more' : 'its work ended' }, now)
    return false
  })
}

/** Who holds a claim, in words a person reads. */
export function holderWords(claim) {
  return claim.kind === 'session' ? `${claim.who || 'a session outside the board'}` : `${claim.jobCode || 'a job'}`
}

/**
 * The claim this work would meet, or null: `{ claim, how }`. `work` is `{ projectId, piece, areas, jobId, title }`; `mine`
 * says which claims are its own holder's.
 */
export function claimAgainst(store, work, { now = Date.now(), mine = () => false } = {}) {
  const key = pieceKey(work.piece)
  let best = null
  for (const claim of claimsHeld(store, { projectId: work.projectId, now })) {
    if (mine(claim)) continue
    if (key && claim.piece && pieceKey(claim.piece) === key) return { claim, how: `it is the same piece ("${claim.piece}")`, share: 1 }
    const share = shareInside(work.areas, claim.areas)
    if (share >= 0.5 && (!best || share > best.share)) best = { claim, how: `it changes ${work.areas.filter((w) => shareInside([w], claim.areas)).slice(0, 3).join(', ')}, which is part of ${claim.piece ? `"${claim.piece}"` : 'what they are changing now'}`, share }
  }
  return best
}

/** Take a piece for a request, a job or a session. The same holder asking again keeps its claim, with what is new. */
export function holdClaim(store, { companyId, projectId = null, kind, holderId, jobId = null, jobCode = '', who = '', piece = '', areas = [], hours = 0, auto = false, folder = '' }, { now = Date.now(), actor = ENGINE } = {}) {
  const had = store.object("SELECT raw FROM claims WHERE holder = ? AND status = 'held' ORDER BY created_at DESC LIMIT 1", holderId)
  const claim = {
    ...(had || { id: randomUUID(), companyId, projectId: projectId || null, kind, holderId, jobId, jobCode, createdAt: iso(now), notes: [] }),
    status: 'held', who: text(who, 120) || had?.who || '', piece: text(piece, 160) || had?.piece || '', areas: areas.length ? [...new Set(areas.map((a) => text(a, 200)))].slice(0, 40) : had?.areas || [],
    ...(folder ? { folder } : {}), ...(auto ? { auto: true } : {}), ...(kind === 'session' ? { until: iso(now + (hours || CLAIMS.sessionHours) * HOUR) } : {}),
  }
  put(store, claim, now)
  if (!had) note(store, 'claim.taken', jobId ? { type: 'issue', id: jobId } : { type: 'project', id: projectId || '' }, actor, { claim: claim.id, piece: claim.piece, who: holderWords(claim), areas: claim.areas.slice(0, 8) }, now)
  return claim
}

/** Let a claim go. */
export function releaseClaim(store, id, { now = Date.now(), actor = ENGINE, why = '' } = {}) {
  const claim = store.object('SELECT raw FROM claims WHERE id = ?', id)
  if (!claim) throw new Refused(404, 'No such claim')
  if (claim.status !== 'held') return claim
  note(store, 'claim.released', claim.jobId ? { type: 'issue', id: claim.jobId } : { type: 'project', id: claim.projectId || '' }, actor, { claim: claim.id, piece: claim.piece, why: text(why, 300) }, now)
  return put(store, { ...claim, status: 'ended', endedAt: iso(now), why: text(why, 300) || 'let go' }, now)
}

/** What was asked for a held piece is handed to its holder: a quiet note on its job, or a line kept with the session's claim. Said once per title. */
export function tellHolder(store, claim, { title, words = '', from = '' }, { now = Date.now() } = {}) {
  const fresh = store.object('SELECT raw FROM claims WHERE id = ?', claim.id) || claim
  if ((fresh.notes || []).some((n) => n.title === title)) return fresh
  const next = put(store, { ...fresh, notes: [...(fresh.notes || []), { title: text(title, 300), words: text(words, 4000), from: text(from, 120), at: iso(now) }].slice(-40) }, now)
  if (claim.jobId) {
    addComment(store, claim.jobId, { body: `More was asked for the piece you hold, and it was not started beside you: **${text(title, 300)}**${from ? ` (${text(from, 120)})` : ''}.\n\n${text(words, 3000)}\n\nTake it into this piece when it belongs to it, or say in your report why not.` }, { now, actor: ENGINE, quiet: true })
  }
  return next
}

const projectName = (store, id) => (id ? store.row('SELECT name FROM projects WHERE id = ?', id)?.name || '' : '')

/** What a job or a request will work on, from its words. */
function workOf(store, { projectId, title, words, job = null }) {
  const root = job ? rootOfJob(store, job) || '' : projectId ? store.row('SELECT cwd FROM project_workspaces WHERE project_id = ? AND cwd IS NOT NULL ORDER BY is_primary DESC LIMIT 1', projectId)?.cwd || '' : ''
  return { projectId: projectId || null, title, piece: pieceNamed(words), areas: areaNamed(words, { root }) }
}

/**
 * Asked when a request starts on a track (tracks.mjs startRequest), before it is made. Refuses in `block`, writes down
 * what it would have refused in `watch`. Returns the work it read, for `holdFor` after the request is made.
 */
export function askForPiece(store, { projectId, job, title, words, alongside = '' }, { settings = {}, now = Date.now(), actor } = {}) {
  const project = projectName(store, projectId)
  const mode = claimMode(settings, project)
  if (mode === 'off') return null
  const work = workOf(store, { projectId, title, words, job })
  if (job?.priority === 'critical') return work
  const mine = (claim) => Boolean(job && (claim.jobId === job.id || (job.parentId && claim.jobId === job.parentId)))
  const met = claimAgainst(store, work, { now, mine })
  if (!met) return work
  const who = holderWords(met.claim)
  if (String(alongside).trim().length >= 12) { note(store, 'claim.alongside', { type: 'project', id: projectId || '' }, actor, { claim: met.claim.id, title: text(title, 200), why: text(alongside, 300) }, now); return work }
  if (mode === 'watch') { note(store, 'claim.would_hold', job ? { type: 'issue', id: job.id } : { type: 'project', id: projectId || '' }, actor || ENGINE, { claim: met.claim.id, holder: who, how: met.how, title: text(title, 200) }, now); return work }
  tellHolder(store, met.claim, { title, words, from: job?.identifier || '' }, { now })
  note(store, 'claim.held', job ? { type: 'issue', id: job.id } : { type: 'project', id: projectId || '' }, actor || ENGINE, { claim: met.claim.id, holder: who, how: met.how, title: text(title, 200) }, now)
  throw new Refused(409, `${who} already holds this piece: ${met.how}. Nothing new was started, and what you asked was written down for them. If both must run, ask again with "alongside": who decided it and why.`)
}

/** A request or job whose brief names a piece holds it from now on. Work that names none holds nothing. */
export function holdFor(store, work, holder, ctx = {}) {
  if (!work?.piece) return null
  return holdClaim(store, { ...holder, projectId: work.projectId, piece: work.piece, areas: work.areas }, ctx)
}

// ── a plain build, in the runner's tick ─────────────────────────────────────────────

const MAKERS = new Set(['engineer'])
const TRACK_MARK = 'TRACK STEP:'
const NOT_A_BUILD = /^(?:check|review|land|merge|ruling|plan|decide|answer|eval|chat)\b/i

/**
 * Why a plain build's first run waits, or ''. Work on a track was asked for already (askForPiece); a job that has a
 * folder carries on from its own work. In `watch` it is written down once and starts.
 */
export function claimHold(store, wake, job, agent, { settings = {}, now = Date.now(), report = null } = {}) {
  try {
    if (!job || job.conversationAgentId || job.executionWorkspaceId || !job.projectId || job.priority === 'critical') return ''
    if (!MAKERS.has(agent?.role) || job.harnessKind || String(job.description || '').includes(TRACK_MARK) || NOT_A_BUILD.test(job.title || '')) return ''
    const mode = claimMode(settings, projectName(store, job.projectId))
    if (mode === 'off') return ''
    const work = workOf(store, { projectId: job.projectId, title: job.title, words: `${job.title}\n${job.description || ''}`, job })
    const names = (code) => Boolean(code) && new RegExp(`\\b${code}\\b`).test(`${job.title}\n${job.description || ''}`)
    const mine = (claim) => claim.jobId === job.id || claim.jobId === job.parentId || (claim.kind !== 'session' && names(claim.jobCode))
    const met = /^[ \t]*ALONGSIDE:[ \t]*\S.{10,}/im.test(job.description || '') ? null : claimAgainst(store, work, { now, mine })
    if (!met) {
      if (job.claimWait && !job.claimWait.until) store.put('jobs', { ...job, claimWait: { ...job.claimWait, until: iso(now) } })
      holdFor(store, work, { companyId: job.companyId, kind: 'job', holderId: job.id, jobId: job.id, jobCode: job.identifier, who: agent.name }, { now })
      return ''
    }
    const why = `Waits: ${holderWords(met.claim)} holds this piece, ${met.how}`
    if (mode === 'watch') {
      if (!job.claimWait) { store.put('jobs', { ...job, claimWait: { would: true, since: iso(now), claim: met.claim.id, why } }); note(store, 'claim.would_hold', { type: 'issue', id: job.id }, ENGINE, { claim: met.claim.id, holder: holderWords(met.claim), how: met.how, title: job.title }, now) }
      return ''
    }
    if (!job.claimWait || job.claimWait.would || job.claimWait.until || job.claimWait.claim !== met.claim.id) {
      store.put('jobs', { ...job, claimWait: { since: iso(now), claim: met.claim.id, why } })
      tellHolder(store, met.claim, { title: job.title, words: job.description || '', from: job.identifier }, { now })
      note(store, 'claim.held', { type: 'issue', id: job.id }, ENGINE, { claim: met.claim.id, holder: holderWords(met.claim), how: met.how, title: job.title }, now)
    }
    if (report) (report.claimed ||= []).push({ id: wake.id, why })
    return why
  } catch (err) {
    // The rule may cost a wait, never the tick.
    if (report) report.claimError = String(err?.message || err)
    return ''
  }
}

// ── work outside the board ──────────────────────────────────────────────────────────

const lines = (out) => String(out || '').split('\n').map((l) => l.trim()).filter(Boolean)
const looked = new WeakMap()

/**
 * Worktrees of each project's repository that are not the yard's own and changed lately, held as a session's claim: the
 * owner's own coding session shows nowhere on the board, so nothing knew the piece was taken. The claim follows the
 * worktree: it is renewed while the work goes on, and ends some hours after the last change. The main checkout is
 * left out (files there are changed by the yard's own scripts all day); a session in it takes its claim by hand.
 *
 * A yard can have a hundred old worktrees, so one git has not touched within the hours (its own index and log say when) is
 * passed over without asking git anything, and so is a detached checkout with nothing changed (a trial of a commit, not work).
 * A top folder alone ("src") is too wide to be a piece: only folders below one count.
 */
export async function seeSessions(store, { io, settings = {}, now = Date.now(), log = () => {} } = {}) {
  const last = looked.get(store) ?? -Infinity
  if (now - last < LOOK_MS && now >= last) return []
  looked.set(store, now)
  const hours = sessionHours(settings)
  const seen = []
  const roots = new Map()
  for (const row of store.rows("SELECT w.cwd AS cwd, w.project_id AS id, p.company_id AS co, p.name AS name FROM project_workspaces w JOIN projects p ON p.id = w.project_id WHERE w.cwd IS NOT NULL AND p.archived_at IS NULL")) if (!roots.has(path.resolve(row.cwd))) roots.set(path.resolve(row.cwd), row)
  for (const [root, project] of roots) {
    if (claimMode(settings, project.name) === 'off' || !fs.existsSync(root)) continue
    let listed = ''
    try { listed = await io.git(root, ['worktree', 'list', '--porcelain']) } catch { continue }
    for (const block of listed.split(/\n\s*\n/)) {
      const cwd = /^worktree (.+)$/m.exec(block)?.[1]
      if (!cwd || /^prunable\b/m.test(block) || path.resolve(cwd) === root || path.resolve(cwd).includes(`${path.sep}${YARD_FOLDER}${path.sep}`) || !fs.existsSync(cwd)) continue
      const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] || ''
      if (touchedAt(cwd) < now - hours * HOUR) continue
      try {
        const work = await workIn(io, root, cwd, now - hours * HOUR, { detached: !branch })
        if (!work) continue
        const areas = areasOf(work.files).filter((a) => a.includes('/'))
        if (!areas.length) continue
        seen.push(holdClaim(store, { companyId: project.co, projectId: project.id, kind: 'session', holderId: `worktree:${cwd}`, who: `a session in ${path.basename(cwd)}${branch ? ` (${branch})` : ''}`, areas, hours: Math.max(0.1, (work.at + hours * HOUR - now) / HOUR), auto: true, folder: cwd }, { now }))
      } catch (err) { log(`[claims] ${cwd}: ${err.message}`) }
    }
  }
  return seen
}

/** When git last wrote in a worktree (its index, its log of commits): an old one is not worth asking about. */
function touchedAt(cwd) {
  try {
    const dir = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(path.join(cwd, '.git'), 'utf8'))?.[1].trim()
    const own = path.resolve(cwd, dir || '.git')
    return Math.max(...['index', 'HEAD', 'logs/HEAD'].map((f) => { try { return fs.statSync(path.join(own, f)).mtimeMs } catch { return 0 } }))
  } catch { return Infinity }
}

/** What a worktree has changed against the main line and when it last changed, or null when nothing newer than `since` or all of it is in main. */
async function workIn(io, root, cwd, since, { detached = false } = {}) {
  const main = await io.git(root, ['rev-parse', 'HEAD'])
  const base = await io.git(cwd, ['merge-base', 'HEAD', main]).catch(() => '')
  if (!base) return null
  const committed = lines(await io.git(cwd, ['diff', '--name-only', base, 'HEAD']))
  const open = lines(await io.git(cwd, ['diff', '--name-only', 'HEAD']))
  if (!open.length && (detached || !committed.length)) return null
  let at = committed.length ? Number(await io.git(cwd, ['log', '-1', '--format=%ct', 'HEAD'])) * 1000 || 0 : 0
  for (const file of open.slice(0, 200)) { try { at = Math.max(at, fs.statSync(path.join(cwd, file)).mtimeMs) } catch { /* removed */ } }
  return at >= since ? { files: [...new Set([...committed, ...open])], at } : null
}

// ── the engine's paths, and what the pages show ─────────────────────────────────────

const one = '([^/]+)'
const projectOf = (store, companyId, ref) => {
  const all = store.objects('SELECT raw FROM projects WHERE company_id = ?', companyId)
  const found = all.find((p) => p.id === ref) || all.find((p) => p.name.toLowerCase() === String(ref || '').toLowerCase())
  if (!found) throw new Refused(400, `No project "${text(ref, 80)}" in this yard`)
  return found
}

export const CLAIM_WRITES = [
  ['POST', new RegExp(`^/companies/${one}/claims$`), (s, p, b, c) => {
    if (c.actor?.agent) throw new Refused(403, 'Only the owner takes a piece for a session outside the board; a bot holds one through its job')
    const project = projectOf(s, p[0], b.project || b.projectId)
    const piece = text(b.piece, 160).trim()
    if (!piece) throw new Refused(400, 'Say which piece: a few words for what is being made')
    const who = text(b.who, 120).trim() || 'a session outside the board'
    const areas = (Array.isArray(b.areas) ? b.areas : String(b.areas || '').split(',')).map((a) => String(a).trim().replace(/^\.\//, '').replace(/\/+$/, '')).filter(Boolean)
    const holderId = `session:${text(b.session, 200) || `${project.id}:${pieceKey(piece)}`}`
    const met = claimAgainst(s, { projectId: project.id, piece, areas }, { now: c.now, mine: (claim) => claim.holderId === holderId || (claim.auto && claim.folder && claim.folder === b.folder) })
    if (met && b.over !== true) throw new Refused(409, `${holderWords(met.claim)} already holds this piece: ${met.how}. Take it anyway with "over": true when you have agreed it with them.`)
    if (met) releaseClaim(s, met.claim.id, { now: c.now, actor: c.actor, why: `${who} took the piece over` })
    return [201, holdClaim(s, { companyId: p[0], projectId: project.id, kind: 'session', holderId, who, piece, areas, hours: Math.min(168, Math.max(0, Number(b.hours) || 0)), folder: text(b.folder, 400) }, c)]
  }],
  ['POST', new RegExp(`^/claims/${one}/release$`), (s, p, b, c) => {
    const claim = s.object('SELECT raw FROM claims WHERE id = ?', p[0])
    if (c.actor?.agent && claim?.kind === 'session') throw new Refused(403, 'Only the owner lets go of a session\'s piece')
    return [200, releaseClaim(s, p[0], { ...c, why: b.why })]
  }],
]

/** The claims that stand, with the project's name: the owner's page and `claim.py list` read this. */
export function readClaims(store, where, query = {}, { now = Date.now() } = {}) {
  if (!new RegExp(`^/companies/${one}/claims$`).test(where)) return null
  const project = query.project ? projectOf(store, /^\/companies\/([^/]+)/.exec(where)[1], query.project) : null
  // Read only: a claim whose holder ended is left out here, and closed on the engine's next look.
  const rows = store.objects("SELECT raw FROM claims WHERE status = 'held' ORDER BY created_at").filter((c) => stands(store, c, now) && (!project || c.projectId === project.id))
  return { status: 200, body: rows.map((c) => ({ ...c, project: projectName(store, c.projectId), holder: holderWords(c) })) }
}

/** The wait a job's page shows for a claim, in the shape the overlap rule's wait has, or null (overlap.mjs waitShown). */
export function claimWaitShown(job, now = Date.now()) {
  const wait = job?.claimWait
  if (!wait || wait.would || wait.until || !wait.since || job.executionWorkspaceId || !['todo', 'backlog', 'in_progress'].includes(job.status)) return null
  return { on: '', onId: '', path: '', sure: 'sure', since: wait.since, minutes: Math.round((now - Date.parse(wait.since)) / 60_000), limit: 0, why: wait.why }
}

/** Who holds what, for the Status page on the PC and the phone: one row a piece, sessions outside the board first. */
export function claimRows(q, now = Date.now()) {
  return q("SELECT c.raw AS raw, p.name AS project FROM claims c LEFT JOIN projects p ON p.id = c.project_id WHERE c.status = 'held' ORDER BY c.created_at DESC")
    .map((r) => { try { return { ...JSON.parse(r.raw), project: r.project || '' } } catch { return null } })
    .filter((c) => c && (c.kind !== 'session' || Date.parse(c.until || '') > now)).sort((a, b) => Number(b.kind === 'session') - Number(a.kind === 'session'))
}

/** The rule's numbers over the last days: pieces held now, work it held or would have held, asks let through beside a claim. */
export function claimNumbers(q, { now = Date.now(), days = 7 } = {}) {
  const out = { held: 0, would: 0, alongside: 0, taken: 0 }
  const as = { 'claim.held': 'held', 'claim.would_hold': 'would', 'claim.alongside': 'alongside', 'claim.taken': 'taken' }
  for (const row of q("SELECT action, COUNT(*) AS n FROM activity WHERE action LIKE 'claim.%' AND created_at >= ? GROUP BY action", iso(now - days * 24 * HOUR))) if (as[row.action]) out[as[row.action]] = row.n
  return out
}
