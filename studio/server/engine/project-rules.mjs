/**
 * A project's own rules reach every bot, whichever tool it runs in.
 *
 * Each tool reads its own file names from the folder a run starts in, and none reads all of them, so a
 * project whose rules are in one file is followed by some bots and unknown to the rest. This is the one
 * place that knows which tool reads what: a rules file the run's tool will not load by itself is put
 * into what the bot is told when it is woken. Nothing is written into the project.
 *
 * What each tool loads, with its settings as installed (docs/bot-instructions.md says where each maker
 * writes it down):
 *   Claude Code   CLAUDE.md and .claude/CLAUDE.md, and what they import with @path; AGENTS.md only when
 *                 the folder has neither
 *   Codex         AGENTS.override.md, else AGENTS.md
 *   OpenCode      AGENTS.md, else CLAUDE.md
 *   Antigravity   AGENTS.md and GEMINI.md (the tool the Gemini bots run in)
 */
import fs from 'node:fs'
import path from 'node:path'

/** The names a project's rules go by, in the order they are handed over. */
export const RULE_FILES = ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md', 'GEMINI.md']
/** The most of one file that is handed over, in bytes: what the tools themselves stop at is near this. */
export const MOST = 24_000

const LOADS = {
  claude_local: (has) => (has('CLAUDE.md') || has('.claude/CLAUDE.md') ? ['CLAUDE.md', '.claude/CLAUDE.md'] : ['AGENTS.md']),
  codex_local: (has) => (has('AGENTS.override.md') ? ['AGENTS.override.md'] : ['AGENTS.md']),
  gemini_local: () => ['AGENTS.md', 'GEMINI.md'],
  opencode_local: (has) => (has('AGENTS.md') ? ['AGENTS.md'] : ['CLAUDE.md']),
}
/** The tools a project's bots can run in, by the name the page shows. */
export const TOOLS = { claude_local: 'Claude Code', codex_local: 'Codex', opencode_local: 'OpenCode', gemini_local: 'Gemini' }

const read = (file) => { try { return fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf8') : null } catch { return null } }
const IMPORT = /^[ \t]*@(\S+)[ \t]*$/gm
/** The rules files a text imports, as Claude Code reads it: a line that is only @path. */
const importsOf = (text, from) => [...String(text).matchAll(IMPORT)].map((m) => path.resolve(path.dirname(from), m[1].replace(/^~(?=\/)/, process.env.HOME || '~')))

/**
 * The rules files of the folder a run starts in, and of the project's own folder where the run's folder
 * (a worktree) does not have one: a rules file git does not track is in the project's folder only.
 */
export function rulesIn(cwd, root = '') {
  const out = []
  for (const name of [...RULE_FILES, 'AGENTS.override.md']) {
    for (const [folder, inRun] of [[cwd, true], [root, false]]) {
      if (!folder || (!inRun && path.resolve(folder) === path.resolve(cwd || ''))) continue
      const file = path.join(folder, name)
      const text = read(file)
      if (text === null || out.some((f) => f.name === name)) continue
      out.push({ name, file, text, bytes: Buffer.byteLength(text), inRun })
    }
  }
  return out
}

/**
 * What a tool does with a folder's rules files: `reads` are the ones it loads by itself, `handed` the
 * ones Botyard gives it in the wake message because it would not. A file that says nothing a read file
 * does not (the same words, or only an import of one) is neither.
 */
export function rulesFor(adapterType, cwd, root = '') {
  const files = rulesIn(cwd, root)
  const has = (name) => files.some((f) => f.name === name && f.inRun)
  const names = (LOADS[adapterType] || LOADS.opencode_local)(has)
  const reads = files.filter((f) => f.inRun && names.includes(f.name))
  const seen = new Set(reads.map((f) => path.resolve(f.file)))
  if (adapterType === 'claude_local') {
    // Claude Code follows imports, a few files deep.
    let edge = reads
    for (let hop = 0; hop < 4 && edge.length; hop += 1) {
      const next = []
      for (const f of edge) for (const file of importsOf(f.text, f.file)) if (!seen.has(file) && read(file) !== null) { seen.add(file); next.push({ file, text: read(file) }) }
      edge = next
    }
  }
  const said = new Set([...seen].map((file) => (read(file) || '').trim()))
  const handed = []
  for (const f of files) {
    if (f.name === 'AGENTS.override.md' || seen.has(path.resolve(f.file)) || said.has(f.text.trim())) continue
    // What is left of it without the lines that only import a file this tool has: nothing left, nothing to hand over.
    const own = f.text.replace(IMPORT, (line, to) => (seen.has(path.resolve(path.dirname(f.file), to)) ? '' : line)).trim()
    if (!own) continue
    said.add(f.text.trim())
    handed.push(f)
  }
  return { reads, handed }
}

const cut = (text) => {
  const bytes = Buffer.from(text)
  return bytes.length <= MOST ? { text, cut: false } : { text: bytes.subarray(0, MOST).toString('utf8').replace(/�$/, ''), cut: true }
}

/** The part of the wake message that holds the project's rules this run's tool would not have loaded, or ''. */
export function rulesPart(adapterType, cwd, root = '') {
  if (!cwd) return ''
  const { handed } = rulesFor(adapterType, cwd, root)
  if (!handed.length) return ''
  const out = ["This project's own rules. Your tool does not load the file below by itself, so it is given here: follow it for everything you do in this project."]
  for (const f of handed) {
    const part = cut(f.text.trim())
    out.push(`From ${f.inRun ? f.name : f.file}${part.cut ? ` (its first ${MOST} bytes; read the rest from the file)` : ''}:`, '```text\n' + part.text.replaceAll('```', "'''") + '\n```')
  }
  if (handed.length > 1) out[0] = out[0].replace('the file below', 'the files below').replace('follow it', 'follow them')
  return out.join('\n')
}

/** For a project's page: its rules files and, tool by tool, which each bot gets and how. */
export function rulesOfProject(folder) {
  if (!folder || !fs.existsSync(folder)) return { files: [], tools: [] }
  const files = rulesIn(folder).map((f) => ({ name: f.name, bytes: f.bytes }))
  const tools = Object.entries(TOOLS).map(([type, tool]) => {
    const { reads, handed } = rulesFor(type, folder)
    return { tool, reads: reads.map((f) => f.name), handed: handed.map((f) => f.name) }
  })
  return { files, tools }
}
