/**
 * How the store keeps a large object: its JSON, compressed. Kept apart so the store and the code that
 * rewrites stored rows (run-usage.mjs, the migrations) read it without importing each other.
 */
import zlib from 'node:zlib'

export const pack = (object) => zlib.deflateSync(Buffer.from(JSON.stringify(object)))

/** A stored object back as it was: text, or the compressed bytes of a large one. */
export function unpack(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return JSON.parse(value)
  return JSON.parse(zlib.inflateSync(value).toString())
}
