/** A run's feed in words (src/runFeed.ts): what a tool call was, the key a step keeps, which steps show, and whose run a job reads out. */
import assert from 'node:assert/strict'
import { OUTCOME_WORDS, feedKeys, feedSays, firstLine, firstName, heldBack, shownRun, toolState, toolWords } from '../src/runFeed.ts'

// A tool is named by what it does, whatever its AI calls it.
assert.deepEqual(toolWords({ name: 'Bash', summary: 'npm test' }), ['Ran', 'npm test'])
assert.deepEqual(toolWords({ name: 'run_shell_command', summary: 'ls' }), ['Ran', 'ls'])
assert.deepEqual(toolWords({ name: 'Read', summary: 'src/x.js' }), ['Read', 'src/x.js'])
assert.deepEqual(toolWords({ name: 'apply_patch', summary: 'src/x.js' }), ['Edited', 'src/x.js'])
assert.deepEqual(toolWords({ name: 'Write', summary: 'notes.md' }), ['Wrote', 'notes.md'])
assert.deepEqual(toolWords({ name: 'Grep', summary: 'jobSummary' }), ['Searched', 'jobSummary'])
assert.deepEqual(toolWords({ name: 'WebFetch', summary: 'https://example.org' }), ['Fetched', 'https://example.org'])
assert.deepEqual(toolWords({ name: 'WebSearch', summary: 'tide tables' }), ['Searched the web for', 'tide tables'])
assert.deepEqual(toolWords({ name: 'Task', summary: 'check the saves' }), ['Asked a helper:', 'check the saves'])
assert.deepEqual(toolWords({ name: 'Skill', summary: 'botyard' }), ['Used the skill', 'botyard'])
assert.deepEqual(toolWords({ name: ' bash ', summary: 'npm test' }), ['Ran', 'npm test'], 'spaces round a name do not hide it')
// The plan a bot keeps has no one line worth showing.
assert.deepEqual(toolWords({ name: 'TodoWrite', summary: '3 items' }), ['Updated its plan', ''])
assert.deepEqual(toolWords({ name: 'update_plan', summary: 'x', state: 'running' }, true), ['Updating its plan', ''])
// A tool the app has no word for keeps its own name; one with no name at all is a tool.
assert.deepEqual(toolWords({ name: 'mcp__shop__orders', summary: 'last week' }), ['mcp__shop__orders', 'last week'])
assert.deepEqual(toolWords({}), ['Tool', ''])
assert.deepEqual(toolWords(null), ['Tool', ''])
// "Running" only while the run itself is going: a tool left running in a run that ended never got its result.
assert.deepEqual(toolWords({ name: 'Bash', summary: 'npm test', state: 'running' }, true), ['Running', 'npm test'])
assert.deepEqual(toolWords({ name: 'Bash', summary: 'npm test', state: 'running' }, false), ['Ran', 'npm test'])
assert.deepEqual(toolWords({ name: 'Bash', summary: 'npm test', state: 'done' }, true), ['Ran', 'npm test'])
assert.equal(toolState({ state: 'running' }, true), 'running')
assert.equal(toolState({ state: 'running' }, false), 'unfinished')
assert.equal(toolState({ state: 'failed' }, false), 'failed')
assert.equal(toolState({ state: '' }, true), '')

// A step keeps its key from one read to the next as the log grows, so an opened tool stays open.
const said = (text) => ({ kind: 'said', text, id: '', name: '', input: '' })
const tool = (id, name, input) => ({ kind: 'tool', text: '', id, name, input })
const first = [said('Reading the log.'), tool('a1', 'Bash', 'npm test'), tool('', 'Read', 'src/x.js')]
const later = [...first, said('Reading the log.'), tool('', 'Read', 'src/x.js'), tool('a2', 'Bash', 'npm test')]
const keys = feedKeys(first)
assert.equal(new Set(keys).size, 3)
assert.equal(keys[1], 't:a1', "a tool call is known by the door's own id for it")
assert.deepEqual(feedKeys(later).slice(0, 3), keys, 'new steps after them change no key')
assert.equal(new Set(feedKeys(later)).size, 6, 'the same words said twice, and the same tool run twice, are two steps')
assert.deepEqual(feedKeys([]), [])

// A job shows the last 30 steps until the earlier ones are asked for; 0 keeps them all in sight.
assert.equal(heldBack(36, 30), 6)
assert.equal(heldBack(30, 30), 0)
assert.equal(heldBack(4, 30), 0)
assert.equal(heldBack(400, 0), 0)

assert.equal(firstLine('\n\n  The stack repeats.  \nMore.'), 'The stack repeats.')
assert.equal(firstLine(''), '')
assert.equal(firstName('Claude Builder'), 'Claude')
assert.equal(firstName('Checker'), 'Checker')
assert.equal(firstName('  '), 'the bot')

// The run a job reads out: the one going or waiting to start, else the newest (runs come newest first).
const run = (id, status) => ({ id, status })
assert.deepEqual(shownRun([run('u3', 'succeeded'), run('u2', 'running'), run('u1', 'failed')]), { run: run('u2', 'running'), live: true })
assert.deepEqual(shownRun([run('u3', 'queued'), run('u2', 'failed')]), { run: run('u3', 'queued'), live: true })
assert.deepEqual(shownRun([run('u3', 'failed'), run('u2', 'succeeded')]), { run: run('u3', 'failed'), live: false })
assert.equal(shownRun([]), null)

assert.equal(OUTCOME_WORDS.met.words, 'Outcome met')
assert.equal(OUTCOME_WORDS['not met'].tone, 'bad')
assert.equal(OUTCOME_WORDS['report only'].tone, 'plain')
assert.equal(OUTCOME_WORDS.pass.words, 'Check passed')
assert.equal(OUTCOME_WORDS.fail.words, 'Check failed')

assert.equal(feedSays(0, true, false), 'Started: nothing written yet. This updates by itself.')
assert.equal(feedSays(0, false, false), 'The run wrote nothing a person reads.')
assert.equal(feedSays(12, true, false), 'Live. This updates by itself.')
assert.equal(feedSays(1, false, false), '1 step.')
assert.equal(feedSays(40, false, true), '40 steps, the end of a long run.')

console.log('run feed: ok')
