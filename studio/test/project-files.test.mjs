/**
 * The projects' own files in the library (studio/server/lib/project-files.mjs).
 *
 * A fixture folder holds a picture, a sound, a voice line and a music track, each with the `.json`
 * a generator leaves beside it; the test walks it, checks what the screen is shown, refuses a path
 * outside a folder, answers a `Range` header, and pages a long list. Nothing here touches the real
 * yard: `BOTYARD_HOME` points at a temporary folder for the whole file.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { artifacts as libraryArtifacts } from '../server/engine/read-more.mjs'
import { KINDS, buildIndex, kindOf, locate, projectFiles, rangeOf, readRoots, readSlice, readThumb, scanRoot } from '../server/lib/project-files.mjs'

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (buf) => { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type, data) => { const head = Buffer.alloc(4); head.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type, 'latin1'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body)); return Buffer.concat([head, body, crc]) }

/** A picture the reader can plainly read: 8 bits a channel, no interlace. */
const pngBytes = (w, h, rgb = [200, 40, 40]) => {
  const rows = []
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 3)
    for (let x = 0; x < w; x++) { const at = 1 + x * 3; row[at] = rgb[0]; row[at + 1] = rgb[1]; row[at + 2] = rgb[2] }
    rows.push(row)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
}

const yard = fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-files-'))
process.env.BOTYARD_HOME = yard
const env = process.env

const root = path.join(yard, 'night-plates')
fs.mkdirSync(path.join(root, 'chapter-one'), { recursive: true })
fs.mkdirSync(path.join(root, 'chapter-two'), { recursive: true })
fs.writeFileSync(path.join(root, 'chapter-one', 'gate.png'), pngBytes(320, 200))
fs.writeFileSync(path.join(root, 'chapter-one', 'gate.png.json'), JSON.stringify({ tool: 'gen-image', model: 'flux-schnell', seed: 4242, licence: 'CC0', caption: 'The gate at dusk' }))
fs.writeFileSync(path.join(root, 'chapter-two', 'hall.png'), pngBytes(300, 300))
fs.writeFileSync(path.join(root, 'chapter-two', 'hall.png.json'), JSON.stringify({ tool: 'gen-image', model: 'flux-schnell', seed: 77, licence: 'CC0' }))
fs.writeFileSync(path.join(root, 'chapter-two', 'notes.txt'), 'a plate list\n')

const voice = path.join(yard, 'voice-lines')
fs.mkdirSync(path.join(voice, 'greeting'), { recursive: true })
fs.writeFileSync(path.join(voice, 'greeting', 'line-001.wav'), Buffer.from('RIFF____WAVEfmt '))
fs.writeFileSync(path.join(voice, 'greeting', 'line-001.json'), JSON.stringify({ voice: 'Mira', model: 'xtts-v2', tool: 'gen-voices', licence: 'CC-BY', caption: 'You are late. They are already inside.' }))
fs.writeFileSync(path.join(voice, 'greeting', 'line-002.wav'), Buffer.from('RIFF____WAVEfmt '))
fs.writeFileSync(path.join(voice, 'greeting', 'line-003.wav.json'), JSON.stringify({ tool: 'gen-voices', model: 'qwen3-tts', licence: 'Apache-2.0', caption: 'They are at the door.' }))
fs.writeFileSync(path.join(voice, 'greeting', 'line-003.wav'), Buffer.from('RIFF____WAVEfmt '))
fs.writeFileSync(path.join(voice, 'greeting', 'manifest.json'), JSON.stringify({ lines: [{ id: 'line-002', caption: 'Run. Now.' }] }))
fs.mkdirSync(path.join(voice, 'music'), { recursive: true })
fs.writeFileSync(path.join(voice, 'music', 'theme.mp3'), Buffer.from('ID3****'))
fs.mkdirSync(path.join(voice, 'sfx'), { recursive: true })
fs.writeFileSync(path.join(voice, 'sfx', 'door.wav'), Buffer.from('RIFF____WAVEfmt '))

const rootsFile = path.join(yard, 'asset-roots.json')
fs.writeFileSync(rootsFile, JSON.stringify({
  roots: [
    { project: 'Plate set', folder: root, group: 1 },
    { project: 'Plate set', folder: path.join(voice, 'greeting'), group: 0, area: 'the prologue' },
    { project: 'Voices', folder: voice, group: 1 },
    { project: 'Voices', folder: path.join(yard, 'not-there'), group: 1 },
  ],
}))
process.env.BOTYARD_ASSET_ROOTS = rootsFile

// ── what a file is filed under ────────────────────────────────────────────────────────
assert.equal(kindOf('a/b.png'), 'image')
assert.equal(kindOf('a/b.webp'), 'image')
assert.equal(kindOf('line.wav', 'assets/audio/voice'), 'voice')
assert.equal(kindOf('a/voice/line.wav'), 'voice')
assert.equal(kindOf('a/voices/line.mp3'), 'voice')
assert.equal(kindOf('a/voice-lines/line.wav'), 'voice')
assert.equal(kindOf('a/speech/line.wav'), 'voice')
assert.equal(kindOf('line.wav', 'assets/audio/voice/accord.speaker'), 'voice', 'a speaker folder beside a voice folder is voice')
assert.equal(kindOf('a/music/theme.mp3'), 'music')
assert.equal(kindOf('a/ost/theme.ogg'), 'music')
assert.equal(kindOf('music/theme.mp3', 'assets/audio/voice'), 'music', 'music inside a voice folder is still music')
assert.equal(kindOf('a/sfx/door.wav'), 'sound')
assert.equal(kindOf('a/sounds/door.wav'), 'sound')
assert.equal(kindOf('a/effects/door.wav'), 'sound')
assert.equal(kindOf('sfx/door.wav', 'assets/audio/voice'), 'sound')
assert.equal(kindOf('a/invoice/line.wav'), 'audio', 'a folder that only reads like voice is not one')
assert.equal(kindOf('a/b/ambient.wav'), 'audio')
assert.equal(kindOf('a/b/clip.mp4'), 'video')
assert.equal(kindOf('a/b/castle.glb'), '3d')
assert.equal(kindOf('a/b/notes.txt'), 'document')
assert.equal(kindOf('a/b/README'), '')
assert.deepEqual(KINDS.map(([id]) => id), ['all', 'image', 'voice', 'sound', 'music', 'video', '3d', 'audio', 'document'])

// ── the roots the studio names ────────────────────────────────────────────────────────
const roots = readRoots(env)
assert.deepEqual(roots.map((r) => [r.project, path.basename(r.folder), r.group]), [['Plate set', 'night-plates', 1], ['Plate set', 'greeting', 0], ['Voices', 'voice-lines', 1]], 'a folder that is not there is left out')
assert.equal(roots.find((r) => path.basename(r.folder) === 'greeting').area, 'the prologue', 'a root can name the story it sits in')
assert.equal(roots.find((r) => path.basename(r.folder) === 'night-plates').area, undefined, 'a root that names no story has none')
assert.equal(new Set(roots.map((r) => r.id)).size, roots.length, 'every root has its own id')
assert.deepEqual(readRoots({ ...env, BOTYARD_ASSET_ROOTS: path.join(yard, 'nope.json') }), [], 'a roots file that is not there is no roots')

// ── one folder walked ────────────────────────────────────────────────────────────────
const plates = scanRoot(roots.find((r) => path.basename(r.folder) === 'night-plates'))
assert.deepEqual(plates.map((f) => [f.name, f.kind, f.area]).sort((a, b) => a[0].localeCompare(b[0])), [['gate.png', 'image', 'chapter-one'], ['hall.png', 'image', 'chapter-two'], ['notes.txt', 'document', 'chapter-two']])
const gate = plates.find((f) => f.name === 'gate.png')
assert.equal(gate.tool, 'gen-image')
assert.equal(gate.model, 'flux-schnell')
assert.equal(gate.seed, '4242')
assert.equal(gate.licence, 'CC0')
assert.equal(gate.caption, 'The gate at dusk')
assert.equal(gate.type, 'image/png')
assert.ok(gate.size > 0 && gate.at > 0)
assert.equal(plates.find((f) => f.name === 'gate.png.json'), undefined, 'a sidecar is not listed as a file of its own')

const lines = scanRoot(roots.find((r) => path.basename(r.folder) === 'greeting'))
assert.deepEqual(lines.map((f) => [f.name, f.kind, f.area]).sort((a, b) => a[0].localeCompare(b[0])), [['line-001.wav', 'voice', 'the prologue'], ['line-002.wav', 'voice', 'the prologue'], ['line-003.wav', 'voice', 'the prologue']], 'the folder a root is named for says what is in it, and no sidecar or manifest is listed')
const one = lines.find((f) => f.name === 'line-001.wav')
assert.equal(one.caption, 'You are late. They are already inside.')
assert.equal(one.voice, 'Mira')
assert.equal(lines.find((f) => f.name === 'line-002.wav').caption, 'Run. Now.', 'a manifest gives the caption its sidecar does not carry')
assert.equal(lines.find((f) => f.name === 'line-003.wav').caption, 'They are at the door.', 'the other sidecar name is read too')

// ── the index and a page of it ───────────────────────────────────────────────────────
const index = buildIndex(readRoots(env), env)
assert.equal(index.version, 1)
assert.equal(index.roots.length, 3)
assert.equal(index.files.length, 8, 'three plates, three lines, music, a sound')
assert.deepEqual(index.roots.map((r) => r.files), [3, 3, 2], 'a root inside another adds only what is new')
assert.equal(new Set(index.files.map((f) => `${f.root}:${f.path}`)).size, index.files.length)
assert.deepEqual(index.files.map((f) => f.name).sort(), ['door.wav', 'gate.png', 'hall.png', 'line-001.wav', 'line-002.wav', 'line-003.wav', 'notes.txt', 'theme.mp3'], 'a file two roots hold is listed once')
const page = projectFiles({ kind: 'voice' }, env)
assert.deepEqual(page.items.map((f) => f.name), ['line-001.wav', 'line-002.wav', 'line-003.wav'])
assert.equal(page.total, 3)
assert.equal(page.items[0].caption, 'You are late. They are already inside.')
assert.equal(page.next, '')
assert.ok(page.projects.some((p) => p.name === 'Plate set' && p.files > 0))

assert.equal(projectFiles({ kind: 'audio' }, env).total, 5, 'the audio filter takes every sound file, whichever kind it is filed under')
assert.equal(projectFiles({ kind: 'sound' }, env).total, 1)
assert.equal(projectFiles({ kind: 'music' }, env).total, 1)
assert.equal(projectFiles({ kind: 'image' }, env).total, 2)
assert.equal(projectFiles({ kind: 'document' }, env).total, 1)
assert.equal(projectFiles({ q: 'flux' }, env).total, 2, 'the generator record is searched too')
assert.equal(projectFiles({ q: 'RUN. NOW' }, env).total, 1, 'a caption is searched, case aside')
assert.equal(projectFiles({ project: 'Voices', kind: 'image' }, env).total, 0)
assert.equal(projectFiles({ project: 'Plate set', kind: 'image' }, env).total, 2)

// The kept index answers the same without walking again; a refresh walks it once more.
const again = projectFiles({ kind: 'image' }, env)
assert.deepEqual(again.items.map((f) => f.id), index.files.filter((f) => f.kind === 'image').map((f) => f.id))
assert.equal(projectFiles({ refresh: '1' }, env).total, index.files.length)

// ── a path is checked before anything is read ────────────────────────────────────────
const rootId = roots.find((r) => path.basename(r.folder) === 'night-plates').id
assert.throws(() => locate({ root: rootId, path: '../../../etc/passwd' }, env), /not a file of a project folder|outside/i, 'a path out of the folder is refused')
assert.throws(() => locate({ root: rootId, path: '..' }, env), /not a file/i)
assert.throws(() => locate({ root: rootId, path: '/etc/passwd' }, env), /not a file/i)
assert.throws(() => locate({ root: rootId, path: 'chapter-one/../../notes.txt' }, env), /not a file of a project folder|outside/i, 'a climb back up is refused')
assert.throws(() => locate({ root: 'no-such-root', path: 'a.png' }, env), /not in the library/i)
assert.throws(() => locate({ root: '$(id)', path: 'a.png' }, env), /not a project folder/i)
assert.throws(() => locate({ root: rootId, path: 'chapter-one/gone.png' }, env), /not there/i)
assert.throws(() => locate({ root: rootId, path: 'chapter-one' }, env), /not a file/i)
const inside = locate({ root: rootId, path: 'chapter-one/gate.png' }, env)
assert.equal(inside.type, 'image/png')
assert.equal(inside.kind, 'image')
assert.ok(inside.size > 0)

// ── a Range header ───────────────────────────────────────────────────────────────────
const hundred = Buffer.alloc(100, 7)
assert.deepEqual(rangeOf('bytes=0-9', 100), { start: 0, end: 9, whole: false })
assert.deepEqual(rangeOf('bytes=10-', 100), { start: 10, end: 99, whole: false })
assert.deepEqual(rangeOf('bytes=-10', 100), { start: 90, end: 99, whole: false })
assert.deepEqual(rangeOf('', 100), { start: 0, end: 99, whole: true })
assert.equal(rangeOf('bytes=200-', 100), null, 'a start past the last byte cannot be met')
assert.equal(rangeOf('bytes=90-10', 100), null)
assert.equal(rangeOf('bytes=-0', 100), null)
assert.equal(rangeOf('potatoes', 100).whole, true, 'a header that is not a range is the whole file')
const slice = readSlice({ file: inside.file, size: inside.size, root: { id: rootId } }, { start: 0, end: 9 })
assert.equal(slice.length, 10)
assert.deepEqual(rangeOf('bytes=0-9', 10), { start: 0, end: 9, whole: false })

// ── the thumbnail, cached in the yard and never in the repository ─────────────────────
const thumb = readThumb({ ...inside, at: Date.now() }, env, { side: 60 })
assert.equal(thumb.type, 'image/png')
assert.equal(thumb.file, inside.file, 'a thumbnail carries the file path it stands for, so the route reads it')
assert.ok(thumb.bytes.length < inside.size, 'the picture is smaller than the plate it stands for')
assert.equal(thumb.bytes.readUInt32BE(0), 0x89504e47)
assert.equal(thumb.bytes.readUInt32BE(20), 60, 'it is 60 pixels on its short side')
assert.equal(thumb.bytes.readUInt32BE(16), 96, 'the long side keeps the shape')
assert.equal(readThumb({ ...inside, at: Date.now() }, env, { side: 60 }).bytes.length, thumb.bytes.length, 'the second time it is the kept one')
assert.ok(fs.readdirSync(path.join(yard, 'thumbs')).length >= 1)
assert.deepEqual(readThumb({ ...inside, size: 8 }, env).type, 'image/png')
// The bytes a thumbnail answers are read the way any file's are, straight off the disk.
const kept = readThumb({ ...inside, at: Date.now() }, env, { side: 60 })
assert.equal(readSlice(kept, { start: 0, end: 7 }).length, 8, 'the route can read a thumbnail\'s bytes')
assert.deepEqual(readSlice(kept, { start: 0, end: 7 }), kept.bytes.subarray(0, 8), 'a thumbnail answers its own bytes, not a slice of the file it stands for')
assert.equal(kept.bytes.length, readSlice(kept, {}).length, 'a thumbnail with no range is all of it')
assert.notEqual(kept.bytes.readUInt32BE(16), fs.readFileSync(inside.file).readUInt32BE(16), 'the thumbnail is not the file')

// A picture that is not a PNG is answered as it is.
const notPng = { root: { id: rootId }, file: path.join(voice, 'greeting', 'line-002.wav'), type: 'audio/wav', at: 1 }
assert.equal(readThumb(notPng, env).bytes.length, 16)
assert.equal(readThumb(notPng, env).file, notPng.file)

// A thumbnail keeps every row: a picture of strips is not a picture with one live row.
const strips = path.join(yard, 'strips.png')
{
  const rows = []
  for (let y = 0; y < 8; y++) {
    const row = Buffer.alloc(1 + 8 * 3)
    for (let x = 0; x < 8; x++) { const rgb = y < 4 ? [210, 30, 30] : [30, 60, 220]; row[1 + x * 3] = rgb[0]; row[1 + x * 3 + 1] = rgb[1]; row[1 + x * 3 + 2] = rgb[2] }
    rows.push(row)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(8, 0); ihdr.writeUInt32BE(8, 4); ihdr[8] = 8; ihdr[9] = 2
  fs.writeFileSync(strips, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]))
}
const stripThumb = readThumb({ root: { id: rootId }, file: strips, type: 'image/png', at: Date.now() }, env, { side: 4 })
const stripPixel = (png, row) => {
  const width = png.readUInt32BE(16)
  const stride = width * 4
  const idat = []
  for (let at = 8; at + 8 <= png.length;) {
    const len = png.readUInt32BE(at)
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + len))
    at += 12 + len
  }
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const line = Buffer.from(raw.subarray(row * (stride + 1) + 1, row * (stride + 1) + 1 + stride))
  return [line[0], line[1], line[2], line[3]]
}
assert.deepEqual(stripPixel(stripThumb.bytes, 0), [210, 30, 30, 255], 'the top strip keeps its colour')
assert.deepEqual(stripPixel(stripThumb.bytes, 2), [30, 60, 220, 255], 'the strip below the first is not a black one')
assert.deepEqual(stripPixel(stripThumb.bytes, 3), [30, 60, 220, 255], 'the last strip keeps its colour')
assert.deepEqual(readThumb({ root: { id: rootId }, file: strips, type: 'image/png', at: Date.now() }, env, { side: 4 }).bytes.length, stripThumb.bytes.length, 'the kept strip picture is the same one')

// ── a page at a time over a long list ────────────────────────────────────────────────
const many = path.join(yard, 'many')
fs.mkdirSync(many, { recursive: true })
for (let n = 0; n < 75; n++) fs.writeFileSync(path.join(many, `pic-${String(n).padStart(3, '0')}.png`), pngBytes(40, 40, [n % 256, 0, 0]))
fs.writeFileSync(rootsFile, JSON.stringify({ roots: [{ project: 'Plates', folder: many, group: 0 }] }))
const first = projectFiles({ kind: 'image' }, env)
assert.equal(first.items.length, 60)
assert.ok(first.next)
const second = projectFiles({ cursor: first.next, kind: 'image' }, env)
assert.equal(second.items.length, 15)
assert.equal(second.items[0].name, 'pic-060.png', 'the second page carries on where the first ended, in name order')
assert.equal(second.next, '')
assert.throws(() => projectFiles({ cursor: 'not-a-page' }, env), /not a page/i)

// ── the library's own kinds ──────────────────────────────────────────────────────────
// A voice line attached to a job is a file of a kind of its own, next to picture, video and document.
const store = {
  object: (sql) => (sql.includes('FROM company') ? { id: 'c1', createdAt: '2026-12-01T00:00:00Z' } : null),
  objects: (sql) => (sql.includes('FROM attachments') ? [
    { id: 'a1', issueId: 'j1', contentType: 'image/png', originalFilename: 'plate.png', createdAt: '2026-12-01T00:00:01Z', updatedAt: '2026-12-01T00:00:02Z' },
    { id: 'a2', issueId: 'j1', contentType: 'audio/wav', originalFilename: 'line-001.wav', createdAt: '2026-12-01T00:00:03Z', updatedAt: '2026-12-01T00:00:04Z' },
    { id: 'a3', issueId: 'j1', contentType: 'video/mp4', originalFilename: 'clip.mp4', createdAt: '2026-12-01T00:00:05Z', updatedAt: '2026-12-01T00:00:06Z' },
  ] : []),
  rows: (sql) => (sql.includes('FROM agents') ? [{ id: 'g1', name: 'Piper' }] : sql.includes('FROM projects') ? [{ id: 'p1', name: 'Plate set' }] : []),
  row: (sql) => (sql.includes('FROM jobs') ? { id: 'j1', identifier: 'NGE-1', title: 'A plate', project_id: 'p1' } : null),
}
assert.deepEqual(libraryArtifacts(store, 'c1', {}).artifacts.map((a) => [a.title, a.mediaKind]), [['clip.mp4', 'video'], ['line-001.wav', 'audio'], ['plate.png', 'image']], 'a voice line on a job is filed under audio')
assert.deepEqual(libraryArtifacts(store, 'c1', { kind: 'audio' }).artifacts.map((a) => a.id), ['attachment:a2'])
assert.deepEqual(libraryArtifacts(store, 'c1', { kind: 'image' }).artifacts.map((a) => a.id), ['attachment:a1'])
assert.deepEqual(libraryArtifacts(store, 'c1', { kind: 'voice' }).artifacts, [], 'voice is a kind of project file, not of an attachment')
assert.deepEqual(libraryArtifacts(store, 'c1', { kind: 'nope' }).artifacts, [], 'a kind nothing is filed under shows nothing')

// ── a link may not lead out of the folder it was asked for ──────────────────────────────
// The paging test above rewrote the roots file down to one folder: the plates are named again here.
fs.writeFileSync(rootsFile, JSON.stringify({
  roots: [
    { project: 'Plate set', folder: root, group: 1 },
    { project: 'Plate set', folder: path.join(voice, 'greeting'), group: 0, area: 'the prologue' },
    { project: 'Voices', folder: voice, group: 1 },
    { project: 'Voices', folder: path.join(yard, 'not-there'), group: 1 },
  ],
}))
const platesId = readRoots(env).find((r) => path.basename(r.folder) === 'night-plates').id
// The link checks below need symbolic links, which Windows lets only some accounts make.
const canLink = (() => { const probe = path.join(yard, 'link-probe'); try { fs.symlinkSync(yard, probe, 'dir'); fs.rmSync(probe); return true } catch { return false } })()
if (!canLink) {
  fs.rmSync(yard, { recursive: true, force: true })
  console.log('project files: ok (the symbolic-link checks are skipped: this account cannot make links)')
  process.exit(0)
}
const away = path.join(yard, 'away')
fs.mkdirSync(away)
fs.writeFileSync(path.join(away, 'secret.txt'), 'not in the library')
fs.symlinkSync(path.join(away, 'secret.txt'), path.join(root, 'chapter-one', 'escape.txt'))
fs.symlinkSync(away, path.join(root, 'chapter-one', 'away'))
fs.symlinkSync(path.join(root, 'chapter-one', 'gate.png'), path.join(root, 'chapter-one', 'linked.png'))
assert.throws(() => locate({ root: rootId, path: 'chapter-one/escape.txt' }, env), /outside the folder|not a file/i, 'a link to a file out of the folder is refused')
assert.throws(() => locate({ root: rootId, path: 'chapter-one/away/secret.txt' }, env), /outside the folder|not a file/i, 'a link to a folder out of the library is refused')
const linked = locate({ root: rootId, path: 'chapter-one/linked.png' }, env)
assert.equal(linked.type, 'image/png')
assert.equal(readSlice(linked).toString('latin1'), fs.readFileSync(path.join(root, 'chapter-one', 'gate.png')).toString('latin1'), 'a link that stays inside the folder is read as the file it points at')
const platesAgain = scanRoot(roots.find((r) => path.basename(r.folder) === 'night-plates'))
assert.ok(!platesAgain.some((f) => f.path === 'chapter-one/escape.txt' || f.path === 'chapter-one/away/secret.txt'), 'a link out of the folder is never indexed')
// A folder named through a link of its own is read where it really sits.
const linkedRootFile = path.join(yard, 'linked-roots.json')
fs.symlinkSync(root, path.join(yard, 'plates-link'))
fs.writeFileSync(linkedRootFile, JSON.stringify({ roots: [{ project: 'Plate set', folder: path.join(yard, 'plates-link'), group: 1 }] }))
const linkedEnv = { ...env, BOTYARD_ASSET_ROOTS: linkedRootFile }
const viaLink = readRoots(linkedEnv)[0]
assert.equal(viaLink.area, undefined)
assert.equal(locate({ root: viaLink.id, path: 'chapter-one/gate.png' }, linkedEnv).type, 'image/png', 'a folder named through a link is read')
assert.throws(() => locate({ root: viaLink.id, path: 'chapter-two/../../away/secret.txt' }, linkedEnv), /not a file of a project folder|outside/i, 'a climb back up out of a linked folder is refused')

fs.rmSync(yard, { recursive: true, force: true })
console.log('project files: ok')