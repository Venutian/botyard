/**
 * A helper Botyard starts as its own program (the timetable's github-issues) is not the program that runs the
 * engine. The owner's key is in that program's memory, so the helper holds none: it names itself and calls as a
 * script (lib/engine.mjs, callAsScript). Against a real engine that refuses a call with no key, from a real second
 * program.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ownerKeyHeaders } from '../server/engine/caller.mjs'
import { startEngine } from '../server/engine/main.mjs'

const LIB = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server', 'lib', 'engine.mjs')).href
const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'github-issues.mjs')

/** Run a second Node program against the engine at `base` whose yard is `dataDir`; never rejects. */
const second = (args, { base, dataDir }) => new Promise((resolve) => {
  const env = { PATH: process.env.PATH, HOME: path.dirname(dataDir), BOTYARD_HOME: dataDir, BOTYARD_API_URL: base }
  execFile(process.execPath, args, { env, timeout: 30_000 }, (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr }))
})
const ask = (name) => `
  const { call, callAsScript } = await import(${JSON.stringify(LIB)})
  ${name ? `callAsScript(${JSON.stringify(name)})` : ''}
  try { console.log(JSON.stringify(await call(process.argv[1], { method: process.argv[2] || 'GET', body: process.argv[3] ? JSON.parse(process.argv[3]) : undefined }))) }
  catch (err) { console.error(err.status + ' ' + err.message); process.exit(2) }
`

test('a helper started as its own program calls the engine as the script it names, never as the owner', async () => {
  const dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'helper-script-')), 'data')
  const engine = await startEngine({ dataDir, port: 0, runs: false, log: () => {}, keyMode: 'enforce' })
  try {
    const at = { base: `http://127.0.0.1:${engine.server.address().port}`, dataDir }
    const owner = async (method, where, body) => {
      const res = await fetch(`${at.base}/api${where}`, { method, headers: { 'Content-Type': 'application/json', ...ownerKeyHeaders(path.join(dataDir, 'keys')) }, body: body === undefined ? undefined : JSON.stringify(body) })
      return res.json()
    }
    const [company] = await owner('GET', '/companies')
    assert.equal((await second(['--input-type=module', '-e', ask('whoever'), '/companies'], at)).code, 0, 'the scripts key is there to read')

    // With no name it is nobody: the owner's key is not in a file, and the answer says what to do.
    const nobody = await second(['--input-type=module', '-e', ask(''), '/companies'], at)
    assert.equal(nobody.code, 2)
    assert.match(nobody.stderr, /^401 This program is not the Botyard that runs the engine/)

    // Named, it reads and writes as that script, and the engine counts it under that name.
    const read = await second(['--input-type=module', '-e', ask('github-issues'), `/companies/${company.id}/projects`], at)
    assert.equal(read.code, 0, read.stderr)
    assert.deepEqual(JSON.parse(read.stdout), [])
    const wrote = await second(['--input-type=module', '-e', ask('github-issues'), `/companies/${company.id}/issues`, 'POST', JSON.stringify({ title: 'From an issue' })], at)
    assert.equal(wrote.code, 0, wrote.stderr)
    const tally = (await owner('GET', '/script-calls')).scripts
    assert.deepEqual([tally['github-issues'].calls, tally['github-issues'].writes], [2, 1])

    // What only the owner may do stays refused to it.
    const settings = await second(['--input-type=module', '-e', ask('github-issues'), '/instance/settings/general', 'PATCH', JSON.stringify({ keyboardShortcuts: true })], at)
    assert.equal(settings.code, 2)
    assert.match(settings.stderr, /^403 Only the owner changes Botyard's settings; a script may not/)

    // The timetable's own program, as the timetable starts it: no switch is on, so there is nothing to do, and it ends well.
    const pass = await second([TOOL], at)
    assert.equal(pass.code, 0, pass.stderr)
    assert.match(pass.stdout, /nothing to do/)
  } finally { engine.stop() }
})

test('the program that holds the owner\'s key calls as the owner, whatever it named itself', async () => {
  const dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'helper-owner-')), 'data')
  const before = { home: process.env.BOTYARD_HOME, url: process.env.BOTYARD_API_URL }
  const engine = await startEngine({ dataDir, port: 0, runs: false, log: () => {}, keyMode: 'enforce' })
  process.env.BOTYARD_HOME = dataDir
  process.env.BOTYARD_API_URL = `http://127.0.0.1:${engine.server.address().port}`
  const { call, callAsScript } = await import('../server/lib/engine.mjs')
  try {
    callAsScript('github-issues')
    assert.equal((await call('/instance/settings/general', { method: 'PATCH', body: { keyboardShortcuts: true } })).keyboardShortcuts, true)
    assert.deepEqual((await call('/script-calls')).scripts, {}, 'none of it was a script\'s call')
  } finally {
    callAsScript('')
    engine.stop()
    for (const [k, v] of [['BOTYARD_HOME', before.home], ['BOTYARD_API_URL', before.url]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  }
})
