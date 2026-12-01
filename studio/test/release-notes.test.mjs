/** "What changed" (lib/release-notes.mjs): plain lines by script, from a product's own git history. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { changelogOf, notesFromSubjects, plainLine, productRepo, releaseNotes } from '../server/lib/release-notes.mjs'

const sh = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: ['ignore'], encoding: 'utf8' })
const write = (dir, file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text) }
const commit = (dir, message, files = {}) => {
  for (const [file, text] of Object.entries(files)) write(dir, file, text)
  sh(dir, 'add', '-A')
  sh(dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false', 'commit', '-m', message, '--quiet')
  return sh(dir, 'rev-parse', 'HEAD').trim()
}

/** A product's repository: three releases, with the noise the bots leave behind. */
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-'))
  sh(dir, 'init', '--quiet')
  sh(dir, 'checkout', '--quiet', '-b', 'main')
  const first = commit(dir, 'first commit', { 'app.json': JSON.stringify({ version: '1.0.0' }), 'a.txt': 'a' })
  commit(dir, 'feat: track a fast in a widget', { 'a.txt': 'b' })
  commit(dir, 'Merge pull request #12 from a-branch', { 'a.txt': 'c' })
  const second = commit(dir, 'chore(release): bump to 1.1.0', { 'app.json': JSON.stringify({ version: '1.1.0' }), 'a.txt': 'd' })
  commit(dir, 'JOB-1234: remove unused location key', { 'a.txt': 'e' })
  commit(dir, 'fix(ios): the widget opens the right day', { 'a.txt': 'f' })
  commit(dir, 'fix(ios): the widget opens the right day', { 'a.txt': 'g' }) // the same change, twice
  commit(dir, 'docs: how the release goes out', { 'README.md': 'how' })
  commit(dir, 'bump to 1.1.1', { 'a.txt': 'h' })
  commit(dir, 'perf(android): enable R8 shrinking', { 'android.txt': 'x' })
  commit(dir, 'DECISIONS: merge 2 ruling branches already written into main', { 'a.txt': 'j' })
  commit(dir, 'Merge branch main into release', { 'a.txt': 'i' })
  return { dir, first, second }
}

test('a commit subject becomes one plain line, in the group its prefix says; noise is dropped', () => {
  assert.deepEqual(plainLine('feat: add a widget'), { group: 'users', text: 'Add a widget' })
  assert.deepEqual(plainLine('fix(ios)!: widget signing'), { group: 'users', text: 'Widget signing' })
  assert.deepEqual(plainLine('JOB-99: remove unused location key.'), { group: 'users', text: 'Remove unused location key' })
  // A subject with no type at all is a user's change; nothing here guesses at what a person meant.
  assert.deepEqual(plainLine('a new pointed-arch app icon'), { group: 'users', text: 'A new pointed-arch app icon' })
  assert.equal(plainLine('chore(store): listing URLs point at the site (#88)').group, 'behind')
  assert.equal(plainLine('docs: how the release goes out').group, 'behind')
  assert.equal(plainLine('ci: run the store scan').group, 'behind')
  assert.equal(plainLine('perf(android): enable R8 shrinking').group, 'behind')
  assert.equal(plainLine('refactor: split the reader').group, 'behind')
  // A type that is not one of the known ones is not a user's change either.
  assert.deepEqual(plainLine('DECISIONS: keep the old icon'), { group: 'behind', text: 'Keep the old icon' })
  // Merge bookkeeping is dropped, even when a prefix hides it.
  assert.equal(plainLine('Merge pull request #12 from a-branch'), null)
  assert.equal(plainLine('Merge branch main into release'), null)
  assert.equal(plainLine('DECISIONS: merge 2 ruling branches already written into main'), null)
  assert.equal(plainLine('JOB-1234: Merge branch main into release'), null)
  // A job code is dropped wherever it sits, and the subject is left clean.
  assert.deepEqual(plainLine('record the rulings JOB-34, JOB-56 left on their branches'), { group: 'users', text: 'Record the rulings left on their branches' })
  assert.deepEqual(plainLine('ruling on the census report (JOB-99) stands'), { group: 'users', text: 'Ruling on the census report stands' })
  // One word of bookkeeping says nothing.
  assert.equal(plainLine('Test'), null)
  assert.equal(plainLine('bump to 1.1.1'), null)
  assert.equal(plainLine(''), null)
})

test('subjects become the two groups: for users first, a line said twice said once', () => {
  const groups = notesFromSubjects(['fix(ios): the widget opens the right day', 'chore(store): listing URLs', 'fix(ios): the widget opens the right day', 'feat: track a fast in a widget'])
  assert.deepEqual(groups.map((g) => g.id), ['users', 'behind'])
  assert.deepEqual(groups[0].lines, ['The widget opens the right day', 'Track a fast in a widget'])
  assert.deepEqual(groups[1].lines, ['Listing URLs'])
})

test('a CHANGELOG.md section for the version is used before the git log', () => {
  const text = '# Notes\n\n## [1.1.0] - 2026-12-01\n\n### Added\n- A widget on the lock screen\n\n### Fixed\n- The widget opens the right day\n\n### Changed\n- Listing URLs point at the site\n\n## [1.0.0] - 2026-11-01\n\n- First release\n'
  const groups = changelogOf(text, '1.1.0')
  assert.deepEqual(groups[0].lines, ['A widget on the lock screen', 'The widget opens the right day', 'Listing URLs point at the site'])
  assert.deepEqual(groups[1].lines, [])
  assert.equal(changelogOf(text, '9.9.9'), null)
  assert.equal(changelogOf('# nothing here', '1.1.0'), null)
  // A subsection that names work a user cannot see is the second group; a version with a suffix is not this version.
  const tech = '## [2.0.0] - 2026-12-02\n\n### Added\n- A widget on the watch\n\n### Dependencies\n- The fast parser is up to date\n\n## [2.0.0-rc.1]\n\n### Added\n- A widget that is not finished\n'
  const two = changelogOf(tech, '2.0.0')
  assert.deepEqual(two[0].lines, ['A widget on the watch'])
  assert.deepEqual(two[1].lines, ['The fast parser is up to date'])
})

test('a release is read from its repository: its version, the commit it was made on, the previous release\'s commit, and what changed', async () => {
  const { dir, first } = fixture()
  const head = sh(dir, 'rev-parse', 'HEAD').trim()
  const note = await releaseNotes(dir, { ref: ['main'] })
  assert.equal(note.version, '1.1.0')
  assert.equal(note.commit, head)
  // The range starts at the commit that made 1.0.0, so the last release's work is not counted again.
  assert.equal(note.previous, first)
  assert.equal(note.source, 'log')
  assert.equal(note.groups[0].title, 'For users')
  // Newest first: the work done last before the release is the change a user feels most. A perf change
  // and a merge are not a user's change, and a job code the bots left behind is not on the page.
  assert.deepEqual(note.groups[0].lines, ['The widget opens the right day', 'Remove unused location key', 'Track a fast in a widget'])
  assert.deepEqual(note.groups[1].lines, ['Enable R8 shrinking', 'How the release goes out'])
  assert.ok(note.at > 0)
})

test('a first release, where the version never differs, has no previous release and says everything up to it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-first-'))
  sh(dir, 'init', '--quiet')
  sh(dir, 'checkout', '--quiet', '-b', 'main')
  commit(dir, 'chore: start the repository', { 'a.txt': 'a' }) // before any version file
  commit(dir, 'feat: track a fast', { 'app.json': JSON.stringify({ version: '1.0.0' }), 'a.txt': 'b' })
  commit(dir, 'fix: the day is the right one', { 'a.txt': 'c' })
  const note = await releaseNotes(dir, { ref: ['main'] })
  assert.equal(note.previous, '')
  assert.equal(note.version, '1.0.0')
  assert.deepEqual(note.groups[0].lines, ['The day is the right one', 'Track a fast'])
  assert.deepEqual(note.groups[1].lines, ['Start the repository'])
})

test('a CHANGELOG.md in the repository is used when it has the version, and the commit is still kept', async () => {
  const { dir, first } = fixture()
  write(dir, 'CHANGELOG.md', '# Notes\n\n## [1.1.0] - 2026-12-01\n\n- A widget on the lock screen\n- The widget opens the right day\n\n## [1.0.0]\n\n- First release\n')
  commit(dir, 'docs: add a changelog', { 'a.txt': 'j' })
  const head = sh(dir, 'rev-parse', 'HEAD').trim()
  const note = await releaseNotes(dir, { ref: ['main'] })
  assert.equal(note.source, 'changelog')
  assert.equal(note.version, '1.1.0')
  assert.equal(note.commit, head)
  assert.equal(note.previous, first)
  assert.deepEqual(note.groups[0].lines, ['A widget on the lock screen', 'The widget opens the right day'])
  assert.deepEqual(note.groups[1].lines, [])
})

test('a repository with no version file, or none on this computer, has no release to show', async () => {
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-bare-'))
  sh(bare, 'init', '--quiet')
  commit(bare, 'feat: something', { 'a.txt': 'a' })
  assert.equal(await releaseNotes(bare, { ref: ['main'] }), null)
  assert.equal(productRepo('acme/site', { beside: bare }), '')
  assert.equal(productRepo(''), '')
})

test('a product repository is found beside Botyard\'s own, or in a folder that is named', () => {
  const beside = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-beside-'))
  fs.mkdirSync(path.join(beside, 'untired'), { recursive: true })
  fs.mkdirSync(path.join(beside, 'fasten'), { recursive: true })
  sh(path.join(beside, 'untired'), 'init', '--quiet')
  sh(path.join(beside, 'fasten'), 'init', '--quiet')
  assert.equal(productRepo('Venutian/untired', { beside }), path.join(beside, 'untired'))
  assert.equal(productRepo('Venutian/untired', { env: { BOTYARD_PRODUCT_REPOS: beside }, beside: '/nowhere' }), path.join(beside, 'untired'))
  assert.equal(productRepo(path.join(beside, 'untired')), path.join(beside, 'untired'))
  // The plan's name may not match the folder's case: Venutian/Fasten is the folder fasten.
  assert.equal(productRepo('Venutian/Fasten', { beside }), path.join(beside, 'fasten'))
  assert.equal(productRepo('Venutian/nowhere', { beside }), '')
})