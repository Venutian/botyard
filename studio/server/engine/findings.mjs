/**
 * What a check found, and which of it blocks: the engine's side of crew/findings.py, the same rule in the same words.
 *
 * A checker lists its findings and never changes the work. A finding blocks only when it carries its proof: a failing
 * test (the runner's own words beside a test it names), or the command that was run and what it printed. A finding
 * with no proof is a note. So a check that says FAIL and proves none of its blocking items is read as notes: the
 * track goes on as on a pass, and the notes are kept on the try for the next brief.
 */

const VERDICT = /^\W*VERDICT:\W*(PASS|FAIL)\b/gim
const HEADING = /^\s*(?:#{1,6}\s*)?[*_]*\s*(BLOCKING|BLOCKERS?|NOTES?|NON[- ]BLOCKING|NITS?|VERDICT|CI|SUMMARY|PROOF RUN|WHAT I RAN)[*_]*\s*(?:\([^)\n]*\))?\s*[*_]*\s*(?::[*_]*([^\n]*))?$/gim
const NONE_LISTED = /^\s*[-*]?\s*(?:none|nothing|n\/?a|-)\.?\s*$/i
const ITEM = /^\s*(?:\d{1,2}[.)]|[-*•])\s+/gm
const FENCE = /```[^\n]*\n([\s\S]*?)```/g
const PROMPT_LINE = /^\s*(?:\$|>|#|PS>)\s+\S/m
const LABELLED = /^\s*[*_]*(?:RUN|RAN|COMMAND|CMD|REPRO(?:DUCE|DUCTION)?|STEPS?|TEST)\s*[*_]*\s*:/im
const TOOLS = 'python3?|node|npm|npx|pnpm|yarn|pytest|go|cargo|make|git|curl|bash|sh|godot\\S*|deno|bun|java|gradle\\S*|mvn|ruby|rspec|php|dotnet|swift|xcodebuild|flutter|dart|jest|vitest|mocha|tsc|eslint|ruff|mypy|\\./\\S+|bin/\\S+'
const CODE_SPAN = new RegExp(`\`((?:${TOOLS})\\s[^\`]+)\``)
const OUTPUT_LABEL = /\b(?:GOT|OUTPUT|OUT|PRINTS?|PRINTED|RESULT|RETURNS?|RETURNED|EXIT(?:S|ED)?(?: CODE| STATUS)?|SAYS|SAID|SHOWS|STDERR|STDOUT)\b\s*[:=]/i
const ARROW = /(?:->|=>|→)\s*\S/
const EXIT_CODE = /\bexit(?:s|ed)?\s+(?:with\s+)?(?:code|status)?\s*[1-9]\d*\b/i
const FAILED = /(?:\bFAILED\b|\bFAIL:|\bFAILURES?:|AssertionError|\bassert(?:ion)? failed|Traceback \(most recent|\bnot ok \d+|\b\d+ (?:failed|failing)\b|\bpanicked at\b|\bexpected\b.{1,80}\b(?:got|but got|received|actual)\b)/i
const TEST_NAME = /\btest_\w+|\w+\.(?:test|spec)\.\w+|::\w+|\bTest[A-Z]\w*|\btests?\/\S+|\b\w+_test\.\w+|\bit\(['"]/i

const hasCommand = (t) => new RegExp(FENCE.source).test(t) || PROMPT_LINE.test(t) || LABELLED.test(t) || CODE_SPAN.test(t)

function hasOutput(t) {
  if (OUTPUT_LABEL.test(t) || EXIT_CODE.test(t)) return true
  for (const m of t.matchAll(FENCE)) if (m[1].split('\n').filter((l) => l.trim()).length >= 2) return true
  const at = t.search(CODE_SPAN)
  if (at < 0) return false
  const after = t.slice(at).replace(CODE_SPAN, '')
  return ARROW.test(after)
}

/** True when a finding carries its proof: a failing test, or a command and what it printed. */
export const proven = (item) => (FAILED.test(item) && TEST_NAME.test(item)) || (hasCommand(item) && hasOutput(item))

function sections(text) {
  const out = []
  let at = 0, name = '', rest = ''
  for (const m of text.matchAll(HEADING)) {
    out.push([name, rest + text.slice(at, m.index)])
    name = m[1].toUpperCase(); at = m.index + m[0].length; rest = (m[2] || '').trim()
  }
  out.push([name, rest + text.slice(at)])
  return out
}

function items(body) {
  const hidden = body.replace(FENCE, (m) => m.replace(/\n/g, '\0'))
  const starts = [...hidden.matchAll(ITEM)].map((m) => m.index)
  if (!starts.length) { const one = body.trim(); return one && !NONE_LISTED.test(one) ? [one] : [] }
  const list = starts.map((a, n) => hidden.slice(a, starts[n + 1] ?? hidden.length).replace(/\0/g, '\n').trim())
  const lead = hidden.slice(0, starts[0]).replace(/\0/g, '\n').trim()
  if (lead && !NONE_LISTED.test(lead)) list[0] = `${lead}\n${list[0]}`
  return list.filter((i) => i && !NONE_LISTED.test(i.replace(new RegExp(ITEM.source), '')))
}

/**
 * A check's findings: { verdict: 'pass'|'fail'|null as written, effective: 'pass'|'fail'|'notes'|null, blocking,
 * proven, unproven, notes, why }.
 */
export function readFindings(text) {
  text = String(text || '')
  const said = [...text.matchAll(VERDICT)]
  const verdict = said.length ? said.at(-1)[1].toLowerCase() : null
  let blocking = [], notes = [], listed = false
  for (const [name, body] of sections(text)) {
    if (name.startsWith('BLOCK')) { listed = true; blocking = blocking.concat(items(body)) } else if (/^(NOTE|NON|NIT)/.test(name)) notes = notes.concat(items(body))
  }
  // A FAIL that lists nothing under BLOCKING: its whole text is the one finding (its proof may follow the verdict line).
  if (verdict === 'fail' && !listed) { const whole = text.trim(); blocking = whole ? [whole] : [] }
  const good = blocking.filter(proven)
  const effective = verdict === 'fail' ? (good.length ? 'fail' : 'notes') : verdict
  const why = effective === 'notes'
    ? `The check said FAIL, but none of its ${blocking.length || 'listed'} blocking item(s) carried a failing test or a reproduction (the command and what it printed), so they are notes and the work goes on.`
    : effective === 'fail' && good.length < blocking.length ? `${good.length} blocking item(s) carried proof and block; ${blocking.length - good.length} did not and are notes.` : ''
  return { verdict, effective, blocking, proven: good, unproven: blocking.filter((b) => !good.includes(b)), notes, why }
}
