/**
 * The desktop app keeps itself up to date from Botyard's published GitHub releases.
 *
 * At start and every few hours it asks for the latest release. When that is newer than this app, it
 * downloads this system's file in the background, checks it against the release's SHA256SUMS.txt, and
 * only then shows one quiet "Restart to update" button in the bar. Pressing it:
 *
 *   Linux AppImage   puts the new AppImage in place of this one and starts it
 *   Windows          runs the new installer silently, which starts Botyard again when it is done
 *   macOS            opens the new disk image and closes Botyard: drag it to Applications. The builds are
 *                    unsigned, and the Mac's own updater only accepts a signed app.
 *   Linux .deb       opens the new .deb's download in the browser (installing it needs the owner's password)
 *
 * The pure parts (which file, which version is newer, the checksum) are tested in tools/update-test.mjs.
 */
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')

const LATEST = 'https://api.github.com/repos/Venutian/botyard/releases/latest' // the repository's own releases. release-check: allow
const FIRST_MS = 20 * 1000
const EVERY_MS = 4 * 60 * 60 * 1000

/** `v2.11.0` or `2.11.0` as three numbers, or null. */
function parse(version) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:$|[-+])/.exec(String(version || '').trim())
  return m ? m.slice(1, 4).map(Number) : null
}

/** Whether version `a` is newer than version `b`. Anything unreadable is never newer. */
function newer(a, b) {
  const x = parse(a)
  const y = parse(b)
  if (!x || !y) return false
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]
  return false
}

/**
 * The release's file for this computer, and how it is put in place: `appimage`, `nsis`, `dmg` or `page`.
 * `appImage` is the path of the running AppImage on Linux (process.env.APPIMAGE), empty when installed from a .deb.
 */
function pick(release, { platform, arch, appImage }) {
  const version = parse(release?.tag_name)?.join('.')
  if (!version || release.draft || release.prerelease) return null
  const named = (end, how) => {
    const asset = (release.assets || []).find((a) => a.name === `Botyard-${version}-${end}`)
    return asset ? { version, how, name: asset.name, url: asset.browser_download_url, size: asset.size } : null
  }
  if (platform === 'win32' && arch === 'x64') return named('win-x64.exe', 'nsis')
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) return named(`mac-${arch}.dmg`, 'dmg')
  if (platform === 'linux' && arch === 'x64') return appImage ? named('linux-x86_64.AppImage', 'appimage') : named('linux-amd64.deb', 'page')
  return null
}

/** The SHA-256 a SHA256SUMS.txt (`sha256sum` output) gives for one file name, or ''. */
function sumOf(text, name) {
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim())
    if (m && m[2] === name) return m[1].toLowerCase()
  }
  return ''
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    fs.createReadStream(file).on('error', reject).on('data', (d) => hash.update(d)).on('end', () => resolve(hash.digest('hex')))
  })
}

/**
 * The updater. `onChange(ready)` is told when an update is ready (or null). `apply()` puts it in place.
 * Nothing is downloaded twice: a file already checked for the same version is used as it is.
 */
function updater({ app, shell, fetch, current, platform = process.platform, arch = process.arch, appImage = process.env.APPIMAGE || '', dir, onChange, log = () => {} }) {
  let ready = null
  let busy = false
  const headers = { 'User-Agent': `Botyard-desktop/${current}`, Accept: 'application/vnd.github+json' }

  async function get(url, accept) {
    const res = await fetch(url, { headers: accept ? { ...headers, Accept: accept } : headers, redirect: 'follow' })
    if (!res.ok) throw new Error(`${url} answered ${res.status}`)
    return res
  }

  async function download(found, release) {
    const sums = release.assets.find((a) => a.name === 'SHA256SUMS.txt')
    if (!sums) throw new Error('the release has no SHA256SUMS.txt, so its file cannot be checked')
    const want = sumOf(await (await get(sums.browser_download_url, 'application/octet-stream')).text(), found.name)
    if (!want) throw new Error(`SHA256SUMS.txt does not list ${found.name}`)
    // An AppImage is downloaded beside the running one, so putting it in place is one rename on the same disk.
    const target = found.how === 'appimage' ? `${appImage}.update` : path.join(dir, found.name)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    if (fs.existsSync(target) && (await sha256(target)) === want) return target
    const part = `${target}.part`
    const res = await get(found.url, 'application/octet-stream')
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(part))
    const have = await sha256(part)
    if (have !== want) {
      fs.rmSync(part, { force: true })
      throw new Error(`${found.name} did not match its checksum`)
    }
    fs.renameSync(part, target)
    return target
  }

  async function check() {
    if (busy || ready) return
    busy = true
    try {
      const release = await (await get(LATEST)).json()
      if (!newer(release.tag_name, current)) return
      const found = pick(release, { platform, arch, appImage })
      if (!found) return log(`Botyard ${release.tag_name} is out, with no file for ${platform} ${arch}`)
      if (found.how === 'page') {
        ready = { ...found }
      } else {
        try {
          ready = { ...found, file: await download(found, release) }
        } catch (err) {
          // A folder the app may not write to (an AppImage in /opt): the browser gets it instead.
          if (found.how !== 'appimage' || !['EACCES', 'EPERM', 'EROFS'].includes(err.code)) throw err
          ready = { ...found, how: 'page' }
        }
      }
      log(`Botyard ${found.version} is ready (${ready.how})`)
      onChange(ready)
    } catch (err) {
      log(`No update: ${err.message}`)
    } finally {
      busy = false
    }
  }

  function apply() {
    if (!ready) return
    const { how, file, url } = ready
    if (how === 'page') return shell.openExternal(url)
    if (how === 'dmg') {
      shell.openPath(file)
      return setTimeout(() => app.quit(), 1500)
    }
    if (how === 'appimage') {
      fs.chmodSync(file, 0o755)
      fs.renameSync(file, appImage)
      // Started once this one has gone, so it is not turned away as a second copy.
      app.relaunch({ execPath: appImage, args: [] })
    }
    // The installer closes what is left of Botyard, installs where it was installed, and starts it again.
    if (how === 'nsis') spawn(file, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref()
    app.quit()
  }

  return {
    check,
    apply,
    get ready() { return ready },
    start() {
      setTimeout(check, FIRST_MS)
      setInterval(check, EVERY_MS).unref?.()
    },
  }
}

module.exports = { newer, pick, sumOf, updater, LATEST }
