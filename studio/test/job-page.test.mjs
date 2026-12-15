import test from 'node:test'
import assert from 'node:assert/strict'
import { jobScreen } from '../src/ui/studio-work.js'
import { feedItemHtml, toolWords } from '../src/ui/run-feed.js'

const job = (more = {}) => ({
  id: 'j1', ref: 'HAR-8', title: 'Search', status: 'in_progress', priority: 'medium', bot: 'Builder', project: 'Harbour Shop', description: 'The brief.',
  children: [], documents: [], files: [], products: [],
  runs: [{ id: 'r1', bot: 'Builder', status: 'succeeded', state: 'Done', startedAt: '2026-12-01T09:00:00Z' }],
  comments: [{ id: 'c1', kind: 'bot', from: 'Builder', text: 'Summary: Search finds a product by any word.\n\nLonger report.', at: '2026-12-01T10:00:00Z' }],
  ...more,
})

test('a job page reads like a session: the summary first, the steps the bot took right under it, the rest folded below', () => {
  const page = jobScreen(job({ summary: { text: 'Search finds a product by any word.', from: 'Builder', at: '2026-12-01T10:00:00Z', written: true, outcome: 'met', waiting: '' } }), { line: null, steps: [] })
  const at = (words) => { const i = page.indexOf(words); assert.ok(i >= 0, `the page has "${words}"`); return i }
  assert.ok(at('class="job-summary') < at('data-part="job-feed"'), 'the summary is over the steps')
  assert.ok(at('data-part="job-feed"') < at('What was said'), 'the steps are over what was said')
  assert.ok(at('data-part="job-feed"') < at('The brief'), 'and over the brief')
  assert.ok(at('data-part="job-feed"') < at('<summary>Runs'), 'and over the runs')
  assert.match(page, /<p class="js-text ">Search finds a product by any word\.<\/p>/)
  assert.match(page, /Outcome met/)
  // What was said, the brief and the runs are folded: none of them is open when the page is drawn.
  assert.doesNotMatch(page, /<details[^>]*\sopen/)
  assert.doesNotMatch(page, /class="js-wait"/, 'a job that waits on nothing says nothing about waiting')
})

test('a job that waits says what on, and a summary that is only the start of a report says so', () => {
  const waits = jobScreen(job({ summary: { text: 'The receipt is built.', from: 'Builder', at: null, written: false, outcome: 'not met', waiting: 'Waiting on your answer: Which mail service?' } }), { line: null, steps: [] })
  assert.match(waits, /class="job-summary waits"/)
  assert.match(waits, /Waiting on your answer: Which mail service\?/)
  assert.match(waits, /Outcome not met/)
  assert.match(waits, /From the start of its last report/)
  // The map's own word for a blocked job stands in when the summary names nothing it waits on.
  const blocked = jobScreen(job({ summary: { text: '', waiting: '' } }), { line: { stage: 'blocked', note: 'Blocked: Builder cannot go on', steps: [] }, steps: [] })
  assert.match(blocked, /Blocked: Builder cannot go on/)
  assert.match(blocked, /Nothing has been reported on this job yet\./)
  assert.match(jobScreen(job({ runs: [], summary: undefined }), { line: null, steps: [] }), /No bot has started on this job yet\./)
})

test('a job whose start the free pace holds says so, as a wait and not as a failure', () => {
  const page = jobScreen(job({ run: null, waits: { for: 'pace', since: '2026-12-11T10:00:00Z', why: 'pacing the free allowance: 117 free starts today, 116 allowed by now' } }), { line: null, steps: [] })
  assert.match(page, /<small>Waits for the free pace, no run is spent: pacing the free allowance: 117 free starts today, 116 allowed by now<\/small>/)
  // The last run's failure is not shown in its place while the job only waits its turn.
  const after = jobScreen(job({ run: { live: false, why: 'Too Many Requests' }, waits: { for: 'pace', since: '2026-12-11T10:00:00Z', why: 'pacing' } }), { line: null, steps: [] })
  assert.doesNotMatch(after, /Too Many Requests/)
  // A job that waits after a run found no free model says that, not the pace.
  const resting = jobScreen(job({ run: { live: false, why: 'No free model answers now' }, waits: { for: 'model', since: '2026-12-11T10:00:00Z', why: 'no free model answered at 14:05 UTC; free runs of this kind wait until 14:15 UTC' } }), { line: null, steps: [] })
  assert.match(resting, /<small>Waits for a free model, no run is spent: no free model answered at 14:05 UTC; free runs of this kind wait until 14:15 UTC<\/small>/)
})

test('a job that found no free model says it is waiting, when Botyard asks again, and offers Retry now only then', () => {
  const run = { live: false, why: '' }
  const waiting = jobScreen(job({ run, waits: { for: 'model', why: 'No free model answered the last run', retryAt: '2026-12-11T14:15:00.000Z' } }), { line: null, steps: [] })
  assert.match(waiting, /class="state [^"]*">Waiting for a free model<\/span>/)
  assert.doesNotMatch(waiting, />Working</)
  assert.match(waiting, /Botyard asks again by itself from 14:15 UTC/)
  assert.match(waiting, /data-do="retry"[^>]*>Retry now</)
  // The cap is reached: it says so and still offers the button.
  const manual = jobScreen(job({ run, start: { state: 'none' }, waits: { for: 'model', why: 'No free model answered the last run', retry: 'manual' } }), { line: null, steps: [] })
  assert.match(manual, /class="state [^"]*">Waiting for a free model<\/span>/, 'with no wake left the job has no start, and still says waiting')
  assert.doesNotMatch(manual, /no run going/)
  assert.match(manual, /so it stopped asking\. Press Retry now/)
  assert.match(manual, /data-do="retry"/)
  // A run is live, or the job is done, or it only waits for the pace: no button.
  const live = jobScreen(job({ run: { live: true, why: '', bot: 'Builder' }, waits: { for: 'model', why: 'x', retryAt: '2026-12-11T14:15:00.000Z' } }), { line: null, steps: [] })
  assert.doesNotMatch(live, /data-do="retry"/)
  assert.match(live, />Working</)
  assert.doesNotMatch(jobScreen(job({ status: 'done', run, waits: { for: 'model', why: 'x', retryAt: '2026-12-11T14:15:00.000Z' } }), { line: null, steps: [] }), /data-do="retry"/)
  assert.doesNotMatch(jobScreen(job({ run, waits: { for: 'pace', since: '2026-12-11T10:00:00Z', why: 'pacing' } }), { line: null, steps: [] }), /data-do="retry"/)
})

test('a job whose run found no free model shows one line for each model asked, as text and not as markup', () => {
  const detail = ['acme/free-1 (provider Acme): rate limit, HTTP 429, "too many <b>requests</b>"; retry after 40 s; set aside; next tried: acme/free-2', 'acme/free-2 (provider Acme): no reply in 30 s; set aside; no more left to ask']
  const page = jobScreen(job({ run: { live: false, why: '', detail }, waits: { for: 'model', since: '2026-12-11T10:00:00Z', why: 'no free model answered at 14:05 UTC' } }), { line: null, steps: [] })
  assert.match(page, /<ul class="run-detail"><li>acme\/free-1 \(provider Acme\): rate limit, HTTP 429, &quot;too many &lt;b&gt;requests&lt;\/b&gt;&quot;; retry after 40 s; set aside; next tried: acme\/free-2<\/li><li>acme\/free-2 \(provider Acme\): no reply in 30 s/)
  assert.doesNotMatch(jobScreen(job({ run: { live: false, why: '' } }), { line: null, steps: [] }), /run-detail/)
})

test('a tool call is said the way a person would say it, whichever AI ran it', () => {
  assert.deepEqual(toolWords({ name: 'Bash', summary: 'npm test' }), ['Ran', 'npm test'])
  assert.deepEqual(toolWords({ name: 'run_shell_command', summary: 'git status' }), ['Ran', 'git status'])
  assert.deepEqual(toolWords({ name: 'Read', summary: 'src/x.js' }), ['Read', 'src/x.js'])
  assert.deepEqual(toolWords({ name: 'apply_patch', summary: 'src/x.js' }), ['Edited', 'src/x.js'])
  assert.deepEqual(toolWords({ name: 'Write', summary: 'notes.md' }), ['Wrote', 'notes.md'])
  assert.deepEqual(toolWords({ name: 'Grep', summary: 'jobSummary' }), ['Searched', 'jobSummary'])
  assert.deepEqual(toolWords({ name: 'TodoWrite', summary: '[{"content":"x"}]' }), ['Updated its plan', ''])
  // Still going, and looked at live: the word says so.
  assert.deepEqual(toolWords({ name: 'Bash', summary: 'npm test', state: 'running' }, { live: true }), ['Running', 'npm test'])
  // A tool it does not know keeps its own name.
  assert.deepEqual(toolWords({ name: 'tracker: find order', summary: '42' }), ['tracker: find order', '42'])
  const row = feedItemHtml({ kind: 'tool', name: 'Bash', summary: 'npm test', input: 'npm test', output: '22 pass', state: 'done' })
  assert.match(row, /<b>Ran<\/b><span class="sum">npm test<\/span>/)
  assert.match(row, /<h5>Input<\/h5>[\s\S]*<h5>Result<\/h5>/, 'it opens to what went in and what came out')
  assert.match(feedItemHtml({ kind: 'error', text: 'The model stopped answering' }), /class="error"/)
})
