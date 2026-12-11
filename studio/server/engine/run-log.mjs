/**
 * Reading a run's log wherever it is kept: as it was written (`<run>.ndjson`), or gzipped beside that name once it is
 * old (`<run>.ndjson.gz`, made by crew/retention.py). A reader asks by the name the run was booked with and never
 * needs to know which one is there. A gzipped log is opened whole and kept a short while, since a page reads it in pieces.
 */
import fs from 'node:fs'
import zlib from 'node:zlib'

const KEPT = 4
const opened = new Map()   // file -> { mtimeMs, data }

/** The gzipped log's whole content, or null when there is none. */
function unpacked(file) {
  const packed = `${file}.gz`
  let st
  try { st = fs.statSync(packed) } catch { return null }
  const seen = opened.get(packed)
  if (seen && seen.mtimeMs === st.mtimeMs) return seen.data
  let data
  try { data = zlib.gunzipSync(fs.readFileSync(packed)) } catch { return null }
  opened.delete(packed)
  opened.set(packed, { mtimeMs: st.mtimeMs, data })
  while (opened.size > KEPT) opened.delete(opened.keys().next().value)
  return data
}

/** How long the log is in bytes, as it was written; -1 when the run has no log. */
export function runLogSize(file) {
  try { return fs.statSync(file).size } catch { /* not there as written */ }
  const data = unpacked(file)
  return data ? data.length : -1
}

/** `length` bytes of the log from `from`, as a Buffer (shorter at the end of the log, empty when there is no log). */
export function runLogPiece(file, from, length) {
  let fd
  try { fd = fs.openSync(file, 'r') } catch {
    const data = unpacked(file)
    return data ? data.subarray(from, from + length) : Buffer.alloc(0)
  }
  try {
    const piece = Buffer.alloc(Math.max(0, length))
    const got = fs.readSync(fd, piece, 0, piece.length, from)
    return piece.subarray(0, got)
  } finally { fs.closeSync(fd) }
}

/** The whole log as text, or null when there is none or it is longer than `most` bytes. */
export function runLogText(file, most = Infinity) {
  try {
    if (fs.statSync(file).size > most) return null
    return fs.readFileSync(file, 'utf8')
  } catch { /* not there as written */ }
  const data = unpacked(file)
  return data && data.length <= most ? data.toString('utf8') : null
}
