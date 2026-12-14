#!/usr/bin/env node
/** Picture facts: a picture's size, format and weight, read from the first bytes of the file. Reads only. */
import fs from 'node:fs'
import path from 'node:path'

const file = process.argv[2]
if (!file) { console.error('Usage: facts.mjs PICTURE'); process.exit(2) }
const size = fs.statSync(file).size
const fd = fs.openSync(file, 'r')
const head = Buffer.alloc(Math.min(size, 512 * 1024))
fs.readSync(fd, head, 0, head.length, 0)
fs.closeSync(fd)

function facts(b) {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) {
    const colour = { 0: 'grey', 2: 'colour', 3: 'a palette', 4: 'grey with transparency', 6: 'colour with transparency' }[b[25]] || 'unknown'
    return { format: 'PNG', width: b.readUInt32BE(16), height: b.readUInt32BE(20), more: `${b[24]} bits, ${colour}` }
  }
  if (b.length > 10 && b.toString('ascii', 0, 3) === 'GIF') return { format: 'GIF', width: b.readUInt16LE(6), height: b.readUInt16LE(8) }
  if (b.length > 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const kind = b.toString('ascii', 12, 16)
    if (kind === 'VP8X') return { format: 'WebP', width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3), more: b[20] & 0x10 ? 'with transparency' : '' }
    if (kind === 'VP8 ') return { format: 'WebP', width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff }
    if (kind === 'VP8L') { const bits = b.readUInt32LE(21); return { format: 'WebP (lossless)', width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) } }
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let at = 2
    while (at + 9 < b.length) {
      if (b[at] !== 0xff) { at += 1; continue }
      const mark = b[at + 1]
      // A start-of-frame marker holds the size; the others are skipped by their own length.
      if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark)) return { format: 'JPEG', width: b.readUInt16BE(at + 7), height: b.readUInt16BE(at + 5) }
      at += 2 + b.readUInt16BE(at + 2)
    }
    return { format: 'JPEG' }
  }
  return null
}

const found = facts(head)
const weight = size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`
console.log(path.basename(file))
if (!found) { console.log(`Not a PNG, JPEG, GIF or WebP picture. ${weight}.`); process.exit(1) }
console.log(`Format: ${found.format}${found.more ? ` (${found.more})` : ''}`)
if (found.width) {
  const gcd = (a, c) => (c ? gcd(c, a % c) : a)
  const g = gcd(found.width, found.height)
  console.log(`Size: ${found.width} x ${found.height} pixels (${found.width / g}:${found.height / g})`)
}
console.log(`Weight: ${weight}`)
