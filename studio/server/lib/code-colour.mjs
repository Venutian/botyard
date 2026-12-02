/**
 * Syntax colour for one line of code, done once on the service so the map and the phone colour a diff the same way.
 * A small reader, not a parser: keywords, strings, comments and numbers, by the file's kind. A block comment or a
 * long string that spans lines is carried from one line to the next by `state`.
 *
 * A line comes back as pieces `[kind, text]`, kind one of: '' plain, 'k' keyword, 's' string, 'c' comment, 'n' number.
 * The pieces joined are always the line as it was.
 */

const C_LIKE = { line: '//', open: '/*', close: '*/', quotes: ['"', "'", '`'] }
const HASH = { line: '#', open: '', close: '', quotes: ['"', "'"] }
const KINDS = {
  js: { ...C_LIKE, words: 'async await break case catch class const continue default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while yield' },
  ts: { ...C_LIKE, words: 'abstract any as async await boolean break case catch class const continue declare default delete do else enum export extends false finally for from function if implements import in instanceof interface keyof let namespace never new null number of private protected public readonly return static string super switch this throw true try type typeof undefined unknown var void while yield' },
  py: { ...HASH, quotes: ['"', "'"], words: 'and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return self True try while with yield' },
  sh: { ...HASH, words: 'case do done echo elif else esac exit export fi for function if in local read return set shift then until while' },
  css: { line: '', open: '/*', close: '*/', quotes: ['"', "'"], words: 'important inherit initial none auto var calc' },
  json: { line: '', open: '', close: '', quotes: ['"'], words: 'true false null' },
  html: { line: '', open: '<!--', close: '-->', quotes: ['"', "'"], words: '' },
  c: { ...C_LIKE, quotes: ['"', "'"], words: 'auto bool break case catch char class const continue default delete do double else enum extern false final float for fun func go if import int interface let long match mut namespace new nil null object override package private protected pub public return self static struct super switch this throw true try type typedef val var void when while' },
  rb: { ...HASH, words: 'begin break case class def do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true unless until when while yield' },
  yaml: { ...HASH, words: 'true false null yes no' },
  plain: { line: '', open: '', close: '', quotes: [], words: '' },
}
const EXT = {
  js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'ts', tsx: 'ts', mts: 'ts', py: 'py', sh: 'sh', bash: 'sh', zsh: 'sh', css: 'css', scss: 'css',
  json: 'json', html: 'html', htm: 'html', xml: 'html', svg: 'html', vue: 'html', md: 'plain', txt: 'plain', c: 'c', h: 'c', cc: 'c', cpp: 'c', hpp: 'c',
  java: 'c', kt: 'c', kts: 'c', go: 'c', rs: 'c', swift: 'c', cs: 'c', dart: 'c', gd: 'py', rb: 'rb', yml: 'yaml', yaml: 'yaml', toml: 'yaml',
}
const SETS = new Map()
const wordsOf = (kind) => {
  if (!SETS.has(kind)) SETS.set(kind, new Set(KINDS[kind].words.split(' ').filter(Boolean)))
  return SETS.get(kind)
}

/** The kind of code a file holds, from its name: js, ts, py, sh, css, json, html, c, rb, yaml or plain. */
export function codeKind(file = '') {
  const name = String(file).split('/').pop().toLowerCase()
  if (name === 'dockerfile' || name === 'makefile') return 'sh'
  return EXT[name.includes('.') ? name.split('.').pop() : ''] || 'plain'
}

/**
 * One line in pieces. `state` is what the line before left open: `{ in: 'comment' }` or `{ in: 'string', quote }`.
 * Returns `{ pieces, state }`, the state the next line starts in.
 */
export function colourLine(text, kind = 'plain', state = {}) {
  const k = KINDS[kind] ? kind : 'plain'
  const lang = KINDS[k]
  const line = String(text ?? '')
  const pieces = []
  const add = (cls, piece) => {
    if (!piece) return
    const last = pieces.at(-1)
    if (last && last[0] === cls) last[1] += piece
    else pieces.push([cls, piece])
  }
  let i = 0
  let open = state?.in || ''
  let quote = state?.quote || ''
  while (i < line.length) {
    if (open === 'comment') {
      const end = line.indexOf(lang.close, i)
      if (end < 0) { add('c', line.slice(i)); i = line.length; break }
      add('c', line.slice(i, end + lang.close.length)); i = end + lang.close.length; open = ''
      continue
    }
    if (open === 'string') {
      let j = i
      while (j < line.length && line[j] !== quote) j += line[j] === '\\' ? 2 : 1
      if (j >= line.length) { add('s', line.slice(i)); i = line.length; break }
      add('s', line.slice(i, j + 1)); i = j + 1; open = ''; quote = ''
      continue
    }
    const rest = line.slice(i)
    if (lang.line && rest.startsWith(lang.line) && !(k === 'sh' && i > 0 && /\S/.test(line[i - 1]))) { add('c', rest); break }
    if (lang.open && rest.startsWith(lang.open)) { add('c', lang.open); i += lang.open.length; open = 'comment'; continue }
    const ch = line[i]
    if (lang.quotes.includes(ch)) {
      // Only a back-tick string (and a Python triple quote) runs on to the next line; a plain quote ends with its line.
      const triple = k === 'py' && rest.startsWith(ch.repeat(3))
      let j = i + (triple ? 3 : 1)
      const close = triple ? ch.repeat(3) : ch
      while (j < line.length && !line.startsWith(close, j)) j += line[j] === '\\' ? 2 : 1
      if (j >= line.length) {
        add('s', rest)
        if (ch === '`' || triple) { open = 'string'; quote = close }
        break
      }
      add('s', line.slice(i, j + close.length)); i = j + close.length
      continue
    }
    if (/[0-9]/.test(ch) && !/[\w$]/.test(line[i - 1] || '')) {
      const m = /^(0x[0-9a-f_]+|\d[\d_]*(\.\d+)?(e[+-]?\d+)?)/i.exec(rest)
      add('n', m[0]); i += m[0].length
      continue
    }
    if (/[A-Za-z_$@]/.test(ch)) {
      const m = /^[A-Za-z_$@][\w$-]*/.exec(rest)
      // A dash belongs to a word only in css and shell (`margin-top`, `--flag`); elsewhere it ends one.
      const word = k === 'css' || k === 'sh' ? m[0] : m[0].split('-')[0]
      add(wordsOf(k).has(word) && line[i - 1] !== '.' ? 'k' : '', word); i += word.length
      continue
    }
    add('', ch); i += 1
  }
  return { pieces, state: open ? { in: open, ...(quote ? { quote } : {}) } : {} }
}
