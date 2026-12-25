/**
 * A script step that says "not now" instead of "no".
 *
 * A step's script may fail for a reason that is not in the work: the landing step finds the project's folder on
 * another branch or with a changed file in the way, or main failing its own tests while the request asked to hold.
 * Taking the fail line then sends the work back to a builder who has nothing to fix. Such a script leaves `wait` in
 * its result (`{ "verdict": "fail", "wait": { "why": "folder", "files": [...] }, "findings": "..." }`), and the engine
 * tries the step again later as the same round: no line is taken and no round is used. When the waits are used up
 * the failure goes to the track's ruling step with the reason, never to the builder (docs/landing.md). A repository that
 * waits for the owner's yes is waited for as long as that takes: no ruling can give that yes.
 */

const iso = (now) => new Date(now).toISOString()
/** How often a step that waits is tried again, and how long between tries: 5, 10, 20, 30, 30 ... minutes, about three hours in all. */
export const WAIT_RULE = { attempts: 9, firstSec: 300, factor: 2, mostSec: 1800 }
const WHY = { folder: 'the project\'s folder is in the way', main: 'main fails its own check', repository: 'Botyard runs no git in the project\'s folder yet' }

/** The `wait` a script left, as it is kept with the try; null when it left none. */
export function waitOf(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const list = (value) => (Array.isArray(value) ? value.filter((v) => typeof v === 'string' && v).slice(0, 20).map((v) => v.slice(0, 300)) : [])
  return { why: WHY[raw.why] ? raw.why : 'other', files: list(raw.files), tests: list(raw.tests) }
}

/**
 * What to do with a failed try that asked to wait. `{ again: { attempt, notBefore, waitSec }, reason }` while it may
 * wait longer; `{ refused: { why }, note }` when its waits are used up, so the trip goes to its ruling step; null for a try
 * that did not ask to wait.
 */
export function stepWait(row, now, rule = WAIT_RULE) {
  const wait = row?.snapshot?.wait
  if (!wait || row.snapshot.verdict !== 'fail') return null
  const attempt = Number(row.attempt) || 1
  if (attempt >= rule.attempts && wait.why !== 'repository') return { refused: { why: wait.why }, note: `(Tried ${attempt} times. This is not in the work, so it is not sent back to its builder: this step decides.)` }
  const waitSec = Math.min(rule.mostSec, rule.firstSec * rule.factor ** (attempt - 1))
  const first = String(row.snapshot.findings || '').split('\n')[0].slice(0, 300)
  return {
    again: { attempt: attempt + 1, notBefore: iso(now + waitSec * 1000), waitSec },
    reason: `Waits, tried again in ${Math.round(waitSec / 60)} min: ${first || WHY[wait.why] || 'the step asked to wait'}`,
  }
}
