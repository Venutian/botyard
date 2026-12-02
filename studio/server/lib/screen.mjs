/**
 * The PC's screen for the phone, as one JPEG at a time (`GET /v1/screen`): view only.
 *
 * Wayland: screen-shot.py copies the first screen with ext-image-copy-capture (COSMIC, recent wlroots,
 * KDE), waking it first when it sleeps, since a sleeping screen draws nothing. X11: ffmpeg's x11grab.
 * ffmpeg makes the JPEG either way. A locked PC shows its lock screen, nothing behind it.
 *
 * There is no control of the PC from here. COSMIC offers no virtual pointer, so a tap would need
 * /dev/uinput, which writes input as root does; and keys alone would type into the lock screen. The
 * view stays a view. `BOTYARD_SCREEN=off` turns it off.
 */
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const SHOT = fileURLToPath(new URL('../screen-shot.py', import.meta.url))
export const SCREEN_WIDTH = 1280
const FRESH_MS = 600
const TIME_LIMIT_MS = 10_000

/** Runs a program with `input`, and hands back its stdout as bytes, or throws with its stderr's last line. */
function run(cmd, args, { input, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    const out = []
    let err = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), TIME_LIMIT_MS)
    child.stdout.on('data', (b) => out.push(b))
    child.stderr.on('data', (b) => { err = (err + b).slice(-2000) })
    child.on('error', (e) => { clearTimeout(timer); reject(e) })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(Buffer.concat(out))
      else reject(Object.assign(new Error(err.trim().split('\n').pop() || `${cmd} stopped (${code})`), { code }))
    })
    child.stdin.on('error', () => undefined)
    child.stdin.end(input)
  })
}

/** The header screen-shot.py writes before the pixels: width, height, stride and ffmpeg's pixel format. */
export function readShot(bytes) {
  const end = bytes.indexOf(10)
  const head = end > 0 ? bytes.subarray(0, end).toString() : ''
  const m = /^(\d+) (\d+) (\d+) ([a-z0-9]+)$/.exec(head)
  if (!m) throw new Error('The screen copy could not be read')
  const [width, height, stride] = [Number(m[1]), Number(m[2]), Number(m[3])]
  return { width, height, stride, format: m[4], pixels: bytes.subarray(end + 1, end + 1 + stride * height) }
}

const jpegArgs = (width) => ['-vf', `scale='min(${width},iw)':-2`, '-q:v', '7', '-frames:v', '1', '-f', 'mjpeg', '-']

/** One JPEG of the PC's first screen. */
export async function grabScreen({ env = process.env, width = SCREEN_WIDTH, python = 'python3', ffmpeg = 'ffmpeg' } = {}) {
  if (env.WAYLAND_DISPLAY) {
    const shot = readShot(await run(python, ['-I', SHOT], { env }))
    return run(ffmpeg, ['-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', shot.format, '-s', `${shot.stride / 4}x${shot.height}`, '-i', '-', ...jpegArgs(width)], { input: shot.pixels, env })
  }
  if (env.DISPLAY) return run(ffmpeg, ['-loglevel', 'error', '-f', 'x11grab', '-i', env.DISPLAY, ...jpegArgs(width)], { env })
  throw Object.assign(new Error('This PC has no screen the door can see'), { status: 404 })
}

/**
 * The screen, shared: phones asking within FRESH_MS get the same picture, and only one copy is made at
 * a time. `grab` is the way to take one (grabScreen, or a stand-in in tests).
 */
export function screenView({ grab = grabScreen, env = process.env, now = () => Date.now() } = {}) {
  let last = { at: -Infinity, jpeg: null }
  let running = null
  return {
    on: env.BOTYARD_SCREEN !== 'off',
    async frame() {
      if (now() - last.at < FRESH_MS && last.jpeg) return last.jpeg
      running ??= Promise.resolve().then(() => grab({ env })).then((jpeg) => {
        last = { at: now(), jpeg }
        return jpeg
      }).finally(() => { running = null })
      return running
    },
  }
}
