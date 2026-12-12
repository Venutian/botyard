/**
 * What the Setup page shows about Botyard's MCP server (lib/mcp.mjs, tools/mcp.mjs, docs/mcp.md): what it is,
 * the exact text that connects each kind of tool with this copy's own path filled in, the tools it offers, and
 * whether it has been used.
 *
 * "Used" is read from the engine's tally of script calls (engine/script-calls.mjs): the MCP server calls as the
 * script `mcp` and says which tool each call was for. An engine without the tally says nothing, and the page
 * says it cannot tell.
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { call, engineBase, orElse } from './engine.mjs'
import { places, studioRoot } from './home.mjs'
import { TOOLS } from './mcp.mjs'
import { inLastDays } from '../engine/script-calls.mjs'

/** Each tool in the owner's words. A tool with no line here shows the first sentence of its own description. */
const DOES = {
  yard_status: 'How the yard stands: jobs by state, what runs on which bot, what is blocked, how many cards wait for you',
  list_work: 'Jobs, newest first, by state, project or words',
  get_job: 'One job by its code: brief, bot, state, what it waits on, its place in line, last comments and runs',
  list_projects: 'The projects, with their open jobs',
  list_bots: 'The crew: each bot, what it runs on, what it is doing',
  needs_owner: 'The cards that wait for your answer, with their choices',
  add_job: 'Gives the crew a job. It goes to the lead unless a bot is named',
  comment_on_job: 'Adds a comment to a job; its bot is woken and reads it',
}
export const WRITES = new Set(['add_job', 'comment_on_job'])

const shell = (word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${String(word).replace(/'/g, `'\\''`)}'`)

/** What a connected tool must be told when this Botyard is not the one at the usual place. */
export function extraEnv(env = process.env) {
  const out = {}
  const usual = path.resolve(path.join(env.HOME || env.USERPROFILE || os.homedir(), '.botyard'))
  if (places(env).home !== usual) out.BOTYARD_HOME = places(env).home
  if (engineBase(env) !== 'http://127.0.0.1:3210') out.BOTYARD_API_URL = engineBase(env)
  return out
}

/** The text to paste for each kind of tool. */
export function connectTexts(script, extra = {}) {
  const pairs = Object.entries(extra)
  const flags = pairs.map(([k, v]) => `--env ${shell(`${k}=${v}`)} `).join('')
  const toml = pairs.length ? `\nenv = { ${pairs.map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(', ')} }` : ''
  const server = { command: 'node', args: [script], ...(pairs.length ? { env: extra } : {}) }
  return [
    { id: 'claude', name: 'Claude Code', how: 'Run this once in a terminal.', kind: 'command', text: `claude mcp add botyard ${flags}-- node ${shell(script)}` },
    { id: 'codex', name: 'Codex', how: 'Add this to ~/.codex/config.toml.', kind: 'file', text: `[mcp_servers.botyard]\ncommand = "node"\nargs = [${JSON.stringify(script)}]${toml}` },
    { id: 'other', name: 'Any other tool', how: 'Most tools take this in their MCP settings file.', kind: 'file', text: JSON.stringify({ mcpServers: { botyard: server } }, null, 2) },
  ]
}

/** The uses the tally holds, per tool and in all. `row` is the tally's row for the script `mcp`, or undefined. */
export function usedOf(row, now = Date.now()) {
  const uses = row?.uses && typeof row.uses === 'object' ? row.uses : {}
  const tools = {}
  let times = 0
  let week = 0
  let last = ''
  for (const [name, u] of Object.entries(uses)) {
    const n = Number(u?.n) || 0
    tools[name] = { times: n, last: u?.last || '' }
    times += n
    week += inLastDays(u?.days, 7, now)
    if ((u?.last || '') > last) last = u.last
  }
  // An MCP server from before the tally named its tools still called the engine: say that much.
  return { times, week, last: last || (times ? '' : row?.last || ''), calls: Number(row?.calls) || 0, tools }
}

/**
 * @returns {{ what: string, cannot: string, script: string, found: boolean, ways: Array<{ id, name, how, kind, text }>,
 *   tools: Array<{ name, does, writes, times, last }>, used: null | { times, week, last, calls } }}
 */
export async function mcpSetup({ env = process.env, now = Date.now(), ...options } = {}) {
  const script = path.join(studioRoot(), 'tools', 'mcp.mjs')
  const tally = await orElse(call('/script-calls', options), null)
  const used = tally && typeof tally.scripts === 'object' ? usedOf(tally.scripts?.mcp, now) : null
  return {
    what: 'Botyard is an MCP server: an AI tool you use yourself (Claude Code, Codex, a chat app) reads this yard and gives the crew jobs, without the map open.',
    cannot: 'It reads, adds jobs and comments. It cannot answer a card, change a bot or a setting, merge or push. What it adds is shown as made by "mcp".',
    script,
    found: fs.existsSync(script),
    ways: connectTexts(script, extraEnv(env)),
    tools: TOOLS.map((t) => ({ name: t.name, does: DOES[t.name] || String(t.description || '').split('. ')[0], writes: WRITES.has(t.name), times: used?.tools[t.name]?.times || 0, last: used?.tools[t.name]?.last || '' })),
    used: used && { times: used.times, week: used.week, last: used.last, calls: used.calls },
  }
}
