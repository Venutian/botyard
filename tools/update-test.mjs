/** Which published file each app updates itself from, and which version is newer (desktop/update.cjs, src/update.ts). */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { APP_VERSION } from '../src/door.ts'
import { newer as phoneNewer, newerApk, phoneApk } from '../src/update.ts'

const desktop = createRequire(import.meta.url)('../desktop/update.cjs')

// Both apps read versions the same way.
const pairs = [
  ['2.11.0', '2.10.2', true], ['v2.11.0', '2.11.0', false], ['2.10.10', '2.10.9', true], ['2.9.0', '2.10.0', false],
  ['3.0.0', '2.99.99', true], ['1.16.0', '1.16.0', false], ['1.17.0-beta', '1.16.0', true], ['junk', '1.0.0', false], ['1.0.0', '', false],
]
for (const [a, b, want] of pairs) {
  assert.equal(desktop.newer(a, b), want, `desktop: ${a} newer than ${b}`)
  assert.equal(phoneNewer(a, b), want, `phone: ${a} newer than ${b}`)
}

// A release as GitHub gives it, with the files release.yml names.
const asset = (name) => ({ name, browser_download_url: `https://github.com/Venutian/botyard/releases/download/v2.12.0/${name}`, size: 100 })
const release = {
  tag_name: 'v2.12.0',
  draft: false,
  prerelease: false,
  assets: ['Botyard-2.12.0-linux-amd64.deb', 'Botyard-2.12.0-linux-x86_64.AppImage', 'Botyard-2.12.0-mac-arm64.dmg', 'Botyard-2.12.0-mac-x64.dmg', 'Botyard-2.12.0-win-x64.exe', 'Botyard-phone-1.17.0-android-arm64.apk', 'SHA256SUMS.txt'].map(asset),
}

// The release workflow still names its files the way the apps look for them.
const workflow = fs.readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
assert.match(workflow, /Botyard-phone-\$version-android-arm64\.apk/)
assert.equal(JSON.parse(fs.readFileSync(new URL('../desktop/package.json', import.meta.url), 'utf8')).build.artifactName, 'Botyard-${version}-${os}-${arch}.${ext}')

// The desktop app picks its own system's file and how to put it in place.
const pick = (platform, arch, appImage = '') => desktop.pick(release, { platform, arch, appImage })
assert.deepEqual([pick('linux', 'x64', '/opt/Botyard.AppImage')?.name, pick('linux', 'x64', '/opt/Botyard.AppImage')?.how], ['Botyard-2.12.0-linux-x86_64.AppImage', 'appimage'])
assert.deepEqual([pick('linux', 'x64')?.name, pick('linux', 'x64')?.how], ['Botyard-2.12.0-linux-amd64.deb', 'page'])
assert.deepEqual([pick('win32', 'x64')?.name, pick('win32', 'x64')?.how], ['Botyard-2.12.0-win-x64.exe', 'nsis'])
assert.equal(pick('darwin', 'arm64')?.name, 'Botyard-2.12.0-mac-arm64.dmg')
assert.equal(pick('darwin', 'x64')?.name, 'Botyard-2.12.0-mac-x64.dmg')
assert.equal(pick('darwin', 'arm64')?.how, 'dmg')
assert.equal(pick('darwin', 'arm64')?.version, '2.12.0')
// No file for a system the release does not build, a draft or a pre-release, or a file of another version.
assert.equal(pick('linux', 'arm64', '/x.AppImage'), null)
assert.equal(pick('win32', 'arm64'), null)
assert.equal(desktop.pick({ ...release, prerelease: true }, { platform: 'win32', arch: 'x64' }), null)
assert.equal(desktop.pick({ ...release, draft: true }, { platform: 'win32', arch: 'x64' }), null)
assert.equal(desktop.pick({ ...release, tag_name: 'v2.13.0' }, { platform: 'win32', arch: 'x64' }), null)
assert.equal(desktop.pick({ tag_name: 'latest', assets: release.assets }, { platform: 'win32', arch: 'x64' }), null)

// The checksum a release's SHA256SUMS.txt gives a file, and nothing for a file it does not list.
const sum = 'a'.repeat(64)
const sums = `${'b'.repeat(64)}  Botyard-2.12.0-win-x64.exe\n${sum}  Botyard-2.12.0-linux-x86_64.AppImage\r\n`
assert.equal(desktop.sumOf(sums, 'Botyard-2.12.0-linux-x86_64.AppImage'), sum)
assert.equal(desktop.sumOf(`${sum} *Botyard-2.12.0-mac-x64.dmg`, 'Botyard-2.12.0-mac-x64.dmg'), sum)
assert.equal(desktop.sumOf(sums, 'Botyard-2.12.0-mac-x64.dmg'), '')
assert.equal(desktop.sumOf('', 'x'), '')

// The phone app takes the APK, with its own version (not the tag's), and only an https address.
assert.deepEqual(phoneApk(release), { version: '1.17.0', name: 'Botyard-phone-1.17.0-android-arm64.apk', url: asset('Botyard-phone-1.17.0-android-arm64.apk').browser_download_url, size: 100 })
assert.equal(phoneApk({ ...release, prerelease: true }), null)
assert.equal(phoneApk({ assets: [{ ...asset('Botyard-phone-1.17.0-android-arm64.apk'), browser_download_url: 'http://x/y.apk' }] }), null)
assert.equal(phoneApk({ assets: [asset('Botyard-phone-1.17.0-android-x86_64.apk')] }), null)
assert.equal(phoneApk(null), null)
assert.equal(phoneApk('nonsense'), null)

// Asked for: a newer APK is offered, this one or an older one is not, and a refusal is an error.
const answer = (body, status = 200) => async () => ({ ok: status === 200, status, json: async () => body })
assert.equal((await newerApk('1.16.0', answer(release)))?.version, '1.17.0')
assert.equal(await newerApk('1.17.0', answer(release)), null)
assert.equal(await newerApk('1.18.0', answer(release)), null)
// The API refuses (its 60 an hour per address is shared on a phone network): the release pages are read instead.
const pages = (tag, html, api = 403) => async (url) => url.includes('api.github.com') ? { ok: false, status: api, json: async () => ({}) } // release-check: allow
  : url.endsWith('/latest') ? { ok: true, status: 200, url: `https://github.com/Venutian/botyard/releases/tag/${tag}` } // release-check: allow
  : { ok: true, status: 200, text: async () => html }
const list = '<a href="/Venutian/botyard/releases/download/v2.14.0/Botyard-2.14.0-win-x64.exe">x</a><a href="/Venutian/botyard/releases/download/v2.14.0/Botyard-phone-1.19.0-android-arm64.apk">y</a>' // release-check: allow
assert.deepEqual(await newerApk('1.18.0', pages('v2.14.0', list)), { version: '1.19.0', name: 'Botyard-phone-1.19.0-android-arm64.apk', url: 'https://github.com/Venutian/botyard/releases/download/v2.14.0/Botyard-phone-1.19.0-android-arm64.apk', size: 0 }) // release-check: allow
assert.equal(await newerApk('1.19.0', pages('v2.14.0', list)), null)
assert.equal(await newerApk('1.18.0', pages('v2.14.0', 'no files here')), null)
// A file list of another release is not taken for this one.
assert.equal(await newerApk('1.18.0', pages('v2.15.0', list)), null)
// Both refuse: an error, so the app can say it could not look.
await assert.rejects(newerApk('1.16.0', async () => ({ ok: false, status: 403, url: '' })), /latest/)
assert.equal(typeof APP_VERSION, 'string')

console.log('update: ok')
