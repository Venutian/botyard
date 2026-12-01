/**
 * The projects' own files in the library: art, voice, sound, music, video and models.
 *
 * Which folders are looked at is not this code's to say. A small file the studio's own scripts
 * keep (`$BOTYARD_CREW_FOLDER/asset-roots.json`, or `BOTYARD_ASSET_ROOTS`) names each project's
 * asset roots, so nothing here knows a project by name:
 *
 *   { "roots": [ { "project": "…", "folder": "/…", "group": 1, "area": "the story it sits in" } ] }
 *
 * A script (tools/scan-project-files.mjs) walks those roots and writes one small index
 * (`$BOTYARD_HOME/project-files.json`) with every file's name, kind, project, story or area, size,
 * date, the caption of a voice line and the generator record from its sidecar `.json`. The server
 * reads that index and re-walks a root when the index is older than a few minutes, so a file that
 * changes is in the library without anyone asking. No file is copied: the bytes are read in place
 * through a route that checks the path against the roots before it reads a byte, and a picture's
 * small thumbnail is cached in the home folder, never in the repository.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { EngineError } from './engine.mjs'
import { crewDir, dataDir } from './home.mjs'
import { pngThumb } from './png-thumb.mjs'

/** Where the roots are named, and where the index and the thumbnails are kept. */
export const rootsFile = (env = process.env) => String(env.BOTYARD_ASSET_ROOTS || path.join(env.BOTYARD_CREW_FOLDER || crewDir(env), 'asset-roots.json'))
export const indexFile = (env = process.env) => path.join(dataDir(env), 'project-files.json')
export const thumbDir = (env = process.env) => path.join(dataDir(env), 'thumbs')

const STALE_MS = Number(process.env.BOTYARD_FILES_STALE_MS) || 10 * 60 * 1000
const PAGE = 60
const MAX_FILES = 40_000
const MAX_DEPTH = 8
const SIDECAR_BYTES = 16 * 1024
const THUMB_SIDE = 160

const EXT_TYPE = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp',
  wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', flac: 'audio/flac', opus: 'audio/ogg',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4', avi: 'video/x-msvideo',
  glb: 'model/gltf-binary', gltf: 'model/gltf+json', fbx: 'model/fbx', obj: 'model/obj', usdz: 'model/vnd.usdz', dae: 'model/vnd.collada+xml',
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json',
}
const IMAGE = /^(png|jpe?g|webp|gif|avif|bmp)$/
const AUDIO = /^(wav|mp3|m4a|aac|ogg|oga|flac|opus)$/
const VIDEO = /^(mp4|webm|mov|m4v|avi)$/
const MODEL = /^(glb|gltf|fbx|obj|usdz|dae)$/
const DOCUMENT = /^(pdf|txt|md|csv|json)$/
const SKIP_DIRS = new Set(['node_modules', '.git', '.botyard', '.gstack', 'build', 'dist', ' DerivedCaches'.trim()])

const sha = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 12)
const words = (text, max) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

/** A folder that names a kind of sound: `voice`, `voices`, `voice-lines`, `speech`, and the like. */
const VOICE = /^(voices?|voicelines|speech)([-_].*)?$/
const MUSIC = /^(music|ost|soundtracks?)([-_].*)?$/
const SOUND = /^(sfx|sounds?|effects?)([-_].*)?$/

/**
 * The kind a file is filed under: a voice line, a sound, music, a picture, a video, a model, a document.
 * `from` is the folder a root was named with: a project's own `voice` folder says what is inside it,
 * and the folder closest to the file wins, so `voice/music/theme.mp3` is music.
 */
export function kindOf(file, from = '') {
  const ext = extOf(file)
  const segs = `/${String(from).toLowerCase().replace(/\\/g, '/')}/${String(file).toLowerCase().replace(/\\/g, '/')}/`.split('/')
  if (IMAGE.test(ext)) return 'image'
  if (AUDIO.test(ext)) {
    for (let at = segs.length - 1; at >= 0; at--) {
      if (VOICE.test(segs[at])) return 'voice'
      if (MUSIC.test(segs[at])) return 'music'
      if (SOUND.test(segs[at])) return 'sound'
    }
    return 'audio'
  }
  if (VIDEO.test(ext)) return 'video'
  if (MODEL.test(ext)) return '3d'
  if (DOCUMENT.test(ext)) return 'document'
  return ''
}
const extOf = (file) => { const m = /\.([a-z0-9]+)$/i.exec(String(file || '')); return m ? m[1].toLowerCase() : '' }

/** Every kind the library can be filtered by, in the order the screen shows them. */
export const KINDS = [['all', 'Everything'], ['image', 'Art'], ['voice', 'Voice'], ['sound', 'Sound'], ['music', 'Music'], ['video', 'Video'], ['3d', '3D'], ['audio', 'Audio'], ['document', 'Documents']]
export const KIND_WORDS = Object.fromEntries(KINDS)

const ROOT_OK = /^[a-z0-9_-]{1,24}$/i

/** The roots named by the studio's own file, read fresh on every call: a folder that is not there is left out. */
export function readRoots(env = process.env) {
  let text = ''
  try { text = fs.readFileSync(rootsFile(env), 'utf8') } catch { return [] }
  let value
  try { value = JSON.parse(text) } catch { return [] }
  const list = Array.isArray(value) ? value : Array.isArray(value?.roots) ? value.roots : []
  const seen = new Set()
  const roots = []
  for (const row of list) {
    const folder = String(row?.folder || row?.root || row?.path || '').trim()
    const project = words(row?.project || row?.name, 80)
    if (!folder || !project || folder.length > 400) continue
    const abs = path.resolve(folder)
    if (seen.has(abs)) continue
    seen.add(abs)
    let stat = null
    try { stat = fs.statSync(abs) } catch { continue }
    if (!stat.isDirectory()) continue
    const group = Number.isFinite(Number(row?.group)) ? Math.max(0, Math.min(4, Number(row.group))) : 1
    // A root that sits inside a story or an area names it here, so the library still groups by it.
    const label = words(row?.area || row?.story || row?.label, 80)
    roots.push({ id: sha(abs), project, folder: abs, group, ...(label ? { area: label } : {}) })
  }
  return roots.sort((a, b) => a.project.localeCompare(b.project) || a.folder.localeCompare(b.folder))
}

/** A generator's record sits beside its file, under either of the two names the tools use. */
const sidecarOf = (file) => [`${file}.json`, file.replace(/\.[^.]+$/, '.json')]
const manifestPaths = new Set(['manifest.json', 'lines.json', 'captions.json'])

/** What a generator left beside a file: tool, model, seed and licence, and a voice line's caption. */
function readSidecar(file) {
  let text = ''
  for (const beside of sidecarOf(file)) {
    try { text = fs.readFileSync(beside, 'utf8').slice(0, SIDECAR_BYTES); break } catch { /* the other name, or none */ }
  }
  if (!text) return null
  let got
  try { got = JSON.parse(text) } catch { return null }
  if (!got || typeof got !== 'object') return null
  const out = {}
  for (const key of ['tool', 'model', 'seed', 'licence', 'voice']) {
    const value = got[key]
    if (typeof value === 'string' && value.trim()) out[key] = words(value, 240)
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = String(value)
  }
  const caption = got.caption ?? got.text ?? got.line ?? got.words
  if (typeof caption === 'string' && caption.trim()) out.caption = words(caption, 400)
  if (!Object.keys(out).length) return null
  return out
}

/** A manifest's lines, keyed by anything a file's name carries: its id, or the id inside the name. */
function captionFromManifest(manifest, stem) {
  const lines = Array.isArray(manifest?.lines) ? manifest.lines : []
  const hit = lines.find((l) => String(l?.id || '') === stem) || lines.find((l) => stem.includes(String(l?.id || '')) && String(l?.id || '').length > 6)
  const caption = hit?.caption ?? hit?.text ?? hit?.line
  return typeof caption === 'string' && caption.trim() ? words(caption, 400) : ''
}

/** The story or area a file sits in: `group` folders deep from the root it was named with. */
function areaOf(root, relDir) {
  const parts = relDir ? relDir.split(path.sep).filter(Boolean) : []
  const kept = root.group > 0 ? parts.slice(0, root.group) : []
  return [...(root.area ? [root.area] : []), ...kept].join(' / ')
}

/** A `.json` a generator leaves behind is not a file of its own: it shares its name with the file it describes. */
const isJsonNote = (name, beside) => {
  if (manifestPaths.has(name.toLowerCase())) return true
  const head = name.split('.')[0]
  return beside.some((other) => other !== name && !/\.json$/i.test(other) && other.split('.')[0] === head)
}

/** Walk one root and list every file the library shows, with what its sidecar says. */
export function scanRoot(root, { max = MAX_FILES } = {}) {
  const files = []
  const manifests = new Map()
  const walk = (dir, relDir, depth) => {
    if (depth > MAX_DEPTH || files.length >= max) return
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    const here = entries.filter((e) => e.isFile()).map((e) => String(e.name || ''))
    for (const entry of entries) {
      if (files.length >= max) return
      const name = String(entry.name || '')
      if (entry.isDirectory()) {
        if (name.startsWith('.') || SKIP_DIRS.has(name)) continue
        walk(path.join(dir, name), relDir ? `${relDir}/${name}` : name, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      const full = path.join(dir, name)
      const rel = relDir ? `${relDir}/${name}` : name
      let stat = null
      try { stat = fs.statSync(full) } catch { continue }
      // A manifest of lines is kept before it is left out of the list: it gives captions to the files beside it.
      if (manifestPaths.has(name.toLowerCase())) manifests.set(relDir, full)
      const kind = kindOf(rel, root.folder)
      if (!kind) continue
      if (kind === 'document' && extOf(name) === 'json' && isJsonNote(name, here)) continue
      const side = readSidecar(full) || {}
      const area = areaOf(root, relDir)
      const row = {
        id: sha(`${root.id}:${rel}`),
        root: root.id,
        project: root.project,
        area,
        name,
        kind,
        path: rel.split('/').join('/'),
        size: stat.size,
        at: stat.mtimeMs,
        type: EXT_TYPE[extOf(name)] || 'application/octet-stream',
        ...side,
      }
      if (!row.caption && manifestPaths.has(name.toLowerCase())) manifests.set(relDir, full)
      files.push(row)
    }
  }
  walk(root.folder, '', 1)
  // A manifest beside the files gives the captions the sidecars do not carry.
  for (const file of files) {
    if (file.caption) continue
    const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : ''
    const file1 = manifests.get(dir) || manifests.get('')
    if (!file1) continue
    let got = null
    try { got = JSON.parse(fs.readFileSync(file1, 'utf8').slice(0, SIDECAR_BYTES * 4)) } catch { continue }
    const caption = captionFromManifest(got, path.basename(file.name).replace(/\.[^.]+$/, ''))
    if (caption) file.caption = caption
  }
  return files
}

/** The index the library reads: one file per root, by project, then area, then name. */
export function buildIndex(roots = readRoots(), env = process.env) {
  const files = []
  const used = []
  const seen = new Set()
  for (const root of roots) {
    let kept = 0
    for (const row of scanRoot(root)) {
      // Two roots can hold the same folder: a file is listed once, under the root that named it first.
      const where = `${row.root}:${row.path}`
      if (seen.has(path.resolve(root.folder, row.path))) continue
      seen.add(path.resolve(root.folder, row.path))
      files.push(row)
      kept++
    }
    used.push({ ...root, files: kept })
  }
  files.sort((a, b) => a.project.localeCompare(b.project) || a.area.localeCompare(b.area) || a.name.localeCompare(b.name) || String(a.at).localeCompare(String(b.at)))
  const index = { version: 1, builtAt: Date.now(), roots: used, files }
  writeIndex(index, env)
  return index
}

export function writeIndex(index, env = process.env) {
  try {
    fs.mkdirSync(path.dirname(indexFile(env)), { recursive: true })
    const tmp = `${indexFile(env)}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(index))
    fs.renameSync(tmp, indexFile(env))
  } catch { /* the home folder may be read only: the library still answers from what it walked */ }
  return index
}

/** The kept index, walked again when it is missing or older than a few minutes. */
export function readIndex(env = process.env, { force = false } = {}) {
  const file = indexFile(env)
  let index = null
  try {
    const got = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (got && Array.isArray(got.files)) index = got
  } catch { /* walked again below */ }
  const roots = readRoots(env)
  const same = index && index.roots?.length === roots.length && roots.every((r) => index.roots.some((k) => k.id === r.id && k.folder === r.folder))
  if (!index || !same || force || Date.now() - Number(index.builtAt || 0) > STALE_MS) return buildIndex(roots, env)
  return index
}

const matches = (file, { kind = 'all', q = '', project = '' } = {}) => {
  if (kind && kind !== 'all') {
    if (kind === 'audio') { if (!AUDIO.test(extOf(file.name))) return false } else if (file.kind !== kind) return false
  }
  if (project && file.project !== project) return false
  const needle = String(q || '').trim().toLowerCase()
  if (!needle) return true
  const hay = `${file.name} ${file.project} ${file.area} ${file.caption || ''} ${file.voice || ''} ${file.tool || ''} ${file.model || ''}`.toLowerCase()
  return hay.includes(needle)
}

/** A page of the projects' files: what the Library's Project files tab shows. */
export function projectFiles({ cursor = '', kind = 'all', q = '', project = '', refresh = false } = {}, env = process.env) {
  const index = readIndex(env, { force: refresh === true || refresh === '1' })
  let offset = 0
  if (cursor) {
    try { offset = Math.max(0, Number(JSON.parse(Buffer.from(String(cursor), 'base64url').toString()).offset) || 0) } catch { throw new EngineError(400, 'That is not a page') }
  }
  const shown = index.files.filter((f) => matches(f, { kind, q, project }))
  const page = shown.slice(offset, offset + PAGE)
  const counts = new Map()
  for (const file of index.files) counts.set(file.project, (counts.get(file.project) || 0) + 1)
  return {
    items: page.map((f) => ({
      id: f.id, root: f.root, path: f.path, name: f.name, kind: f.kind, project: f.project, area: f.area,
      size: f.size, at: f.at, type: f.type, caption: f.caption || '', voice: f.voice || '',
      tool: f.tool || '', model: f.model || '', seed: f.seed || '', licence: f.licence || '',
    })),
    next: offset + PAGE < shown.length ? Buffer.from(JSON.stringify({ offset: offset + PAGE })).toString('base64url') : '',
    total: shown.length,
    projects: [...counts].map(([name, files]) => ({ name, files })).sort((a, b) => a.name.localeCompare(b.name)),
    kinds: [...index.files.reduce((m, f) => m.set(f.kind, (m.get(f.kind) || 0) + 1), new Map())].map(([k, n]) => ({ kind: k, files: n })).sort((a, b) => b.files - a.files),
    builtAt: index.builtAt,
    roots: index.roots.length,
  }
}

/** One file of the index, by what the screen asked for: only inside a listed root, and only a file that is there. */
export function locate({ root = '', path: rel = '' } = {}, env = process.env) {
  const id = String(root || '')
  if (!ROOT_OK.test(id)) throw new EngineError(400, 'That is not a project folder')
  const wanted = String(rel || '').replace(/\\/g, '/')
  if (!wanted || wanted.length > 400 || wanted.startsWith('/') || wanted.split('/').some((part) => part === '' || part === '.' || part === '..') || /[\0]/.test(wanted)) throw new EngineError(400, 'That is not a file of a project folder')
  const roots = readRoots(env)
  const found = roots.find((r) => r.id === id)
  if (!found) throw new EngineError(404, 'That project folder is not in the library')
  // The real paths, not the written ones: a link inside a listed folder may not point out of it, and a
  // folder that is itself a link is named by where it really sits.
  let folder = ''
  let file = ''
  try {
    folder = fs.realpathSync(path.resolve(found.folder))
    file = path.resolve(folder, wanted)
    if (file !== folder && !file.startsWith(`${folder}${path.sep}`)) throw new EngineError(400, 'That file is outside the folder it was asked for')
    file = fs.realpathSync(file)
  } catch (err) {
    if (err instanceof EngineError) throw err
    throw new EngineError(404, 'That file is not there any more')
  }
  if (file !== folder && !file.startsWith(`${folder}${path.sep}`)) throw new EngineError(400, 'That file is outside the folder it was asked for')
  let stat = null
  try { stat = fs.statSync(file) } catch { throw new EngineError(404, 'That file is not there any more') }
  if (!stat.isFile()) throw new EngineError(400, 'That is not a file')
  const ext = extOf(file)
  return { root: found, file, type: EXT_TYPE[ext] || 'application/octet-stream', size: stat.size, at: stat.mtimeMs, kind: kindOf(wanted, found.folder) }
}

/** What to answer for a `Range` header over `size` bytes: the slice, or null when it cannot be met. */
export function rangeOf(header, size) {
  const asked = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim())
  if (!asked) return { start: 0, end: size - 1, whole: true }
  const [, from, to] = asked
  if (!from && !to) return { start: 0, end: size - 1, whole: true }
  if (!from) {
    const last = Number(to)
    if (!Number.isFinite(last) || last <= 0) return null
    return { start: Math.max(0, size - last), end: size - 1, whole: false }
  }
  const start = Number(from)
  if (!Number.isFinite(start) || start >= size) return null
  const end = to && Number.isFinite(Number(to)) ? Math.min(size - 1, Number(to)) : size - 1
  if (end < start) return null
  return { start, end, whole: false }
}

/** The file's bytes, a slice at a time, straight off the disk: read only, nothing is written. A file already holding its bytes (a thumbnail made here) is sliced from them, never read off the disk again. */
export function readSlice(file, { start = 0, end = file.size - 1 } = {}) {
  const from = Math.max(0, Math.min(file.size - 1, Number(start) || 0))
  const to = Math.max(from, Math.min(file.size - 1, Number(end) || 0))
  if (Buffer.isBuffer(file.bytes)) return file.bytes.subarray(from, to + 1)
  const length = to - from + 1
  let handle = null
  try {
    handle = fs.openSync(file.file, 'r')
    const bytes = Buffer.alloc(length)
    fs.readSync(handle, bytes, 0, length, from)
    return bytes
  } catch { throw new EngineError(500, 'That file could not be read') } finally { if (handle !== null) try { fs.closeSync(handle) } catch { /* already gone */ } }
}

/** A small picture for the library's grid, cached in the home folder: PNG is made here, anything else is the file itself. It carries the file's own path, so the route reads the bytes through readSlice like any other file. The cache name carries a version: a picture kept by an older build is made again rather than answered wrong. */
const THUMB_VERSION = 'v2'
export function readThumb(file, env = process.env, { side = THUMB_SIDE } = {}) {
  const dir = thumbDir(env)
  const kept = path.join(dir, `${THUMB_VERSION}-${file.root.id}-${sha(file.file)}.png`)
  try {
    const stat = fs.statSync(kept)
    if (stat.size > 0 && stat.mtimeMs >= file.at) return { file: file.file, root: file.root, type: 'image/png', size: stat.size, bytes: fs.readFileSync(kept) }
  } catch { /* made again below */ }
  let bytes = null
  try { bytes = fs.readFileSync(file.file) } catch { throw new EngineError(404, 'That file is not there any more') }
  const small = file.type === 'image/png' ? pngThumb(bytes, side) : null
  if (!small) return { file: file.file, root: file.root, type: file.type, size: bytes.length, bytes }
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(kept, small)
  } catch { /* read only home: the picture is still answered, only made again next time */ }
  return { file: file.file, root: file.root, type: 'image/png', size: small.length, bytes: small }
}

/** What a script prints when it walks the roots: one line per root, and the whole index's age. */
export function scanWords(env = process.env) {
  const index = readIndex(env, { force: true })
  const files = index.files.length
  return `${index.roots.map((r) => `${r.project}: ${r.files} files from ${r.folder}`).join('\n') || 'No project folders are named'}\n${files} files in the library index.`
}