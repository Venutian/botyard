/**
 * A project's rules reach every tool: each of the four reads its own file names from a project's folder,
 * and what a run's tool would not load is put into its wake message. One test a tool, on real folders.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MOST, rulesFor, rulesOfProject, rulesPart } from '../server/engine/project-rules.mjs'
import { wakePrompt } from '../server/engine/prompt.mjs'

/** A project folder holding the named files. */
function project(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-rules-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), text)
  }
  return dir
}
const names = (list) => list.map((f) => f.name)
const got = (type, dir, root) => { const r = rulesFor(type, dir, root); return [names(r.reads), names(r.handed)] }

test('Claude Code reads CLAUDE.md itself and is handed an AGENTS.md it would pass over', (t) => {
  const both = project(t, { 'CLAUDE.md': 'Tabs, never spaces.\n', 'AGENTS.md': 'Run make test.\n', 'GEMINI.md': 'Answer in Dutch.\n' })
  assert.deepEqual(got('claude_local', both), [['CLAUDE.md'], ['AGENTS.md', 'GEMINI.md']])
  assert.match(rulesPart('claude_local', both), /From AGENTS\.md:\n```text\nRun make test\.\n```/)
  const agentsOnly = project(t, { 'AGENTS.md': 'Run make test.\n' })
  assert.deepEqual(got('claude_local', agentsOnly), [['AGENTS.md'], []], 'with no CLAUDE.md it reads AGENTS.md itself')
  assert.equal(rulesPart('claude_local', agentsOnly), '')
  const imports = project(t, { 'CLAUDE.md': '@AGENTS.md\n\nTabs, never spaces.\n', 'AGENTS.md': 'Run make test.\n' })
  assert.deepEqual(got('claude_local', imports), [['CLAUDE.md'], []], 'a file it imports is one it has')
  const inFolder = project(t, { '.claude/CLAUDE.md': 'Tabs.\n', 'AGENTS.md': 'Run make test.\n' })
  assert.deepEqual(got('claude_local', inFolder), [['.claude/CLAUDE.md'], ['AGENTS.md']])
})

test('Codex reads AGENTS.md itself and is handed a CLAUDE.md or GEMINI.md it never opens', (t) => {
  const claudeOnly = project(t, { 'CLAUDE.md': 'Tabs, never spaces.\n' })
  assert.deepEqual(got('codex_local', claudeOnly), [[], ['CLAUDE.md']])
  assert.match(rulesPart('codex_local', claudeOnly), /Your tool does not load the file below by itself[^\n]*\nFrom CLAUDE\.md:\n```text\nTabs, never spaces\.\n```/)
  const pointer = project(t, { 'AGENTS.md': 'Run make test.\n', 'CLAUDE.md': '@AGENTS.md\n' })
  assert.deepEqual(got('codex_local', pointer), [['AGENTS.md'], []], 'a file that only imports the one it reads says nothing new')
  const override = project(t, { 'AGENTS.md': 'Run make test.\n', 'AGENTS.override.md': 'Run make quick.\n', 'GEMINI.md': 'Answer in Dutch.\n' })
  assert.deepEqual(got('codex_local', override), [['AGENTS.override.md'], ['AGENTS.md', 'GEMINI.md']], 'an override stands in for AGENTS.md, which is then handed over')
})

test('OpenCode reads AGENTS.md, or CLAUDE.md where there is none, and is handed the rest', (t) => {
  const both = project(t, { 'CLAUDE.md': 'Tabs, never spaces.\n', 'AGENTS.md': 'Run make test.\n' })
  assert.deepEqual(got('opencode_local', both), [['AGENTS.md'], ['CLAUDE.md']])
  const claudeOnly = project(t, { 'CLAUDE.md': 'Tabs, never spaces.\n' })
  assert.deepEqual(got('opencode_local', claudeOnly), [['CLAUDE.md'], []])
  const geminiOnly = project(t, { 'GEMINI.md': 'Answer in Dutch.\n' })
  assert.deepEqual(got('opencode_local', geminiOnly), [[], ['GEMINI.md']])
  const same = project(t, { 'CLAUDE.md': 'Run make test.\n', 'AGENTS.md': 'Run make test.\n' })
  assert.deepEqual(got('opencode_local', same), [['AGENTS.md'], []], 'the same words twice are given once')
})

test('a Gemini bot reads AGENTS.md and GEMINI.md itself and is handed a CLAUDE.md', (t) => {
  const all = project(t, { 'CLAUDE.md': 'Tabs, never spaces.\n', 'AGENTS.md': 'Run make test.\n', 'GEMINI.md': 'Answer in Dutch.\n' })
  assert.deepEqual(got('gemini_local', all), [['AGENTS.md', 'GEMINI.md'], ['CLAUDE.md']])
  const claudeOnly = project(t, { 'CLAUDE.md': 'Tabs, never spaces.\n' })
  assert.match(rulesPart('gemini_local', claudeOnly), /From CLAUDE\.md:/)
})

test('a rules file git does not track is in the project\'s folder only, and still reaches the run in its worktree', (t) => {
  const root = project(t, { 'CLAUDE.md': 'Tabs, never spaces.\n' })
  const worktree = project(t, { 'README.md': 'A game.\n' })
  for (const type of ['claude_local', 'codex_local', 'opencode_local', 'gemini_local']) {
    assert.deepEqual(got(type, worktree, root), [[], ['CLAUDE.md']], type)
    assert.ok(rulesPart(type, worktree, root).includes(`From ${path.join(root, 'CLAUDE.md')}:`), `${type} is told where the file is`)
  }
})

test('a long rules file is handed over up to the limit, and the bot is told the rest is in the file', (t) => {
  const dir = project(t, { 'CLAUDE.md': `${'Keep it short. '.repeat(4000)}\n` })
  const part = rulesPart('codex_local', dir)
  assert.match(part, new RegExp(`From CLAUDE\\.md \\(its first ${MOST} bytes; read the rest from the file\\):`))
  assert.ok(Buffer.byteLength(part) < MOST + 600)
})

test('the wake message holds the project\'s rules once a session, and nothing when the tool reads them itself', (t) => {
  const dir = project(t, { 'CLAUDE.md': 'Tabs, never spaces.\n' })
  const job = { identifier: 'TRY-1', title: 'Fix the door', status: 'todo', description: 'It sticks.' }
  const codex = { name: 'Maker', adapterType: 'codex_local', adapterConfig: {} }
  const first = wakePrompt({ agent: codex, job, inline: true, folder: dir })
  assert.match(first, /This project's own rules\.[^\n]*\nFrom CLAUDE\.md:\n```text\nTabs, never spaces\.\n```\n\nYou were woken for one job/)
  assert.equal(wakePrompt({ agent: codex, job, inline: true, folder: dir, resumed: true }).includes('Tabs, never spaces.'), false, 'a session that carries on already has them')
  assert.equal(wakePrompt({ agent: { ...codex, adapterType: 'claude_local' }, job, folder: dir }).includes('Tabs, never spaces.'), false, 'Claude Code loads its own file')
  assert.equal(wakePrompt({ agent: codex, job, inline: true }).includes("project's own rules"), false, 'a run with no project folder gets none')
})

test('a bot whose rules open with who it is, is told it once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-rules-'))
  const file = path.join(dir, 'maker.md')
  fs.writeFileSync(file, 'You are Maker, Builds at Lighthouse Works.\n\nBuild what the job asks.\n')
  const prompt = wakePrompt({ agent: { name: 'Maker', title: 'Builds', adapterType: 'codex_local', adapterConfig: { instructionsFilePath: file } }, company: { name: 'Lighthouse Works' }, job: { identifier: 'TRY-1', title: 'T', status: 'todo' }, inline: true })
  assert.equal(prompt.match(/You are Maker/g).length, 1)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a project\'s page is told its rules files and, tool by tool, who reads and who is handed what', (t) => {
  const dir = project(t, { 'CLAUDE.md': 'Tabs, never spaces.\n' })
  const out = rulesOfProject(dir)
  assert.deepEqual(out.files, [{ name: 'CLAUDE.md', bytes: 20 }])
  assert.deepEqual(out.tools, [
    { tool: 'Claude Code', reads: ['CLAUDE.md'], handed: [] },
    { tool: 'Codex', reads: [], handed: ['CLAUDE.md'] },
    { tool: 'OpenCode', reads: ['CLAUDE.md'], handed: [] },
    { tool: 'Gemini', reads: [], handed: ['CLAUDE.md'] },
  ])
  assert.deepEqual(rulesOfProject(path.join(dir, 'gone')), { files: [], tools: [] })
})
