/** The Work list in words (src/workList.ts): its tabs, a row's chip, what an empty tab says, "last touched", and the tab an older pile opens. */
import assert from 'node:assert/strict'
import { DONE_PERIODS, STAGE, WORK_PAGE, WORK_TABS, emptyWords, moreWords, shortAgo, tabOfPile, workChip, workNote } from '../src/workList.ts'

// The same seven tabs, in the same order and words, as the door and the PC page.
assert.deepEqual(WORK_TABS, [['running', 'Running now'], ['next', 'Up next'], ['blocked', 'Blocked'], ['backlog', 'Backlog'], ['done', 'Done'], ['cancelled', 'Cancelled'], ['all', 'All']])
assert.deepEqual(DONE_PERIODS, [['today', 'Today'], ['week', '7 days'], ['ever', 'All time']])
assert.equal(WORK_PAGE, 40)

// A chip says the pill when the row has one, else its stage; the tone is the kind of state.
const chip = (stage, more = {}) => workChip({ tab: 'running', stage, pill: '', ...more })
assert.deepEqual(chip('queued', { tab: 'next' }), ['Waiting', 'quiet'])
assert.deepEqual(chip('build'), ['Building', 'good'])
assert.deepEqual(chip('check'), ['Checking', 'info'])
assert.deepEqual(chip('ruling'), ['Checking', 'info'])
assert.deepEqual(chip('ruled'), ['Ruling', 'info'])
assert.deepEqual(chip('blocked', { tab: 'blocked' }), ['Blocked', 'bad'])
assert.deepEqual(chip('fix', { tab: 'blocked' }), ['Failed its check', 'bad'])
assert.deepEqual(chip('ruling', { tab: 'blocked', pill: 'waits' }), ['Waits for you', 'yours'], 'the pill wins over the stage')
assert.deepEqual(chip('passed', { tab: 'done' }), ['To merge', 'warn'])
assert.deepEqual(chip('built', { tab: 'done' }), ['Built', 'good'])
assert.deepEqual(chip('merged', { tab: 'done' }), ['Merged', 'good'])
assert.deepEqual(chip('pushed', { tab: 'done' }), ['Pushed', 'good'])
assert.deepEqual(chip('kept', { tab: 'done' }), ['Kept here', 'good'])
assert.deepEqual(chip('done', { tab: 'done' }), ['Done', 'good'])
assert.deepEqual(chip('replaced', { tab: 'done' }), ['Replaced', 'quiet'])
assert.deepEqual(chip('stopped', { tab: 'cancelled' }), ['Cancelled', 'quiet'])
// Work nobody has been given yet says Backlog, not Waiting.
assert.deepEqual(chip('queued', { tab: 'backlog' }), ['Backlog', 'quiet'])
assert.deepEqual(chip('build', { tab: 'backlog' }), ['Building', 'good'], 'only waiting work is said to be in the backlog')
// A stage the app has no word for keeps its own, quietly; a row with none is open.
assert.deepEqual(chip('teleporting'), ['teleporting', 'quiet'])
assert.deepEqual(chip(''), ['Open', 'quiet'])
for (const [word, tone] of Object.values(STAGE)) {
  assert.ok(word && ['quiet', 'good', 'info', 'warn', 'bad', 'yours'].includes(tone), `${word} has a tone the app draws`)
}

// The note names the bot by its first name, wherever it stands in it.
assert.equal(workNote({ bot: 'Claude Builder', note: 'Claude Builder: Lead is checking it' }), 'Claude: Lead is checking it')
assert.equal(workNote({ bot: 'Checker', note: 'Checker is checking it' }), 'Checker is checking it')
assert.equal(workNote({ bot: '', note: 'No bot is on it yet' }), 'No bot is on it yet')
assert.equal(workNote({ bot: 'Builder', note: '' }), '')

// Each tab says in its own words that it is empty; Done says it for the period looked at.
assert.equal(emptyWords('running', 'week', false), 'No bot is working on anything right now.')
assert.equal(emptyWords('next', 'week', false), 'Nothing waits to start.')
assert.equal(emptyWords('blocked', 'week', false), 'Nothing is blocked.')
assert.equal(emptyWords('backlog', 'week', false), 'The backlog is empty.')
assert.equal(emptyWords('cancelled', 'week', false), 'Nothing was cancelled.')
assert.equal(emptyWords('all', 'week', false), 'No work yet. Give the crew a job.')
assert.equal(emptyWords('done', 'today', false), 'Nothing was finished today.')
assert.equal(emptyWords('done', 'week', false), 'Nothing was finished in the last 7 days.')
assert.equal(emptyWords('done', 'ever', false), 'Nothing is finished yet.')
// With a filter on, the filter is the reason.
assert.equal(emptyWords('blocked', 'week', true), 'No work matches these filters in this tab.')
assert.equal(emptyWords('all', 'week', true), 'No work matches these filters.')

// Last touched, short: now, minutes, hours up to two days, days up to a month, then a date.
const now = Date.UTC(2026, 5, 15, 12, 0, 0)
const min = 60_000
assert.equal(shortAgo(0, now), '')
assert.equal(shortAgo(null, now), '')
assert.equal(shortAgo(now - 20_000, now), 'now')
assert.equal(shortAgo(now + 5 * min, now), 'now', 'a clock a little ahead is now, not a minus')
assert.equal(shortAgo(now - 12 * min, now), '12 min')
assert.equal(shortAgo(now - 59 * min, now), '59 min')
assert.equal(shortAgo(now - 3 * 60 * min, now), '3 h')
assert.equal(shortAgo(now - 47 * 60 * min, now), '47 h')
assert.equal(shortAgo(now - 4 * 1440 * min, now), '4 d')
assert.equal(shortAgo(now - 29 * 1440 * min, now), '29 d')
const date = shortAgo(now - 45 * 1440 * min, now)
assert.ok(/\d/.test(date) && !/\bd$/.test(date) && !/2026/.test(date), `a month back is a date with no year: ${date}`)
assert.ok(/2025/.test(shortAgo(now - 320 * 1440 * min, now)), 'far back, the date says its year')

// "Show more" asks for the next 40, or for what is left.
assert.equal(moreWords(40, 200), 'Show 40 more')
assert.equal(moreWords(80, 93), 'Show 13 more')

// A link made for an older pile lands on the tab that holds the same work.
assert.deepEqual(tabOfPile('inhand'), { tab: 'running' })
assert.deepEqual(tabOfPile('active'), { tab: 'running' })
assert.deepEqual(tabOfPile('waiting'), { tab: 'next' })
assert.deepEqual(tabOfPile('blocked'), { tab: 'blocked' })
assert.deepEqual(tabOfPile('backlog'), { tab: 'backlog' })
assert.deepEqual(tabOfPile('today'), { tab: 'done', period: 'today' })
assert.deepEqual(tabOfPile('done'), { tab: 'done' })
assert.deepEqual(tabOfPile('cancelled'), { tab: 'cancelled' })
assert.deepEqual(tabOfPile('all'), { tab: 'all' })
assert.deepEqual(tabOfPile(undefined), { tab: 'running' })

console.log('work list: ok')
