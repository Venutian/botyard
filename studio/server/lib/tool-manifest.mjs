/**
 * A tool's manifest (`tool.json`), read and checked, and a run's inputs checked against it (docs/tools.md).
 *
 * A tool is a program the owner starts from the Tools page with a small form. Its manifest says what the
 * program is, which inputs it takes and how they become arguments. Nothing here starts anything: this file
 * turns a manifest and what a form sent into an argument list, or says why not.
 *
 * The rules that keep a run to what was declared:
 *
 *   - the program is the manifest's own first word, never an input: a placeholder there is refused when the
 *     manifest is read;
 *   - an argument is one string. An input's value is put into it whole and is never split, so no value can
 *     add an argument, and nothing is ever handed to a shell;
 *   - only declared inputs are taken: a name the manifest does not list is refused, not ignored;
 *   - every value is checked against its type and bounds; a text may not begin with a dash unless the
 *     manifest says so, so a value cannot pass itself off as an option of the program;
 *   - a file input is a real path inside the folders the yard allows (the caller's `locate` says).
 */
import path from 'node:path'

/** The groups the page shows cards in, in order. */
export const KINDS = [['pictures', 'Pictures'], ['video', 'Video'], ['sound', 'Sound and voice'], ['3d', '3D'], ['web', 'Web and pages'], ['phone', 'Phone'], ['checks', 'Checks'], ['crew', 'Crew'], ['other', 'Other']]
const KIND_IDS = new Set(KINDS.map(([id]) => id))
/** What a tool may do outside the yard. A tool that says one of these is listed and cannot be started from the page. */
export const OUTSIDE = { sends: 'It sends something to other people', publishes: 'It publishes something', deletes: 'It deletes things', spends: 'It spends money' }
export const TYPES = ['text', 'number', 'choice', 'file', 'toggle']
/** Names a command may use besides its inputs: the run's own folder, the tool's folder, the yard's home. */
export const BUILT_IN = ['out', 'tool', 'home']

export const TOOL_ID = /^[a-z0-9][a-z0-9-]{0,39}$/
const INPUT_NAME = /^[a-z][a-z0-9_]{0,23}$/
const PLACE = /\{([a-z][a-z0-9_]*)\}/g
const UNITS = { s: 1000, m: 60_000, h: 3_600_000 }
export const DEFAULT_LIMIT_MS = 10 * UNITS.m
export const MAX_LIMIT_MS = 12 * UNITS.h
const MAX_TEXT = 8000
const MAX_INPUTS = 24
const MAX_ARGS = 80

/** Something the caller got wrong, with the status to answer with. */
export class ToolError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

const words = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const placesIn = (text) => [...String(text).matchAll(PLACE)].map((m) => m[1])

/** "90s", "20m", "2h" as milliseconds. */
export function spanOf(text) {
  const match = /^(\d+)\s*([smh])$/.exec(String(text ?? '').trim())
  if (!match || !Number(match[1])) throw new Error(`"${text}" is not a length of time (write 90s, 20m or 2h)`)
  return Number(match[1]) * UNITS[match[2]]
}

/** A length of time in words. */
export function spanWords(ms) {
  for (const [unit, size] of [['hour', UNITS.h], ['minute', UNITS.m], ['second', UNITS.s]]) if (ms >= size && ms % size === 0) return `${ms / size} ${unit}${ms / size === 1 ? '' : 's'}`
  return `${Math.round(ms / 1000)} seconds`
}

function readInput(raw, fail) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('every input is an object')
  const name = String(raw.name ?? '')
  if (!INPUT_NAME.test(name)) fail(`an input's name is lower-case letters, digits and "_" (got "${name.slice(0, 30)}")`)
  if (BUILT_IN.includes(name)) fail(`"${name}" is a name Botyard fills in itself; call the input something else`)
  const type = String(raw.type ?? 'text')
  if (!TYPES.includes(type)) fail(`input "${name}" has the type "${type.slice(0, 20)}"; the types are ${TYPES.join(', ')}`)
  const input = { name, type, label: words(raw.label, 60) || name.replace(/_/g, ' '), hint: words(raw.hint, 200), required: raw.required === true }
  if (type === 'text') {
    input.max = Number.isInteger(raw.max) && raw.max > 0 ? Math.min(raw.max, MAX_TEXT) : 500
    input.lines = raw.lines === true
    input.dash = raw.dash === true
    if (raw.pattern !== undefined) {
      try { new RegExp(`^(?:${raw.pattern})$`, 'u') } catch { fail(`input "${name}" has a pattern that is not a regular expression`) }
      input.pattern = String(raw.pattern)
    }
    if (raw.default !== undefined) input.default = String(raw.default)
  }
  if (type === 'number') {
    for (const key of ['min', 'max', 'step']) if (raw[key] !== undefined) { if (!Number.isFinite(raw[key])) fail(`input "${name}": "${key}" is a number`); input[key] = raw[key] }
    if (input.min !== undefined && input.max !== undefined && input.min > input.max) fail(`input "${name}": "min" is above "max"`)
    input.whole = raw.whole === true
    if (raw.default !== undefined) { if (!Number.isFinite(raw.default)) fail(`input "${name}": the default is a number`); input.default = raw.default }
  }
  if (type === 'choice') {
    if (!Array.isArray(raw.options) || !raw.options.length || raw.options.length > 60) fail(`input "${name}" needs "options": 1 to 60 choices`)
    input.options = raw.options.map((option) => {
      const value = String(typeof option === 'object' && option ? option.value ?? '' : option)
      if (!value || value.length > 120 || /[\0-\x1f]/.test(value)) fail(`input "${name}" has an option that is empty or too long`)
      return { value, label: words(typeof option === 'object' && option ? option.label : '', 60) || value }
    })
    if (raw.default !== undefined) {
      if (!input.options.some((o) => o.value === String(raw.default))) fail(`input "${name}": the default is not one of its options`)
      input.default = String(raw.default)
    }
  }
  if (type === 'file') {
    input.folder = raw.folder === true
    input.accept = Array.isArray(raw.accept) ? raw.accept.map((ext) => String(ext).toLowerCase().replace(/^\./, '')).filter((ext) => /^[a-z0-9]{1,10}$/.test(ext)).slice(0, 30) : []
  }
  if (type === 'toggle') input.default = raw.default === true
  return input
}

/** Does this input always have a value once the form is checked? Only such an input may sit in a plain argument. */
const alwaysSet = (input) => input.type !== 'toggle' && (input.required || input.default !== undefined)

/**
 * A manifest as the page and the runner use it. Throws an Error that says what is wrong, in words for the
 * person who wrote the file.
 *
 * @param {object} raw            the parsed `tool.json`
 * @param {object} where
 * @param {string} where.id       the tool's folder name, which is its id
 * @param {string} where.folder   the tool's folder, for `{tool}`
 * @param {string} [where.from]   'shipped', 'own' or the folder it was listed from
 */
export function readManifest(raw, { id, folder, from = 'own' }) {
  const fail = (why) => { throw new Error(why) }
  if (!TOOL_ID.test(String(id))) fail('the folder\'s name is lower-case letters, digits and dashes, 40 at most')
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('tool.json is not an object')
  const name = words(raw.name, 60)
  const does = words(raw.does, 200)
  if (!name) fail('"name" is missing')
  if (!does) fail('"does" is missing: one plain line of what the tool does')
  const kind = raw.kind === undefined ? 'other' : String(raw.kind)
  if (!KIND_IDS.has(kind)) fail(`"kind" is one of ${[...KIND_IDS].join(', ')}`)

  if (raw.inputs !== undefined && !Array.isArray(raw.inputs)) fail('"inputs" is a list')
  if ((raw.inputs || []).length > MAX_INPUTS) fail(`a tool has ${MAX_INPUTS} inputs at most`)
  const inputs = (raw.inputs || []).map((one) => readInput(one, fail))
  const byName = new Map()
  for (const input of inputs) { if (byName.has(input.name)) fail(`two inputs are called "${input.name}"`); byName.set(input.name, input) }

  const known = (place, where) => { if (!BUILT_IN.includes(place) && !byName.has(place)) fail(`${where} names {${place}}, which is not an input of this tool`) }
  const valueOnly = (place, where) => { if (byName.get(place)?.type === 'toggle') fail(`${where} puts the toggle {${place}} into an argument; use { "when": "${place}", "args": [...] }`) }

  if (!Array.isArray(raw.command) || !raw.command.length) fail('"command" is a list: the program, then its arguments')
  if (raw.command.length > MAX_ARGS) fail(`a command has ${MAX_ARGS} parts at most`)
  const program = raw.command[0]
  if (typeof program !== 'string' || !program.trim()) fail('the first part of "command" is the program')
  // The program is the manifest's own: an input never chooses what is started.
  if (program !== '{node}') for (const place of placesIn(program)) if (place !== 'tool') fail(`the program is {node}, or a name or path that may use {tool} and nothing else (got {${place}})`)
  const command = raw.command.map((part, index) => {
    if (index === 0) return part
    if (typeof part === 'string') {
      for (const place of placesIn(part)) {
        known(place, `argument ${index + 1}`)
        valueOnly(place, `argument ${index + 1}`)
        if (byName.has(place) && !alwaysSet(byName.get(place))) fail(`argument ${index + 1} uses {${place}}, which may be left empty; make it required, give it a default, or use { "when": "${place}", "args": [...] }`)
      }
      return part
    }
    if (!part || typeof part !== 'object' || Array.isArray(part)) fail(`argument ${index + 1} is a string or { "when": input, "args": [...] }`)
    const key = part.when !== undefined ? 'when' : part.unless !== undefined ? 'unless' : ''
    if (!key || (part.when !== undefined && part.unless !== undefined)) fail(`argument ${index + 1} needs one of "when" or "unless"`)
    const on = String(part[key])
    if (!byName.has(on)) fail(`argument ${index + 1}: "${key}" names "${on.slice(0, 30)}", which is not an input of this tool`)
    if (!Array.isArray(part.args) || !part.args.length || part.args.some((arg) => typeof arg !== 'string')) fail(`argument ${index + 1}: "args" is a list of strings`)
    for (const arg of part.args) for (const place of placesIn(arg)) {
      known(place, `argument ${index + 1}`)
      valueOnly(place, `argument ${index + 1}`)
      // Inside `when: x` the input x has a value; any other input must have one always.
      if (byName.has(place) && !(key === 'when' && place === on) && !alwaysSet(byName.get(place))) fail(`argument ${index + 1} uses {${place}}, which may be left empty`)
    }
    return { [key]: on, args: [...part.args] }
  })

  const heavy = raw.heavy === true ? true : raw.heavy === 'itself' ? 'itself' : false
  if (raw.heavy !== undefined && raw.heavy !== false && !heavy) fail('"heavy" is true, false or "itself" (the program waits its own turn)')
  let limitMs = DEFAULT_LIMIT_MS
  if (raw.limit !== undefined) { limitMs = spanOf(raw.limit); if (limitMs > MAX_LIMIT_MS) fail(`"limit" is ${spanWords(MAX_LIMIT_MS)} at most`) }
  const outside = raw.outside === undefined || raw.outside === false ? '' : String(raw.outside)
  if (outside && !OUTSIDE[outside]) fail(`"outside" is one of ${Object.keys(OUTSIDE).join(', ')}`)
  if (outside && raw.reads === true) fail('a tool that only reads does not change anything outside the yard: drop "reads" or "outside"')

  const env = {}
  if (raw.env !== undefined) {
    if (!raw.env || typeof raw.env !== 'object' || Array.isArray(raw.env)) fail('"env" is an object of names and fixed values')
    for (const [key, value] of Object.entries(raw.env)) {
      if (!/^[A-Z][A-Z0-9_]{0,60}$/.test(key) || typeof value !== 'string') fail(`"env": "${key.slice(0, 30)}" must be an upper-case name with a text value`)
      for (const place of placesIn(value)) if (!BUILT_IN.includes(place)) fail(`"env" may use {out}, {tool} and {home} only (got {${place}})`)
      env[key] = value
    }
  }
  const cwd = raw.cwd === undefined ? '{out}' : String(raw.cwd)
  const cwdPlaces = placesIn(cwd)
  if (cwd !== '{out}' && cwd !== '{tool}' && !(cwdPlaces.length === 1 && cwd === `{${cwdPlaces[0]}}` && byName.get(cwdPlaces[0])?.type === 'file' && byName.get(cwdPlaces[0]).folder && byName.get(cwdPlaces[0]).required)) fail('"cwd" is {out}, {tool} or one required folder input, such as {folder}')

  // Where results land: the run's own folder, or a folder input the tool writes into.
  const results = raw.results === undefined ? '{out}' : String(raw.results)
  const resultPlaces = placesIn(results)
  if (results !== '{out}' && !(resultPlaces.length === 1 && results === `{${resultPlaces[0]}}` && byName.get(resultPlaces[0])?.type === 'file' && byName.get(resultPlaces[0]).folder)) fail('"results" is {out} or one folder input, such as {save_to}')
  const needs = Array.isArray(raw.needs) ? raw.needs.map((n) => String(n)).filter((n) => /^[\w.+-]{1,60}$/.test(n)).slice(0, 10) : []

  return {
    id, name, does, kind, from, folder, inputs, command, heavy, limitMs, outside, env, cwd, results, needs,
    reads: raw.reads === true, many: raw.many === true, printed: raw.printed === true, answer: raw.answer === true,
    note: words(raw.note, 300),
  }
}

/**
 * What a form sent, checked against the tool's inputs. Gives back a value for every input that has one.
 *
 * @param {object} tool                       from readManifest
 * @param {object} given                      `{ name: value }` as the page sent it
 * @param {object} context
 * @param {(file: string, input: object) => string} context.locate   a file input's real path, or a ToolError
 */
export function checkInputs(tool, given, { locate }) {
  if (given === undefined || given === null) given = {}
  if (typeof given !== 'object' || Array.isArray(given)) throw new ToolError(400, 'The inputs are an object of names and values')
  const byName = new Map(tool.inputs.map((input) => [input.name, input]))
  for (const key of Object.keys(given)) if (!byName.has(key)) throw new ToolError(400, `"${String(key).slice(0, 40)}" is not an input of ${tool.name}`)
  const values = {}
  for (const input of tool.inputs) {
    let value = given[input.name]
    const label = input.label
    if (value === '' || value === null) value = undefined
    if (value === undefined) {
      if (input.default !== undefined) values[input.name] = input.default
      else if (input.required) throw new ToolError(400, `${label} is needed`)
      continue
    }
    if (input.type === 'toggle') {
      if (typeof value !== 'boolean') throw new ToolError(400, `${label} is on or off`)
      values[input.name] = value
    } else if (input.type === 'number') {
      const n = typeof value === 'number' ? value : typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : NaN
      if (!Number.isFinite(n)) throw new ToolError(400, `${label} is a number`)
      if (input.whole && !Number.isInteger(n)) throw new ToolError(400, `${label} is a whole number`)
      if (input.min !== undefined && n < input.min) throw new ToolError(400, `${label} is ${input.min} at least`)
      if (input.max !== undefined && n > input.max) throw new ToolError(400, `${label} is ${input.max} at most`)
      values[input.name] = n
    } else if (input.type === 'choice') {
      if (typeof value !== 'string' || !input.options.some((o) => o.value === value)) throw new ToolError(400, `${label} is one of: ${input.options.map((o) => o.label).join(', ').slice(0, 300)}`)
      values[input.name] = value
    } else if (input.type === 'text') {
      if (typeof value !== 'string') throw new ToolError(400, `${label} is text`)
      const text = input.lines ? value.replace(/\r\n/g, '\n') : value.trim()
      if (text.length > input.max) throw new ToolError(400, `${label} is ${input.max} characters at most`)
      if (/\0/.test(text) || (input.lines ? /[\x01-\x08\x0b-\x1f\x7f]/ : /[\x00-\x1f\x7f]/).test(text)) throw new ToolError(400, `${label} holds a character that cannot be sent${input.lines ? '' : ' (one line only)'}`)
      if (!input.dash && text.startsWith('-')) throw new ToolError(400, `${label} may not begin with a dash`)
      if (input.pattern && !new RegExp(`^(?:${input.pattern})$`, 'u').test(text)) throw new ToolError(400, `${label} is not written the way this tool takes it${input.hint ? `: ${input.hint}` : ''}`)
      if (!text) { if (input.required) throw new ToolError(400, `${label} is needed`); continue }
      values[input.name] = text
    } else if (input.type === 'file') {
      if (typeof value !== 'string' || value.length > 1000 || /\0/.test(value) || !path.isAbsolute(value)) throw new ToolError(400, `${label} is a ${input.folder ? 'folder' : 'file'} picked from the yard's folders`)
      values[input.name] = locate(value, input)
    }
  }
  return values
}

/** Is this input's value one a `when` counts as set? */
const isSet = (value) => value !== undefined && value !== false && value !== ''

/** The arguments of one run, after the program: the manifest's command with the checked values put in. Never a shell string. */
export function buildArgs(tool, values, vars) {
  const fill = (text) => String(text).replace(PLACE, (whole, place) => {
    if (BUILT_IN.includes(place)) return String(vars[place] ?? '')
    if (values[place] === undefined) throw new ToolError(400, `${place} has no value`)
    return String(values[place])
  })
  const out = []
  for (const part of tool.command.slice(1)) {
    if (typeof part === 'string') { out.push(fill(part)); continue }
    const on = part.when !== undefined ? isSet(values[part.when]) : !isSet(values[part.unless])
    if (on) for (const arg of part.args) out.push(fill(arg))
  }
  return out
}

/** One input as the page draws it: nothing the form does not need. */
export function inputView(input) {
  const { name, type, label, hint, required } = input
  const view = { name, type, label, hint, required }
  for (const key of ['default', 'max', 'min', 'step', 'whole', 'lines', 'options', 'accept', 'folder']) if (input[key] !== undefined && input[key] !== false && !(Array.isArray(input[key]) && !input[key].length)) view[key] = input[key]
  return view
}
