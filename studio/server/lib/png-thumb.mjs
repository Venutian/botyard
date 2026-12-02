/**
 * A small PNG, made here with nothing but node: no image library ships with Botyard, and the
 * library's thumbnails must be small and cached outside git, so a picture is read, shrunk to a
 * 160-pixel box and written again as a PNG. Anything node cannot read without a library (an
 * interlaced picture, 16 bits a channel, a WebP) answers `null` and the caller keeps the file.
 */
import zlib from 'node:zlib'

const SIDE = 160
const MAX_SOURCE = 40 * 1024 * 1024

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (buf) => { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }

function chunk(type, data) {
  const head = Buffer.alloc(4)
  head.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([head, body, crc])
}

/** The bytes of a PNG at most `side` pixels on its short side, or null when this is not a PNG we read. */
export function pngThumb(bytes, side = SIDE) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 8 + 25 || bytes.length > MAX_SOURCE) return null
  if (bytes.readUInt32BE(0) !== 0x89504e47) return null // not a PNG
  let at = 8
  let width = 0
  let height = 0
  let depth = 0
  let colour = 0
  let interlace = 0
  const idat = []
  while (at + 8 <= bytes.length) {
    const len = bytes.readUInt32BE(at)
    const type = bytes.toString('latin1', at + 4, at + 8)
    const start = at + 8
    if (start + len > bytes.length) return null
    if (type === 'IHDR') {
      width = bytes.readUInt32BE(start)
      height = bytes.readUInt32BE(start + 4)
      depth = bytes[start + 8]
      colour = bytes[start + 9]
      interlace = bytes[start + 12]
    } else if (type === 'IDAT') idat.push(bytes.subarray(start, start + len))
    else if (type === 'IEND') break
    at = start + len + 4
  }
  if (!width || !height || !idat.length) return null
  if (interlace !== 0 || depth !== 8 || (colour !== 2 && colour !== 6)) return null // only what is read plainly here
  const channels = colour === 6 ? 4 : 3
  const stride = width * channels
  let raw
  try { raw = zlib.inflateSync(Buffer.concat(idat)) } catch { return null }
  if (raw.length < (stride + 1) * height) return null
  // Undo each scanline's filter, the one before it in reach, the way a PNG is written.
  const lines = []
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride))
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? line[x - channels] : 0
      const b = prev[x]
      const c = x >= channels ? prev[x - channels] : 0
      if (filter === 1) line[x] = (line[x] + a) & 0xff
      else if (filter === 2) line[x] = (line[x] + b) & 0xff
      else if (filter === 3) line[x] = (line[x] + ((a + b) >> 1)) & 0xff
      else if (filter === 4) {
        const p = a + b - c
        const near = [a, b, c][[Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)].indexOf(Math.min(Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)))]
        line[x] = (line[x] + near) & 0xff
      }
    }
    lines.push(line)
    prev = line
  }
  const scale = Math.min(1, side / Math.min(width, height))
  const w = Math.max(1, Math.round(width * scale))
  const h = Math.max(1, Math.round(height * scale))
  const out = Buffer.alloc(w * h * 4)
  for (let y = 0; y < h; y++) {
    const sy = Math.min(height - 1, Math.floor(y / scale))
    for (let x = 0; x < w; x++) {
      const sx = Math.min(width - 1, Math.floor(x / scale))
      const from = sx * channels
      const to = (y * w + x) * 4
      out[to] = lines[sy][from]
      out[to + 1] = lines[sy][from + 1]
      out[to + 2] = lines[sy][from + 2]
      out[to + 3] = channels === 4 ? lines[sy][from + 3] : 255
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const rows = []
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 4)
    row[0] = 0
    out.copy(row, 1, y * w * 4, (y + 1) * w * 4)
    rows.push(row)
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows), { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}