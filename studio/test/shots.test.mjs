/**
 * The picture taker's own rules, without a browser: which pictures there are, and that it says
 * plainly when it cannot work. Taking the pictures themselves needs a browser and is run by hand.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SHOTS, browserEnv, findBrowser, startBrowser, takeShots } from '../tools/shots.mjs'

test('the pictures are the ones the front page shows: the yard by day and night, what needs you, the work list, a job, a run, a bot\'s settings and instructions, Setup, the phone', () => {
  assert.deepEqual(SHOTS.map((shot) => shot.name), ['map', 'night', 'needs', 'work', 'work-night', 'job', 'job-night', 'status', 'crewmap', 'crewmap-night', 'run', 'crew', 'rules', 'setup', 'engram', 'engram-note', 'engram-night', 'home-phone', 'work-phone', 'job-phone', 'status-phone', 'engram-phone', 'phone'])
  // Every picture the front page points to is one this takes, and it takes no other.
  const readme = fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', 'README.md'), 'utf8')
  const used = [...readme.matchAll(/studio\/docs\/images\/([\w-]+\.png)/g)].map((found) => found[1]).sort()
  assert.deepEqual(SHOTS.map((shot) => shot.file).sort(), used)
  assert.equal(new Set(SHOTS.map((shot) => shot.file)).size, SHOTS.length)
  for (const shot of SHOTS) {
    assert.match(shot.file, /^[a-z-]+\.png$/)
    assert.ok(shot.what.length > 10 && shot.view, `${shot.name} says what it shows and which view it is`)
    // A view that opens a panel must put something on the page before it counts.
    // One that replaces the home's own words (the yard, the crew map at night) must still say something (`fewer`).
    if (shot.clicks.length) assert.ok(shot.needs >= 50 || shot.fewer, `${shot.name} is not taken empty`)
  }
})

test('a browser is found where one is installed, the one named first', () => {
  assert.equal(findBrowser({}, () => false), '')
  assert.equal(findBrowser({}, (file) => file === '/usr/bin/chromium'), '/usr/bin/chromium')
  assert.equal(findBrowser({ BOTYARD_BROWSER: '/opt/mine' }, () => true), '/opt/mine')
})

test('it says so when it cannot work, before starting anything', async () => {
  await assert.rejects(takeShots({ names: ['nothing'], log: () => {} }), /No picture is called nothing\. There are: map, night, needs, work, work-night, job, job-night, status, crewmap, crewmap-night, run, crew, rules, setup, engram, engram-note, engram-night, home-phone, work-phone, job-phone, status-phone, engram-phone, phone/)
  await assert.rejects(takeShots({ browser: '', log: () => {} }), /No browser was found/)
})

// Where the browser may not write to the caller's home folder (a run whose home is closed), it has to be given its own.
test('the browser gets home folders inside its throwaway profile, the rest of the environment unchanged, and they go with it', { skip: process.platform === 'win32' && 'the stand-in browser is a script' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stand-in-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const browser = path.join(dir, 'browser')
  const seen = path.join(dir, 'seen.json')
  fs.writeFileSync(browser, `#!${process.execPath}\nrequire('fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ env: process.env, args: process.argv }))\n`, { mode: 0o755 })
  process.env.LIGHTHOUSE_KEPT = 'yes'
  t.after(() => { delete process.env.LIGHTHOUSE_KEPT })

  // The stand-in ends at once and never listens, which the start waits out before it says so.
  await assert.rejects(startBrowser(browser), /did not start as a headless browser/)

  const { env, args } = JSON.parse(fs.readFileSync(seen, 'utf8'))
  const profile = args.find((arg) => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length)
  for (const name of ['HOME', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME']) assert.ok(env[name]?.startsWith(profile + path.sep), `${name} is inside the profile, not ${env[name]}`)
  assert.equal(env.PATH, process.env.PATH)
  assert.equal(env.LIGHTHOUSE_KEPT, 'yes')
  assert.equal(fs.existsSync(profile), false)
})

test('fonts a person installed for themselves are still found from the browser\'s own home, and stay when it goes', { skip: process.platform !== 'linux' && 'fontconfig is how Linux finds them' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fonts-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const home = path.join(dir, 'home')
  const profile = path.join(dir, 'profile')
  for (const folder of ['.fonts', '.local/share/fonts', '.config/fontconfig']) {
    fs.mkdirSync(path.join(home, folder), { recursive: true })
    fs.writeFileSync(path.join(home, folder, 'mine'), folder)
  }
  const env = browserEnv(profile, { HOME: home })
  assert.equal(fs.readFileSync(path.join(env.HOME, '.fonts', 'mine'), 'utf8'), '.fonts')
  assert.equal(fs.readFileSync(path.join(env.XDG_DATA_HOME, 'fonts', 'mine'), 'utf8'), '.local/share/fonts')
  assert.equal(fs.readFileSync(path.join(env.XDG_CONFIG_HOME, 'fontconfig', 'mine'), 'utf8'), '.config/fontconfig')
  fs.rmSync(profile, { recursive: true, force: true })
  assert.equal(fs.readFileSync(path.join(home, '.local/share/fonts', 'mine'), 'utf8'), '.local/share/fonts')
})
