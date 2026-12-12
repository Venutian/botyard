#!/usr/bin/env node
/**
 * Botyard's MCP server, over stdin and stdout: one JSON-RPC message a line (server/lib/mcp.mjs).
 *
 *   claude mcp add botyard -- node /path/to/botyard/studio/tools/mcp.mjs
 *
 * It asks the Botyard running on this computer, as the crew script `mcp`. `BOTYARD_HOME` names another data
 * folder, `BOTYARD_API_URL` another engine address. Nothing but answers goes to stdout; faults go to stderr.
 */
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { engineAsk, mcpServer } from '../server/lib/mcp.mjs'
import { engineBase } from '../server/lib/engine.mjs'
import { keysDir } from '../server/lib/home.mjs'
import { SCRIPTS_KEY_FILE } from '../server/engine/caller.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const version = (() => { try { return JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8')).version } catch { return '' } })()

/** The scripts key, read when it is needed: Botyard makes it on its first start, which may be after this one. */
const key = () => { try { return fs.readFileSync(path.join(keysDir(), SCRIPTS_KEY_FILE), 'utf8').trim() } catch { return '' } }
const ask = async (method, where, body) => {
  const k = key()
  if (!k) throw new Error('Botyard has not been started on this computer yet: start it once, then ask again')
  return engineAsk({ base: engineBase(), key: k })(method, where, body)
}

const handle = mcpServer({ ask, version })
const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
let open = 0
let ended = false
const done = () => { if (ended && !open) process.exit(0) }
lines.on('line', async (line) => {
  if (!line.trim()) return
  let message
  try { message = JSON.parse(line) } catch { return say({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'That line was not JSON' } }) }
  open += 1
  try {
    const out = await handle(message)
    if (out) say(out)
  } catch (err) {
    process.stderr.write(`[botyard-mcp] ${err?.stack || err}\n`)
    if (message?.id !== undefined && message?.id !== null) say({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Botyard\'s MCP server failed on this call' } })
  } finally {
    open -= 1
    done()
  }
})
lines.on('close', () => { ended = true; done() })
