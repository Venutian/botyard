/**
 * The Tools page (docs/tools.md): what a manifest may say, what a run's inputs are held to, what a run is
 * (an argument list, a time limit, one at a time, a record), and who may ask for one: the page this service
 * served on this computer, or a paired phone, and nobody else.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { ToolError, buildArgs, checkInputs, readManifest, spanOf } from '../server/lib/tool-manifest.mjs'
import { createTools, findProgram, KILLED_WORDS, showAs, toolsRequest } from '../server/lib/tools.mjs'
import { formValues, inputHtml, pickedHtml, resultsHtml, toolScreen, toolsScreen } from '../src/ui/studio-tools.js'

// A file that is there on every system and in none of the yard's folders: the program running these tests.
// (`/etc/passwd` is not there on Windows, where the refusal then read "that file is not there".)
const SOME_FILE_OUTSIDE = process.execPath

const temp = (name = 'botyard-tools-') => fs.mkdtempSync(path.join(os.tmpdir(), name))
const until = async (check, ms = 10000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { const got = await check(); if (got) return got; await new Promise((resolve) => setTimeout(resolve, 25)) }
  return null
}
const where = { id: 'sample', folder: '/tools/sample' }
const BASE = {
  name: 'Sample', does: 'Shows what a tool is.', kind: 'checks',
  command: ['prog', '--size', '{size}', { when: 'loud', args: ['--loud'] }, { when: 'name', args: ['--name', '{name}'] }, '{file}', '{out}/made.txt'],
  inputs: [
    { name: 'size', type: 'number', min: 1, max: 9, whole: true, default: 3 },
    { name: 'loud', type: 'toggle' },
    { name: 'name', type: 'text', max: 20 },
    { name: 'file', type: 'file', accept: ['txt'], required: true },
    { name: 'mode', type: 'choice', options: ['a', { value: 'b', label: 'Bee' }] },
  ],
}
const manifest = (changes = {}) => readManifest({ ...BASE, ...changes }, where)
const locate = (file) => file

test('a manifest is read into what the page and the runner need', () => {
  const tool = manifest({ heavy: true, limit: '20m', reads: true, env: { MODE: 'x', WHERE: '{out}' } })
  assert.equal(tool.name, 'Sample')
  assert.equal(tool.kind, 'checks')
  assert.equal(tool.limitMs, 20 * 60_000)
  assert.equal(tool.heavy, true)
  assert.equal(tool.reads, true)
  assert.deepEqual(tool.inputs.map((i) => [i.name, i.type]), [['size', 'number'], ['loud', 'toggle'], ['name', 'text'], ['file', 'file'], ['mode', 'choice']])
  assert.deepEqual(tool.inputs[4].options, [{ value: 'a', label: 'a' }, { value: 'b', label: 'Bee' }])
  assert.equal(manifest({ heavy: 'itself' }).heavy, 'itself')
  assert.equal(spanOf('90s'), 90_000)
})

test('a manifest that could start something it did not declare is refused when it is read', () => {
  const bad = (changes, why) => assert.throws(() => manifest(changes), why)
  bad({ name: '' }, /"name" is missing/)
  bad({ does: '' }, /"does" is missing/)
  bad({ kind: 'magic' }, /"kind" is one of/)
  bad({ command: [] }, /"command" is a list/)
  // The program is never an input's to choose.
  bad({ command: ['{name}', 'x'] }, /the program is \{node\}/)
  bad({ command: ['{file}'] }, /the program is \{node\}/)
  // An argument may only name what the manifest declares.
  bad({ command: ['prog', '{nothing}'] }, /not an input of this tool/)
  bad({ command: ['prog', { when: 'nothing', args: ['-x'] }] }, /not an input of this tool/)
  // An input that may be empty cannot sit in a plain argument: it would start the program with a hole.
  bad({ command: ['prog', '{name}'] }, /may be left empty/)
  bad({ command: ['prog', '{loud}'] }, /toggle/)
  bad({ inputs: [{ name: 'Bad Name' }] }, /an input's name/)
  bad({ inputs: [{ name: 'out' }] }, /fills in itself/)
  bad({ inputs: [{ name: 'a', type: 'shell' }] }, /the types are/)
  bad({ inputs: [{ name: 'a' }, { name: 'a' }] }, /two inputs/)
  bad({ limit: '3 days' }, /not a length of time/)
  bad({ limit: '13h' }, /12 hours at most/)
  bad({ outside: 'explodes' }, /"outside" is one of/)
  bad({ outside: 'sends', reads: true }, /only reads/)
  bad({ env: { lower: 'x' } }, /upper-case name/)
  bad({ env: { X: '{name}' } }, /\{out\}, \{tool\} and \{home\} only/)
  bad({ cwd: '{name}' }, /"cwd" is/)
  bad({ results: '{file}' }, /"results" is/)
  assert.throws(() => readManifest(BASE, { id: 'Not Ok', folder: '/x' }), /folder's name/)
})

test('inputs are checked against what the manifest declares, and nothing else is taken', () => {
  const tool = manifest()
  const check = (given) => checkInputs(tool, given, { locate })
  assert.deepEqual(check({ file: '/yard/a.txt' }), { size: 3, loud: false, file: '/yard/a.txt' })
  assert.deepEqual(check({ file: '/yard/a.txt', size: '7', loud: true, name: ' Ann ', mode: 'b' }), { size: 7, loud: true, name: 'Ann', file: '/yard/a.txt', mode: 'b' })
  const refused = (given, why) => assert.throws(() => check(given), (err) => err instanceof ToolError && err.status === 400 && why.test(err.message))
  refused({ file: '/yard/a.txt', extra: '--delete' }, /"extra" is not an input/)
  refused({ file: '/yard/a.txt', __proto__: null, command: ['rm'] }, /"command" is not an input/)
  refused({}, /file is needed/)
  refused({ file: 'relative.txt' }, /picked from the yard's folders/)
  refused({ file: ['/yard/a.txt'] }, /picked from the yard's folders/)
  refused({ file: '/yard/a.txt', size: 10 }, /9 at most/)
  refused({ file: '/yard/a.txt', size: 0 }, /1 at least/)
  refused({ file: '/yard/a.txt', size: 2.5 }, /whole number/)
  refused({ file: '/yard/a.txt', size: '3; rm -rf /' }, /is a number/)
  refused({ file: '/yard/a.txt', loud: 'yes' }, /on or off/)
  refused({ file: '/yard/a.txt', mode: 'c' }, /is one of/)
  refused({ file: '/yard/a.txt', name: 'x'.repeat(21) }, /20 characters at most/)
  // A text cannot pass itself off as an option of the program, or carry a second line.
  refused({ file: '/yard/a.txt', name: '--output=/etc/passwd' }, /may not begin with a dash/)
  refused({ file: '/yard/a.txt', name: 'a\nb' }, /cannot be sent/)
  refused({ file: '/yard/a.txt', name: 'a\0b' }, /cannot be sent/)
  assert.throws(() => checkInputs(tool, 'file=/x', { locate }), /an object of names and values/)
  const patterned = readManifest({ ...BASE, inputs: [...BASE.inputs, { name: 'at', type: 'text', pattern: '\\d+x\\d+', hint: '1024x768' }] }, where)
  assert.throws(() => checkInputs(patterned, { file: '/yard/a.txt', at: '10x' }, { locate }), /not written the way this tool takes it: 1024x768/)
  assert.equal(checkInputs(patterned, { file: '/yard/a.txt', at: '10x20' }, { locate }).at, '10x20')
})

test('the arguments are a list: a value is one argument whatever it holds', () => {
  const tool = manifest()
  const vars = { out: '/runs/1/out', tool: '/tools/sample', home: '/yard/home' }
  assert.deepEqual(buildArgs(tool, { size: 3, loud: false, file: '/yard/a.txt' }, vars), ['--size', '3', '/yard/a.txt', '/runs/1/out/made.txt'])
  const nasty = 'two words; $(reboot) `x` && "q" | tee'
  assert.deepEqual(buildArgs(tool, { size: 9, loud: true, name: nasty, file: '/yard/a b.txt' }, vars), ['--size', '9', '--loud', '--name', nasty, '/yard/a b.txt', '/runs/1/out/made.txt'])
  const unless = readManifest({ ...BASE, command: ['prog', { unless: 'loud', args: ['--quiet'] }, '{file}'] }, where)
  assert.deepEqual(buildArgs(unless, { loud: false, file: '/f' }, vars), ['--quiet', '/f'])
  assert.deepEqual(buildArgs(unless, { loud: true, file: '/f' }, vars), ['/f'])
})

/** A yard with a folder of its own tools, one project folder, and a program that prints its arguments. */
function yard({ settings = null, locked = '' } = {}) {
  const root = fs.realpathSync(temp())
  const home = path.join(root, 'home')
  const project = path.join(root, 'project')
  const shipped = path.join(root, 'shipped')
  fs.mkdirSync(path.join(home, 'config'), { recursive: true })
  fs.mkdirSync(path.join(home, 'keys'), { recursive: true })
  fs.mkdirSync(path.join(project, '.git'), { recursive: true })
  fs.writeFileSync(path.join(project, 'notes.txt'), 'hello')
  fs.writeFileSync(path.join(project, 'picture.png'), 'png')
  fs.writeFileSync(path.join(project, '.env'), 'SECRET=1')
  fs.writeFileSync(path.join(home, 'keys', 'key.txt'), 'k')
  fs.writeFileSync(path.join(root, 'outside.txt'), 'not the yard\'s')
  fs.symlinkSync(path.join(root, 'outside.txt'), path.join(project, 'link.txt'))
  if (settings) fs.writeFileSync(path.join(home, 'config', 'tools.json'), JSON.stringify(settings(root)))
  const tool = (id, json, files = {}, into = shipped) => {
    const dir = path.join(into, id)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'tool.json'), typeof json === 'string' ? json : JSON.stringify(json))
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text)
  }
  const env = { BOTYARD_HOME: home, PATH: process.env.PATH, SOME_API_KEY: 'never-passed', PLAIN: 'passed' }
  const make = (more = {}) => createTools({ env, shipped, folders: async () => [{ name: 'Project', folder: project }], locked, ...more })
  return { root, home, project, shipped, tool, env, make }
}
const ECHO = `import fs from 'node:fs'
const args = process.argv.slice(2)
console.log(JSON.stringify({ args, cwd: process.cwd(), key: process.env.SOME_API_KEY || null, plain: process.env.PLAIN || null, by: process.env.BOTYARD_SET_BY, fixed: process.env.FIXED || null }))
if (args.includes('--write')) fs.writeFileSync(process.env.BOTYARD_TOOL_OUT + '/made.txt', 'made')
if (args.includes('--fail')) process.exit(3)
if (args.includes('--killed')) process.exit(137)
if (args.includes('--oom')) process.kill(process.pid, 'SIGKILL')
if (args.includes('--wait')) setTimeout(() => {}, 60000)
`
const echoTool = (more = {}) => ({
  name: 'Echo', does: 'Prints what it was given.', kind: 'checks',
  command: ['{node}', '{tool}/echo.mjs', { when: 'flag', args: ['--{flag}'] }, { when: 'file', args: ['{file}'] }, { when: 'words', args: ['{words}'] }],
  inputs: [{ name: 'flag', type: 'choice', options: ['write', 'fail', 'wait', 'killed', 'oom'] }, { name: 'file', type: 'file' }, { name: 'words', type: 'text' }],
  env: { FIXED: '{tool}' }, ...more,
})
const ended = (tools, id) => until(() => { const view = tools.runView(id); return view.run.state !== 'running' ? view : null })

test('the cards: shipped tools, the yard\'s own over them, and a broken file said, not hidden', async () => {
  const y = yard({ settings: (root) => ({ from: [path.join(root, 'listed')] }) })
  y.tool('echo', echoTool(), { 'echo.mjs': ECHO })
  y.tool('broken', '{ not json')
  y.tool('bad-kind', { name: 'X', does: 'Y', kind: 'nope', command: ['x'] })
  y.tool('sender', { name: 'Send the news', does: 'Mails the list.', kind: 'crew', command: ['{node}', '-e', '1'], outside: 'sends' })
  y.tool('absent', { name: 'Absent', does: 'Needs a program that is not here.', command: ['no-such-program-anywhere'] })
  y.tool('listed-one', { name: 'Listed', does: 'From a folder the owner listed.', command: ['{node}', '-e', '1'] }, {}, path.join(y.root, 'listed'))
  y.tool('echo', { ...echoTool(), name: 'Echo of our own' }, { 'echo.mjs': ECHO }, path.join(y.home, 'tools'))
  const tools = y.make()
  const list = await tools.list()
  assert.deepEqual(list.tools.map((t) => t.id).sort(), ['absent', 'echo', 'listed-one', 'sender'])
  const by = Object.fromEntries(list.tools.map((t) => [t.id, t]))
  assert.equal(by.echo.name, 'Echo of our own')
  assert.equal(by.echo.own, true)
  assert.equal(by.echo.runnable, true)
  assert.equal(by.sender.runnable, false)
  assert.equal(by.sender.blocked, 'outside')
  assert.match(by.sender.why, /sends something to other people, so it is not started from this page/)
  assert.equal(by.absent.blocked, 'missing')
  assert.match(by.absent.why, /no-such-program-anywhere was not found/)
  assert.deepEqual(list.problems.map((p) => p.id).sort(), ['bad-kind', 'broken'])
  assert.deepEqual(list.kinds.map((k) => k.id), ['checks', 'crew', 'other'])
  await assert.rejects(tools.run('sender', {}), (err) => err.status === 409)
  await assert.rejects(tools.run('absent', {}), (err) => err.status === 409)
  await assert.rejects(tools.run('nothing-here', {}), (err) => err.status === 404)
  await assert.rejects(tools.run('../echo', {}), (err) => err.status === 400)
})

test('a run: the argument list, its own folder, no keys in its environment, and a record', async () => {
  const y = yard()
  y.tool('echo', echoTool(), { 'echo.mjs': ECHO })
  const tools = y.make()
  const nasty = 'a b; touch /tmp/never $(id)'
  const { run } = await tools.run('echo', { flag: 'write', file: path.join(y.project, 'notes.txt'), words: nasty }, { by: 'owner (test)' })
  const view = await ended(tools, run)
  assert.equal(view.run.state, 'done')
  const said = JSON.parse(view.text)
  assert.deepEqual(said.args, ['--write', path.join(y.project, 'notes.txt'), nasty])
  assert.equal(said.key, null, 'a key of the service is not handed to a tool')
  assert.equal(said.plain, 'passed')
  assert.equal(said.by, 'owner (test)')
  assert.equal(said.fixed, path.join(y.shipped, 'echo'))
  assert.equal(said.cwd, path.join(y.home, 'tool-runs', run, 'out'))
  assert.deepEqual(view.run.results.map((r) => [r.name, r.show]), [['made.txt', 'text']])
  const record = JSON.parse(fs.readFileSync(path.join(y.home, 'tool-runs', run, 'run.json'), 'utf8'))
  assert.equal(record.by, 'owner (test)')
  assert.equal(record.exit, 0)
  assert.deepEqual(record.inputs, { flag: 'write', file: path.join(y.project, 'notes.txt'), words: nasty })
  assert.equal(record.command[0], process.execPath)
  assert.ok(record.at <= record.endedAt)
  const file = await tools.resultFile(run, 0)
  assert.equal(fs.readFileSync(file.file, 'utf8'), 'made')
  await assert.rejects(tools.resultFile(run, 5), (err) => err.status === 404)
  await assert.rejects(tools.resultFile(run, '../run.json'), (err) => err.status === 404)
  assert.throws(() => tools.runView('../../etc'), (err) => err.status === 404)
  assert.equal((await tools.list()).tools[0].last.state, 'done')
  assert.equal(tools.recent()[0].id, run)

  const failed = await ended(tools, (await tools.run('echo', { flag: 'fail' })).run)
  assert.equal(failed.run.state, 'failed')
  assert.match(failed.run.says, /code 3/)

  // A tool the system killed (the kernel freeing memory) says so, not "code 137" or "ended by SIGKILL". Windows has no
  // signals: a process that kills itself there just ends with code 1, so only code 137 is tried on it.
  for (const flag of process.platform === 'win32' ? ['killed'] : ['killed', 'oom']) {
    const killed = await ended(tools, (await tools.run('echo', { flag })).run)
    assert.equal(killed.run.state, 'failed', flag)
    assert.equal(killed.run.says, KILLED_WORDS, flag)
  }
})

test('on a slow disk a run goes from running to done, with its output, and does not look stopped in between', async (t) => {
  const y = yard()
  y.tool('echo', echoTool(), { 'echo.mjs': ECHO })
  const tools = y.make()
  // The log of a run is written with this. As on a busy computer, the program is gone before its output is on the disk.
  const write = fs.write
  t.mock.method(fs, 'write', (...args) => { setTimeout(() => write.call(fs, ...args), 300) })
  const { run } = await tools.run('echo', { words: 'here' })
  const view = await ended(tools, run)
  assert.equal(view.run.state, 'done')
  assert.match(view.text, /here/)
  assert.throws(() => tools.stop(run), (err) => err.status === 409)
})

test('a file input stays inside the yard\'s folders', async () => {
  const y = yard()
  y.tool('echo', echoTool(), { 'echo.mjs': ECHO })
  const tools = y.make()
  const refused = (file, why) => assert.rejects(tools.run('echo', { file }), (err) => err instanceof ToolError && err.status === 400 && why.test(err.message), file)
  await refused(SOME_FILE_OUTSIDE, /outside the yard's folders/)
  await refused(path.join(y.root, 'outside.txt'), /outside the yard's folders/)
  await refused(path.join(y.project, '..', 'outside.txt'), /outside the yard's folders/)
  // A link inside a project that points out of it is followed first, then refused.
  await refused(path.join(y.project, 'link.txt'), /outside the yard's folders/)
  await refused(path.join(y.project, '.env'), /hidden files and folders are not picked/)
  await refused(path.join(y.project, '.git'), /hidden files and folders are not picked/)
  await refused(path.join(y.home, 'keys', 'key.txt'), /outside the yard's folders/)
  await refused(path.join(y.project, 'gone.txt'), /is not there/)
  await refused(y.project, /is a file/)
  assert.equal(fs.readdirSync(path.join(y.home, 'tool-runs')).length, 0, 'a refused run leaves nothing behind')

  // The picker offers only what a run would take.
  const top = await tools.files()
  assert.deepEqual(top.entries.map((e) => e.name), ['Results of earlier runs', 'Project'])
  const inside = await tools.files({ dir: y.project })
  assert.deepEqual(inside.entries.map((e) => e.name), ['notes.txt', 'picture.png'])
  assert.deepEqual((await tools.files({ dir: y.project, accept: 'png' })).entries.map((e) => e.name), ['picture.png'])
  assert.equal(inside.up, '')
  await assert.rejects(tools.files({ dir: '/etc' }), (err) => err.status === 400)
  await assert.rejects(tools.files({ dir: path.join(y.project, '.git') }), (err) => err.status === 400)

  // A yard whose listed folder holds its own keys still never hands them out.
  const wide = yard({ settings: (root) => ({ folders: [path.join(root, 'home')] }) })
  wide.tool('echo', echoTool(), { 'echo.mjs': ECHO })
  await assert.rejects(wide.make().run('echo', { file: path.join(wide.home, 'keys', 'key.txt') }), /outside the yard's folders/)
  await assert.rejects(wide.make().run('echo', { file: path.join(wide.home, 'config', 'tools.json') }), /outside the yard's folders/)
})

test('one run of a tool at a time, a stop that stops it, and a time limit', async () => {
  const y = yard()
  y.tool('echo', echoTool(), { 'echo.mjs': ECHO })
  y.tool('short', echoTool({ name: 'Short', limit: '1s' }), { 'echo.mjs': ECHO })
  const tools = y.make()
  const first = await tools.run('echo', { flag: 'wait' })
  await assert.rejects(tools.run('echo', { flag: 'wait' }), (err) => err.status === 409 && /already running/.test(err.message))
  assert.deepEqual((await tools.list()).tools.find((t) => t.id === 'echo').running, [first.run])
  await until(() => tools.runView(first.run).text.length > 0)
  tools.stop(first.run)
  const stopped = await ended(tools, first.run)
  assert.equal(stopped.run.state, 'stopped')
  assert.throws(() => tools.stop(first.run), (err) => err.status === 409)

  const over = await ended(tools, (await tools.run('short', { flag: 'wait' })).run)
  assert.equal(over.run.state, 'over')
  assert.match(over.run.says, /Stopped after 1 second: over its time limit/)
  await tools.close()
})

test('a heavy tool goes through the yard\'s heavy-job wrapper when one is named', async () => {
  const y = yard({ settings: (root) => ({ heavy: [process.execPath, path.join(root, 'wrap.mjs')] }) })
  fs.writeFileSync(path.join(y.root, 'wrap.mjs'), `import { spawnSync } from 'node:child_process'
console.log('wrapped')
const [program, ...args] = process.argv.slice(2)
process.exit(spawnSync(program, args, { stdio: 'inherit' }).status)
`)
  y.tool('big', echoTool({ name: 'Big', heavy: true }), { 'echo.mjs': ECHO })
  y.tool('small', echoTool({ name: 'Small' }), { 'echo.mjs': ECHO })
  y.tool('own-queue', echoTool({ name: 'Queues itself', heavy: 'itself' }), { 'echo.mjs': ECHO })
  const tools = y.make()
  const cards = Object.fromEntries((await tools.list()).tools.map((t) => [t.id, t]))
  assert.deepEqual([cards.big.heavy, cards.big.queued, cards.small.heavy, cards['own-queue'].heavy, cards['own-queue'].queued], [true, true, false, true, false])
  const big = await ended(tools, (await tools.run('big', {})).run)
  assert.match(big.text, /^wrapped\n/)
  assert.equal(big.run.heavy, true)
  for (const id of ['small', 'own-queue']) assert.doesNotMatch((await ended(tools, (await tools.run(id, {})).run)).text, /wrapped/)
})

test('the sample yard lists its tools and runs none', async () => {
  const y = yard({ locked: 'This is the sample yard: its tools are listed, and none of them runs here.' })
  y.tool('echo', echoTool(), { 'echo.mjs': ECHO })
  const tools = y.make()
  assert.equal((await tools.list()).tools[0].runnable, false)
  await assert.rejects(tools.run('echo', {}), (err) => err.status === 409 && /sample yard/.test(err.message))
})

test('the tools that ship with Botyard are all valid, and the ones that need nothing run', async () => {
  const y = yard()
  const tools = createTools({ env: y.env, folders: async () => [{ name: 'Project', folder: y.project }] })
  const list = await tools.list()
  assert.deepEqual(list.problems, [])
  assert.ok(list.tools.length >= 5)
  for (const tool of list.tools) assert.ok(tool.name && tool.does && !/[!]/.test(tool.does), tool.id)
  for (const id of ['picture-facts', 'folder-sizes', 'link-check']) assert.equal(list.tools.find((t) => t.id === id).runnable, true, id)
  // A 2x3 PNG, written by hand.
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.from([0, 0, 0, 2, 0, 0, 0, 3, 8, 6, 0, 0, 0]), Buffer.alloc(8)])
  fs.writeFileSync(path.join(y.project, 'picture.png'), png)
  const facts = await ended(tools, (await tools.run('picture-facts', { picture: path.join(y.project, 'picture.png') })).run)
  assert.equal(facts.run.state, 'done')
  assert.match(facts.text, /Size: 2 x 3 pixels/)
  const sizes = await ended(tools, (await tools.run('folder-sizes', { folder: y.project })).run)
  assert.match(sizes.text, /notes\.txt/)
  fs.mkdirSync(path.join(y.project, 'site'))
  fs.writeFileSync(path.join(y.project, 'site', 'index.html'), '<a href="gone.html">x</a><a href="index.html">y</a>')
  const links = await ended(tools, (await tools.run('link-check', { site: path.join(y.project, 'site') })).run)
  assert.equal(links.run.state, 'failed')
  assert.match(links.text, /1 broken:\n\s+index\.html: gone\.html/)
})

test('findProgram and showAs', () => {
  assert.equal(findProgram(process.execPath, []), process.execPath)
  assert.equal(findProgram('no-such-program-anywhere', ['/usr/bin', '/bin']), '')
  assert.equal(findProgram('sub/dir/prog', ['/usr/bin']), '')
  assert.deepEqual(['a.PNG', 'b.mp4', 'c.wav', 'd.md', 'e.glb', 'f.html'].map(showAs), ['picture', 'video', 'sound', 'text', 'file', 'file'])
})

/** The whole service's own middleware over a temp home, as `npm start` wires it. */
async function service(run) {
  const y = yard()
  y.tool('echo', echoTool(), { 'echo.mjs': ECHO }, path.join(y.home, 'tools'))
  const kept = { ...process.env }
  Object.assign(process.env, { BOTYARD_HOME: y.home, BOTYARD_REFUSE_BOTS: 'off' })
  delete process.env.BOTYARD_DEMO
  const { createStudio } = await import('../server/studio.mjs')
  const studio = await createStudio({ engine: false, phone: false, timetable: false, log: () => {} })
  const server = http.createServer((req, res) => studio.middleware(req, res, () => { res.writeHead(404); res.end() }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const origin = `http://127.0.0.1:${port}`
  const ask = (at, { method = 'GET', body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = http.request(`${origin}${at}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers } }, (res) => {
      let data = ''
      res.on('data', (chunk) => { data += chunk })
      res.on('end', () => { let json = null; try { json = JSON.parse(data) } catch { json = null } resolve({ status: res.statusCode, body: json, text: data, type: res.headers['content-type'] }) })
    })
    req.on('error', reject)
    req.end(body ? JSON.stringify(body) : undefined)
  })
  try { await run({ ask, origin, y }) } finally {
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.() })
    await studio.close()
    for (const key of Object.keys(process.env)) if (!(key in kept)) delete process.env[key]
    Object.assign(process.env, kept)
  }
}

test('the page\'s routes: its own page on this computer runs a tool; anyone else is refused', async () => {
  await service(async ({ ask, origin, y }) => {
    const own = { Origin: origin }
    const list = await ask('/api/studio/tools')
    assert.equal(list.status, 200)
    assert.ok(list.body.tools.some((t) => t.id === 'echo' && t.own))
    const start = { action: 'run', tool: 'echo', inputs: { flag: 'write', words: 'hello there' } }

    // Not signed in: a call that reached the map through a proxy or a tunnel gets the sign-in, not a run.
    const unsigned = await ask('/api/studio/tools', { method: 'POST', body: start, headers: { ...own, 'X-Forwarded-For': '203.0.113.9' } })
    assert.equal(unsigned.status, 401)
    assert.equal((await ask('/api/studio/tools', { headers: { 'X-Forwarded-For': '203.0.113.9' } })).status, 401)
    // A page on another site, posting here blind.
    const crossSite = await ask('/api/studio/tools', { method: 'POST', body: start, headers: { Origin: 'https://evil.example' } })
    assert.equal(crossSite.status, 403)
    // A call that changes something and does not say where it came from is not from a page at all.
    assert.equal((await ask('/api/studio/tools', { method: 'POST', body: start })).status, 403)
    // Another name pointed at this computer (DNS rebinding).
    assert.equal((await ask('/api/studio/tools', { method: 'POST', body: start, headers: { Host: 'evil.example', Origin: 'http://evil.example' } })).status, 403)
    assert.equal((await ask('/api/studio/tools/files', { headers: { Host: 'evil.example' } })).status, 403)
    // A bot's pass or a script's key is not the owner.
    assert.equal((await ask('/api/studio/tools', { method: 'POST', body: start, headers: { ...own, Authorization: 'Bearer a-run-pass' } })).status, 403)
    assert.equal((await ask('/api/studio/tools', { method: 'POST', body: start, headers: { ...own, 'X-Botyard-Script': 'pipeline' } })).status, 403)
    assert.equal(fs.existsSync(path.join(y.home, 'tool-runs')) ? fs.readdirSync(path.join(y.home, 'tool-runs')).length : 0, 0, 'none of the refused calls started anything')

    // What the form may not send.
    const undeclared = await ask('/api/studio/tools', { method: 'POST', headers: own, body: { ...start, inputs: { ...start.inputs, extra: '--rm' } } })
    assert.equal(undeclared.status, 400)
    assert.match(undeclared.body.error, /"extra" is not an input/)
    const outside = await ask('/api/studio/tools', { method: 'POST', headers: own, body: { action: 'run', tool: 'echo', inputs: { file: SOME_FILE_OUTSIDE } } })
    assert.equal(outside.status, 400)
    assert.match(outside.body.error, /outside the yard's folders/)
    assert.equal((await ask('/api/studio/tools', { method: 'POST', headers: own, body: { action: 'run', tool: 'nope' } })).status, 404)
    assert.equal((await ask('/api/studio/tools', { method: 'POST', headers: own, body: { action: 'shell', command: 'id' } })).status, 400)
    assert.equal((await ask('/api/studio/tools/files?dir=/etc', { headers: own })).status, 400)
    assert.equal((await ask('/api/studio/tools', { method: 'DELETE', headers: own })).status, 405)
    assert.equal((await ask('/api/studio/tools/else', { headers: own })).status, 404)

    // The page itself.
    const started = await ask('/api/studio/tools', { method: 'POST', headers: own, body: start })
    assert.equal(started.status, 200)
    const view = await until(async () => { const got = await ask(`/api/studio/tools/run?id=${started.body.run}`); return got.body.run.state !== 'running' ? got : null })
    assert.equal(view.body.run.state, 'done')
    assert.equal(view.body.run.by, 'owner (page)')
    assert.deepEqual(JSON.parse(view.body.text).args, ['--write', 'hello there'])
    const file = await ask(`/api/studio/tools/file?run=${started.body.run}&n=0`)
    assert.equal(file.status, 200)
    assert.equal(file.text, 'made')
    assert.match(file.type, /^text\/plain/)
    assert.equal((await ask(`/api/studio/tools/file?run=${started.body.run}&n=1`)).status, 404)
    assert.equal((await ask('/api/studio/tools/run?id=../../x')).status, 404)
  })
})

test('the phone\'s door: a paired phone runs a tool, and no key gets nothing', async () => {
  const y = yard()
  y.tool('echo', echoTool(), { 'echo.mjs': ECHO })
  const tools = y.make()
  const { phoneHandler } = await import('../server/phone.mjs')
  const TOKEN = 'a-long-enough-token-for-the-door-0123456789'
  const kept = process.env.BOTYARD_REFUSE_BOTS
  process.env.BOTYARD_REFUSE_BOTS = 'off'
  const handler = phoneHandler({ token: TOKEN, tools, devices: path.join(y.root, 'devices.json'), guard: y.root, crew: path.join(y.root, 'crew'), engine: { fetcher: async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }) }, sessions: async () => [] })
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const ask = (at, { method = 'GET', body, token = TOKEN, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = http.request(`http://127.0.0.1:${server.address().port}${at}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers } }, (res) => {
      let data = ''
      res.on('data', (chunk) => { data += chunk })
      res.on('end', () => { let json = null; try { json = JSON.parse(data) } catch { json = null } resolve({ status: res.statusCode, body: json, text: data }) })
    })
    req.on('error', reject)
    req.end(body ? JSON.stringify(body) : undefined)
  })
  try {
    const start = { action: 'run', tool: 'echo', inputs: { flag: 'write' } }
    assert.equal((await ask('/v1/tools', { token: '' })).status, 401)
    assert.equal((await ask('/v1/tools', { method: 'POST', body: start, token: 'wrong-token-wrong-token-wrong-token-1234' })).status, 401)
    // The door never answers a web page, signed in or not.
    assert.equal((await ask('/v1/tools', { method: 'POST', body: start, headers: { Origin: 'https://evil.example' } })).status, 403)
    const list = await ask('/v1/tools')
    assert.equal(list.status, 200)
    assert.deepEqual(list.body.tools.map((t) => t.id), ['echo'])
    const bad = await ask('/v1/tools', { method: 'POST', body: { ...start, inputs: { file: SOME_FILE_OUTSIDE } } })
    assert.equal(bad.status, 400)
    const started = await ask('/v1/tools', { method: 'POST', body: start })
    assert.equal(started.status, 200)
    const view = await until(async () => { const got = await ask(`/v1/tools/run?id=${started.body.run}`); return got.body.run.state !== 'running' ? got : null })
    assert.equal(view.body.run.state, 'done')
    assert.equal(view.body.run.by, 'owner (phone)')
    assert.equal((await ask(`/v1/tools/file?run=${started.body.run}&n=0`)).text, 'made')
    assert.equal((await ask('/v1/tools/files')).status, 200)
  } finally {
    server.close()
    server.closeAllConnections?.()
    if (kept === undefined) delete process.env.BOTYARD_REFUSE_BOTS; else process.env.BOTYARD_REFUSE_BOTS = kept
  }
})

test('toolsRequest answers only its own paths', async () => {
  const sent = []
  const send = (res, status, body) => sent.push([status, body])
  const yardStub = { list: async () => ({ tools: [] }) }
  assert.equal(await toolsRequest({ method: 'GET' }, {}, new URL('http://x/api/studio/tools'), { base: '/api/studio/tools', by: 'x', send, readBody: async () => ({}), yard: yardStub }), true)
  assert.equal(await toolsRequest({ method: 'GET' }, {}, new URL('http://x/api/studio/tools/other'), { base: '/api/studio/tools', by: 'x', send, readBody: async () => ({}), yard: yardStub }), false)
  assert.deepEqual(sent, [[200, { tools: [] }]])
})

test('the page: cards by kind, a form from the manifest, results by what they are', () => {
  const tool = { id: 'echo', name: 'Echo <b>', does: 'Prints.', kind: 'checks', inputs: [
    { name: 'file', type: 'file', label: 'File', hint: '', required: true, accept: ['txt'] },
    { name: 'loud', type: 'toggle', label: 'Loud', hint: '', required: false },
    { name: 'size', type: 'number', label: 'Size', hint: 'In pixels', required: false, default: 3, min: 1, max: 9, whole: true },
    { name: 'mode', type: 'choice', label: 'Mode', hint: '', required: false, options: [{ value: 'a', label: 'A' }] },
    { name: 'words', type: 'text', label: 'Words', hint: '', required: false, max: 50 },
  ], reads: true, heavy: true, queued: true, runnable: true, why: '', blocked: '', running: [], last: null, limit: '10 minutes', own: false }
  const sender = { ...tool, id: 'sender', name: 'Sender', kind: 'crew', runnable: false, blocked: 'outside', why: 'It sends something to other people, so it is not started from this page.', reads: false, heavy: false, inputs: [] }
  const html = toolsScreen({ kinds: [{ id: 'checks', name: 'Checks' }, { id: 'crew', name: 'Crew' }], tools: [tool, sender], problems: [{ id: 'broken', why: 'tool.json is not an object' }], runs: [], heavy: true })
  assert.match(html, /data-tools-search/)
  assert.match(html, /<h3>Checks <small>1<\/small><\/h3>/)
  assert.match(html, /Echo &lt;b&gt;/)
  assert.doesNotMatch(html, /Echo <b>/)
  assert.match(html, /Only reads/)
  assert.match(html, /Not run from here/)
  assert.match(html, /One tool file could not be read/)
  assert.match(toolsScreen({ kinds: [], tools: [], problems: [], runs: [], home: '/yard/tools' }), /This yard has no tools/)

  const page = toolScreen(tool, { kept: { size: 5 }, runs: [] })
  assert.match(page, /data-act="tool-run"(?! disabled)/)
  assert.match(page, /name="size" value="5" min="1" max="9" step="1"/)
  assert.match(page, /Pick a file/)
  assert.match(page, /class="toggle" type="checkbox" name="loud"/)
  const blocked = toolScreen(sender, {})
  assert.match(blocked, /data-act="tool-run" disabled/)
  assert.match(blocked, /It sends something to other people/)
  assert.match(inputHtml({ name: 'notes', type: 'text', label: 'Notes', hint: '', lines: true, max: 100 }, { notes: '<x>' }), /<textarea name="notes" rows="4" maxlength="100">&lt;x&gt;<\/textarea>/)
  assert.match(pickedHtml('/home/me/project/art/hero.png'), /<strong>hero\.png<\/strong> <small>in project\/art<\/small>/)
  assert.match(pickedHtml('', 'folder'), /No folder picked/)

  const run = { id: '20261214T120000-abcdef', state: 'done', results: [
    { n: 0, name: 'a.png', size: 2048, show: 'picture', path: '/r/a.png' }, { n: 1, name: 'b.mp4', size: 4096, show: 'video', path: '/r/b.mp4' },
    { n: 2, name: 'c.wav', size: 10, show: 'sound', path: '/r/c.wav' }, { n: 3, name: 'd.glb', size: 10, show: 'file', path: '/r/d.glb' }, { n: 4, name: 'e.md', size: 10, show: 'text', path: '/r/e.md' },
  ] }
  const results = resultsHtml(run)
  assert.match(results, /<img src="\/api\/studio\/tools\/file\?run=20261214T120000-abcdef&n=0"/)
  assert.match(results, /<video src="[^"]+n=1" controls/)
  assert.match(results, /<audio src="[^"]+n=2" controls/)
  assert.match(results, /n=3&download=1" download="d\.glb">Save/)
  assert.match(results, /n=4" target="_blank" rel="noopener">Open/)
  assert.match(resultsHtml({ id: 'x', state: 'done', results: [] }), /It made no files/)
  assert.equal(resultsHtml({ id: 'x', state: 'done', results: [] }, { answer: true }), '')

  const form = { elements: { file: { value: '/p/a.txt' }, loud: { checked: true }, size: { value: '4' }, mode: { value: '' }, words: { value: '' }, stray: { value: 'x' } } }
  assert.deepEqual(formValues(form, tool.inputs), { file: '/p/a.txt', loud: true, size: 4 })
})
