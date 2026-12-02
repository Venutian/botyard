/**
 * What each bot with a run going is doing right now, in plain words, from the run's own log: the last
 * thing it did ("Running git status", "Editing page.tsx") and the files it changed in this run. The
 * phone's Now screen shows it under each working bot (`GET /v1/now`).
 */
import { call, companyId, orElse } from './engine.mjs'
import { runFeed } from './run-feed.mjs'

const TAIL_BYTES = 64 * 1024
const MOST_FILES = 5
const MAX_DOING = 90

/** A path as a person reads it: a worktree's or a home folder's long front taken off. */
export const shortPath = (p) => {
  const s = String(p || '').trim().replace(/^["']|["']$/g, '')
  const inTree = /\/worktrees\/[^/]+\/(.+)$/.exec(s)
  if (inTree) return inTree[1]
  const parts = s.split('/').filter(Boolean)
  return parts.length > 3 ? parts.slice(-3).join('/') : parts.join('/')
}

const EDITS = /^(edit|write|multiedit|notebookedit|create|str_replace_editor|apply_patch|patch)$/i
const shorten = (text, max = MAX_DOING) => {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s
}
/** A shell line without the `cd somewhere &&` in front, which says nothing about what it does. */
const command = (text) => String(text || '').replace(/^(cd\s+\S+\s*(&&|;)\s*)+/, '')

/** One tool use in plain words. */
export function toolWords(name, summary) {
  const n = String(name || '').toLowerCase()
  if (EDITS.test(n)) return `Editing ${shortPath(summary)}`
  if (/^(read|view|cat)$/.test(n)) return `Reading ${shortPath(summary)}`
  if (/^(grep|glob|search|find|codebase_search|list|ls)$/.test(n)) return `Searching${summary ? ` for ${shorten(summary, 50)}` : ''}`
  if (/^(bash|shell|exec|command|run)/.test(n)) return `Running ${shorten(command(summary))}`
  if (/fetch|web/.test(n)) return 'Reading a web page'
  if (/^(task|agent)$/.test(n)) return 'Handing a part to a helper'
  if (/todo/.test(n)) return 'Planning its steps'
  return shorten(`${name}${summary ? `: ${summary}` : ''}`)
}

/** What a run's feed says it is doing now, and the files it changed. */
export function nowOf(items = []) {
  const tools = items.filter((i) => i.kind === 'tool')
  const files = []
  for (const t of tools) {
    if (!EDITS.test(String(t.name || '')) || !t.summary) continue
    const f = shortPath(t.summary)
    if (f && !files.includes(f)) files.push(f)
  }
  const last = items[items.length - 1]
  const doing = !last ? 'Starting' : last.kind === 'tool' ? toolWords(last.name, last.summary) : last.kind === 'thinking' ? 'Thinking' : last.kind === 'said' ? `Writing: ${shorten(last.text, 70)}` : shorten(last.text || 'Working')
  return { doing, files: files.slice(-MOST_FILES), steps: tools.length }
}

/** Every bot with a run going, with what it is doing. A run whose log cannot be read says so plainly. */
export async function crewNow(options) {
  const id = await companyId(options)
  const live = await orElse(call(`/companies/${id}/live-runs`, options), [])
  const runs = await Promise.all(live.filter((r) => r.status === 'running').map(async (run) => {
    const log = await orElse(call(`/heartbeat-runs/${run.id}/log?tail=${TAIL_BYTES}`, options), null)
    const feed = log ? runFeed(String(log.content || ''), { fromStart: Number(log.offset) === 0 }) : { items: [] }
    return { bot: run.agentId, name: run.agentName || '', run: run.id, job: run.issueId || '', since: Date.parse(run.startedAt || '') || 0, ...nowOf(feed.items) }
  }))
  return { runs, at: Date.now() }
}
