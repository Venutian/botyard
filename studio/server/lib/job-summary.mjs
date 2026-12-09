/**
 * A job's summary: one or two plain sentences on what was done and where it stands, and what the job
 * waits on. It is read at the top of a job's page, on the map and on the phone.
 *
 * No AI is asked. The words are the bot's own: the `Summary:` line it writes first in its closing report
 * (crew/skills/botyard/SKILL.md asks for one). A report written before that rule, or by a bot that forgot,
 * gives its first one or two sentences instead, with the markdown taken off. Everything here is plain
 * text in, plain text out, so it is tested without a yard.
 */

/** How long a summary may be: two sentences, and never more than this many characters. */
export const SUMMARY_CHARS = 320
const MOST_SENTENCES = 2

/** The three lines a builder ends its report with, read by the crew's scripts and of no use in a summary. */
const CLOSING = /^\s*(?:#{1,6}\s*)?(OUTCOME|CHANGE|COMMIT)\s*:/i
/** The engine's own note on a job's folder, written in a bot's name. */
const ENGINE_NOTE = /^\s*#*\s*Workspace Ready\b/i

const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()

/** Inline markdown taken off one line: emphasis, code ticks, links and pictures keep their words only. */
function plainInline(line) {
  return String(line)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=$|[\s).,;:!?])/g, '$1$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/<[^>]+>/g, '')
}

/**
 * A report as prose: code blocks, headings, tables, rules and the closing lines are left out; list items
 * and quotes lose their marks. Paragraphs come back one per entry.
 * @returns {string[]}
 */
export function paragraphs(markdown) {
  const out = []
  let now = []
  let fenced = false
  const flush = () => { if (now.length) out.push(oneLine(now.join(' '))); now = [] }
  for (const raw of String(markdown ?? '').replace(/\r/g, '').split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) { fenced = !fenced; flush(); continue }
    if (fenced) continue
    const line = raw.trim()
    if (!line) { flush(); continue }
    // A heading, a table row, a rule, a closing line: not a sentence anyone wrote to be read first.
    if (/^#{1,6}\s/.test(line) || /^\|.*\|$/.test(line) || /^([-*_]\s*){3,}$/.test(line) || CLOSING.test(line)) { flush(); continue }
    // A line that is only a bold label ("**What changed**") is a heading in all but name.
    if (/^(\*\*|__)[^*_]+(\*\*|__):?$/.test(line)) { flush(); continue }
    const item = /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(line)
    const quote = /^>\s?(.*)$/.exec(line)
    // Each list item is a thought of its own: it does not run on into the next.
    if (item) { flush(); now.push(plainInline(item[1])); flush(); continue }
    now.push(plainInline(quote ? quote[1] : line))
  }
  flush()
  return out.filter(Boolean)
}

/** The first one or two sentences of a text, never longer than `chars`; a cut is marked with "…". */
export function firstSentences(text, { most = MOST_SENTENCES, chars = SUMMARY_CHARS } = {}) {
  const flat = oneLine(text)
  if (!flat) return ''
  // A sentence ends at . ! or ? followed by a space and a capital, a digit or a quote: "v1.2" and "e.g. x" stay whole.
  const parts = flat.split(/(?<=[.!?])\s+(?=[A-Z0-9"'“(])/)
  let out = ''
  for (const part of parts.slice(0, most)) {
    const next = out ? `${out} ${part}` : part
    if (next.length > chars) break
    out = next
  }
  if (out) return out
  const cut = flat.slice(0, chars - 1)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), Math.floor(chars / 2))).replace(/[\s,;:]+$/, '')}…`
}

/**
 * The summary a bot wrote for the owner: the words after `Summary:` (on that line and the lines that run
 * on from it), or the paragraph under a heading that says only "Summary". '' when the report has neither.
 */
export function summaryLine(report) {
  const lines = String(report ?? '').replace(/\r/g, '').split('\n')
  let fenced = false
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) { fenced = !fenced; continue }
    if (fenced) continue
    const said = /^\s*(?:[-*>]\s*)?(?:#{1,6}\s*)?(?:\*\*|__)?\s*summary\s*(?:\*\*|__)?\s*[:：]\s*(?:\*\*|__)?\s*(.*)$/i.exec(lines[i])
    const heading = !said && /^\s*(?:#{1,6}\s*summary|(?:\*\*|__)summary(?:\*\*|__))\s*:?\s*$/i.test(lines[i])
    if (!said && !heading) continue
    const rest = []
    if (said && said[1].trim()) rest.push(said[1])
    // What runs on from it: the lines up to the next blank line, heading, list or label.
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j].trim()
      if (!line) { if (rest.length) break; else continue }
      if (/^#{1,6}\s/.test(line) || /^(```|~~~)/.test(line) || CLOSING.test(line) || /^(\*\*|__)[^*_]+(\*\*|__):?$/.test(line)) break
      if (rest.length && (/^(?:[-*+]|\d+[.)])\s/.test(line) || /^[A-Z][\w ]{1,24}:\s/.test(line))) break
      rest.push(line.replace(/^(?:[-*+]|\d+[.)])\s+/, ''))
    }
    const text = firstSentences(plainInline(rest.join(' ')))
    if (text) return text
  }
  return ''
}

/**
 * How a report says the work ended, from its OUTCOME line: a builder's 'met', 'not met' or 'report only', a
 * checker's 'pass' or 'fail', or '' when it has none.
 */
export function outcomeOf(report) {
  const said = /^\s*(?:#{1,6}\s*)?OUTCOME\s*:\s*(NOT\s+MET|MET|REPORT\s+ONLY|PASS|FAIL)\b/im.exec(String(report ?? ''))
  return said ? said[1].toLowerCase().replace(/\s+/g, ' ') : ''
}

/**
 * What the job waits on, in one line, or '' when it waits on nothing that can be named: the owner's answer
 * to a card first, then the jobs it is blocked by, then the owner's look at it.
 */
export function waitingOn({ status = '', questions = [], blockedBy = [] } = {}) {
  const asked = questions.filter((q) => q && q.title)
  if (asked.length) return `Waiting on your answer: ${oneLine(asked[0].title)}${asked.length > 1 ? `, and ${asked.length - 1} more` : ''}`
  if (['done', 'cancelled'].includes(status)) return ''
  const open = blockedBy.filter((j) => j && !['done', 'cancelled'].includes(j.status))
  if (open.length) {
    const named = open.slice(0, 2).map((j) => oneLine(`${j.ref || ''} ${j.title || ''}`)).join(' and ')
    return `Waiting on ${named}${open.length > 2 ? `, and ${open.length - 2} more` : ''}`
  }
  if (status === 'in_review') return 'Waiting on you to look at it'
  return ''
}

/**
 * The summary of a job from what was said on it.
 * @param {object} job
 * @param {Array<{ kind?: string, from?: string, text?: string, at?: string }>} job.comments newest first; `kind` is 'bot' for a bot's own words
 * @param {string} [job.status]
 * @param {Array<object>} [job.questions] the cards that wait for the owner on this job
 * @param {Array<object>} [job.blockedBy]
 * @returns {{ text: string, from: string, at: string|null, written: boolean, outcome: string, waiting: string }}
 *   `written` says the bot wrote the summary itself; false means it is the start of its last report.
 */
export function jobSummary({ comments = [], status = '', questions = [], blockedBy = [] } = {}) {
  const reports = comments.filter((c) => c && c.kind === 'bot' && String(c.text || '').trim() && !ENGINE_NOTE.test(c.text))
  const waiting = waitingOn({ status, questions, blockedBy })
  // The newest report that has a summary line wins. A short later note without one ("On it.") does not hide the
  // summary under it; a full report without one is the news, and so is anything older than three reports back.
  const newest = reports[0]
  let text = ''
  let from = newest
  let written = false
  for (const report of reports.slice(0, 3)) {
    const line = summaryLine(report.text)
    if (line) { text = line; from = report; written = true; break }
    if (paragraphs(report.text).join(' ').length > 400) break
  }
  if (!text && newest) text = firstSentences(paragraphs(newest.text).join(' '))
  const outcome = newest ? outcomeOf(newest.text) : ''
  return { text, from: text && from ? from.from || '' : '', at: text && from ? from.at || null : null, written, outcome, waiting }
}
