/**
 * Tailscale or Headscale as a way in (lib/tailnet.mjs): the address is found, a named interface wins,
 * a missing tailscale command is no error, and the pairing link carries the tailnet's address.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { isTailnetAddress, readTailnet, tailnetAddress, tailnetName } from '../server/lib/tailnet.mjs'
import { localAddresses, pairLink } from '../server/lib/pairing.mjs'

const v4 = (address) => ({ family: 'IPv4', internal: false, address })

test('only 100.64.0.0/10 is a tailnet address', () => {
  for (const a of ['100.64.0.1', '100.101.102.103', '100.127.255.254']) assert.ok(isTailnetAddress(a), a)
  for (const a of ['100.63.0.1', '100.128.0.1', '10.0.0.1', '192.168.1.2', '', null, '100.64.0']) assert.equal(isTailnetAddress(a), false, String(a)) // release-check: allow
})

test('the tailnet address is found, Tailscale\'s own interface first, and none when there is none', () => {
  assert.equal(tailnetAddress({ eth0: [v4('192.168.1.20')] }), null)
  assert.equal(tailnetAddress({ eth0: [v4('192.168.1.20')], tailscale0: [v4('100.90.1.2'), { family: 'IPv6', internal: false, address: 'fd7a:115c:a1e0::1' }] }), '100.90.1.2')
  assert.equal(tailnetAddress({ rmnet0: [v4('100.70.0.9')], tailscale0: [v4('100.90.1.2')] }), '100.90.1.2', 'a carrier\'s 100.64/10 address loses to Tailscale\'s')
  assert.equal(tailnetAddress({ hs0: [v4('100.65.0.4')] }), '100.65.0.4', 'Headscale clients may name it otherwise')
  assert.deepEqual(readTailnet({ port: 5288, interfaces: { tailscale0: [v4('100.90.1.2')] } }), { address: '100.90.1.2:5288' })
})

test('the MagicDNS name is read when the tailscale command answers, and a missing command is no error', async () => {
  const ok = (cmd, args, opts, cb) => cb(null, JSON.stringify({ Self: { DNSName: 'my-pc.tail1234.ts.net.' } }))
  assert.equal(await tailnetName({ run: ok }), 'my-pc.tail1234.ts.net')
  assert.equal(await tailnetName({ run: (cmd, args, opts, cb) => cb(new Error('ENOENT')) }), null)
  assert.equal(await tailnetName({ run: () => { throw new Error('spawn') } }), null)
})

test('the Wi-Fi address comes before the tailnet\'s when pairing, and the link carries the tailnet', () => {
  assert.deepEqual(localAddresses({ tailscale0: [v4('100.90.1.2')], wlan0: [v4('10.0.0.5')] }), ['10.0.0.5', '100.90.1.2'])
  const link = pairLink({ host: '192.168.1.20', port: 5288, code: 'a'.repeat(64), tailnet: '100.90.1.2:5288' })
  assert.match(link, /&tailnet=100\.90\.1\.2%3A5288$/)
  assert.doesNotMatch(pairLink({ host: '100.90.1.2', port: 5288, code: 'a'.repeat(64), tailnet: '100.90.1.2:5288' }), /tailnet=/, 'not twice when it is the host')
})
