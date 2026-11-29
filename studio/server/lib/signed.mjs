/**
 * Checking a request the phone signed instead of sending its key (the app's side is src/sign.ts).
 *
 * On a way that is not HTTPS the app sends its device id, its clock, a nonce, a hash of the body and
 * an HMAC-SHA256 over all of it with the method and the path, keyed with the hex SHA-256 of its key:
 * the very value the keyring holds for that device. So the door can check a signature without ever
 * holding a key, and the key never crosses the network.
 *
 * A signature is good for five minutes either side of the door's clock, and each nonce once. The
 * nonces are kept in memory for that long, so a start of the service forgets them.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { Readable } from 'node:stream'
import { readDevices } from './devices.mjs'

export const SIGN_WINDOW_MS = 5 * 60 * 1000
const HEX64 = /^[0-9a-f]{64}$/
const NONCE = /^[0-9a-f]{32}$/

const refusal = (code, error, more = {}) => ({ refused: { status: 401, body: { error, code, ...more } }, counts: code !== 'clock' })

/** Whether the request is signed, rather than carrying a key. */
export const isSigned = (req) => req.headers['x-botyard-sign'] !== undefined

export const signedText = ({ method, path, time, nonce, bodyHash }) => ['botyard-request-v1', String(method).toUpperCase(), path, String(time), nonce, bodyHash].join('\n')

/** The nonces seen, each kept until a signature carrying it would be too old anyway. */
export function nonceStore() {
  const seen = new Map()
  let swept = 0
  return {
    /** True the first time, false when it was used before. */
    take(key, now) {
      if (now - swept > 60_000) {
        swept = now
        for (const [k, until] of seen) if (until < now) seen.delete(k)
      }
      if (seen.get(key) > now) return false
      seen.set(key, now + 2 * SIGN_WINDOW_MS)
      return true
    },
  }
}

/**
 * The device that signed this request, or the refusal to send. A clock that is off is told the door's
 * own time, so the app can say so; it is not counted as a wrong key, because nothing was guessed.
 */
export function checkSigned(req, { devices, nonces, now = Date.now() }) {
  const h = req.headers
  const [id, time, nonce, bodyHash, sign] = ['x-botyard-device', 'x-botyard-time', 'x-botyard-nonce', 'x-botyard-body', 'x-botyard-sign'].map((name) => String(h[name] || ''))
  if (!id || !/^\d{1,16}$/.test(time) || !NONCE.test(nonce) || !HEX64.test(bodyHash) || !HEX64.test(sign)) return refusal('signature', 'That request was not signed the way the door reads it')
  if (Math.abs(now - Number(time)) > SIGN_WINDOW_MS) return refusal('clock', 'The phone\'s clock and the PC\'s clock disagree. Set the phone\'s clock to automatic and try again', { now })
  const device = readDevices(devices).devices.find((d) => d.id === id && HEX64.test(d.hash || ''))
  // An unknown device is checked against a key nobody holds, so it takes as long as a known one.
  const expected = createHmac('sha256', device ? device.hash : '0'.repeat(64)).update(signedText({ method: req.method, path: req.url, time, nonce, bodyHash })).digest()
  if (!timingSafeEqual(expected, Buffer.from(sign, 'hex')) || !device) return refusal('signature', 'Wrong or missing token')
  if (!nonces.take(`${id}:${nonce}`, now)) return refusal('replay', 'That request was already sent once')
  return { device, bodyHash }
}

/**
 * Reads the whole body of a signed request, checks it is the one that was signed, and hands back a
 * request that reads the same, so everything after this reads it as it would any other.
 */
export async function signedBody(req, bodyHash, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) return { refused: { status: 413, body: { error: 'That is too long' } } }
    chunks.push(chunk)
  }
  const body = Buffer.concat(chunks)
  if (createHash('sha256').update(body).digest('hex') !== bodyHash) return { refused: { status: 401, body: { error: 'The request changed on its way here', code: 'body' } }, counts: true }
  const again = Readable.from(body.length ? [body] : [], { objectMode: false })
  return { req: Object.assign(again, { headers: req.headers, method: req.method, url: req.url, socket: req.socket, httpVersion: req.httpVersion }) }
}
