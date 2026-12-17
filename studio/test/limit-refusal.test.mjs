/**
 * How a paid AI's limit refusal is read: which AI, and when the job may run again (limit-refusal.mjs), and what the
 * owner reads of it (crew.mjs plainError). Times are this computer's local time, as the tools write them.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { LIMIT_RETRY_MS, LONGEST_LIMIT_WAIT_MS, aiNamed, limitRefusal, refusedUntil, resetTimeOf, retryAfterLimit } from '../server/engine/limit-refusal.mjs'
import { plainError } from '../server/lib/crew.mjs'

const CODEX = "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 9:13 PM."
const CLAUDE = "You've hit your limit · resets 5pm (Europe/Lisbon)"
const GEMINI = 'Quota exceeded for this model: RESOURCE_EXHAUSTED'
const at = (d, h, m = 0) => new Date(2026, 10, d, h, m).getTime()

test('each paid AI\'s limit words are a limit refusal naming that AI; a free tool, a rate limit and other errors are not', () => {
  assert.deepEqual(limitRefusal(CODEX, 'codex_local'), { ai: 'Codex' })
  assert.deepEqual(limitRefusal(CLAUDE, 'claude_local'), { ai: 'Claude' })
  assert.deepEqual(limitRefusal('Claude AI usage limit reached', 'claude_local'), { ai: 'Claude' })
  assert.deepEqual(limitRefusal('You have reached your weekly limit', 'claude_local'), { ai: 'Claude' })
  assert.deepEqual(limitRefusal(GEMINI, 'gemini_local'), { ai: 'Gemini' })
  assert.deepEqual(limitRefusal('Antigravity: quota reached for every model', 'gemini_local'), { ai: 'Gemini' })
  // The words win over the tool: a Codex message read on a bot the crew moved is still Codex's.
  assert.equal(aiNamed(CODEX, 'claude_local'), 'Codex')
  assert.equal(limitRefusal(CODEX, 'opencode_local'), null, 'a free tool is never read as a paid limit')
  assert.equal(limitRefusal('429 Too Many Requests: rate limit exceeded', 'claude_local'), null)
  assert.equal(limitRefusal('Something broke', 'codex_local'), null)
})

test('the reset is read from the words as the next such local time, else the bot\'s own wait, else half an hour, at most eight days on', () => {
  const now = at(12, 20)
  assert.equal(resetTimeOf(CODEX, now), at(12, 21, 13))
  assert.equal(resetTimeOf(CODEX, at(12, 22)), at(13, 21, 13), 'past today: tomorrow')
  assert.equal(resetTimeOf(CLAUDE, now), at(13, 17))
  assert.equal(resetTimeOf('resets 17:00', at(12, 9)), at(12, 17))
  assert.equal(resetTimeOf('Your limit resets at 6am', now), at(13, 6))
  assert.equal(resetTimeOf('try again at Nov 14th, 2026 9:13 PM', now), at(14, 21, 13))
  assert.equal(resetTimeOf("You've hit your weekly limit · resets Nov 15, 5pm", now), at(15, 17))
  assert.equal(resetTimeOf('try again in 2 hours', now), now + 2 * 3_600_000)
  assert.equal(resetTimeOf('quota resets after 45m', now), now + 45 * 60_000)
  assert.equal(resetTimeOf('try again in 1 day 3 hours', now), now + 27 * 3_600_000)
  assert.equal(resetTimeOf('RESOURCE_EXHAUSTED', now), null)
  assert.equal(retryAfterLimit(CODEX, { now }), at(12, 21, 13))
  assert.equal(retryAfterLimit(GEMINI, { now, waitUntil: new Date(at(12, 23)).toISOString() }), at(12, 23), 'the bot\'s own wait')
  assert.equal(retryAfterLimit(GEMINI, { now, waitUntil: new Date(at(12, 19)).toISOString() }), now + LIMIT_RETRY_MS, 'a wait already over is not used')
  assert.equal(retryAfterLimit(GEMINI, { now }), now + LIMIT_RETRY_MS)
  assert.equal(retryAfterLimit('try again in 30 days', { now }), now + LONGEST_LIMIT_WAIT_MS)
})

test('the owner reads which AI\'s limit ran out, and when it resets', () => {
  assert.equal(plainError(CODEX), "Codex's limit ran out (it resets 9:13 PM)")
  assert.equal(plainError(CLAUDE), "Claude's limit ran out (it resets 5pm)")
  assert.equal(plainError(GEMINI), "Gemini's limit ran out")
  assert.equal(plainError('Too many requests'), "A free model's limit was reached")
})

test('a refusal that named its reset holds the bot until then; a guess, a moved bot or a past time holds nothing', () => {
  const at = new Date(2026, 10, 12, 20, 0).getTime()
  const codex = { adapterType: 'codex_local' }
  const run = { errorCode: 'provider_quota', error: "You've hit your usage limit. Visit https://chatgpt.com/settings/usage or try again at 9:13 PM.", createdAt: new Date(at).toISOString() }
  const reset = new Date(2026, 10, 12, 21, 13).getTime()
  assert.equal(refusedUntil(run, codex, at + 60_000), reset)
  assert.equal(refusedUntil(run, codex, reset + 1), null, 'past the reset')
  assert.equal(refusedUntil({ ...run, error: "You've hit your usage limit." }, codex, at + 60_000), null, 'no time named: not a reason to hold other jobs')
  assert.equal(refusedUntil(run, { adapterType: 'gemini_local' }, at + 60_000), null, 'the bot moved to another AI')
  assert.equal(refusedUntil({ ...run, errorCode: 'adapter_failed' }, codex, at + 60_000), null)
  assert.equal(refusedUntil(undefined, codex, at), null)
})
