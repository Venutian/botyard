/**
 * The look at the whole change before it lands (docs/diff-review.md), as the map and the phone show it: the files
 * the work changed, each hunk line by line with syntax colour and its line numbers, the test and check results, and
 * the brief beside it. The reviewer approves and lands it, sends it back with comments on lines, or rejects it.
 *
 * The trip says which commit and which project (the engine's `/trips/:id/work`); the diff is read here with git,
 * with the same pinned settings as a job's change (changes.mjs), comparing the commit with the project's main line.
 * Nothing in the working tree is read. The answer goes to the trip's gate like any other gate answer, so a card
 * rule or the ruler answers the same card the owner would.
 */
import { isAbsolute } from 'node:path'
import { EngineError, call } from './engine.mjs'
import { git } from './changes.mjs'
import { codeKind, colourLine } from './code-colour.mjs'

const SAFE_REF = /^(?!-)(?!.*\.\.)[\w./-]+$/
const COMMIT = /^[0-9a-f]{7,40}$/i
const DIFF = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '-U3']
/** How much of a change is drawn: past these the rest is counted, not shown. */
export const MOST_FILES = 150
export const MOST_LINES = 6000
const MOST_LINE_CHARS = 400
const ACTIONS = new Set(['approve', 'back', 'stop'])
const MOST_COMMENTS = 100

/**
 * A unified diff (`git diff --patch`) as files and hunks. Each line is `{ m, o, n, t }`: its mark (+, - or space), its
 * number before and after the change (null on the side it is not on), and its words in coloured pieces.
 */
export function parseDiff(patch = '', { mostFiles = MOST_FILES, mostLines = MOST_LINES } = {}) {
  const files = []
  let room = mostLines
  let cut = false
  for (const part of String(patch).split(/^(?=diff --git )/m)) {
    if (!part.startsWith('diff --git ')) continue
    if (files.length >= mostFiles) { cut = true; continue }
    const head = /^diff --git a\/(.+?) b\/(.+)$/m.exec(part)
    const minus = /^--- (?:a\/)?(.+)$/m.exec(part)?.[1]
    const plus = /^\+\+\+ (?:b\/)?(.+)$/m.exec(part)?.[1]
    const path = (plus && plus !== '/dev/null' ? plus : minus && minus !== '/dev/null' ? minus : head?.[2] || '').trim()
    const status = /^new file mode/m.test(part) ? 'added' : /^deleted file mode/m.test(part) ? 'removed' : 'changed'
    const file = { path, status, binary: /^Binary files /m.test(part), added: 0, removed: 0, hunks: [], cut: false }
    const kind = codeKind(path)
    let hunk = null
    let o = 0
    let n = 0
    let before = {}
    let after = {}
    for (const raw of part.slice(part.indexOf('\n@@') + 1 || part.length).split('\n')) {
      const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw)
      if (at) {
        o = Number(at[1]); n = Number(at[2]); before = {}; after = {}
        hunk = { header: raw.slice(0, 200), lines: [] }
        file.hunks.push(hunk)
        continue
      }
      if (!hunk || raw.startsWith('\\')) continue
      const m = raw[0]
      if (m !== '+' && m !== '-' && m !== ' ') continue
      if (m === '+') file.added += 1
      if (m === '-') file.removed += 1
      if (room <= 0) { file.cut = true; cut = true; continue }
      room -= 1
      const text = raw.slice(1, 1 + MOST_LINE_CHARS)
      // Each side keeps its own colour state: a comment opened in removed lines does not colour the added ones.
      const side = m === '-' ? before : after
      const coloured = colourLine(text, kind, side.state)
      side.state = coloured.state
      if (m === ' ') before.state = coloured.state
      hunk.lines.push({ m, o: m === '+' ? null : o, n: m === '-' ? null : n, t: coloured.pieces })
      if (m !== '+') o += 1
      if (m !== '-') n += 1
    }
    files.push(file)
  }
  return { files, cut }
}

/** The change a trip would land, read with git: `{ files, cut, commits }`, or null when there is nothing to read. */
export async function tripDiff(work = {}) {
  const { folder, main, commit } = work
  if (!(typeof folder === 'string' && isAbsolute(folder) && SAFE_REF.test(main || '') && COMMIT.test(commit || ''))) return null
  try {
    const range = `${main}...${commit}`
    const [patch, log] = await Promise.all([
      git(folder, [...DIFF, '--patch', '--end-of-options', range, '--']),
      git(folder, ['log', '--format=%h%x09%s', '-n30', '--end-of-options', `${main}..${commit}`, '--']),
    ])
    const commits = log.split('\n').filter(Boolean).map((line) => { const [sha, ...subject] = line.split('\t'); return { sha, subject: subject.join('\t') } })
    return { ...parseDiff(patch), commits }
  } catch {
    return null
  }
}

const STATE_WORDS = { passed: 'Passed', failed: 'Failed', working: 'Working', skipped: 'Not run', 'not-started': 'Not run yet', waiting: 'Next' }
const toneOf = (state) => (state === 'passed' ? 'good' : state === 'failed' ? 'bad' : state === 'working' ? 'warn' : '')

/** One trip's look before landing: the work, the diff, the checks, and what the reviewer may do now. */
export async function reviewOf(tripId, options) {
  if (!tripId) throw new EngineError(400, 'Say which trip')
  const work = await call(`/trips/${encodeURIComponent(tripId)}/work`, options)
  const diff = work.commit ? await tripDiff(work) : null
  const files = diff?.files || []
  return {
    tripId: work.tripId, status: work.status, title: work.title, job: work.job, jobId: work.jobId, commit: work.commit, main: work.main, brief: work.brief,
    checks: work.checks.map((c) => ({ ...c, stateWords: STATE_WORDS[c.state] || c.state, tone: toneOf(c.state) })),
    commits: diff?.commits || [], files, cut: Boolean(diff?.cut),
    totals: { files: files.length, added: files.reduce((s, f) => s + f.added, 0), removed: files.reduce((s, f) => s + f.removed, 0) },
    unreadable: Boolean(work.commit && !diff),
    gate: work.gate,
    // Approve, send back and reject answer the trip's gate; with no gate waiting the look is read-only.
    can: { approve: Boolean(work.gate), back: Boolean(work.gate), stop: Boolean(work.gate) },
  }
}

/** The look as the phone's view blocks (src/ownView.ts): the totals, the brief, the checks, then the diff. */
export function reviewBlocks(review) {
  const blocks = []
  const head = review.commit ? `${review.commit.slice(0, 10)} into ${review.main}` : 'No commit yet'
  blocks.push({ kind: 'tiles', items: [
    { label: 'Files', value: String(review.totals.files) },
    { label: 'Added', value: `+${review.totals.added}`, tone: 'good' },
    { label: 'Taken out', value: `-${review.totals.removed}`, tone: review.totals.removed ? 'bad' : '' },
  ] })
  if (review.gate) blocks.push({ kind: 'text', text: review.gate.landReview ? `Waits for your look: ${head}.` : `Waits for you at "${review.gate.title}": ${head}.`, tone: 'warn' })
  else blocks.push({ kind: 'text', text: `${head}. Nothing waits for an answer now.`, quiet: true })
  if (review.checks.length) blocks.push({ kind: 'rows', title: 'Tests and checks', items: review.checks.map((c) => ({ title: c.title, detail: (c.state === 'failed' ? c.findings : c.summary || c.verdict).split('\n')[0].slice(0, 160), right: c.stateWords, tone: c.tone })) })
  if (review.brief) blocks.push({ kind: 'fold', title: 'The brief', blocks: [{ kind: 'text', text: review.brief.slice(0, 4000) }] })
  if (review.commits.length > 1) blocks.push({ kind: 'fold', title: `${review.commits.length} commits`, blocks: [{ kind: 'list', items: review.commits.map((c) => `${c.sha} ${c.subject}`) }] })
  if (review.unreadable) blocks.push({ kind: 'text', text: 'The change could not be read from the project\'s folder.', tone: 'bad' })
  else if (review.files.length) blocks.push({ kind: 'diff', title: 'The change', files: review.files, cut: review.cut })
  return { title: review.job || 'Change', note: review.title, blocks }
}

/**
 * The reviewer's answer: approve (it lands), back (to the step that made it, with the note and the line comments as
 * its next brief), or stop (rejected: the request stops, nothing is merged).
 */
export async function reviewAct(tripId, { action, note = '', comments = [] } = {}, options) {
  if (!tripId) throw new EngineError(400, 'Say which trip')
  if (!ACTIONS.has(action)) throw new EngineError(400, 'Approve and land, send back, or reject')
  const list = (Array.isArray(comments) ? comments : []).slice(0, MOST_COMMENTS).map((c) => ({
    path: String(c?.path || '').slice(0, 300), line: Number.isInteger(Number(c?.line)) ? Number(c.line) : 0, side: c?.side === 'old' ? 'old' : 'new', text: String(c?.text || '').slice(0, 2000),
  })).filter((c) => c.path && c.text.trim())
  const said = String(note || '').slice(0, 4000)
  if (action === 'back' && !said.trim() && !list.length) throw new EngineError(400, 'Say what to change: a note or a comment on a line')
  const work = action === 'back' ? await call(`/trips/${encodeURIComponent(tripId)}/work`, options) : null
  await call(`/trips/${encodeURIComponent(tripId)}/gate`, { ...options, method: 'POST', body: { action, note: said, ...(work?.gate?.backTo ? { to: work.gate.backTo } : {}), ...(list.length ? { comments: list } : {}) } })
  return reviewOf(tripId, options)
}
