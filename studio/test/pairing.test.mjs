/**
 * Pairing a phone: the door's settings under the names the door reads, a link that carries a code
 * good once (or, on request, a key as before), and the map's Pair a phone, which opens the door at
 * once with no restart.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ensureDoor, localAddresses, pairPhone, readDoor } from '../server/lib/pairing.mjs'
import { codesFile } from '../server/lib/pair-codes.mjs'
import { pairOpen, pairRequest } from '../../src/sign.ts'

const studio = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'studio-pair-'))
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })

test('the first pairing writes the door settings with the names the door reads, open to the home network', () => {
  const dir = temp()
  const file = path.join(dir, 'phone.env')
  const devices = path.join(dir, 'devices.json')
  const { settings, made } = ensureDoor({ file, devices })
  assert.equal(made, true)
  assert.match(settings.BOTYARD_PHONE_TOKEN, /^[0-9a-f]{64}$/)
  assert.deepEqual([settings.BOTYARD_PHONE_HOST, settings.BOTYARD_PHONE_PORT], ['0.0.0.0', '5288'])
  assert.equal(JSON.parse(fs.readFileSync(devices, 'utf8')).sharedRetired, true, 'the shared token opens nothing')
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0, 'readable by its owner alone')
  // A second pairing keeps the token.
  assert.equal(ensureDoor({ file, devices }).settings.BOTYARD_PHONE_TOKEN, settings.BOTYARD_PHONE_TOKEN)
})

test('a door file from an earlier copy, written with the old names, is read and written again with the new ones', () => {
  const dir = temp()
  const file = path.join(dir, 'phone.env')
  fs.writeFileSync(file, `BOTYARD_PHONE_TOKEN=${'b'.repeat(64)}\nSTUDIO_PHONE_HOST=0.0.0.0\nSTUDIO_PHONE_PORT=6100\n`)
  assert.equal(readDoor(file).BOTYARD_PHONE_PORT, '6100')
  ensureDoor({ file, devices: path.join(dir, 'devices.json') })
  const text = fs.readFileSync(file, 'utf8')
  assert.doesNotMatch(text, /STUDIO_PHONE/)
  assert.match(text, /^BOTYARD_PHONE_HOST=0\.0\.0\.0$/m)
  assert.match(text, /^BOTYARD_PHONE_PORT=6100$/m)
  assert.match(text, new RegExp(`^BOTYARD_PHONE_TOKEN=${'b'.repeat(64)}$`, 'm'))
})

test('a pairing link carries the address, the port and a code of its own, and no key', () => {
  const dir = temp()
  const options = { file: path.join(dir, 'phone.env'), devices: path.join(dir, 'devices.json') }
  const before = Date.now()
  const one = pairPhone({ ...options, name: 'Phone one', host: '192.168.1.20' })
  const two = pairPhone({ ...options, name: 'Phone two', host: '192.168.1.20' })
  assert.match(one.link, /^botyard:\/\/connect\?host=192\.168\.1\.20%3A5288&code=[0-9a-f]{64}$/)
  assert.notEqual(one.link, two.link)
  // No phone is in the keyring until a code is handed in at the door.
  assert.deepEqual([one.first, two.first, two.phones], [true, false, 0])
  assert.ok(one.expires >= before + 10 * 60 * 1000 && one.expires <= Date.now() + 10 * 60 * 1000, 'a code runs out ten minutes after it is made')
  // Only a hash of each code is kept, in a file its owner alone can read.
  const kept = fs.readFileSync(codesFile(options.devices), 'utf8')
  assert.ok(!kept.includes(new URL(one.link.replace('botyard:', 'http:')).searchParams.get('code')))
  if (process.platform !== 'win32') assert.equal(fs.statSync(codesFile(options.devices)).mode & 0o077, 0)
  const edge = pairPhone({ ...options, host: '192.168.1.20', edge: { studio: 'https://studio.example.org', gate: 'c'.repeat(64) } })
  assert.match(edge.link, /&code=[0-9a-f]{64}&edge=https%3A%2F%2Fstudio\.example\.org&gate=c{64}$/)
})

test('a link with a permanent key in it is still made on request, as every link was before codes', () => {
  const dir = temp()
  const options = { file: path.join(dir, 'phone.env'), devices: path.join(dir, 'devices.json') }
  const old = pairPhone({ ...options, name: 'Old phone', host: '192.168.1.20', key: true })
  assert.match(old.link, /^botyard:\/\/connect\?host=192\.168\.1\.20%3A5288&token=[0-9a-f]{64}&device=[0-9a-f-]{36}$/)
  assert.deepEqual([old.phones, old.expires], [1, null])
  // Only a hash of the key is kept.
  assert.ok(!fs.readFileSync(options.devices, 'utf8').includes(new URL(old.link.replace('botyard:', 'http:')).searchParams.get('token')))
})

test('npm run pair prints a link with a code; --key makes one with a permanent key; --edge adds the way in from away', async (t) => {
  const tool = path.resolve(studio, '..', 'tools', 'pair.mjs')
  if (!fs.existsSync(path.resolve(studio, '..', 'node_modules', 'qrcode-terminal'))) return t.skip('the app\'s packages are not installed')
  const home = temp()
  const run = (...args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [tool, ...args], { env: { PATH: process.env.PATH, HOME: home, BOTYARD_HOME: path.join(home, 'yard'), NODE_NO_WARNINGS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (c) => { out += c })
    child.stderr.on('data', (c) => { out += c })
    child.on('close', (status) => resolve({ status, out }))
  })
  const coded = await run('--link', '--name', 'Desk phone', '192.168.1.20')
  assert.equal(coded.status, 0, coded.out)
  assert.match(coded.out, /^botyard:\/\/connect\?host=192\.168\.1\.20%3A5288&code=[0-9a-f]{64}$/m)
  assert.match(coded.out, /once, within 10 minutes/)
  assert.doesNotMatch(coded.out, /token=/)
  const keyed = await run('--link', '--key', '192.168.1.20')
  assert.match(keyed.out, /^botyard:\/\/connect\?host=192\.168\.1\.20%3A5288&token=[0-9a-f]{64}&device=[0-9a-f-]{36}$/m)
  // Without --link the link is only in the code to scan.
  assert.doesNotMatch((await run('192.168.1.20')).out, /botyard:\/\//)
  assert.equal((await run('--edge', '192.168.1.20')).status, 1, '--edge needs the edge settings')
  fs.writeFileSync(path.join(home, 'yard', 'config', 'edge.json'), JSON.stringify({ studio: 'https://studio.example.org', play: 'https://play.example.org', gate: 'c'.repeat(64) }))
  assert.match((await run('--edge', '--link', '192.168.1.20')).out, /&code=[0-9a-f]{64}&edge=https%3A%2F%2Fstudio\.example\.org&gate=c{64}$/m)
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'yard', 'config', 'devices.json'), 'utf8')).devices.length, 1, 'only the --key link made a phone')
})

test('the address offered is one on the local network, a home network first, never a container or tunnel', () => {
  const at = (address, internal = false) => ({ address, family: 'IPv4', internal })
  assert.deepEqual(localAddresses({ lo: [at('127.0.0.1', true)], docker0: [at('172.17.0.1')], wg0: [at('10.88.0.1')], eth0: [at('10.0.0.5')], wlan0: [at('192.168.1.20'), at('169.254.3.3')] }), ['192.168.1.20', '10.0.0.5'])
  assert.throws(() => pairPhone({ file: path.join(temp(), 'p.env'), devices: path.join(temp(), 'd.json'), interfaces: {} }), /no address on a network/)
})

test('pairing from the map opens the closed door at once, and the code is handed in for a key that gets in', async (t) => {
  const home = temp()
  const ports = { PORT: await freePort(), BOTYARD_ENGINE_PORT: await freePort(), BOTYARD_PHONE_PORT: await freePort(), BOTYARD_PREVIEW_PORT: await freePort() }
  const env = { PATH: process.env.PATH, HOME: home, BOTYARD_HOME: path.join(home, 'yard'), BOTYARD_PHONE_HOST: '127.0.0.1', BOTYARD_ENGINE_RUNS: 'off', BOTYARD_TIMETABLE: 'off', NODE_NO_WARNINGS: '1', BOTYARD_REFUSE_BOTS: 'off', ...Object.fromEntries(Object.entries(ports).map(([k, v]) => [k, String(v)])) }
  const child = spawn(process.execPath, [path.join(studio, 'server', 'studio.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(() => child.kill('SIGTERM'))
  let out = ''
  child.stdout.on('data', (c) => { out += c })
  child.stderr.on('data', (c) => { out += c })
  const end = Date.now() + 60000
  while (!out.includes('Botyard →') && Date.now() < end && child.exitCode === null) await new Promise((r) => setTimeout(r, 50))
  assert.match(out, /Botyard →/, out)
  const at = `http://127.0.0.1:${ports.PORT}/api/studio/pair`
  let state = await (await fetch(at)).json()
  assert.deepEqual([state.open, state.phones], [false, 0])
  const paired = await (await fetch(at, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Test phone', host: '192.168.1.20' }) })).json()
  assert.equal(paired.open, true, paired.why)
  assert.equal(paired.port, ports.BOTYARD_PHONE_PORT)
  // The link carries a code, not a key: the phone hands it in at the door for a key of its own.
  const code = new URL(paired.link.replace('botyard:', 'http:')).searchParams.get('code')
  assert.match(code, /^[0-9a-f]{64}$/)
  assert.equal((await (await fetch(at)).json()).phones, 0, 'no phone is paired until the code is handed in')
  const asked = pairRequest(code)
  const answer = await fetch(`http://127.0.0.1:${ports.BOTYARD_PHONE_PORT}/v1/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(asked) })
  assert.equal(answer.status, 200)
  const { key } = pairOpen(code, asked.nonce, await answer.json())
  const door = `http://127.0.0.1:${ports.BOTYARD_PHONE_PORT}/v1/first-run`
  assert.equal((await fetch(door)).status, 401, 'no key, no way in')
  const first = await fetch(door, { headers: { Authorization: `Bearer ${key}` } })
  assert.equal(first.status, 200)
  assert.equal((await first.json()).steps.find((s) => s.id === 'phone').state, 'done')
  state = await (await fetch(at)).json()
  assert.deepEqual([state.open, state.phones], [true, 1])
  // The link is the key: a page on another site is not given one.
  const refused = await fetch(at, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{}' })
  assert.equal(refused.status, 403)
})
