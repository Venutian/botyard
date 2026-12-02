/**
 * Pairing a phone with this yard: the door's settings, one key per phone, and the link the phone
 * scans. Used by the map's Pair a phone step and by `npm run pair`.
 *
 * A link carries a pairing code (lib/pair-codes.mjs): it pairs one phone, once, within ten minutes,
 * and the phone's key is made when the app hands the code in at the door. A link with the key itself
 * in it, as every link was before, is still made on request (`key: true`) for an app too old to
 * know codes.
 *
 * The door's settings live in `config/phone.env`. The first pairing makes them: until then the door
 * stays closed. It is opened on every network address of this computer (`0.0.0.0`) so that a phone
 * on the same Wi-Fi can reach it; each phone still needs its own key to get past it.
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addDevice, devicesFile, readDevices } from './devices.mjs'
import { configDir } from './home.mjs'
import { codesFile, makeCode } from './pair-codes.mjs'
import { isTailnetAddress, tailnetAddress } from './tailnet.mjs'

export const DOOR_PORT = 5288
/** Earlier copies of `npm run pair` wrote these names, which the door never read. */
const OLD_NAMES = { STUDIO_PHONE_HOST: 'BOTYARD_PHONE_HOST', STUDIO_PHONE_PORT: 'BOTYARD_PHONE_PORT' }

export const doorFile = (env = process.env) => path.join(configDir(env), 'phone.env')

export function readDoor(file) {
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { return {} }
  const out = {}
  for (const line of text.split('\n')) {
    const at = line.indexOf('=')
    if (at <= 0 || line.trimStart().startsWith('#')) continue
    const name = line.slice(0, at).trim()
    out[OLD_NAMES[name] || name] ??= line.slice(at + 1).trim()
  }
  return out
}

/**
 * The door's settings, made on the first pairing. A file from an earlier copy, written with the old
 * names, is written again with the names the door reads. Returns the settings and whether they were new.
 */
export function ensureDoor({ file = doorFile(), devices = devicesFile() } = {}) {
  const had = fs.existsSync(file)
  const now = readDoor(file)
  const stale = had && Object.keys(OLD_NAMES).some((name) => new RegExp(`^${name}=`, 'm').test(fs.readFileSync(file, 'utf8')))
  if (!had || stale || !now.BOTYARD_PHONE_TOKEN) {
    const settings = {
      // The door will not start without a token of its own. Every phone gets its own key, so the
      // shared one is marked retired at once and is never handed to anything.
      BOTYARD_PHONE_TOKEN: now.BOTYARD_PHONE_TOKEN || randomBytes(32).toString('hex'),
      BOTYARD_PHONE_HOST: now.BOTYARD_PHONE_HOST || '0.0.0.0',
      BOTYARD_PHONE_PORT: now.BOTYARD_PHONE_PORT || String(DOOR_PORT),
    }
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const temporary = `${file}.${process.pid}.tmp`
    fs.writeFileSync(temporary, Object.entries({ ...now, ...settings }).map(([k, v]) => `${k}=${v}\n`).join(''), { mode: 0o600 })
    fs.renameSync(temporary, file)
  }
  if (!fs.existsSync(devices)) {
    fs.mkdirSync(path.dirname(devices), { recursive: true, mode: 0o700 })
    fs.writeFileSync(devices, JSON.stringify({ sharedRetired: true, devices: [] }, null, 2), { mode: 0o600 })
  }
  return { settings: readDoor(file), made: !had }
}

/** This computer's addresses on the local network, the likeliest first. */
export function localAddresses(interfaces = os.networkInterfaces()) {
  return Object.entries(interfaces)
    .filter(([name]) => !/^(lo|docker|br-|veth|virbr|vmnet|vboxnet|utun|tun|wg)/i.test(name))
    .flatMap(([, entries]) => entries || [])
    .filter((entry) => (entry.family === 'IPv4' || entry.family === 4) && !entry.internal && !entry.address.startsWith('169.254.'))
    .map((entry) => entry.address)
    // A home network (192.168.x.x) before the others, and a tailnet's address (lib/tailnet.mjs) last: it is not the Wi-Fi.
    .sort((a, b) => Number(b.startsWith('192.168.')) - Number(a.startsWith('192.168.')) || Number(isTailnetAddress(a)) - Number(isTailnetAddress(b)))
}

/**
 * The link the phone's camera reads. With a `code` it holds a pairing code, good once; with a
 * `device` it holds that phone's key itself, shown once and never stored.
 */
export function pairLink({ host, port, code = '', device = null, edge = null, tailnet = '' }) {
  const target = host.includes(':') ? host : `${host}:${port}`
  let link = `botyard://connect?host=${encodeURIComponent(target)}${code ? `&code=${code}` : `&token=${device.key}&device=${device.id}`}`
  if (edge) link += `&edge=${encodeURIComponent(edge.studio)}&gate=${edge.gate}`
  // The tailnet's address, so a phone on the same tailnet can reach the PC away from home from the start.
  if (tailnet && tailnet !== target) link += `&tailnet=${encodeURIComponent(tailnet)}`
  return link
}

/**
 * Make the link that pairs one more phone. It carries a code, and `expires` says when the code runs
 * out; the phone is in the keyring once it has handed the code in. With `key: true` the key is made
 * now and put in the link, the way it was before codes.
 */
export function pairPhone({ name = '', host = '', port: given = 0, file = doorFile(), devices = devicesFile(), edge = null, interfaces, key = false } = {}) {
  const { settings, made } = ensureDoor({ file, devices })
  const address = host || localAddresses(interfaces)[0]
  if (!address) throw new Error('This computer has no address on a network, so a phone cannot reach it. Connect it to your Wi-Fi first')
  // A port set where the service was started wins over the file, as it does for the door itself.
  const port = Number(given) || Number(settings.BOTYARD_PHONE_PORT) || DOOR_PORT
  const about = { host: address, port, first: made }
  const own = tailnetAddress(interfaces)
  const tailnet = own ? `${own}:${port}` : ''
  if (key) {
    const device = addDevice(devices, name || 'New phone')
    return { ...about, link: pairLink({ host: address, port, device, edge, tailnet }), deviceId: device.id, expires: null, phones: readDevices(devices).devices.length }
  }
  const { code, expires } = makeCode(codesFile(devices), { name: name || 'New phone' })
  return { ...about, link: pairLink({ host: address, port, code, edge, tailnet }), expires, phones: readDevices(devices).devices.length }
}
