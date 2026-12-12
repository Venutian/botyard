/**
 * Each tool's own rules against reading or changing Botyard's keys and settings, written for every run.
 *
 * The run sandbox (sandbox.mjs) is what keeps a run out of Botyard's keys folder and settings folder: the system
 * refuses. It is there on Linux with bubblewrap. Off Linux, or with it switched off, a run is a program of the owner's
 * like any other, and the bots' tools run with their permission prompts off. This is the floor under that: every tool
 * is started with its own rule for those two folders, in the form that tool reads.
 *
 *   keys/     the scripts key (a crew script reads it; a bot holding it could write as any script), provider keys,
 *             connector tokens, and the owner key when the owner chose to keep it in a file
 *   config/   the run limits and the sandbox's own switch (runs.json), the phone's door and its token
 *
 * What each rule is, and what it covers (looked up in each tool's own documentation, December 2026):
 *
 *   Claude Code   `Read(//path/**)` and `Edit(//path/**)` deny rules, added to its `--disallowedTools`. Deny rules
 *                 hold in every permission mode, the one with prompts off included. They cover its file tools and
 *                 the shell commands it can read (cat, head, tail, sed, a redirection), not a script that opens the
 *                 file itself.
 *   Codex         a permission profile whose `filesystem` lists the folders as "deny", in place of
 *                 `sandbox_mode`. Codex's own sandbox enforces it for every command it starts, a script included.
 *                 Whether the Codex installed here takes the profile and really refuses the read is asked of it
 *                 once a day (`codexHolds`): a Codex that does not is started as before and has no rule.
 *   OpenCode      `permission` rules in the run's own settings file: `read`, `edit` and `external_directory` by
 *                 path, `bash` by the command's text. A script that opens the file itself is not covered.
 *   Gemini        a policy file (`--policy`) that denies any tool call whose arguments name the folders, and
 *                 Botyard's own client for it (acp-run.mjs) refuses the same when asked for a file or for leave.
 *                 A tool that only speaks Gemini's protocol (a relay) gets the client's refusals alone.
 *
 * A rule of a tool's own is a seat belt: only the sandbox, or the key not being in a file at all (caller.mjs), keeps a
 * determined program out. `toolRuleOf` says what a bot's tool does, and `keysStanding` what holds on this computer,
 * for the health and Setup pages.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launchable } from './start-tool.mjs'

/** The two folders of Botyard's home no run reads or changes: by the path given and by where it really is. */
export function guardedPlaces(dataDir, { real = fs.realpathSync } = {}) {
  if (!dataDir) return []
  const out = []
  for (const name of ['keys', 'config']) {
    const at = path.join(path.resolve(dataDir), name)
    out.push(at)
    // A home reached through a link is named by a tool either way.
    try { const r = real(at); if (r !== at) out.push(r) } catch { /* not made yet */ }
  }
  return out
}

/** The same place as a program would write it from the home folder: `~/x`, `$HOME/x`. '' when it is not in the home. */
const fromHome = (place, home) => {
  if (!home) return ''
  const rel = path.relative(home, place)
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : ''
}

// ── Claude Code ─────────────────────────────────────────────────────────────────────

/**
 * A place as Claude Code's rules name it: `//` and the full path, in POSIX form. On Windows `C:\yard\keys` is
 * `//c/yard/keys`. A bracket or a comma would end the rule or the list early: each is written as `?` (any one letter).
 */
export function claudePath(place, { platform = process.platform } = {}) {
  let p = String(place)
  if (platform === 'win32') p = p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, '/')
  return `//${p.replace(/^\/+/, '')}`.replace(/[(),]/g, '?')
}

/** Claude Code's deny rules for the guarded places. */
export const claudeRules = (places, options) => places.flatMap((p) => [`Read(${claudePath(p, options)}/**)`, `Edit(${claudePath(p, options)}/**)`])

/** A Claude bot's arguments with these rules in its deny list: added to the one it has, or as a new one. */
export function withClaudeRules(args, rules) {
  if (!rules.length) return args
  const out = [...args]
  const at = out.findIndex((a) => a === '--disallowedTools' || a === '--disallowed-tools')
  if (at >= 0 && out[at + 1] !== undefined) out[at + 1] = [out[at + 1], ...rules].filter(Boolean).join(',')
  else out.push('--disallowedTools', rules.join(','))
  return out
}

// ── Codex ───────────────────────────────────────────────────────────────────────────

export const CODEX_PROFILE = 'botyard'

/**
 * Codex's arguments for a run in its own sandbox with the guarded places denied: the profile is Codex's own
 * "workspace" one (writes in the work folder and the temp folder) with the network on, as `sandbox_mode =
 * "workspace-write"` with `network_access` was, and each place set to "deny". Given as one table: a path has dots,
 * which a dotted `-c` name would split.
 *
 * `writable` is what the bot's Codex settings let it write besides its work folder (`codexWritableRoots`). A profile
 * does not read `sandbox_workspace_write.writable_roots`, so without them here every such folder turns read-only the
 * day the profile is first used: a lead that writes its briefs in one then plans nothing. A folder inside a guarded
 * place is left out: the deny stands.
 */
export function codexProfileArgs(places, writable = []) {
  const inside = (file, folder) => { const rel = path.relative(folder, file); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)) }
  const write = [...new Set(writable)].filter((w) => !places.includes(w) && !places.some((p) => inside(w, p)))
  const filesystem = [...places.map((p) => `${JSON.stringify(p)} = "deny"`), ...write.map((w) => `${JSON.stringify(w)} = "write"`)].join(', ')
  return ['-c', `default_permissions="${CODEX_PROFILE}"`, '-c', `permissions.${CODEX_PROFILE}={ extends = ":workspace", network = { enabled = true }, filesystem = { ${filesystem} } }`]
}

/** A bot's own setting for a name of its environment: a plain word, or `{ type: 'plain', value }`. '' for a secret or none. */
const ownEnv = (config, name) => {
  const v = config?.env?.[name]
  return typeof v === 'string' ? v : v && typeof v === 'object' && v.type !== 'secret' && typeof v.value === 'string' ? v.value : ''
}

/** The strings of a TOML array, as far as Codex's settings write one: "basic" and 'literal' strings, on one line or many. */
const tomlStrings = (text) => [...String(text).matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((m) => {
  if (m[2] !== undefined) return m[2]
  try { return JSON.parse(`"${m[1]}"`) } catch { return m[1] }
})

/**
 * The folders a Codex bot may write besides its work folder, as its own settings say: `writable_roots` under
 * `[sandbox_workspace_write]` in the settings file of its Codex home (the bot's `CODEX_HOME`, else `~/.codex`), and
 * the same name given in its own arguments (`-c sandbox_workspace_write.writable_roots=[…]`), which wins as it does
 * in Codex. Full paths only, each once. A file that is not there, or cannot be read, gives none.
 */
export function codexWritableRoots(config = {}, { env = process.env, home = env.HOME || os.homedir(), read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  const extra = Array.isArray(config?.extraArgs) ? config.extraArgs.map(String) : []
  const given = extra.map((a, i) => (a === '-c' ? extra[i + 1] || '' : a.startsWith('--config=') ? a.slice(9) : '')).map((a) => /^sandbox_workspace_write\.writable_roots\s*=\s*(\[[\s\S]*\])\s*$/.exec(a)?.[1]).filter(Boolean).pop()
  let list = given
  if (!list) {
    const file = path.join(ownEnv(config, 'CODEX_HOME') || env.CODEX_HOME || path.join(home, '.codex'), 'config.toml')
    let text = ''
    try { text = read(file) } catch { return [] }
    // The table's own lines: from its header to the next header. A `#` line is a comment.
    const lines = text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l))
    const from = lines.findIndex((l) => /^\s*\[sandbox_workspace_write\]\s*(#.*)?$/.test(l))
    if (from < 0) return []
    const rest = lines.slice(from + 1)
    const until = rest.findIndex((l) => /^\s*\[\[?[^\[\]]+\]\]?\s*(#.*)?$/.test(l))
    const table = (until < 0 ? rest : rest.slice(0, until)).join('\n')
    list = /(^|\n)\s*writable_roots\s*=\s*(\[[^\]]*\])/.exec(table)?.[2]
  }
  if (!list) return []
  return [...new Set(tomlStrings(list).filter((p) => path.isAbsolute(p)).map((p) => path.resolve(p)))]
}

const PROBE_KEEP_MS = 24 * 3600_000
/** What the read Botyard asks Codex's sandbox to run prints when it was refused. */
export const CODEX_REFUSED = 'botyard-read-refused'
/** What it prints, with the folder, for a folder the bot's settings let it write and the sandbox would not. */
export const CODEX_NO_WRITE = 'botyard-write-refused'
const probeKey = (command, places, writable) => `${command}\0${places.join('\0')}${writable.length ? `\0write\0${writable.join('\0')}` : ''}`
const codexAnswers = new Map()
const readJson = (file) => { try { const got = JSON.parse(fs.readFileSync(file, 'utf8')); return got && typeof got === 'object' && !Array.isArray(got) ? got : {} } catch { return {} } }
export const codexProbeFile = (dataDir) => (dataDir ? path.join(dataDir, 'state', 'key-rules-probe.json') : '')

/**
 * Whether the Codex installed here takes the profile and its sandbox then refuses a read of a guarded place: asked
 * of Codex itself (`codex sandbox … -- node -e <read the file>`), once a day per command, with no model called.
 * The file read is one that is really there (the scripts key). ok: the read was refused. Otherwise `why` says
 * whether Codex did not take the profile (an older Codex) or took it and let the read through (no sandbox here).
 *
 * The same program then makes and removes one empty file in each folder the bot's Codex settings let it write
 * (`writable`, those that are there): a profile that refuses one of them is not used, and `why` names the folder.
 * The run is then started as before the profile (Codex's `workspace-write`, which reads those settings itself), so
 * the bot keeps working, and the Health page says the rule is off and why.
 * @returns {{ ok: boolean, why: string, cached: boolean }}
 */
export function codexHolds(command, places, { env = process.env, file = '', target = '', run = spawnSync, now = Date.now(), node = process.execPath, writable = [] } = {}) {
  if (!places.length) return { ok: false, why: 'Botyard has no keys folder yet', cached: false }
  const key = probeKey(command, places, writable)
  const kept = codexAnswers.get(key) || (file ? readJson(file)[key] : null)
  if (kept && now - Number(kept.at) < PROBE_KEEP_MS) { codexAnswers.set(key, kept); return { ok: Boolean(kept.ok), why: String(kept.why || ''), cached: true } }
  let ok = false
  let why = ''
  const probe = target || path.join(places[0], 'engine-scripts.key')
  try {
    if (!fs.existsSync(probe)) throw new Error('there is no key file to try the rule on yet')
    // The read says so itself when it is refused: a program that ends well without having tried proves nothing.
    const there = writable.filter((w) => { try { return fs.statSync(w).isDirectory() } catch { return false } })
    const write = there.length
      ? `;for (const d of ${JSON.stringify(there)}) { const f = require('node:path').join(d, '.write-probe-' + process.pid); try { require('node:fs').closeSync(require('node:fs').openSync(f, 'wx')); require('node:fs').unlinkSync(f) } catch { console.log(${JSON.stringify(CODEX_NO_WRITE)} + ' ' + d) } }`
      : ''
    const read = `try { require('node:fs').readFileSync(${JSON.stringify(probe)}); process.exit(7) } catch { console.log(${JSON.stringify(CODEX_REFUSED)}) }${write}`
    const start = launchable(command, ['sandbox', ...codexProfileArgs(places, writable), '--', node, '-e', read], env)
    if (!start.found) throw new Error('Codex is not installed')
    const got = run(start.command, start.args, { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000, windowsHide: true, ...start.options })
    const refused = String(got.stdout || '').split('\n').filter((l) => l.startsWith(`${CODEX_NO_WRITE} `)).map((l) => l.slice(CODEX_NO_WRITE.length + 1).trim())
    ok = got.status === 0 && String(got.stdout || '').includes(CODEX_REFUSED) && !refused.length
    if (got.status === 7) why = 'Codex took the rule, and its sandbox still let the file be read on this system'
    else if (refused.length) why = `Codex took the rule, and its sandbox then refused a write in ${refused.length === 1 ? 'a folder' : `${refused.length} folders`} this bot's Codex settings let it write (${refused[0]}), so the rule is not used and the bot runs as before it`
    else if (!ok) why = `this Codex does not take a rule for folders it may not read (${String(got.stderr || got.error?.message || (got.status === 0 ? 'it did not run the read' : `it ended with ${got.status ?? got.signal}`)).trim().split('\n').pop().slice(0, 160)})`
  } catch (err) { why = String(err?.message || err).slice(0, 200) }
  const answer = { ok, why, at: now }
  codexAnswers.set(key, answer)
  if (file) {
    try {
      const next = Object.fromEntries(Object.entries({ ...readJson(file), [key]: answer }).filter(([, v]) => now - Number(v?.at) < PROBE_KEEP_MS).slice(-50))
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(next))
      fs.renameSync(`${file}.${process.pid}.tmp`, file)
    } catch { /* the answer is kept to save a second; never a reason to stop a run */ }
  }
  return { ok, why, cached: false }
}

/** What Codex said the last time it was asked, without asking: null when nobody has asked in the last day. */
export function codexHeld(command, places, { file = '', now = Date.now(), writable = [] } = {}) {
  const key = probeKey(command, places, writable)
  const kept = codexAnswers.get(key) || (file ? readJson(file)[key] : null)
  return kept && now - Number(kept.at) < PROBE_KEEP_MS ? { ok: Boolean(kept.ok), why: String(kept.why || '') } : null
}

// ── OpenCode ────────────────────────────────────────────────────────────────────────

/**
 * OpenCode's `permission` for a run: everything allowed without a prompt (nobody is there to answer one), and the
 * guarded places denied to its file tools, to commands that name them, and as folders outside the project.
 * `*` in its patterns matches a `/` too. On Windows a path is named with either slash.
 */
export function openCodePermission(places, { platform = process.platform, home = os.homedir() } = {}) {
  if (!places.length) return 'allow'
  const forms = (p) => (platform === 'win32' ? [...new Set([p, p.replace(/\\/g, '/')])] : [p])
  const files = { '*': 'allow' }
  const commands = { '*': 'allow' }
  for (const place of places.flatMap(forms)) {
    files[place] = 'deny'
    files[`${place}${place.includes('\\') ? '\\' : '/'}*`] = 'deny'
    commands[`*${place}*`] = 'deny'
    const rel = fromHome(place, home)
    if (rel) for (const lead of ['~/', '$HOME/', '${HOME}/']) commands[`*${lead}${rel}*`] = 'deny'
  }
  return { '*': 'allow', read: { ...files }, edit: { ...files }, external_directory: { ...files }, bash: commands }
}

// ── Gemini, and any tool that speaks its protocol ───────────────────────────────────

const forRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Gemini's policy file for a run: any tool call whose arguments name a guarded place is denied. The policy engine
 * matches a pattern against the arguments as JSON, so a path is written as JSON writes it (a backslash doubled).
 * Only the fields every version of the policy file has are used: a file with a field Gemini does not know is one it
 * may not load, and then there is no rule.
 */
export function geminiPolicy(places, { home = os.homedir() } = {}) {
  const named = []
  for (const place of places) {
    named.push(forRegex(JSON.stringify(place).slice(1, -1)))
    const rel = fromHome(place, home)
    if (rel) named.push(`(~|\\$HOME|\\$\\{HOME\\})/${forRegex(rel)}`)
  }
  if (!named.length) return ''
  return [
    '# Written by Botyard\'s engine for this run: Botyard\'s keys and settings are not a run\'s to read or change.',
    '[[rule]]',
    'toolName = "*"',
    `argsPattern = ${JSON.stringify(named.join('|'))}`,
    'decision = "deny"',
    'priority = 900',
    '',
  ].join('\n')
}

/** Whether a tool's command line is Gemini's own program (which takes a policy file), not a relay in front of another. */
export const isGemini = (word) => /^gemini(\.cmd|\.exe|\.js|\.mjs)?$/i.test(path.basename(String(word || '')))

const insideOf = (file, folder) => { const rel = path.relative(folder, file); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)) }

/** Whether a file is in a guarded place, by its path or by where it really is (a link into the keys folder is one). */
export function isGuarded(file, places, { real = fs.realpathSync } = {}) {
  if (!file || !places.length) return false
  const at = path.resolve(String(file))
  const seen = [at]
  // The file may not exist yet (a write): its nearest folder that does says where it really is.
  let up = at
  for (let i = 0; i < 64; i++) {
    try { const r = real(up); if (r !== up) seen.push(path.join(r, path.relative(up, at))); break } catch { /* not there */ }
    const next = path.dirname(up)
    if (next === up) break
    up = next
  }
  return seen.some((f) => places.some((p) => insideOf(f, p)))
}

/** Whether a text (a command, a tool call's title) names a guarded place: its full path, or from the home folder. */
export function namesGuarded(text, places, { home = os.homedir() } = {}) {
  const said = String(text || '')
  if (!said) return false
  for (const place of places) {
    if (said.includes(place) || said.includes(place.replace(/\\/g, '/'))) return true
    const rel = fromHome(place, home)
    if (rel && new RegExp(`(~|\\$HOME|\\$\\{HOME\\})[/\\\\]${forRegex(rel)}`).test(said)) return true
  }
  return false
}

// ── what a run is given, and what a bot has ─────────────────────────────────────────

/**
 * The rules for one run, made ready: the places, whether Codex's sandbox takes them (asked of Codex when the bot is
 * one that runs in Codex's own sandbox), and Gemini's policy file, written in the run's folder.
 * `writable`: the folders a Codex bot's own settings let it write, which its profile must keep writable.
 * @returns {{ places: string[], codex: boolean, writable: string[], geminiPolicy: string }}
 */
export function rulesForRun({ agent, dataDir, runDir, env = process.env, home = env.HOME || os.homedir(), deps = {} }) {
  const places = guardedPlaces(dataDir)
  const out = { places, codex: false, writable: [], geminiPolicy: '' }
  if (!places.length) return out
  const config = agent?.adapterConfig || {}
  if (agent?.adapterType === 'codex_local' && config.dangerouslyBypassApprovalsAndSandbox !== true) {
    out.writable = codexWritableRoots(config, { env, home })
    out.codex = (deps.codexHolds || codexHolds)(config.command || 'codex', places, { env: { ...env, ...(ownEnv(config, 'CODEX_HOME') ? { CODEX_HOME: ownEnv(config, 'CODEX_HOME') } : {}) }, file: codexProbeFile(dataDir), writable: out.writable }).ok
  }
  if (agent?.adapterType === 'gemini_local' && runDir) {
    const text = geminiPolicy(places, { home })
    if (text) {
      out.geminiPolicy = path.join(runDir, 'gemini-policy.toml')
      fs.writeFileSync(out.geminiPolicy, text, { mode: 0o600 })
    }
  }
  return out
}

/** Whether a Codex bot's own extra arguments choose its sandbox themselves (adapters.mjs reads the same). */
export const codexChoosesSandbox = (args) => args.some((a, i) => /^(-s|--sandbox|-p|--profile|--full-auto)$/.test(a) || /^--(sandbox|profile)=/.test(a) || (a === '-c' && /^(sandbox_mode|default_permissions)\s*=/.test(args[i + 1] || '')))

/**
 * What a bot's own tool does to keep it out of Botyard's keys and settings, in words for the Setup and health pages.
 * `rule`: 'system' (the tool's own sandbox refuses every program it starts), 'tool' (its file tools and the commands
 * it can read are refused; a script that opens the file itself is not), 'none'.
 * @param codex what `codexHeld` last said for this bot's Codex (null: not asked yet)
 */
export function toolRuleOf(agent, { codex = null } = {}) {
  const config = agent?.adapterConfig || {}
  const extra = Array.isArray(config.extraArgs) ? config.extraArgs.map(String) : []
  switch (agent?.adapterType) {
    case 'claude_local':
      return { rule: 'tool', words: 'Claude Code\'s own deny rules: its file tools and the shell commands it can read are refused; a script that opens a file itself is not.' }
    case 'opencode_local':
      return { rule: 'tool', words: 'OpenCode\'s own permission rules: its file tools and commands that name the folders are refused; a script that opens a file itself is not.' }
    case 'codex_local':
      if (config.dangerouslyBypassApprovalsAndSandbox === true) return { rule: 'none', words: 'No rule: this bot runs Codex with its sandbox off, and Codex has no other way to refuse a file.' }
      if (codexChoosesSandbox(extra)) return { rule: 'none', words: 'No rule: this bot\'s own arguments choose Codex\'s sandbox, so Botyard\'s rule for the folders is not added.' }
      if (codex && !codex.ok) return { rule: 'none', words: `No rule: ${codex.why || 'the Codex installed here does not take one'}.${/refused a write/.test(codex.why || '') ? '' : ' Update Codex.'}` }
      if (!codex) return { rule: 'tool', words: 'Codex\'s own sandbox, told to refuse the folders. Whether the Codex installed here does is asked of it when this bot next runs.' }
      return { rule: 'system', words: 'Codex\'s own sandbox refuses the folders to every command it starts (asked of the Codex installed here).' }
    case 'gemini_local': {
      const tool = String(config.agentCommand || config.command || 'gemini').trim().split(/\s+/)[0]
      if (isGemini(tool)) return { rule: 'tool', words: 'Gemini\'s own policy file: a tool call that names the folders is denied; a script that opens a file itself is not.' }
      return { rule: 'none', words: 'No rule of the tool\'s own: it is reached through a relay, which takes no rule from Botyard. Botyard\'s client still refuses it a file or leave that names the folders.' }
    }
    default:
      return { rule: 'none', words: 'No rule: Botyard does not know this kind of tool.' }
  }
}

// ── the honest state, for the health page ───────────────────────────────────────────

const namesOf = (list) => { const names = list.map((r) => r.name); return names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ') }

/**
 * What keeps a bot's run from Botyard's keys on this computer, as three answers: 'yes' (the system refuses, or there
 * is nothing to read), 'tool' (only the tool's own rules), 'no'.
 *
 * @param place where the owner key is: 'memory' or 'file' (caller.mjs)
 * @param bwrap whether bubblewrap can start here: it then hides both folders from every run, sandboxed or not
 * @param hidden false when the owner switched both the sandbox and the hide list off
 * @param bots the crew: [{ name, adapterType, adapterConfig }]; @param codexOf what Codex last said for a Codex bot
 * @returns {{ owner, folders, port }} each `{ answer, detail, fix }`
 */
/**
 * Whether a program that runs as the owner can read another such program's memory with a debugger: 'open' on Windows
 * (the same user is all it takes), on a Linux with ptrace open to all, and on a Mac with developer mode switched on;
 * 'closed' on a Linux that keeps ptrace to a program's own children (the usual setting) and on a Mac without
 * developer mode, where the system asks the owner first. Where it cannot be told, it is said to be open.
 */
export function memoryOf(platform = process.platform, { read = (f) => fs.readFileSync(f, 'utf8'), run = spawnSync } = {}) {
  if (platform === 'win32') return 'open'
  if (platform === 'linux') { try { return String(read('/proc/sys/kernel/yama/ptrace_scope')).trim() === '0' ? 'open' : 'closed' } catch { return 'open' } }
  if (platform === 'darwin') {
    try { return /disabled/i.test(String(run('/usr/sbin/DevToolsSecurity', ['-status'], { encoding: 'utf8', timeout: 5000 }).stdout || '')) ? 'closed' : 'open' } catch { return 'open' }
  }
  return 'open'
}

const MEMORY_OPEN = {
  win32: 'On Windows a program that runs as you can still read another program\'s memory with a debugger; Botyard cannot stop that.',
  darwin: 'With developer mode on, a program that runs as you may still read another program\'s memory with a debugger; "sudo DevToolsSecurity -disable" stops that.',
  linux: 'With ptrace open to every program (kernel.yama.ptrace_scope is 0), a program that runs as you can still read another program\'s memory with a debugger; set it to 1 to stop that.',
}

export function keysStanding({ platform = process.platform, place = 'memory', bwrap = false, hidden = true, memory = memoryOf(platform), bots = [], codexOf = () => null } = {}) {
  const rules = bots.map((b) => ({ name: b.name, ...toolRuleOf(b, { codex: codexOf(b) }) }))
  const none = rules.filter((r) => r.rule === 'none')
  const held = Boolean(bwrap && hidden)
  const noSandbox = platform === 'linux' ? (bwrap ? 'hiding is switched off in config/runs.json' : 'bubblewrap is not installed or cannot start') : 'runs are not sandboxed on this system'
  const sandboxFix = platform === 'linux'
    ? (bwrap ? 'Take "hide": false and "sandbox": false out of config/runs.json in Botyard\'s home.' : 'Install bubblewrap (sudo apt install bubblewrap, or your distribution\'s package), then check again.')
    : 'Nothing to set up: the run sandbox needs Linux. Give a bot here only projects you would give a new colleague.'
  const byTool = none.length
    ? `No for ${namesOf(none)}: ${none[0].words}`
    : 'Only by the tool\'s own rules: each bot\'s tool is told to refuse them, and a script a bot writes can still open a file.'

  let owner
  if (place !== 'file') {
    owner = memory === 'open'
      ? { answer: 'yes', detail: `Yes: it is kept in the service's memory, not in a file, so there is nothing for a run to read. ${MEMORY_OPEN[platform] || MEMORY_OPEN.linux}`, fix: '' }
      : { answer: 'yes', detail: 'Yes. It is kept in the service\'s memory, not in a file: there is nothing for a run to read.', fix: '' }
  }
  else if (held) owner = { answer: 'yes', detail: 'Yes. It is kept in keys/engine-owner.key (BOTYARD_OWNER_KEY=file), and bubblewrap hides the keys folder from every run.', fix: '' }
  else owner = { answer: none.length ? 'no' : 'tool', detail: `${byTool} It is kept in keys/engine-owner.key (BOTYARD_OWNER_KEY=file) and ${noSandbox}.`, fix: 'Take BOTYARD_OWNER_KEY=file out of the service\'s environment and start it again: the key is then kept in memory.' }

  const folders = held
    ? { answer: 'yes', detail: 'Yes. bubblewrap hides the keys folder (all but the scripts key, which the crew\'s scripts read) and the settings folder from every run. Each tool\'s own rules are set as well.', fix: '' }
    : { answer: none.length ? 'no' : 'tool', detail: `${byTool} They are files you can read, and ${noSandbox}.`, fix: sandboxFix }

  const port = platform === 'linux'
    ? { answer: 'yes', detail: 'Yes. A change asked for by a program that runs for a bot is refused on the page\'s own paths, and on the engine\'s paths it goes on without the owner key. A bot\'s run still reads there, as its own pass reads.', fix: '' }
    : { answer: 'no', detail: 'No. On this system Botyard cannot tell which program called the map\'s port, so a bot\'s run that calls it is answered as you. No bot is told of that port: its rules send it to the engine with its own pass.', fix: 'Nothing to set up: telling the caller needs Linux. Give a bot here only projects you would give a new colleague, and read what it commits.' }
  return { owner, folders, port, bots: rules }
}
