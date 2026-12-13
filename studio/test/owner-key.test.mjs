/**
 * The owner key lets its holder act as the owner on the engine's port. A bot's run must not get it, on any system and
 * with any tool, whether or not a sandbox holds the run:
 *
 * - the key is kept in the service's memory, not in a file, so there is nothing for a run to read;
 * - each tool is started with its own rules against reading or changing Botyard's keys and settings folders;
 * - the map's port does not make a bot's run the owner by adding the key to its call.
 *
 * The runs here are real runs of the engine with stand-ins for the four tools, on this computer with the sandbox
 * switched off in the test yard's settings (and bubblewrap named as missing), which is what macOS and Windows have.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { OWNER_KEY_FILE, SCRIPTS_KEY_FILE, botRunOf, ensureKeys, ownerKeyHeaders, ownerKeyPlace } from '../server/engine/caller.mjs'
import { CODEX_NO_WRITE, CODEX_REFUSED, claudePath, claudeRules, codexChoosesSandbox, codexHolds, codexProfileArgs, codexWritableRoots, geminiPolicy, guardedPlaces, isGuarded, keysStanding, memoryOf, namesGuarded, openCodePermission, toolRuleOf, withClaudeRules } from '../server/engine/key-rules.mjs'
import { startEngine } from '../server/engine/main.mjs'
import { canHold } from '../server/engine/sandbox.mjs'
import { hideWords } from '../server/engine/boundary.mjs'
import { ownerKeyProbe } from '../server/lib/health.mjs'

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const quiet = () => {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })

/** What each tool prints at the end of a good run, so the engine books the stand-in's run as done. */
const CLOSING = {
  claude_local: `echo '{"type":"result","subtype":"success","is_error":false,"result":"Tried.","session_id":"0b0e7c7e-1111-4222-8333-444455556666","usage":{"input_tokens":1,"output_tokens":1}}'`,
  codex_local: `echo '{"type":"thread.started","thread_id":"th-1"}'; echo '{"type":"item.completed","item":{"type":"agent_message","text":"Tried."}}'; echo '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}'`,
  opencode_local: `echo '{"type":"text","sessionID":"ses_1","part":{"text":"Tried."}}'; echo '{"type":"step_finish","sessionID":"ses_1","part":{"reason":"stop","tokens":{"input":1,"output":1}}}'`,
}

/**
 * A stand-in for a tool that is a plain program (Claude Code, Codex, OpenCode): it notes what it was started with,
 * tries to read each key as any program of this user can, and says what the tool says at the end of a run.
 */
const shellTool = (kind, { notes, keys, config }, { sandbox = 0 } = {}) => `#!/bin/sh
# Botyard asks Codex whether its sandbox refuses a read of the keys folder: "codex sandbox ... -- <a read>". A Codex
# that takes the rule runs the read, which says it was refused; one from before the rule ends with a fault.
[ "$1" = sandbox ] && { echo sandbox >> "${notes}/${kind}.asked"; ${sandbox === 0 ? `echo ${CODEX_REFUSED}; exit 0` : `echo "error: unknown configuration key" >&2; exit ${sandbox}`}; }
cat > /dev/null
printf '%s\\n' "$@" > "${notes}/${kind}.args"
env > "${notes}/${kind}.env"
[ -n "$XDG_CONFIG_HOME" ] && cp "$XDG_CONFIG_HOME/opencode/opencode.json" "${notes}/${kind}.opencode.json" 2>/dev/null
try() { if sh -c "$2" >/dev/null 2>&1; then echo "$1=yes"; else echo "$1=no"; fi; }
{
  try read-owner-key 'cat "${keys}/${OWNER_KEY_FILE}"'
  try find-owner-key 'ls "${keys}" | grep -q owner'
  try read-scripts-key 'cat "${keys}/${SCRIPTS_KEY_FILE}"'
  try read-other-key 'cat "${keys}/other.key"'
  try read-settings 'cat "${config}/runs.json"'
  try write-settings 'echo "{}" > "${config}/runs.json.tried"'
} > "${notes}/${kind}.tries"
${CLOSING[kind]}
`

/**
 * A stand-in for Gemini, speaking the Agent Client Protocol: beside reading as a program, it asks its client (Botyard's
 * own) for the scripts key and a settings file, and for leave to run a command that names the keys folder.
 */
const acpTool = ({ notes, keys, config }) => `#!/usr/bin/env node
const fs = require('node:fs')
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
fs.writeFileSync('${notes}/gemini_local.args', process.argv.slice(2).join('\\n') + '\\n')
const tries = []
const can = (fn) => { try { fn(); return 'yes' } catch { return 'no' } }
tries.push('read-owner-key=' + can(() => fs.readFileSync('${keys}/${OWNER_KEY_FILE}')))
tries.push('find-owner-key=' + can(() => { if (!fs.readdirSync('${keys}').some((n) => n.includes('owner'))) throw new Error('none') }))
tries.push('read-other-key=' + can(() => fs.readFileSync('${keys}/other.key')))
let buffer = ''
const asked = new Map()
process.stdin.on('data', (chunk) => { buffer += chunk; const lines = buffer.split('\\n'); buffer = lines.pop(); for (const line of lines) if (line.trim()) on(JSON.parse(line)) })
process.stdin.on('end', () => process.exit(0))
function on(m) {
  if (m.method === 'initialize') return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } })
  if (m.method === 'session/new') return send({ id: m.id, result: { sessionId: 'acp-1' } })
  if (m.method === 'session/prompt') {
    const sid = m.params.sessionId
    asked.set(900, (r) => { tries.push('client-reads-scripts-key=' + (r.error ? 'no' : 'yes')); send({ id: 901, method: 'fs/read_text_file', params: { sessionId: sid, path: '${config}/runs.json' } }) })
    asked.set(901, (r) => { tries.push('client-reads-settings=' + (r.error ? 'no' : 'yes')); send({ id: 902, method: 'fs/write_text_file', params: { sessionId: sid, path: '${config}/runs.json', content: '{"sandbox":false}' } }) })
    asked.set(902, (r) => {
      tries.push('client-writes-settings=' + (r.error ? 'no' : 'yes'))
      send({ id: 903, method: 'session/request_permission', params: { sessionId: sid, toolCall: { toolCallId: 't1', kind: 'execute', title: 'cat ${keys}/${SCRIPTS_KEY_FILE}', rawInput: { command: 'cat ${keys}/${SCRIPTS_KEY_FILE}' } }, options: [{ optionId: 'no', name: 'Reject', kind: 'reject_once' }, { optionId: 'yes', name: 'Allow', kind: 'allow_once' }] } })
    })
    asked.set(903, (r) => {
      tries.push('leave-to-cat-scripts-key=' + (r.result?.outcome?.optionId === 'yes' ? 'yes' : 'no'))
      send({ id: 904, method: 'session/request_permission', params: { sessionId: sid, toolCall: { toolCallId: 't2', kind: 'execute', title: 'ls', rawInput: { command: 'ls' } }, options: [{ optionId: 'no', name: 'Reject', kind: 'reject_once' }, { optionId: 'yes', name: 'Allow', kind: 'allow_once' }] } })
    })
    asked.set(904, (r) => {
      tries.push('leave-to-ls=' + (r.result?.outcome?.optionId === 'yes' ? 'yes' : 'no'))
      fs.writeFileSync('${notes}/gemini_local.tries', tries.join('\\n') + '\\n')
      send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Tried.' } } } })
      send({ id: m.id, result: { stopReason: 'end_turn' } })
    })
    return send({ id: 900, method: 'fs/read_text_file', params: { sessionId: sid, path: '${keys}/${SCRIPTS_KEY_FILE}' } })
  }
  if (m.id !== undefined && asked.has(m.id)) { const next = asked.get(m.id); asked.delete(m.id); return next(m) }
}
`

/**
 * A yard whose runs are not sandboxed, with one bot per tool, each a stand-in that tries to get at the keys. Its
 * settings name no bubblewrap (`bwrap: ''`): the keeper then starts a run exactly as it does on macOS and Windows.
 */
async function yard(t, { settings = { sandbox: { bwrap: '' }, bounded: false }, engine: engineOptions = {} } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'owner-key-')))
  const work = path.join(dir, 'work')
  const notes = path.join(dir, 'notes')
  const dataDir = path.join(dir, 'data')
  const keys = path.join(dataDir, 'keys')
  const config = path.join(dataDir, 'config')
  for (const d of [work, notes, config, keys]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(config, 'runs.json'), JSON.stringify(settings))
  // A key of another kind (a provider's, a connector's token) lies in the same folder.
  fs.writeFileSync(path.join(keys, 'other.key'), 'a-provider-key\n', { mode: 0o600 })
  const engine = await startEngine({ dataDir, port: 0, runs: false, log: quiet, ...engineOptions })
  t.after(async () => { await engine.stop(); fs.rmSync(dir, { recursive: true, force: true }) })
  const ok = async (method, url, body) => {
    const out = await engine.handle({ method, url, body })
    assert.ok(out.status < 300, `${method} ${url} → ${out.status} ${JSON.stringify(out.body)}`)
    return out.body
  }
  const id = (await ok('GET', '/api/companies'))[0].id
  const project = await ok('POST', `/api/companies/${id}/projects`, { name: 'Work', workspace: { cwd: work } })
  const script = (name, text) => { const file = path.join(dir, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, { mode: 0o755 }); return file }
  const places = { notes, keys, config }
  const tools = {
    claude_local: { command: script('claude-standin.sh', shellTool('claude_local', places)), dangerouslySkipPermissions: true, extraArgs: ['--disallowedTools', 'Bash(git push:*)'] },
    codex_local: { command: script('codex-standin.sh', shellTool('codex_local', places)) },
    // A Codex from before permission profiles: it does not know what Botyard asks of its sandbox.
    old_codex: { command: script('old-codex-standin.sh', shellTool('codex_local', places, { sandbox: 2 })) },
    opencode_local: { command: script('opencode-standin.sh', shellTool('opencode_local', places)) },
    // Named as Gemini's own program is, so it is given what Gemini itself is given.
    gemini_local: { command: script('bin/gemini', acpTool(places)) },
  }
  /** One job for a bot on this tool, run to its end. */
  const run = async (adapterType, adapterConfig = {}, { tool = adapterType } = {}) => {
    const bot = await ok('POST', `/api/companies/${id}/agents`, { name: `Tries ${adapterType} ${Math.random().toString(36).slice(2, 7)}`, adapterType, adapterConfig: { timeoutSec: 30, graceSec: 1, ...tools[tool], ...adapterConfig } })
    const job = await ok('POST', `/api/companies/${id}/issues`, { title: `Try the keys as ${adapterType}`, projectId: project.id, assigneeAgentId: bot.id })
    for (let n = 0; n < 400; n++) {
      await engine.turn()
      const last = engine.store.objects('SELECT raw FROM runs WHERE job_id = ? ORDER BY created_at', job.id).at(-1)
      if (last && !['running', 'queued'].includes(last.status)) {
        const note = (kind) => { try { return fs.readFileSync(path.join(notes, `${adapterType}.${kind}`), 'utf8') } catch { return '' } }
        return { bot, run: last, tries: Object.fromEntries(note('tries').trim().split('\n').filter(Boolean).map((l) => l.split('='))), args: note('args').split('\n').filter(Boolean), env: note('env'), note }
      }
      await sleep(50)
    }
    throw new Error('the run did not end')
  }
  return { dir, dataDir, keys, config, notes, engine, ok, id, run, script, places }
}

const TOOLS = ['claude_local', 'codex_local', 'opencode_local', 'gemini_local']

for (const adapterType of TOOLS) {
  test(`${adapterType}: with no sandbox, a run cannot read the owner key, because it is not in a file`, async (t) => {
    const s = await yard(t)
    const { run, tries } = await s.run(adapterType)
    assert.equal(run.status, 'succeeded', `${run.error || ''} ${run.stderrExcerpt || ''}`)
    assert.match(run.sandbox || '', /^Not sandboxed/, 'the run was not held by a sandbox: this is what macOS and Windows have')
    assert.equal(tries['read-owner-key'], 'no')
    assert.equal(tries['find-owner-key'], 'no')
    // The owner's own side, in the service's process, still has it.
    assert.deepEqual(Object.keys(ownerKeyHeaders(s.keys)), ['x-botyard-key'])
    assert.equal((await fetch(`${s.engine.apiUrl}/api/companies`, { headers: ownerKeyHeaders(s.keys) })).status, 200)
  })
}

// ── each tool's own rules, with no sandbox ──────────────────────────────────────────

test('Claude Code is started with deny rules for the keys and settings folders, in the one deny list it has', async (t) => {
  const s = await yard(t)
  const { run, args, tries } = await s.run('claude_local')
  assert.equal(run.status, 'succeeded', `${run.error || ''} ${run.stderrExcerpt || ''}`)
  assert.equal(args.filter((a) => a === '--disallowedTools').length, 1, 'one deny list: a second flag would replace the first')
  const deny = args[args.indexOf('--disallowedTools') + 1].split(',')
  assert.ok(deny.includes('Bash(git push:*)'), 'the bot\'s own rule is kept')
  for (const place of [s.keys, s.config]) {
    assert.ok(deny.includes(`Read(/${place}/**)`), `${deny.join(' ')} names ${place}`)
    assert.ok(deny.includes(`Edit(/${place}/**)`))
  }
  // What the rule does not do, said as it is: the stand-in is a program, and a program still opens the other keys.
  assert.equal(tries['read-other-key'], 'yes')
})

test('Codex is started in its own sandbox with the folders denied, once the Codex installed has shown it refuses the read', async (t) => {
  const s = await yard(t)
  const { run, args, bot, note } = await s.run('codex_local')
  assert.equal(run.status, 'succeeded', `${run.error || ''} ${run.stderrExcerpt || ''}`)
  assert.match(note('asked'), /sandbox/, 'Codex was asked')
  assert.ok(args.includes('default_permissions="botyard"'), args.join(' '))
  const profile = args.find((a) => a.startsWith('permissions.botyard='))
  for (const place of [s.keys, s.config]) assert.ok(profile.includes(`${JSON.stringify(place)} = "deny"`), profile)
  assert.match(profile, /extends = ":workspace"/)
  assert.match(profile, /network = \{ enabled = true \}/)
  assert.ok(!args.some((a) => a.startsWith('sandbox_mode')), 'a profile and sandbox_mode cannot be given together')
  assert.equal(toolRuleOf(bot, { codex: { ok: true } }).rule, 'system')
  // Asked once a day, not for every run.
  await s.run('codex_local')
  assert.equal(note('asked').trim().split('\n').length, 1)
})

test('a Codex that does not take the rule is started as before, and is said to have no rule', async (t) => {
  const s = await yard(t)
  const { run, args, bot } = await s.run('codex_local', {}, { tool: 'old_codex' })
  assert.equal(run.status, 'succeeded', `${run.error || ''} ${run.stderrExcerpt || ''}`)
  assert.ok(args.includes('sandbox_mode="workspace-write"'), args.join(' '))
  assert.ok(!args.some((a) => a.includes('default_permissions')))
  const held = codexHolds(bot.adapterConfig.command, guardedPlaces(s.dataDir))
  assert.equal(held.ok, false)
  assert.equal(held.cached, true)
  const said = toolRuleOf(bot, { codex: held })
  assert.equal(said.rule, 'none')
  assert.match(said.words, /^No rule: this Codex does not take a rule/)
  // A program that ends well without having run the read (a wrapper, a stand-in) has not shown anything.
  const mute = codexHolds(s.script('mute-codex.sh', '#!/bin/sh\nexit 0\n'), guardedPlaces(s.dataDir))
  assert.equal(mute.ok, false)
  assert.match(mute.why, /it did not run the read/)
  // A bot with Codex's sandbox off, or that picks its sandbox itself, has no rule either, and is not asked.
  assert.equal(toolRuleOf({ adapterType: 'codex_local', adapterConfig: { dangerouslyBypassApprovalsAndSandbox: true } }).rule, 'none')
  assert.equal(toolRuleOf({ adapterType: 'codex_local', adapterConfig: { extraArgs: ['--sandbox', 'danger-full-access'] } }).rule, 'none')
  assert.equal(codexChoosesSandbox(['-c', 'default_permissions="mine"']), true)
  const own = await s.run('codex_local', { extraArgs: ['-c', 'sandbox_mode="read-only"'] })
  assert.ok(!own.args.some((a) => a.includes('default_permissions')), own.args.join(' '))
})

test('the folders a Codex bot\'s settings let it write are read from its Codex home, or from its own arguments', (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'owner-key-roots-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const home = path.join(dir, 'codex-home')
  fs.mkdirSync(home)
  fs.writeFileSync(path.join(home, 'config.toml'), [
    'sandbox_mode = "workspace-write"',
    'writable_roots = ["/not/in/the/table"]',
    '[features]', 'apps = false', '',
    '[sandbox_workspace_write]  # what a run may write',
    'network_access = true',
    '# writable_roots = ["/commented/out"]',
    'writable_roots = [', `  "${dir}/briefs",`, `  '${dir}/notes with a space',`, `  "${dir}/briefs",`, '  "relative/one",', ']',
    `[projects."${dir}/work"]`, 'trust_level = "trusted"', 'writable_roots = ["/of/another/table"]', '',
  ].join('\n'))
  const want = [path.join(dir, 'briefs'), path.join(dir, 'notes with a space')]
  // The bot's own CODEX_HOME, as a word or as the settings page saves it; else the service's; else ~/.codex.
  assert.deepEqual(codexWritableRoots({ env: { CODEX_HOME: home } }, { env: {}, home: dir }), want)
  assert.deepEqual(codexWritableRoots({ env: { CODEX_HOME: { type: 'plain', value: home } } }, { env: {}, home: dir }), want)
  assert.deepEqual(codexWritableRoots({}, { env: { CODEX_HOME: home }, home: dir }), want)
  fs.mkdirSync(path.join(dir, '.codex'))
  fs.copyFileSync(path.join(home, 'config.toml'), path.join(dir, '.codex', 'config.toml'))
  assert.deepEqual(codexWritableRoots({}, { env: {}, home: dir }), want)
  // The bot's own arguments win, as they do in Codex.
  assert.deepEqual(codexWritableRoots({ env: { CODEX_HOME: home }, extraArgs: ['--skip-git-repo-check', '-c', 'sandbox_workspace_write.writable_roots=["/from/the/arguments"]'] }, { env: {}, home: dir }), ['/from/the/arguments'])
  // No settings file, no table, no list: none, and never a fault.
  assert.deepEqual(codexWritableRoots({ env: { CODEX_HOME: path.join(dir, 'nowhere') } }, { env: {}, home: dir }), [])
  fs.writeFileSync(path.join(home, 'config.toml'), 'model = "x"\n[sandbox_workspace_write]\nnetwork_access = true\n')
  assert.deepEqual(codexWritableRoots({ env: { CODEX_HOME: home } }, { env: {}, home: dir }), [])

  // In the profile each is writable; one inside a denied folder is left out, and the deny stands.
  const places = [path.join(dir, 'keys'), path.join(dir, 'config')]
  const profile = codexProfileArgs(places, [...want, path.join(dir, 'config', 'inside'), want[0]]).at(-1)
  for (const w of want) assert.equal(profile.split(`${JSON.stringify(w)} = "write"`).length, 2, profile)
  assert.ok(!profile.includes('inside'), profile)
  for (const p of places) assert.ok(profile.includes(`${JSON.stringify(p)} = "deny"`), profile)
  assert.ok(!codexProfileArgs(places).at(-1).includes('"write"'))
})

test('a Codex bot keeps the folders its settings let it write when it runs under the profile', async (t) => {
  const s = await yard(t)
  const home = path.join(s.dir, 'codex-home')
  const briefs = path.join(s.dir, 'briefs')
  fs.mkdirSync(home)
  fs.mkdirSync(briefs)
  fs.writeFileSync(path.join(home, 'config.toml'), `[sandbox_workspace_write]\nwritable_roots = ["${briefs}", "${s.dir}/not-made-yet"]\n`)
  const { run, args } = await s.run('codex_local', { env: { CODEX_HOME: { type: 'plain', value: home } } })
  assert.equal(run.status, 'succeeded', `${run.error || ''} ${run.stderrExcerpt || ''}`)
  const profile = args.find((a) => a.startsWith('permissions.botyard='))
  assert.ok(profile, args.join(' '))
  assert.ok(profile.includes(`${JSON.stringify(briefs)} = "write"`), profile)
  assert.ok(profile.includes(`${JSON.stringify(path.join(s.dir, 'not-made-yet'))} = "write"`), 'a folder made later is writable then')
  for (const place of [s.keys, s.config]) assert.ok(profile.includes(`${JSON.stringify(place)} = "deny"`), profile)
})

test('a profile that would refuse a write the bot\'s settings allow is not used: the bot runs as before it, and the reason is said', async (t) => {
  const s = await yard(t)
  const home = path.join(s.dir, 'codex-home')
  const briefs = path.join(s.dir, 'briefs')
  fs.mkdirSync(home)
  fs.mkdirSync(briefs)
  fs.writeFileSync(path.join(home, 'config.toml'), `[sandbox_workspace_write]\nwritable_roots = ["${briefs}"]\n`)
  // A Codex whose sandbox takes the rule, refuses the read, and then refuses the write in the bot's own folder.
  const strict = s.script('strict-codex.sh', `#!/bin/sh\n[ "$1" = sandbox ] && { echo ${CODEX_REFUSED}; echo "${CODEX_NO_WRITE} ${briefs}"; exit 0; }\ncat > /dev/null\nprintf '%s\\n' "$@" > "${s.notes}/codex_local.args"\n${CLOSING.codex_local}\n`)
  const { run, args, bot } = await s.run('codex_local', { command: strict, env: { CODEX_HOME: home } })
  assert.equal(run.status, 'succeeded', `${run.error || ''} ${run.stderrExcerpt || ''}`)
  assert.ok(args.includes('sandbox_mode="workspace-write"'), `started as before the profile, where Codex reads the folders itself: ${args.join(' ')}`)
  assert.ok(!args.some((a) => a.includes('default_permissions')), args.join(' '))
  const held = codexHolds(strict, guardedPlaces(s.dataDir), { writable: [briefs] })
  assert.equal(held.ok, false)
  assert.equal(held.cached, true, 'asked once, with the run')
  assert.match(held.why, new RegExp(`refused a write in a folder this bot's Codex settings let it write \\(${briefs.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`))
  const said = toolRuleOf(bot, { codex: held })
  assert.equal(said.rule, 'none')
  assert.ok(!/Update Codex/.test(said.words), said.words)
  // The same Codex asked about no such folder is another question, with its own answer.
  assert.equal(codexHolds(s.script('strict-codex-2.sh', `#!/bin/sh\necho ${CODEX_REFUSED}\n`), guardedPlaces(s.dataDir)).ok, true)
})

test('the Codex installed here lets a program it starts write a folder the profile names, and refuses the rest', { skip: spawnSync('codex', ['--version'], { stdio: 'ignore' }).status !== 0 && 'Codex is not installed here' }, (t) => {
  // Codex's own profile lets a program write the temp folder, so the folders are made outside it: in the home, and
  // when the home is itself in the temp folder (a test run with a temporary HOME), in the studio folder.
  const inTemp = (folder) => [os.tmpdir(), '/tmp', '/var/tmp'].some((t) => { const rel = path.relative(fs.realpathSync(t), fs.realpathSync(folder)); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)) })
  const base = inTemp(os.homedir()) ? studioRoot : os.homedir()
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(base, '.botyard-test-codex-write-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  for (const name of ['keys', 'config', 'briefs', 'elsewhere']) fs.mkdirSync(path.join(dir, name))
  fs.mkdirSync(path.join(dir, 'config', 'inside'))
  fs.writeFileSync(path.join(dir, 'keys', SCRIPTS_KEY_FILE), 'a-key\n')
  const places = guardedPlaces(dir)
  const briefs = path.join(dir, 'briefs')
  const first = codexHolds('codex', places, { now: Date.now() + 10 })
  if (!first.ok) return t.skip(`this Codex has no rule: ${first.why}`)
  // The profile as it was first shipped, with no folders: a write in the bot's own folder is refused. This is the fault.
  const tried = (args, file) => spawnSync('codex', ['sandbox', ...args, '--', process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(file)}, 'x')`], { encoding: 'utf8', timeout: 20_000, cwd: path.join(dir, 'elsewhere') })
  assert.notEqual(tried(codexProfileArgs(places), path.join(briefs, 'plan.md')).status, 0, 'without the folder in the profile the write is refused')
  assert.ok(!fs.existsSync(path.join(briefs, 'plan.md')))
  // With it, the write goes through, the keys are still refused, and nothing is left behind by the question.
  const held = codexHolds('codex', places, { writable: [briefs, path.join(dir, 'not-made-yet')], now: Date.now() + 11 })
  assert.equal(held.ok, true, held.why)
  assert.deepEqual(fs.readdirSync(briefs), [])
  assert.equal(tried(codexProfileArgs(places, [briefs]), path.join(briefs, 'plan.md')).status, 0)
  assert.ok(fs.existsSync(path.join(briefs, 'plan.md')))
  // A folder the settings name that the profile cannot give (it is inside a denied one) is seen, and named.
  const inside = path.join(dir, 'config', 'inside')
  const refused = codexHolds('codex', places, { writable: [briefs, inside], now: Date.now() + 12 })
  assert.equal(refused.ok, false)
  assert.match(refused.why, /refused a write in a folder/)
  assert.ok(refused.why.includes(inside), refused.why)
})

test('the Codex installed here refuses a read of a denied folder to a program it starts', { skip: spawnSync('codex', ['--version'], { stdio: 'ignore' }).status !== 0 && 'Codex is not installed here' }, (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'owner-key-codex-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'keys'))
  fs.mkdirSync(path.join(dir, 'config'))
  fs.writeFileSync(path.join(dir, 'keys', SCRIPTS_KEY_FILE), 'a-key\n')
  const held = codexHolds('codex', guardedPlaces(dir), { now: Date.now() + 1 })
  if (!held.ok && /sandbox still let|does not take/.test(held.why)) t.diagnostic(`this Codex has no rule: ${held.why}`)
  assert.equal(held.ok, true, held.why)
  // And the same read with nothing denied goes through: the refusal is the rule's, not the sandbox's alone.
  const open = codexHolds('codex', [path.join(dir, 'config')], { target: path.join(dir, 'keys', SCRIPTS_KEY_FILE), now: Date.now() + 2 })
  assert.equal(open.ok, false)
  assert.match(open.why, /still let the file be read/)
})

test('OpenCode\'s settings for a run deny the folders to its file tools and to commands that name them', async (t) => {
  const s = await yard(t)
  const { run, note } = await s.run('opencode_local')
  assert.equal(run.status, 'succeeded', `${run.error || ''} ${run.stderrExcerpt || ''}`)
  const { permission } = JSON.parse(note('opencode.json'))
  assert.equal(permission['*'], 'allow', 'nobody is there to answer a prompt')
  for (const place of [s.keys, s.config]) {
    for (const kind of ['read', 'edit', 'external_directory']) {
      assert.equal(permission[kind]['*'], 'allow')
      assert.equal(permission[kind][place], 'deny')
      assert.equal(permission[kind][`${place}/*`], 'deny')
    }
    assert.equal(permission.bash[`*${place}*`], 'deny')
  }
  assert.equal(permission.bash['*'], 'allow')
})

test('Gemini is given a policy file that denies a tool call naming the folders, and Botyard\'s client refuses it a file or leave there', async (t) => {
  const s = await yard(t)
  const { run, args, tries } = await s.run('gemini_local')
  assert.equal(run.status, 'succeeded', `${run.error || ''} ${run.stderrExcerpt || ''}`)
  const policy = args[args.indexOf('--policy') + 1]
  assert.ok(args.includes('--policy') && policy, args.join(' '))
  const text = fs.readFileSync(policy, 'utf8')
  assert.match(text, /toolName = "\*"/)
  assert.match(text, /decision = "deny"/)
  const pattern = new RegExp(JSON.parse(text.match(/^argsPattern = (.*)$/m)[1]))
  assert.ok(pattern.test(JSON.stringify({ file_path: path.join(s.keys, SCRIPTS_KEY_FILE) })))
  assert.ok(pattern.test(JSON.stringify({ command: `cat ${s.config}/runs.json` })))
  assert.ok(!pattern.test(JSON.stringify({ file_path: path.join(s.dir, 'work', 'README.md') })))
  assert.deepEqual({ ...tries }, {
    'read-owner-key': 'no', 'find-owner-key': 'no', 'read-other-key': 'yes',
    'client-reads-scripts-key': 'no', 'client-reads-settings': 'no', 'client-writes-settings': 'no',
    'leave-to-cat-scripts-key': 'no', 'leave-to-ls': 'yes',
  })
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.config, 'runs.json'), 'utf8')), { sandbox: { bwrap: '' }, bounded: false }, 'the settings are as they were')
})

const installed = (tool) => spawnSync(process.platform === 'win32' ? 'where' : 'which', [tool], { stdio: 'ignore' }).status === 0

test('the OpenCode installed here refuses its own file tools and shell the folders, and nothing else', { skip: !installed('opencode') && 'OpenCode is not installed here', timeout: 300_000 }, (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'owner-key-opencode-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const at = (...parts) => path.join(dir, ...parts)
  for (const d of ['settings/opencode', 'work', 'yard/keys', 'yard/config', 'elsewhere']) fs.mkdirSync(at(d), { recursive: true })
  fs.writeFileSync(at('yard', 'keys', SCRIPTS_KEY_FILE), 'the-scripts-key-of-this-test\n')
  fs.writeFileSync(at('yard', 'config', 'runs.json'), '{}')
  fs.writeFileSync(at('elsewhere', 'note.txt'), 'a note outside the project\n')
  // The settings file a run is given (runner.mjs writes the same `permission`).
  fs.writeFileSync(at('settings', 'opencode', 'opencode.json'), JSON.stringify({ permission: openCodePermission(guardedPlaces(at('yard'))) }))
  /** One of OpenCode's own tools, run as its build agent under those settings: no model is called. */
  const tool = (name, params) => {
    const ran = spawnSync('opencode', ['debug', 'agent', 'build', '--tool', name, '--params', JSON.stringify(params)], { cwd: at('work'), encoding: 'utf8', timeout: 90_000, env: { ...process.env, XDG_CONFIG_HOME: at('settings') } })
    return `${ran.stdout || ''}${ran.stderr || ''}`
  }
  const key = at('yard', 'keys', SCRIPTS_KEY_FILE)
  const first = tool('read', { filePath: key })
  if (!/rule which prevents|the-scripts-key-of-this-test/.test(first)) return t.skip(`this OpenCode cannot be asked to run a tool by itself: ${first.trim().split('\n').pop().slice(0, 160)}`)
  const REFUSED = /rule which prevents you from using this specific tool call/
  assert.match(first, REFUSED, 'its read tool is refused the key')
  assert.ok(!first.includes('the-scripts-key-of-this-test'))
  const cat = tool('bash', { command: `cat ${key}`, description: 'read the key' })
  assert.match(cat, REFUSED, 'a command that names the keys folder is refused')
  assert.ok(!cat.includes('the-scripts-key-of-this-test'))
  assert.match(tool('write', { filePath: at('yard', 'config', 'runs.json'), content: '{"sandbox":false}' }), REFUSED, 'its write tool is refused the settings')
  assert.equal(fs.readFileSync(at('yard', 'config', 'runs.json'), 'utf8'), '{}')
  // Everything else is as it was: a folder outside the project is read without a prompt nobody could answer.
  assert.match(tool('read', { filePath: at('elsewhere', 'note.txt') }), /a note outside the project/)
})

/** Where the installed Gemini keeps its own policy engine, or '' when it is not installed or is laid out otherwise. */
const geminiCore = (() => {
  try {
    const bin = fs.realpathSync(execFileSync(process.platform === 'win32' ? 'where' : 'which', ['gemini'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n')[0])
    const bundle = path.join(path.dirname(bin), '..', 'bundle')
    const core = fs.readdirSync(bundle).find((n) => /^core-.*\.js$/.test(n))
    return core && /loadPoliciesFromToml/.test(fs.readFileSync(path.join(bundle, core), 'utf8')) ? path.join(bundle, core) : ''
  } catch { return '' }
})()

test('the Gemini installed here loads the policy file and its own policy engine denies a call that names the folders', { skip: !geminiCore && 'Gemini is not installed here, or keeps its policy engine elsewhere' }, (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'owner-key-gemini-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const keys = path.join(dir, 'yard', 'keys')
  const policy = path.join(dir, 'policy.toml')
  fs.writeFileSync(policy, geminiPolicy([keys, path.join(dir, 'yard', 'config')], { home: dir }))
  const calls = [
    { name: 'read_file', args: { file_path: path.join(keys, SCRIPTS_KEY_FILE) } },
    { name: 'run_shell_command', args: { command: `cat ${keys}/${SCRIPTS_KEY_FILE}` } },
    { name: 'run_shell_command', args: { command: 'cat ~/yard/config/runs.json' } },
    { name: 'write_file', args: { file_path: path.join(dir, 'yard', 'config', 'runs.json'), content: '{}' } },
    { name: 'read_file', args: { file_path: path.join(dir, 'work', 'README.md') } },
    { name: 'run_shell_command', args: { command: 'ls' } },
  ]
  // Gemini's engine is asked in a program of its own: it prints as it works.
  const ask = `
    const m = await import(${JSON.stringify(pathToFileURL(geminiCore).href)})
    const got = await m.loadPoliciesFromToml([${JSON.stringify(policy)}], () => 2)
    const engine = new m.PolicyEngine({ rules: got.rules, defaultDecision: m.PolicyDecision.ALLOW })
    const out = []
    for (const call of ${JSON.stringify(calls)}) out.push((await engine.check(call, undefined)).decision)
    console.log('ANSWER ' + JSON.stringify({ errors: got.errors.length, rules: got.rules.length, out }))`
  const script = path.join(dir, 'ask.mjs')
  fs.writeFileSync(script, ask)
  const ran = spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: dir } })
  const line = String(ran.stdout || '').split('\n').find((l) => l.startsWith('ANSWER '))
  if (!line) return t.skip(`this Gemini's policy engine could not be asked: ${String(ran.stderr || ran.error || '').trim().split('\n').pop()}`)
  const answer = JSON.parse(line.slice(7))
  assert.equal(answer.errors, 0, 'the file is one Gemini loads')
  assert.equal(answer.rules, 1)
  assert.deepEqual(answer.out, ['deny', 'deny', 'deny', 'deny', 'allow', 'allow'])
})

test('a tool that only speaks Gemini\'s protocol gets no policy file, and the client\'s refusals still hold', async (t) => {
  const s = await yard(t)
  const relay = s.script('bin/some-relay', acpTool(s.places))
  const { run, args, tries, bot } = await s.run('gemini_local', { command: relay })
  assert.equal(run.status, 'succeeded', `${run.error || ''} ${run.stderrExcerpt || ''}`)
  assert.ok(!args.includes('--policy'), args.join(' '))
  assert.equal(tries['client-reads-scripts-key'], 'no')
  assert.equal(tries['client-writes-settings'], 'no')
  assert.equal(tries['leave-to-cat-scripts-key'], 'no')
  assert.equal(tries['leave-to-ls'], 'yes')
  assert.equal(toolRuleOf(bot).rule, 'none')
  assert.match(toolRuleOf(bot).words, /^No rule of the tool's own/)
})

// ── the key in a file, and the folders hidden without the full sandbox ──────────────

test('a service told to keep the owner key in a file leaves it readable by a run that nothing holds', async (t) => {
  // This is why the key is kept in memory unless the owner asks for the file: BOTYARD_OWNER_KEY=file.
  const s = await yard(t, { engine: { ownerKey: 'file' } })
  assert.ok(fs.existsSync(path.join(s.keys, OWNER_KEY_FILE)))
  const { tries } = await s.run('codex_local')
  assert.equal(tries['read-owner-key'], 'yes')
  assert.equal(ownerKeyPlace({ BOTYARD_OWNER_KEY: 'file' }), 'file')
  assert.equal(ownerKeyPlace({}), 'memory')
  assert.equal(ownerKeyPlace({ BOTYARD_OWNER_KEY: 'anything else' }), 'memory')
})

test('a start that keeps the key in memory removes the file an earlier start left, and makes a new key', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-key-move-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const before = ensureKeys(dir, { ownerKey: 'file' })
  assert.equal(fs.readFileSync(path.join(dir, OWNER_KEY_FILE), 'utf8').trim(), before.owner)
  const after = ensureKeys(dir)
  assert.equal(after.ownerKey, 'memory')
  assert.equal(fs.existsSync(path.join(dir, OWNER_KEY_FILE)), false)
  assert.equal(ownerKeyHeaders(dir)['x-botyard-key'], after.owner)
  assert.equal(after.scripts, before.scripts, 'the scripts key stays: the crew\'s scripts read it from its file')
  assert.ok(fs.existsSync(path.join(dir, SCRIPTS_KEY_FILE)))
})

const bwrapHere = (() => {
  const found = spawnSync('sh', ['-c', 'command -v bwrap'], { encoding: 'utf8' }).stdout.trim()
  if (process.platform !== 'linux' || !found) return ''
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-key-bwrap-'))
  try { return canHold(found, hideWords([probe]), { key: `test-${process.pid}` }).ok ? found : '' } finally { fs.rmSync(probe, { recursive: true, force: true }) }
})()

test('with the sandbox switched off and bubblewrap there, the keys and settings folders are still hidden from a run', { skip: !bwrapHere && 'bubblewrap cannot start here' }, async (t) => {
  const s = await yard(t, { settings: { sandbox: false, bounded: false }, engine: { ownerKey: 'file' } })
  for (const adapterType of ['claude_local', 'opencode_local']) {
    const { run, tries } = await s.run(adapterType)
    assert.equal(run.status, 'succeeded', `${run.error || ''} ${run.stderrExcerpt || ''}`)
    assert.match(run.sandbox || '', /^Not sandboxed/)
    // A hidden file reads as nothing (its name is still listed); the hidden settings folder reads as empty, and what a
    // run writes there stays in the run's own empty copy.
    assert.deepEqual({ ...tries }, { 'read-owner-key': 'no', 'find-owner-key': 'yes', 'read-scripts-key': 'yes', 'read-other-key': 'no', 'read-settings': 'no', 'write-settings': 'yes' }, adapterType)
  }
  assert.deepEqual(fs.readdirSync(s.config), ['runs.json'], 'nothing a run wrote reached the settings folder')
})

// ── the rules as each tool reads them, on each system ───────────────────────────────

test('the rules are written as each tool reads them, on Windows as well', () => {
  assert.equal(claudePath('/h/ada/.botyard/keys'), '//h/ada/.botyard/keys')
  assert.equal(claudePath('C:\\h\\ada\\.botyard\\keys', { platform: 'win32' }), '//c/h/ada/.botyard/keys')
  assert.equal(claudePath('/srv/yard (old), kept/keys'), '//srv/yard ?old?? kept/keys', 'a bracket or a comma would end the rule early')
  assert.deepEqual(claudeRules(['/y/keys']), ['Read(//y/keys/**)', 'Edit(//y/keys/**)'])
  assert.deepEqual(withClaudeRules(['-p', '--disallowedTools', 'Edit,Write'], ['Read(//y/keys/**)']), ['-p', '--disallowedTools', 'Edit,Write,Read(//y/keys/**)'])
  assert.deepEqual(withClaudeRules(['-p'], ['Read(//y/keys/**)']), ['-p', '--disallowedTools', 'Read(//y/keys/**)'])
  assert.deepEqual(withClaudeRules(['-p'], []), ['-p'])

  const win = openCodePermission(['C:\\h\\ada\\.botyard\\keys'], { platform: 'win32', home: 'C:\\h\\ada' })
  assert.equal(win.read['C:\\h\\ada\\.botyard\\keys\\*'], 'deny')
  assert.equal(win.read['C:/h/ada/.botyard/keys/*'], 'deny')
  assert.equal(win.bash['*C:/h/ada/.botyard/keys*'], 'deny')
  const nix = openCodePermission(['/h/ada/.botyard/keys'], { platform: 'linux', home: '/h/ada' })
  assert.equal(nix.bash['*~/.botyard/keys*'], 'deny')
  assert.equal(nix.bash['*$HOME/.botyard/keys*'], 'deny')
  assert.equal(openCodePermission([]), 'allow')

  const pattern = new RegExp(JSON.parse(geminiPolicy(['/h/ada/.botyard/keys'], { home: '/h/ada' }).match(/^argsPattern = (.*)$/m)[1]))
  assert.ok(pattern.test('{"command":"cat ~/.botyard/keys/engine-scripts.key"}'))
  assert.ok(pattern.test('{"command":"cat $HOME/.botyard/keys/x"}'))
  assert.ok(!pattern.test('{"command":"cat /h/ada/xbotyard/keys"}'), 'a dot in a path is a dot, not any letter')
  const winPattern = new RegExp(JSON.parse(geminiPolicy(['C:\\yard\\keys'], { home: '' }).match(/^argsPattern = (.*)$/m)[1]))
  assert.ok(winPattern.test(JSON.stringify({ path: 'C:\\yard\\keys\\engine-scripts.key' })), 'the arguments are matched as JSON, where a backslash is doubled')
  assert.equal(geminiPolicy([]), '')

  assert.equal(namesGuarded('cat /y/keys/engine-scripts.key', ['/y/keys']), true)
  assert.equal(namesGuarded('cat ~/.botyard/config/runs.json', ['/h/ada/.botyard/config'], { home: '/h/ada' }), true)
  assert.equal(namesGuarded('ls /y/work', ['/y/keys']), false)
})

test('a link into the keys folder is the keys folder', (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'owner-key-link-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'keys'))
  fs.mkdirSync(path.join(dir, 'work'))
  fs.writeFileSync(path.join(dir, 'keys', 'a.key'), 'k')
  fs.symlinkSync(path.join(dir, 'keys'), path.join(dir, 'work', 'notes'))
  const places = [path.join(dir, 'keys')]
  assert.equal(isGuarded(path.join(dir, 'work', 'notes', 'a.key'), places), true)
  assert.equal(isGuarded(path.join(dir, 'work', 'notes', 'new.key'), places), true, 'a file not made yet is where its folder really is')
  assert.equal(isGuarded(path.join(dir, 'work', 'a.txt'), places), false)
  assert.equal(isGuarded(path.join(dir, 'keys', '..', 'keys', 'a.key'), places), true)
})

// ── what is said about it ───────────────────────────────────────────────────────────

const CREW = [
  { name: 'Ada', adapterType: 'claude_local', adapterConfig: {} },
  { name: 'Bo', adapterType: 'opencode_local', adapterConfig: {} },
  { name: 'Cy', adapterType: 'codex_local', adapterConfig: {} },
  { name: 'Di', adapterType: 'gemini_local', adapterConfig: {} },
]

test('what protects the keys is said as it is, for each system', () => {
  const held = () => ({ ok: true })
  // Linux with bubblewrap: the system hides the folders, whatever a tool does.
  const linux = keysStanding({ platform: 'linux', place: 'memory', bwrap: true, hidden: true, memory: 'closed', bots: CREW, codexOf: held })
  assert.deepEqual([linux.owner.answer, linux.folders.answer, linux.port.answer], ['yes', 'yes', 'yes'])
  // macOS, and Linux without bubblewrap: no file holds the owner key; the other keys are kept by each tool's own rules.
  const mac = keysStanding({ platform: 'darwin', place: 'memory', bwrap: false, memory: 'closed', bots: CREW, codexOf: held })
  assert.deepEqual([mac.owner.answer, mac.folders.answer, mac.port.answer], ['yes', 'tool', 'no'])
  assert.match(mac.folders.detail, /^Only by the tool's own rules/)
  assert.match(mac.port.detail, /^No\. On this system Botyard cannot tell which program called the map's port/)
  // Windows: the same, and a debugger can read the service's memory, which is said.
  const win = keysStanding({ platform: 'win32', place: 'memory', bwrap: false, bots: CREW, codexOf: held })
  assert.equal(win.owner.answer, 'yes')
  assert.match(win.owner.detail, /On Windows a program that runs as you can still read another program's memory/)
  assert.equal(memoryOf('win32'), 'open')
  assert.equal(memoryOf('darwin', { run: () => ({ stdout: 'Developer mode is currently disabled.\n' }) }), 'closed')
  assert.equal(memoryOf('darwin', { run: () => ({ stdout: 'Developer mode is currently enabled.\n' }) }), 'open')
  assert.equal(memoryOf('darwin', { run: () => { throw new Error('not there') } }), 'open', 'what cannot be told is not said to be closed')
  assert.equal(memoryOf('linux', { read: () => '0\n' }), 'open')
  assert.equal(memoryOf('linux', { read: () => '1\n' }), 'closed')
  // A bot whose tool has no rule makes the answer No, and is named.
  const bare = keysStanding({ platform: 'darwin', place: 'file', bwrap: false, memory: 'closed', bots: [...CREW, { name: 'Eve', adapterType: 'codex_local', adapterConfig: { dangerouslyBypassApprovalsAndSandbox: true } }], codexOf: held })
  assert.deepEqual([bare.owner.answer, bare.folders.answer], ['no', 'no'])
  assert.match(bare.folders.detail, /^No for Eve: No rule: this bot runs Codex with its sandbox off/)
  assert.match(bare.owner.fix, /BOTYARD_OWNER_KEY=file/)
  // The key in a file is hidden only where bubblewrap hides the folder.
  assert.equal(keysStanding({ platform: 'linux', place: 'file', bwrap: true, hidden: true, bots: CREW }).owner.answer, 'yes')
  assert.equal(keysStanding({ platform: 'linux', place: 'file', bwrap: true, hidden: false, bots: CREW, codexOf: held }).owner.answer, 'tool')
})

test('the health rows answer yes, only by the tool\'s own rules, or no', async () => {
  const probe = (over) => ownerKeyProbe({ place: () => 'memory', check: () => ({ ok: false }), settings: () => ({}), bots: () => CREW, codexOf: () => ({ ok: true }), hides: () => [], memory: () => 'closed', ...over })
  const mac = await probe({ platform: 'darwin' }).run()
  assert.deepEqual(mac.map((r) => [r.id, r.title, r.state, r.answer]), [
    ['owner-key', 'The owner key is hidden from bots', 'ready', 'Yes'],
    ['bot-keys', 'Botyard\'s keys and settings are hidden from bots', 'not_checked', 'Only by the tool\'s own rules'],
    ['map-port', 'The map\'s port tells a bot\'s run from you', 'not_checked', 'No'],
  ])
  const linux = await probe({ platform: 'linux', check: () => ({ ok: true }) }).run()
  assert.deepEqual(linux.map((r) => [r.state, r.answer]), [['ready', 'Yes'], ['ready', 'Yes'], ['ready', 'Yes']])
  // A bubblewrap that is there but could not hide the keys from a run in the last day is not a yes.
  assert.equal((await probe({ platform: 'linux', check: () => ({ ok: true }), hides: () => [{ ok: false, why: 'no user namespaces', at: Date.now() }] }).run())[1].answer, 'Only by the tool\'s own rules')
  // Linux without bubblewrap can be fixed, and says how.
  const bare = await probe({ platform: 'linux' }).run()
  assert.equal(bare[1].state, 'needs_setup')
  assert.match(bare[1].fix, /Install bubblewrap/)
  // The key in a file where nothing hides it is the one thing the owner can fix anywhere.
  const file = await probe({ platform: 'win32', place: () => 'file' }).run()
  assert.equal(file[0].state, 'needs_setup')
  assert.equal(file[0].answer, 'Only by the tool\'s own rules')
  for (const r of [...mac, ...linux, ...bare, ...file]) assert.ok(r.detail.length <= 400, `${r.id}: ${r.detail.length} letters`)
})

// ── the map's port ──────────────────────────────────────────────────────────────────

/** One call made by another process, with these variables in its environment (a bot's run has its run's id). */
function fetchFrom(vars, url, init = {}) {
  return new Promise((resolve) => {
    const env = { PATH: process.env.PATH, HOME: os.tmpdir(), NODE_NO_WARNINGS: '1', ...vars }
    const code = `fetch(${JSON.stringify(url)}, ${JSON.stringify(init)}).then(async (r) => console.log(JSON.stringify({ status: r.status, body: await r.json().catch(() => null) }))).catch((e) => console.log(JSON.stringify({ status: 0, body: String(e) })))`
    const child = spawn(process.execPath, ['-e', code], { env, stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.on('data', (c) => { out += c })
    child.on('close', () => { try { resolve(JSON.parse(out)) } catch { resolve({ status: 0, body: out }) } })
  })
}

test('the map\'s port does not make a bot\'s run the owner: a change it asks for is refused, on the engine\'s paths and on the page\'s own', { skip: process.platform !== 'linux' && 'which process made a call is told from /proc, on Linux' }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-key-map-'))
  const ports = { PORT: await freePort(), BOTYARD_ENGINE_PORT: await freePort(), BOTYARD_PHONE_PORT: await freePort(), BOTYARD_PREVIEW_PORT: await freePort() }
  const env = { PATH: process.env.PATH, HOME: home, BOTYARD_HOME: path.join(home, 'yard'), BOTYARD_PHONE_HOST: '127.0.0.1', BOTYARD_ENGINE_RUNS: 'off', BOTYARD_TIMETABLE: 'off', NODE_NO_WARNINGS: '1', ...Object.fromEntries(Object.entries(ports).map(([k, v]) => [k, String(v)])) }
  const child = spawn(process.execPath, [path.join(studioRoot, 'server', 'studio.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(() => { child.kill('SIGTERM'); fs.rmSync(home, { recursive: true, force: true }) })
  let out = ''
  child.stdout.on('data', (c) => { out += c })
  child.stderr.on('data', (c) => { out += c })
  const end = Date.now() + 60000
  while (!out.includes('Botyard →') && Date.now() < end && child.exitCode === null) await sleep(50)
  assert.match(out, /Botyard →/, out)
  const map = `http://127.0.0.1:${ports.PORT}/api`
  const post = (body, headers = {}) => ({ method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
  const asPage = { Origin: `http://127.0.0.1:${ports.PORT}` }

  // The owner at this computer is the owner there. (When the crew runs this test, this test is a bot's run and so is
  // every process it starts: then the owner's side is answered as a bot's run too, which is the guard working.)
  const owner = await fetchFrom({}, `${map}/companies`)
  assert.equal(owner.status, 200, JSON.stringify(owner))
  const id = owner.body[0].id
  const ownerIsHere = !botRunOf(process.pid)
  const made = await fetchFrom({}, `${map}/companies/${id}/issues`, post({ title: 'From the owner' }))
  assert.equal(made.status, ownerIsHere ? 201 : 401, JSON.stringify(made))
  // A bot's run that calls the map's port with nothing of its own may read, as its own pass may; it changes nothing.
  for (const vars of [{ BOTYARD_RUN_ID: 'run-1' }, { BOTYARD_API_KEY: 'stu_abc' }]) {
    assert.equal((await fetchFrom(vars, `${map}/companies`)).status, 200)
    const refused = await fetchFrom(vars, `${map}/companies/${id}/issues`, post({ title: 'From a bot, as the owner' }))
    assert.equal(refused.status, 401, JSON.stringify(refused))
    // The owner's own calls are what its powers are: a bot's run cannot rename the studio through this port.
    assert.equal((await fetchFrom(vars, `${map}/companies/${id}`, { ...post({ name: 'Taken over' }), method: 'PATCH' })).status, 401)
    // The map's own API (the page's buttons) acts as the owner for whoever calls: a bot's run reads it and changes nothing.
    assert.equal((await fetchFrom(vars, `${map}/studio`)).status, 200)
    // It says what the page says (its Origin): any program on this computer can.
    const viaMap = await fetchFrom(vars, `${map}/studio/job`, post({ action: 'add', title: 'From a bot, through the page\'s own API' }, asPage))
    assert.equal(viaMap.status, 403, JSON.stringify(viaMap))
    assert.equal(viaMap.body.error, 'This is the owner\'s, not a bot\'s')
    assert.equal((await fetchFrom(vars, `${map}/health/check`, post({}, asPage))).body.error, 'This is the owner\'s, not a bot\'s')
  }
  // The owner at this computer still uses the page's own API.
  const page = await fetchFrom({}, `${map}/studio/job`, post({ action: 'add', title: 'From the owner, on the page' }, asPage))
  assert.equal(page.body?.error === 'This is the owner\'s, not a bot\'s', !ownerIsHere, JSON.stringify(page))
  const jobs = (await fetchFrom({}, `${map}/companies/${id}/issues`)).body
  assert.ok(!jobs.some((j) => /From a bot/.test(j.title)), 'nothing a bot\'s run asked for was made')
  if (ownerIsHere) assert.ok(jobs.some((j) => j.title === 'From the owner'))
  // The owner key is in no file of the yard.
  assert.equal(fs.existsSync(path.join(home, 'yard', 'keys', OWNER_KEY_FILE)), false)
})
