/**
 * Pairing codes: what a pairing link carries instead of a key. A code pairs one phone, once, within
 * ten minutes of being made; the phone's permanent key is made only when the code is used.
 *
 * The code itself is never sent. The app sends the code's id, a nonce and an HMAC proving it holds
 * the code; the door answers with the new device's id and its key sealed under the code, so the key
 * is not readable on the network even over plain HTTP (the app's side is src/sign.ts).
 *
 * The file sits beside the keyring, readable by its owner alone. It holds a hash of each code, which
 * is enough to pair with while the code lives, so it is kept as closely as the keyring. A used or
 * run-out code stays for an hour, so the phone can be told why it did not work.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { addDevice } from './devices.mjs'

export const CODE_MINUTES = 10
const CODE_MS = CODE_MINUTES * 60 * 1000
const KEEP_MS = 60 * 60 * 1000
const MAX_CODES = 50
const MAKE_ONE = 'Make a new one on the computer: Setup, then Pair a phone.'

/** The codes live beside the keyring they add to. */
export const codesFile = (devices) => path.join(path.dirname(devices), 'pair-codes.json')

const sha = (text) => createHash('sha256').update(text).digest('hex')
const mac = (secret, text) => createHmac('sha256', secret).update(text).digest()
export const pairId = (code) => sha(`botyard-pair-id:${code}`).slice(0, 24)
export const pairSecret = (code) => sha(`botyard-pair-secret:${code}`)

function read(file) {
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8')).codes
    return Array.isArray(list) ? list.filter((c) => c && typeof c.id === 'string' && typeof c.secret === 'string') : []
  } catch {
    return []
  }
}

function write(file, codes, now) {
  const kept = codes.filter((c) => now - c.madeAt < KEEP_MS).slice(-MAX_CODES)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temporary, JSON.stringify({ codes: kept }, null, 2), { mode: 0o600 })
  fs.renameSync(temporary, file)
}

/** A new code for one phone. It is returned once and only its hash is kept. */
export function makeCode(file, { name = '', now = Date.now() } = {}) {
  const code = randomBytes(32).toString('hex')
  write(file, [...read(file), { id: pairId(code), secret: pairSecret(code), name: String(name || '').trim().slice(0, 40), madeAt: now, expires: now + CODE_MS, usedAt: 0 }], now)
  return { code, expires: now + CODE_MS }
}

const no = (status, code, error) => ({ status, body: { error, code }, wrong: true })

/**
 * The exchange behind `POST /v1/pair`: `{ id, nonce, proof }` for `{ device, name, sealed, check }`.
 * A good proof uses the code up and makes the device; anything else says why in plain words and is
 * marked `wrong`, which the door counts toward its lockout.
 */
export function redeemCode(file, body, { devices, now = Date.now() } = {}) {
  const id = typeof body?.id === 'string' ? body.id : ''
  const nonce = typeof body?.nonce === 'string' ? body.nonce : ''
  const proof = typeof body?.proof === 'string' ? body.proof : ''
  if (!/^[0-9a-f]{24}$/.test(id) || !/^[0-9a-f]{32}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(proof)) return no(400, 'pair-malformed', 'That is not a pairing code. Scan or paste the whole pairing link.')
  const codes = read(file)
  const found = codes.find((c) => c.id === id)
  const unknown = no(403, 'pair-unknown', `That pairing code is not known here. ${MAKE_ONE}`)
  if (!found) return unknown
  if (!timingSafeEqual(mac(found.secret, `pair:${id}:${nonce}`), Buffer.from(proof, 'hex'))) return unknown
  if (found.usedAt) return no(410, 'pair-used', `That pairing code was already used. A code pairs one phone, once. ${MAKE_ONE}`)
  if (now >= found.expires) return no(410, 'pair-expired', `That pairing code ran out: a code works for ${CODE_MINUTES} minutes. ${MAKE_ONE}`)
  // Used up before the key is made, so two answers can never come from one code.
  found.usedAt = now
  write(file, codes, now)
  const device = addDevice(devices, found.name || 'New phone')
  const pad = mac(found.secret, `key:${nonce}`)
  const sealed = Buffer.from(device.key, 'hex').map((byte, i) => byte ^ pad[i % pad.length]).toString('hex')
  return { status: 200, body: { device: device.id, name: found.name || 'New phone', sealed, check: mac(found.secret, `answer:${nonce}:${device.id}:${sealed}`).toString('hex') } }
}
