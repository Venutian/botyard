/**
 * Whether a product's changes since the version that is live are worth a release (docs/launch.md): a new or changed
 * price, paywall, trial or in-app purchase, a user-facing feature, store listing words or images that come with a
 * stated goal, a fix for a crash or a store rejection, or the owner asking for it. Everything else is small, and
 * small changes wait and ship with the next worthwhile release.
 *
 * The rule is data (`release.worth` in the launch plan, read by readPlan), so the owner can read it and change it;
 * this file only runs it, with git for the commits and no model.
 */
import { execFileSync } from 'node:child_process'
import os from 'node:os'

const RECORD = '\u001e'
const UNIT = '\u001f'
const LIMIT = 200

/** The rule as it ships: what makes a change more than small, and what never does. */
export const DEFAULT_WORTH = {
  // A new or changed price, paywall, trial or in-app purchase: the app earns differently.
  money: { why: 'a new or changed price, paywall, trial or in-app purchase',
    paths: ['paywall', 'purchase', 'billing', 'subscription', 'entitlement', 'trial', 'pricing', 'store-product'],
    words: ['price', 'pricing', 'paywall', 'trial', 'in-app purchase', 'purchase', 'subscription', 'entitlement', 'iap', 'store product'] },
  // Store listing words or images, but only when a goal is stated: installs, conversion and such.
  goal: { why: 'store listing words or images with a stated goal',
    paths: ['store/', 'fastlane', 'feature-graphic'],
    words: ['installs', 'conversion', 'goal', 'revenue', 'retention', 'paying', 'score'] },
  // A user-facing feature: the commit's conventional type.
  feature: { why: 'a user-facing feature', types: ['feat'] },
  // A fix for a crash or a store rejection: the live version is broken for players or for the store.
  broken: { why: 'a fix for a crash or a store rejection', types: ['fix', 'hotfix', ''],
    words: ['crash', 'crashlytics', 'anr', 'rejection', 'rejected', 'frozen', 'blank screen', "won't open", 'cannot open', 'fails to open'] },
  // What never opens a release on its own: it ships with the next worthwhile one.
  small: { types: ['chore', 'docs', 'ci', 'perf', 'refactor', 'style', 'test', 'build', 'copy', 'deps'],
    assets: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'mp3', 'wav', 'ogg', 'm4a', 'ttf', 'otf', 'woff', 'woff2'] },
}

/** The rule for a plan: its own lists replace the shipped ones, clause by clause. */
export function worthRule(plan) {
  const said = plan?.release?.worth
  const out = { ...DEFAULT_WORTH }
  for (const [id, own] of Object.entries(said && typeof said === 'object' ? said : {})) {
    if (own && typeof own === 'object') out[id] = { ...DEFAULT_WORTH[id], ...own }
  }
  return out
}

const lower = (s) => String(s || '').toLowerCase()
const list = (v) => (Array.isArray(v) ? v.map(lower).filter(Boolean) : [])
const words = (v) => list(v).length ? list(v) : []
/** A word counts when it stands on its own in the text, so "price" is not found inside "sprised". */
const says = (text, said) => words(said).some((w) => new RegExp(`(^|[^a-z])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`).test(lower(text)))
const touches = (files, paths) => words(paths).some((p) => files.some((f) => lower(f).includes(p)))

/** The commit's conventional type ("feat", "fix", "chore"...), or '' when it has none. */
export function commitType(subject) {
  const m = lower(subject).match(/^([a-z]+)(\([^)]*\))?(!)?:\s+/)
  return m ? m[1] : ''
}

function expandTilde(s) {
  if (s === '~') return os.homedir()
  if (s.startsWith('~/')) return os.homedir() + s.slice(1)
  const m = s.match(/^~([^/]+)\/(.*)/)
  if (m) return os.homedir() + '/' + m[1] + '/' + m[2]
  return s
}

/**
 * The commits since the live version, oldest first: type, subject, body and the files each one touched. The list
 * reads the way the changes happened, so a waiting product names them in that order. Null when the repository
 * itself cannot be read, which is not the same as a readable repository with nothing in the range.
 */
export function sinceRange(folder, range = '') {
  const dir = expandTilde(String(folder || ''))
  const span = String(range || '').trim()
  const spec = span.includes('..') ? span : `${span || 'HEAD'}..HEAD`
  let out = ''
  try {
    out = execFileSync('git', ['-C', dir, 'log', '--reverse', '--no-merges', `--format=${RECORD}%H${UNIT}%s${UNIT}%b${UNIT}`, '--name-only', spec], { timeout: 20_000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).toString()
  } catch { return null }
  return out.split(RECORD).slice(1).map((record) => {
    const parts = record.split(UNIT)
    const files = parts.slice(3).join(UNIT).split('\n').map((f) => f.trim()).filter(Boolean)
    const subject = (parts[1] || '').trim()
    return { sha: (parts[0] || '').trim().slice(0, 12), subject, body: (parts[2] || '').trim(), files, type: commitType(subject) }
  }).filter((c) => c.sha)
}

/** One verdict over a parsed range: worthwhile with its reason, or the small changes that wait. */
export function worthRange(commits, { rule = DEFAULT_WORTH, needs = '', ask = '' } = {}) {
  const goalWords = [...list(rule.goal?.words), ...list(String(needs || '').split(','))]
  const hits = []
  const small = []
  for (const c of commits || []) {
    const text = `${c.subject}\n${c.body}`
    const onlyArt = c.files.length && c.files.every((f) => list(rule.small?.assets).includes(f.split('.').pop() || ''))
    // The order worthOf comments: money, a stated goal in the store notes, art on its own, then the types.
    const why = touches(c.files, rule.money?.paths) || says(text, rule.money?.words) ? 'money'
      : touches(c.files, rule.goal?.paths) && says(text, goalWords) ? 'goal'
      : onlyArt ? 'assets'
      : list(rule.feature?.types).includes(c.type) ? 'feature'
      : list(rule.broken?.types).includes(c.type) && says(text, rule.broken?.words) ? 'broken'
      : ''
    if (why && why !== 'assets') hits.push({ id: why, why: rule[why].why, subject: c.subject, sha: c.sha })
    else small.push({ subject: c.subject, sha: c.sha, type: c.type, files: c.files.slice(0, 8) })
  }
  const asked = String(ask || '').trim()
  const first = hits[0] || null
  return {
    worth: Boolean(first) || Boolean(asked),
    // A bare ask (the pressed button, `1`) is a flag; anything else is the owner's own words, which are shown.
    reason: asked ? `the owner asked for it${!/^(true|yes|\d+)$/i.test(asked) ? ` (${asked})` : ''}` : first ? `${first.why}` : '',
    asked, hits: hits.slice(0, 20), small: small.slice(0, LIMIT), commits: (commits || []).length, empty: !(commits || []).length,
  }
}

/**
 * A product's verdict: null when the plan says nowhere to read its changes from. The ask travels with the read, so
 * the caller's pressed button answers it and the product's own standing ask in the plan is the fallback.
 */
export function worthOf(product, { rule = DEFAULT_WORTH, ask = '' } = {}) {
  const since = product?.since
  if (!since?.folder) return null
  const dir = expandTilde(String(since.folder))
  // The one read decides both: a repository that cannot be read is not the same as one with nothing in the range.
  const commits = sinceRange(dir, since.range)
  const verdict = worthRange(commits || [], { rule, needs: product.needs, ask: ask || product.ask })
  return commits === null ? { ...verdict, worth: false, reason: '', readable: false } : verdict
}

/** The one line the page and the release card show, with the small changes it counted. */
export const worthText = (v) => !v
  ? ''
  : v.readable === false ? 'Not known: its repository cannot be read, so what changed since the live version is not read'
  : v.worth
  ? `Worth releasing: ${v.reason}`
  : v.empty ? 'Nothing has changed since the live version'
  : `Waiting: ${v.small.length} small ${v.small.length === 1 ? 'change' : 'changes'}${v.small.length ? ` (${v.small.map((c) => c.subject).join('; ')})` : ''}, ships with the next worthwhile release`