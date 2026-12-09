/** The diff a reviewer reads before work lands (docs/diff-review.md): git's patch as files, hunks and coloured lines. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { codeKind, colourLine } from '../server/lib/code-colour.mjs'
import { parseDiff, reviewBlocks, tripDiff } from '../server/lib/diff-review.mjs'
import { reviewScreen, unkey } from '../src/ui/studio-review.js'
import { drawBlock } from '../src/ui/view-blocks.js'

const joined = (pieces) => pieces.map((p) => p[1]).join('')

test('a line is coloured in pieces that join back to the line', () => {
  const { pieces } = colourLine("const lamp = 'amber' // the colour", 'js')
  assert.deepEqual(pieces, [['k', 'const'], ['', ' lamp = '], ['s', "'amber'"], ['', ' '], ['c', '// the colour']])
  assert.deepEqual(colourLine('x = 0x1f + 2.5', 'py').pieces, [['', 'x = '], ['n', '0x1f'], ['', ' + '], ['n', '2.5']])
  assert.deepEqual(colourLine('def go(self): # run', 'py').pieces, [['k', 'def'], ['', ' go('], ['k', 'self'], ['', '): '], ['c', '# run']])
  // A word after a dot is a property, not a keyword; a number inside a name is not a number.
  assert.deepEqual(colourLine('a.new(v2)', 'js').pieces, [['', 'a.new(v2)']])
  for (const [line, kind] of [['echo "$HOME" # x', 'sh'], ['<a href="x">', 'html'], ['{"a": true}', 'json'], ['margin-top: 4px; /* c */', 'css'], ['plain words', 'plain']]) {
    assert.equal(joined(colourLine(line, kind).pieces), line)
  }
})

test('a block comment and a template string run on to the next line', () => {
  const first = colourLine('/* starts here', 'js')
  assert.deepEqual(first.state, { in: 'comment' })
  const second = colourLine('ends here */ let a', 'js', first.state)
  assert.deepEqual(second.pieces, [['c', 'ends here */'], ['', ' '], ['k', 'let'], ['', ' a']])
  const t1 = colourLine('const s = `one', 'ts')
  assert.deepEqual(t1.state, { in: 'string', quote: '`' })
  assert.deepEqual(colourLine('two` + 1', 'ts', t1.state).pieces, [['s', 'two`'], ['', ' + '], ['n', '1']])
})

test('a file\'s kind comes from its name', () => {
  assert.equal(codeKind('src/a.tsx'), 'ts')
  assert.equal(codeKind('studio/server/x.mjs'), 'js')
  assert.equal(codeKind('tools/run.py'), 'py')
  assert.equal(codeKind('Dockerfile'), 'sh')
  assert.equal(codeKind('README'), 'plain')
})

const PATCH = `diff --git a/src/lamp.js b/src/lamp.js
index 1111111..2222222 100644
--- a/src/lamp.js
+++ b/src/lamp.js
@@ -1,4 +1,4 @@ export function lamp() {
 const a = 1
-const colour = 'red'
+const colour = 'amber'
 /* keep
 this */
diff --git a/docs/new.md b/docs/new.md
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/docs/new.md
@@ -0,0 +1,2 @@
+# Lamp
+Amber now.
\\ No newline at end of file
diff --git a/old.txt b/old.txt
deleted file mode 100644
--- a/old.txt
+++ /dev/null
@@ -1 +0,0 @@
-gone
diff --git a/logo.png b/logo.png
index 4444444..5555555 100644
Binary files a/logo.png and b/logo.png differ
`

test('a patch becomes files and hunks, each line with its numbers on both sides', () => {
  const { files, cut } = parseDiff(PATCH)
  assert.equal(cut, false)
  assert.deepEqual(files.map((f) => [f.path, f.status, f.added, f.removed, f.binary]), [
    ['src/lamp.js', 'changed', 1, 1, false], ['docs/new.md', 'added', 2, 0, false], ['old.txt', 'removed', 0, 1, false], ['logo.png', 'changed', 0, 0, true],
  ])
  const lines = files[0].hunks[0].lines
  assert.match(files[0].hunks[0].header, /^@@ -1,4 \+1,4 @@/)
  assert.deepEqual(lines.map((l) => [l.m, l.o, l.n]), [[' ', 1, 1], ['-', 2, null], ['+', null, 2], [' ', 3, 3], [' ', 4, 4]])
  assert.deepEqual(lines[2].t, [['k', 'const'], ['', ' colour = '], ['s', "'amber'"]])
  // The comment opened on a kept line colours the kept line after it.
  assert.deepEqual(lines[4].t, [['c', 'this */']])
  assert.equal(files[1].hunks[0].lines.length, 2, 'the "no newline" marker is not a line')
  assert.deepEqual(files[2].hunks[0].lines[0], { m: '-', o: 1, n: null, t: [['', 'gone']] })
})

test('a patch past its line limit is cut, and says so', () => {
  const big = `diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -0,0 +1,50 @@\n${Array.from({ length: 50 }, (_, i) => `+line ${i}`).join('\n')}\n`
  const { files, cut } = parseDiff(big, { mostLines: 10 })
  assert.equal(cut, true)
  assert.equal(files[0].cut, true)
  assert.equal(files[0].hunks[0].lines.length, 10)
  assert.equal(files[0].added, 50, 'the count is of the whole file')
})

test('the change a trip would land is read from the project\'s repository, against main', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'diff-review-'))
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repo, 'lamp.js'), "const colour = 'red'\n")
  git('add', '.'); git('commit', '-qm', 'first')
  git('checkout', '-qb', 'work')
  fs.writeFileSync(path.join(repo, 'lamp.js'), "const colour = 'amber'\n")
  git('commit', '-qam', 'Amber lamp')
  const commit = git('rev-parse', 'HEAD')
  git('checkout', '-q', 'main')
  const diff = await tripDiff({ folder: repo, main: 'main', commit })
  assert.deepEqual(diff.files.map((f) => [f.path, f.added, f.removed]), [['lamp.js', 1, 1]])
  assert.deepEqual(diff.commits.map((c) => c.subject), ['Amber lamp'])
  // Nothing that is not a plain commit and folder is read.
  assert.equal(await tripDiff({ folder: repo, main: 'main', commit: '--output=/tmp/x' }), null)
  assert.equal(await tripDiff({ folder: 'relative', main: 'main', commit }), null)
  assert.equal(await tripDiff({ folder: repo, main: 'main..x', commit }), null)
})

const REVIEW = {
  tripId: 't1', status: 'running', title: 'Amber lamp', job: 'LH-4', jobId: 'j1', commit: 'abc1234def', main: 'main', brief: 'Make the lamp amber.',
  checks: [{ id: 'tests', title: 'Tests', state: 'passed', summary: '12 passed', findings: '', verdict: '', stateWords: 'Passed', tone: 'good' }, { id: 'check', title: 'Check', state: 'failed', summary: '', findings: 'row 2 wrong\nmore', verdict: '', stateWords: 'Failed', tone: 'bad' }],
  commits: [{ sha: 'abc1234', subject: 'Amber lamp' }], ...parseDiff(PATCH), totals: { files: 4, added: 3, removed: 2 }, unreadable: false,
  gate: { step: 'look', title: 'Look at the change', landReview: true }, can: { approve: true, back: true, stop: true },
}

test('the phone gets the review as view blocks: totals, the checks, the brief, then the diff', () => {
  const view = reviewBlocks(REVIEW)
  assert.equal(view.title, 'LH-4')
  assert.deepEqual(view.blocks.map((b) => b.kind), ['tiles', 'text', 'rows', 'fold', 'diff'])
  assert.match(view.blocks[1].text, /Waits for your look: abc1234def into main/)
  assert.deepEqual(view.blocks[2].items.map((i) => [i.title, i.right, i.detail]), [['Tests', 'Passed', '12 passed'], ['Check', 'Failed', 'row 2 wrong']])
  assert.equal(view.blocks[4].files.length, 4)
  const quiet = reviewBlocks({ ...REVIEW, gate: null, unreadable: true, files: [] })
  assert.match(quiet.blocks.map((b) => b.text || '').join(' '), /Nothing waits.*could not be read/)
})

test('the map\'s review sheet draws each line to comment on, the comments, and the three answers', () => {
  const html = reviewScreen(REVIEW, { comments: new Map([['src/lamp.js:new:2', 'Use the theme colour']]), open: 'src/lamp.js:old:2' })
  assert.match(html, /data-act="review-line" data-file="src\/lamp.js" data-lno="2" data-side="new"/)
  // The map's sheets open a job on any [data-line] or a chat on [data-bot]: a diff line must carry neither.
  assert.doesNotMatch(html, /data-(line|bot|verb|routine)=/)
  assert.match(html, /<span class="cs">&#39;amber&#39;<\/span>|<span class="cs">'amber'<\/span>/)
  assert.match(html, /Your comment:<\/b> Use the theme colour/)
  assert.match(html, /Comment on src\/lamp.js:2 \(before\)/)
  for (const label of ['Approve and land', 'Send back with 1 comment', 'Reject']) assert.ok(html.includes(label), label)
  assert.match(html, /Make the lamp amber\./)
  assert.match(html, /A binary file: not shown/)
  assert.doesNotMatch(reviewScreen({ ...REVIEW, gate: null, can: { approve: false, back: false, stop: false } }), /Approve and land/)
  assert.deepEqual(unkey('a:b/c.js:old:12'), { path: 'a:b/c.js', side: 'old', line: 12 })
  // The three answers stand outside the two panes that scroll, so they are always in reach; one of them is the main action.
  const acts = html.slice(html.indexOf('<div class="review-acts"'))
  assert.ok(html.indexOf('<div class="review-main">') < html.indexOf('<div class="review-acts"') && !acts.includes('review-main') && !acts.includes('review-context'))
  assert.equal((html.match(/class="btn primary"/g) || []).length, 1)
  assert.match(acts, /class="btn primary" type="button" data-act="review-do" data-do="approve"/)
  assert.match(acts, /class="btn" type="button" data-act="review-do" data-do="back"/)
  assert.match(html, /<span class="state yours">Waits for you<\/span>/)
  // A commented line is marked "noted", never "said": that word is the system's own part for what was written.
  assert.match(html, /<tr class="dl add noted" data-act="review-line"/)
  assert.doesNotMatch(html, /<tr class="[^"]*\bsaid\b/)
  assert.match(reviewScreen({ ...REVIEW, files: [], unreadable: true }), /<p class="none err">The change could not be read/)
})

test('a diff block on a PC sheet is drawn read-only', () => {
  const html = drawBlock({ kind: 'diff', title: 'The change', files: parseDiff(PATCH).files })
  assert.match(html, /The change/)
  assert.match(html, /src\/lamp.js/)
  assert.doesNotMatch(html, /data-act="review-line"/)
  // Read-only still shows the lines themselves: their numbers, their mark and their words.
  assert.match(html, /<tr class="add"><td class="no"><\/td><td class="no">\d+<\/td><td class="mk">\+<\/td><td class="tx">/)
  assert.match(html, /<span class="cs">&#39;amber&#39;<\/span>/)
  assert.doesNotMatch(html, /tabindex=/)
})
