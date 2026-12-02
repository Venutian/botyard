/**
 * Reaching the studio over a tailnet: Tailscale (free personal plan) or Headscale (its free self-hosted
 * control server). Both give every machine an address in 100.64.0.0/10 that only the owner's own
 * devices can reach, over WireGuard underneath. Botyard sets nothing up and signs into nothing here.
 * When this PC is on a tailnet, the door finds its address and tells the phone, and the phone tries it
 * after home Wi-Fi and the WireGuard tunnel, before Cloudflare. docs/tailscale.md says how to join.
 *
 * The door listens on every address (lib/pairing.mjs), so it is reachable there already. The way is
 * plain HTTP inside the tailnet's encryption, and the app signs each request (src/sign.ts), so the key
 * never crosses it.
 */
import { execFile } from 'node:child_process'
import os from 'node:os'

/** 100.64.0.0/10: the shared address space Tailscale and Headscale hand out. */
export const isTailnetAddress = (address) => {
  const m = /^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(address || ''))
  return Boolean(m) && Number(m[1]) >= 64 && Number(m[1]) <= 127 && Number(m[2]) <= 255 && Number(m[3]) <= 255
}

/** Tailscale's own interface names: tailscale0 on Linux, "Tailscale" on Windows, utunN on a Mac. */
const NAMED = /^(tailscale|ts\d|utun)/i

/**
 * This PC's tailnet address, or null. An address in the range on an interface named for Tailscale
 * wins. Another one in the range counts too, since Headscale clients and older installs name it
 * otherwise, but a carrier's own 100.64/10 address on a phone hotspot would look the same, so the
 * named one comes first.
 */
export function tailnetAddress(interfaces = os.networkInterfaces()) {
  const found = Object.entries(interfaces).flatMap(([name, entries]) => (entries || [])
    .filter((e) => (e.family === 'IPv4' || e.family === 4) && !e.internal && isTailnetAddress(e.address))
    .map((e) => ({ name, address: e.address })))
  return (found.find((f) => NAMED.test(f.name)) || found[0])?.address || null
}

/**
 * The PC's MagicDNS name (`my-pc.tail1234.ts.net`) when the tailscale command is installed and up,
 * else null. Only read, never changed; a missing command or a stopped tailnet is no error.
 */
export function tailnetName({ run = execFile, timeoutMs = 2_000 } = {}) {
  return new Promise((resolve) => {
    try {
      run('tailscale', ['status', '--json', '--peers=false'], { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
        if (err) return resolve(null)
        try {
          const name = String(JSON.parse(stdout)?.Self?.DNSName || '').replace(/\.$/, '')
          resolve(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(name) ? name : null)
        } catch { resolve(null) }
      })
    } catch { resolve(null) }
  })
}

/** What the door says of the tailnet: `{ address: '100.x.y.z:5288' }` or null. */
export function readTailnet({ port, interfaces } = {}) {
  const address = tailnetAddress(interfaces)
  return address ? { address: `${address}:${port}` } : null
}
