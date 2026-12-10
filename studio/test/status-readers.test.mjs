/**
 * The shipped status readers (status-readers/), each run against a fixture folder standing in for the projects folder:
 * valid JSON, exit 0, a percent only from what a file says, and a plain reason where nothing could be measured.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { counted, csv, notMeasured, report, yesNo } from '../status-readers/_kit.mjs'
import { readerFile } from '../server/lib/status.mjs'

const READERS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'status-readers')
const NAMES = ['botyard']

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'readers-'))
  const put = (rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f }
  return { root, put, yard: path.join(root, '_yard') }
}
function read(name, fx) {
  const env = { ...process.env, STATUS_ROOT: fx.root, BOTYARD_HOME: fx.yard, STATUS_NO_SPAWN: '1' }
  const out = execFileSync('node', [path.join(READERS, `${name}.mjs`), '--project', name, '--done-when', 'x'], { env, encoding: 'utf8', timeout: 20_000 })
  return JSON.parse(out)
}

test('the kit: percent is the mean of the measured parts only, and absent when none was measured', () => {
  const r = report('Lamp', [counted('rows', 3, 4, 'a file'), yesNo('built', true, 'b'), notMeasured('critic', 'no script')])
  assert.equal(r.percent, 88)
  assert.equal(r.left.filter((l) => /not measured/.test(l.what)).length, 1)
  assert.match(r.percentHow, /2 measured parts/)
  const none = report('Lamp', [notMeasured('a', 'no file')])
  assert.equal('percent' in none, false)
  assert.match(none.headline, /Nothing measured yet: no file/)
  assert.equal(counted('x', 1, 0, 'empty').measured, false)
  assert.deepEqual(csv('a,b\n1,2\n\n3,4\n'), [{ a: '1', b: '2' }, { a: '3', b: '4' }])
})

test('every reader runs on an empty projects folder: exit 0, valid JSON, never a number it did not read', () => {
  const fx = fixture()
  for (const name of NAMES) {
    const d = read(name, fx)
    assert.equal(typeof d.headline, 'string', name)
    assert.ok(d.headline.length > 0, name)
    assert.ok(Array.isArray(d.left), name)
    assert.ok(d.percent === undefined || (d.percent >= 0 && d.percent <= 100), name)
    assert.match(d.updated, /^\d{4}-\d\d-\d\dT/, name)
  }
})

test('a reader in the readers folder uses the kit and counts what a file says', () => {
  const fx = fixture()
  fx.put('project-a/docs/PROGRESS.md', '- [x] M0 a\n- [x] M1 b\n- [ ] M2 c\n- [ ] M3 d\n')
  fx.put('readers/project-a.mjs', `import path from 'node:path'
import { args, counted, print, readText, repo, report } from ${JSON.stringify(path.join(READERS, '_kit.mjs'))}
const lines = readText(path.join(repo('project-a'), 'docs', 'PROGRESS.md')).split('\\n').filter((l) => /^- \\[[ x]\\] M\\d+/.test(l))
print(report(args().project, [counted('milestones ticked', lines.filter((l) => /\\[x\\]/.test(l)).length, lines.length, 'PROGRESS.md')], { next: lines.find((l) => /\\[ \\]/.test(l)).slice(6) }))
`)
  const out = execFileSync('node', [path.join(fx.root, 'readers', 'project-a.mjs'), '--project', 'Project A'], { env: { ...process.env, STATUS_ROOT: fx.root }, encoding: 'utf8' })
  const a = JSON.parse(out)
  assert.equal(a.percent, 50)
  assert.match(a.nextStep, /M2 c/)
})

test('_refresh runs a suite named in the readers folder\'s suites.json and keeps its counts', async () => {
  const fx = fixture()
  fx.put('project-b/test.sh', 'echo "PASS one"; echo "PASS two"; echo "FAIL three"\n')
  fx.put('readers/suites.json', JSON.stringify({ 'project-b': { cwd: 'project-b', cmd: ['bash', 'test.sh'], read: 'passfail' } }))
  const env = { ...process.env, STATUS_ROOT: fx.root, BOTYARD_HOME: fx.yard, BOTYARD_STATUS_READERS: path.join(fx.root, 'readers') }
  execFileSync('node', [path.join(READERS, '_refresh.mjs'), 'project-b'], { env, encoding: 'utf8' })
  const r = JSON.parse(fs.readFileSync(path.join(fx.yard, 'status-results', 'project-b.json'), 'utf8'))
  assert.deepEqual([r.pass, r.fail], [2, 1])
  const bad = execFileSync('node', [path.join(READERS, '_refresh.mjs'), 'nope'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  assert.equal(bad, '')
})

test('the shipped readers folder holds only generic readers and the kit', () => {
  const files = fs.readdirSync(READERS).filter((f) => !f.startsWith('_')).sort()
  assert.deepEqual(files, ['botyard.mjs'])
})

test('botyard reads pages, watch and cached suites', () => {
  const fx = fixture()
  fx.put('_yard/pages/a/page.json', JSON.stringify({ title: 'A', phone: true }))
  fx.put('_yard/pages/b/page.json', JSON.stringify({ title: 'B' }))
  fx.put('_yard/crew/crew-watch.json', JSON.stringify({ date: 'today', at: Date.now() / 1000, signals: [{ over: false }, { over: false }] }))
  fx.put('_yard/status-results/botyard-studio.json', JSON.stringify({ at: Date.now(), cmd: 'node --test', pass: 9, fail: 1 }))
  fx.put('_yard/status-results/botyard-crew.json', JSON.stringify({ at: Date.now() - 9 * 86_400_000, cmd: 'pytest', pass: 5, fail: 0 }))
  const b = read('botyard', fx)
  assert.match(b.percentHow, /studio test suite 90%, own pages with a phone view 50%, crew watch signals within limits 100%/)
  assert.ok(b.left.some((l) => /crew test suite.*days old/.test(l.what)), 'a stale suite result is not measured')
})

test('the page finds the readers folder first, then a shipped reader, then the project\'s own repository', () => {
  const fx = fixture()
  fx.put('yard/status/botyard.mjs', '')
  fx.put('repo/.botyard/status.mjs', '')
  assert.equal(readerFile(path.join(fx.root, 'yard', 'status'), 'Botyard', path.join(fx.root, 'repo')), path.join(fx.root, 'yard', 'status', 'botyard.mjs'))
  assert.equal(readerFile(path.join(fx.root, 'none'), 'Botyard', path.join(fx.root, 'repo')), path.join(READERS, 'botyard.mjs'))
  assert.equal(readerFile(path.join(fx.root, 'none'), 'Other Thing', path.join(fx.root, 'repo')), path.join(fx.root, 'repo', '.botyard', 'status.mjs'))
  assert.equal(readerFile(path.join(fx.root, 'none'), 'Nothing Like This'), '')
})
