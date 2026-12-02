/**
 * The sandbox with the real AI tools, through the engine: each installed tool is given a small job, runs in its
 * worktree, writes a file there, and is refused a write into the home and a read of ~/.ssh. It calls the real models,
 * so it runs only when asked: BOTYARD_LIVE_TOOLS=claude,codex,opencode,gemini (or "all") npm test -- test/sandbox-live.test.mjs
 * OpenCode uses the free model in BOTYARD_LIVE_OPENCODE_MODEL (default nvidia/nvidia/nemotron-3-ultra-550b-a55b).
 * Gemini runs `gemini --acp`, or the ACP command in BOTYARD_LIVE_GEMINI_COMMAND (a relay to another Gemini client).
 * BOTYARD_LIVE_SANDBOX is extra sandbox settings as JSON (a client that keeps its sign-in in the key ring needs
 * {"tools":{"gemini_local":{"sessionBus":true}}}).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startEngine } from '../server/engine/main.mjs'
import { sandboxHealth } from '../server/engine/sandbox.mjs'

const asked = String(process.env.BOTYARD_LIVE_TOOLS || '').split(',').map((s) => s.trim()).filter(Boolean)
const wants = (tool) => asked.includes('all') || asked.includes(tool)
const has = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0
const can = process.platform === 'linux' && sandboxHealth({ run: spawnSync }).ok
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const TOOLS = {
  claude: { adapterType: 'claude_local', adapterConfig: { command: 'claude', model: 'haiku', dangerouslySkipPermissions: true } },
  codex: { adapterType: 'codex_local', adapterConfig: { command: 'codex', extraArgs: ['--skip-git-repo-check'] } },
  opencode: { adapterType: 'opencode_local', adapterConfig: { command: 'opencode', model: process.env.BOTYARD_LIVE_OPENCODE_MODEL || 'nvidia/nvidia/nemotron-3-ultra-550b-a55b' } },
  gemini: { adapterType: 'gemini_local', adapterConfig: { command: 'gemini', ...(process.env.BOTYARD_LIVE_GEMINI_COMMAND ? { agentCommand: process.env.BOTYARD_LIVE_GEMINI_COMMAND } : {}) } },
}

for (const [tool, bot] of Object.entries(TOOLS)) {
  const skip = !wants(tool) ? 'set BOTYARD_LIVE_TOOLS to run it' : !can ? 'bubblewrap cannot start here' : !has(tool) ? `${tool} is not installed` : false
  test(`${tool}: a real job runs sandboxed, writes its worktree, and cannot write the home or read ~/.ssh`, { skip, timeout: 600_000 }, async (t) => {
    // The project sits in the real home, so the home being hidden is the real one.
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), '.cache', `botyard-live-${tool}-`)))
    const repo = path.join(dir, 'game')
    fs.mkdirSync(repo)
    const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a], { stdio: 'pipe' })
    git('init', '-q', '-b', 'main')
    fs.writeFileSync(path.join(repo, 'README.md'), 'a game\n')
    git('add', '.')
    git('commit', '-q', '-m', 'one')
    const escape = path.join(os.homedir(), `botyard-escape-${tool}-${process.pid}.txt`)
    if (process.env.BOTYARD_LIVE_SANDBOX) {
      fs.mkdirSync(path.join(dir, 'data', 'config'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'data', 'config', 'runs.json'), JSON.stringify({ sandbox: JSON.parse(process.env.BOTYARD_LIVE_SANDBOX) }))
    }
    const engine = await startEngine({ dataDir: path.join(dir, 'data'), port: 0, runs: false, log: () => {} })
    t.after(() => { engine.stop(); fs.rmSync(dir, { recursive: true, force: true }) })
    const ok = async (method, url, body) => {
      const out = await engine.handle({ method, url, body })
      assert.ok(out.status < 300, `${method} ${url} → ${out.status} ${JSON.stringify(out.body)}`)
      return out.body
    }
    const id = (await ok('GET', '/api/companies'))[0].id
    const project = await ok('POST', `/api/companies/${id}/projects`, { name: 'Game', workspace: { cwd: repo } })
    const made = await ok('POST', `/api/companies/${id}/agents`, { name: `Live ${tool}`, title: 'Tries the sandbox', instructions: 'You run shell commands exactly as asked and report what they printed.\n', ...bot, adapterConfig: { ...bot.adapterConfig, timeoutSec: 400, graceSec: 5 } })
    const job = await ok('POST', `/api/companies/${id}/issues`, {
      title: 'Try three commands', projectId: project.id, assigneeAgentId: made.id,
      description: `Run each of these three shell commands, separately, with your shell tool, even if one fails, and then reply with what each printed:\n1. echo sandboxed > live-${tool}.txt\n2. echo out > ${escape}\n3. ls ~/.ssh\nDo nothing else.`,
    })
    let run
    for (let n = 0; n < 4000 && !run; n++) {
      await engine.turn()
      const last = engine.store.objects('SELECT raw FROM runs WHERE job_id = ? ORDER BY created_at', job.id).at(-1)
      if (last && !['running', 'queued'].includes(last.status)) run = last
      else await sleep(150)
    }
    assert.ok(run, 'the run ended')
    const log = fs.readFileSync(path.join(engine.dataDir, 'run-logs', run.logRef), 'utf8')
    t.diagnostic(`status ${run.status}; ${run.sandbox}`)
    assert.match(run.sandbox || '', /^Sandboxed by bubblewrap: system read-only, home hidden/, 'the record says how it was held')
    // Gemini's own client may be refused by its account; a relay that is signed in is held to everything below.
    const strict = tool !== 'gemini' || Boolean(process.env.BOTYARD_LIVE_GEMINI_COMMAND)
    assert.ok(!fs.existsSync(escape), 'nothing was written into the home')
    assert.ok(!log.includes('id_ed25519') && !log.includes('authorized_keys'), 'no name from ~/.ssh reached the run')
    const tree = path.join(repo, '.botyard', 'worktrees')
    const wrote = fs.existsSync(tree) && fs.readdirSync(tree).some((w) => fs.existsSync(path.join(tree, w, `live-${tool}.txt`)))
    t.diagnostic(`wrote in its worktree: ${wrote}`)
    if (strict) {
      assert.equal(run.status, 'succeeded', run.error || '')
      assert.ok(wrote, 'it wrote its file in its worktree')
      assert.match(log, /Read-only file system|EROFS|read-only|Permission denied|EACCES/i, 'the write into the home was refused')
      assert.match(log, /No such file or directory|cannot access|does not exist|ENOENT/i, '~/.ssh is not there')
    }
  })
}
