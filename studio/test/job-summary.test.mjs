import test from 'node:test'
import assert from 'node:assert/strict'
import { firstSentences, jobSummary, outcomeOf, paragraphs, summaryLine, waitingOn, SUMMARY_CHARS } from '../server/lib/job-summary.mjs'

const bot = (text, from = 'Builder', at = '2026-12-01T10:00:00Z') => ({ kind: 'bot', from, text, at })

test('the Summary line a bot wrote is the summary, whatever it is dressed in', () => {
  assert.equal(summaryLine('Summary: Search now finds a product by any word in its name. All 22 tests pass.\n\nWhat changed: ...'), 'Search now finds a product by any word in its name. All 22 tests pass.')
  assert.equal(summaryLine('**Summary:** The widget shows the next high and low tide.'), 'The widget shows the next high and low tide.')
  assert.equal(summaryLine('- summary: one page instead of three'), 'one page instead of three')
  assert.equal(summaryLine('Some words first.\n\nSummary: The receipt is sent by email\nafter every order.\n\nMore below.'), 'The receipt is sent by email after every order.')
  // At most two sentences, however many were written.
  assert.equal(summaryLine('Summary: One. Two. Three. Four.'), 'One. Two.')
  // Markdown inside it is taken off.
  assert.equal(summaryLine('Summary: Built on `shop-search`, see [the notes](https://example.com/notes).'), 'Built on shop-search, see the notes.')
})

test('a heading that says only Summary gives the paragraph under it', () => {
  const report = '# Tide reader\n\n## Summary\n\nCreated `status.mjs`, a reader that measures the goal.\nIt runs in a second.\n\n## What changed\n\n- Added the file'
  assert.equal(summaryLine(report), 'Created status.mjs, a reader that measures the goal. It runs in a second.')
  assert.equal(summaryLine('**Summary**\nThe page loads in one request.'), 'The page loads in one request.')
})

test('a report with no summary has none, and a word like "summary" in a sentence is not one', () => {
  assert.equal(summaryLine('I wrote the summary page and its tests.'), '')
  assert.equal(summaryLine('```\nSummary: this is inside code\n```\nDone.'), '')
  assert.equal(summaryLine(''), '')
  assert.equal(summaryLine(null), '')
})

test('a report as prose: code, headings, tables, rules and the closing lines are left out', () => {
  const report = '# Title\n\nBuilt the **search** with `fuse`.\n\n```sh\nnpm test\n```\n\n| a | b |\n|---|---|\n\n- First point\n- [x] Second point\n\n> A quote\n\n---\n\nOUTCOME: MET\nCHANGE: SMALL\nCOMMIT: abc123 on job-1'
  assert.deepEqual(paragraphs(report), ['Built the search with fuse.', 'First point', 'Second point', 'A quote'])
})

test('the first sentences: two at most, whole, and never longer than the limit', () => {
  assert.equal(firstSentences('It works. It is tested. It is merged.'), 'It works. It is tested.')
  assert.equal(firstSentences('Version v1.2 is out, e.g. for the shop.'), 'Version v1.2 is out, e.g. for the shop.')
  assert.equal(firstSentences(''), '')
  const long = `${'word '.repeat(120)}end.`
  const cut = firstSentences(long)
  assert.ok(cut.length <= SUMMARY_CHARS, `${cut.length} characters`)
  assert.match(cut, /…$/)
  // A second sentence that would run past the limit is left off, not cut in half.
  assert.equal(firstSentences(`Short one. A ${'long '.repeat(SUMMARY_CHARS / 5)}one.`), 'Short one.')
})

test('the outcome is read from the closing lines', () => {
  assert.equal(outcomeOf('Words.\n\nOUTCOME: MET\nCHANGE: SMALL'), 'met')
  assert.equal(outcomeOf('OUTCOME: NOT MET'), 'not met')
  assert.equal(outcomeOf('outcome: report only'), 'report only')
  assert.equal(outcomeOf('## OUTCOME: PASS\n\nRan it with 0, 1 and 400 orders.'), 'pass', 'a checker writes its verdict as a heading')
  assert.equal(outcomeOf('## OUTCOME: FAIL\n\nBLOCKING: an empty screen.'), 'fail')
  assert.equal(outcomeOf('The outcome was fine.'), '')
})

test('what a job waits on: the owner\'s answer first, then the jobs that block it, then the owner\'s look', () => {
  assert.equal(waitingOn({ status: 'in_review', questions: [{ title: 'How should a buyer pay?' }] }), 'Waiting on your answer: How should a buyer pay?')
  assert.equal(waitingOn({ questions: [{ title: 'One?' }, { title: 'Two?' }, { title: 'Three?' }] }), 'Waiting on your answer: One?, and 2 more')
  assert.equal(waitingOn({ status: 'blocked', blockedBy: [{ ref: 'HAR-18', title: 'Order history', status: 'todo' }] }), 'Waiting on HAR-18 Order history')
  assert.equal(waitingOn({ status: 'blocked', blockedBy: [{ ref: 'A-1', title: 'One', status: 'done' }, { ref: 'A-2', title: 'Two', status: 'in_progress' }] }), 'Waiting on A-2 Two', 'a job that is done blocks nothing')
  assert.equal(waitingOn({ status: 'blocked', blockedBy: [1, 2, 3].map((n) => ({ ref: `A-${n}`, title: 'x', status: 'todo' })) }), 'Waiting on A-1 x and A-2 x, and 1 more')
  assert.equal(waitingOn({ status: 'in_review' }), 'Waiting on you to look at it')
  assert.equal(waitingOn({ status: 'in_progress' }), '')
  assert.equal(waitingOn({ status: 'done', blockedBy: [{ ref: 'A-1', title: 'x', status: 'todo' }] }), '', 'a finished job waits on nothing')
})

test('a job\'s summary: the bot\'s own line, who wrote it and when', () => {
  const s = jobSummary({ status: 'done', comments: [
    bot('Summary: Search finds a product by any word. 22 tests pass.\n\nDetails follow.\n\nOUTCOME: MET', 'Claude Builder', '2026-12-02T08:00:00Z'),
    { kind: 'you', from: 'You', text: 'Summary: this is the owner, not a report', at: '2026-12-01T08:00:00Z' },
  ] })
  assert.deepEqual(s, { text: 'Search finds a product by any word. 22 tests pass.', from: 'Claude Builder', at: '2026-12-02T08:00:00Z', written: true, outcome: 'met', waiting: '' })
})

test('an older job with no Summary line falls back to the start of its latest report', () => {
  const s = jobSummary({ status: 'done', comments: [bot('## Tide reader\n\nCreated `status.mjs`, a script that measures the goal. It runs in a second. It needs no network.\n\nOUTCOME: MET')] })
  assert.equal(s.text, 'Created status.mjs, a script that measures the goal. It runs in a second.')
  assert.equal(s.written, false)
  assert.equal(s.outcome, 'met')
})

test('a short later note does not hide the summary under it; a full later report does', () => {
  const summary = bot('Summary: The checkout is one page now.\n\nMore.', 'Builder', '2026-12-01T09:00:00Z')
  const note = jobSummary({ comments: [bot('On it again.', 'Checker', '2026-12-01T10:00:00Z'), summary] })
  assert.equal(note.text, 'The checkout is one page now.')
  assert.equal(note.from, 'Builder')
  const full = bot(`The check failed. ${'It failed on the empty cart, where the total is not drawn at all. '.repeat(8)}`, 'Checker', '2026-12-01T11:00:00Z')
  const failed = jobSummary({ comments: [full, summary] })
  assert.match(failed.text, /^The check failed\./)
  assert.equal(failed.from, 'Checker')
  assert.equal(failed.written, false)
})

test('notes from scripts and the engine are not reports, and a job nobody reported on has no summary', () => {
  const s = jobSummary({ status: 'blocked', blockedBy: [{ ref: 'HAR-9', title: 'Search', status: 'in_progress' }], comments: [
    { kind: 'note', from: 'review-guard', text: 'Sent back to you, round 1 of 2.', at: '2026-12-01T10:00:00Z' },
    bot('## Workspace Ready\n\nFolder: /x', 'Builder'),
  ] })
  assert.deepEqual(s, { text: '', from: '', at: null, written: false, outcome: '', waiting: 'Waiting on HAR-9 Search' })
  assert.deepEqual(jobSummary(), { text: '', from: '', at: null, written: false, outcome: '', waiting: '' })
})
