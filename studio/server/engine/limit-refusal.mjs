/**
 * A run a paid AI (Claude, Codex, Gemini) refused because its limit is used up. The run is booked with its own code
 * (PROVIDER_QUOTA) and leaves one wake that waits until the limit resets (runner.mjs), so the job starts again by
 * itself instead of sitting until someone notices. The crew's fallback.py reads the same code to move bots to a backup.
 *
 * Free models are not read here: a free run that found no model has its own code (NO_FREE_MODEL) and its own rest.
 */

/** The paid tools, and the word for each AI. */
const PAID = { claude_local: 'Claude', codex_local: 'Codex', gemini_local: 'Gemini' }

/** What each paid tool says when its limit is used up. A rate limit (429, "too many requests") passes in seconds and is not one. */
const LIMIT_SIGN = /hit your (?:usage |weekly |session |daily )?limit|usage limit|weekly limit|session limit|usage_limit_reached|quota (?:reached|exceeded|exhausted)|exceeded your (?:current )?quota|RESOURCE_EXHAUSTED|out of (?:its |your )?(?:usage )?limit/i

/** Without a reset time in the message or on the bot, the job is tried again this long after the refusal. */
export const LIMIT_RETRY_MS = 30 * 60_000
/** A reset further off than this is read as a mistake, and this is waited instead. */
export const LONGEST_LIMIT_WAIT_MS = 8 * 24 * 3_600_000
/** A run refused for its limit is started again by itself at most this many times in a row on one job. */
export const MOST_LIMIT_RETRIES = 6

/** Which AI the words name, else the tool's own AI; '' for a free or unknown tool. */
export function aiNamed(text, adapterType = '') {
  const t = String(text || '')
  if (/chatgpt\.com|\bcodex\b|openai/i.test(t)) return 'Codex'
  if (/gemini|antigravity|RESOURCE_EXHAUSTED|googleapis/i.test(t)) return 'Gemini'
  if (/\bclaude\b|anthropic/i.test(t)) return 'Claude'
  return PAID[adapterType] || ''
}

/** True when the words say a paid AI's limit is used up. */
export const isLimitText = (text) => LIMIT_SIGN.test(String(text || ''))

/** `{ ai }` when a run of this tool was refused for its AI's limit, else null. Never for a free tool. */
export function limitRefusal(text, adapterType) {
  if (!PAID[adapterType] || !isLimitText(text)) return null
  return { ai: aiNamed(text, adapterType) }
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const UNIT_MS = { d: 86_400_000, h: 3_600_000, m: 60_000 }

/** The clock time of day in `h`, `min`, `ampm` as 24-hour numbers, or null when it is not a time. */
function hourOf(h, min, ampm) {
  let hour = Number(h)
  const minute = min === undefined ? 0 : Number(min)
  if (!Number.isInteger(hour) || minute > 59) return null
  if (ampm) {
    if (hour < 1 || hour > 12) return null
    hour = (hour % 12) + (/p/i.test(ampm) ? 12 : 0)
  } else if (hour > 23) return null
  return { hour, minute }
}

/**
 * When the words say the limit resets, as a time after `now` (ms), or null. Read in this computer's local time:
 * "try again at 9:13 PM", "try again at Dec 18th, 2026 9:13 PM", "resets 5pm", "resets 17:00", "resets Dec 18, 5pm",
 * "in 2 hours", "after 45m", "in 1 day 3 hours". A time of day alone is the next such time after now.
 */
export function resetTimeOf(text, now = Date.now()) {
  const t = String(text || '')
  const at = /(?:try again|resets?|available again|back)\s+(?:at\s+|on\s+)?(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:(\d{4}),?\s+)?(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?(?![\d:])/i.exec(t)
  if (at && (at[5] !== undefined || at[6] || at[1] || /try again at|resets? at/i.test(at[0]))) {
    const clock = hourOf(at[4], at[5], at[6])
    const month = at[1] ? MONTHS.indexOf(at[1].toLowerCase()) : -1
    if (clock && (!at[1] || month >= 0)) {
      const today = new Date(now)
      if (month >= 0) {
        let year = at[3] ? Number(at[3]) : today.getFullYear()
        let when = new Date(year, month, Number(at[2]), clock.hour, clock.minute).getTime()
        if (!at[3] && when <= now) when = new Date(year += 1, month, Number(at[2]), clock.hour, clock.minute).getTime()
        if (when > now) return when
      } else {
        let when = new Date(today.getFullYear(), today.getMonth(), today.getDate(), clock.hour, clock.minute).getTime()
        if (when <= now) when = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1, clock.hour, clock.minute).getTime()
        return when
      }
    }
  }
  const after = /\b(?:in|after)\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m)\b[\s,]*(?:and\s+)?)+)/i.exec(t)
  if (after) {
    let ms = 0
    for (const [, n, unit] of after[1].matchAll(/(\d+)\s*([a-z]+)/gi)) ms += Number(n) * UNIT_MS[unit[0].toLowerCase()]
    if (ms > 0) return now + ms
  }
  return null
}

/** When a refused job may run again: the reset in the words, else the bot's own limit wait if later, else half an hour; at most eight days on. */
export function retryAfterLimit(text, { now = Date.now(), waitUntil = null } = {}) {
  const said = resetTimeOf(text, now)
  const own = Date.parse(waitUntil || '')
  const when = said ?? (Number.isFinite(own) && own > now ? own : now + LIMIT_RETRY_MS)
  return Math.min(when, now + LONGEST_LIMIT_WAIT_MS)
}

/**
 * When the bot's newest ended run was refused for its AI's limit with a reset time still ahead, that time (ms), else null.
 * Any other job woken for the bot before then would be refused the same way: NGE-8890 started and failed six times in
 * a day on "try again at 6:06 AM" because a scan, a retry and a send-back each woke it. Only a reset the message names
 * counts (a guess of half an hour is not a reason to hold other jobs), and only when the bot is still on that AI.
 * `run` is the bot's newest ended run: `{ errorCode, error, createdAt }`.
 */
export function refusedUntil(run, agent, now = Date.now()) {
  if (!run || run.errorCode !== 'provider_quota' || !PAID[agent?.adapterType]) return null
  if (aiNamed(run.error, agent.adapterType) !== aiNamed('', agent.adapterType)) return null // moved to another AI since
  // A time of day is read from when the run began: a refusal comes in seconds, and this is the clock the engine woke by.
  const began = Date.parse(run.createdAt || run.finishedAt || '')
  const base = Number.isFinite(began) ? began : now
  const when = resetTimeOf(run.error, base)
  return when && when > now && when <= base + LONGEST_LIMIT_WAIT_MS ? when : null
}

/** A time as the owner reads it: "21:13" today or within the day, else "Fri 18 Dec 21:13". */
export function clockOf(ms, now = Date.now()) {
  const time = new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  if (ms - now < 20 * 3_600_000) return time
  return `${new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`
}

/** What a held wake says: "Codex is out of its limit: this job runs again at 21:13". */
export const limitWaitLine = (ai, until, now) => `${ai || 'Its AI'} is out of its limit: this job runs again at ${clockOf(until, now)}`
