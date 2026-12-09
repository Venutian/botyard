/**
 * A project's goal, as the owner sees it and the lead reads it.
 *
 * The lead's rules (the crew's goal rules) keep each project's current goal in its description in the engine, in
 * marked parts: GOAL (who, when): the outcome. DONE WHEN: the checks that prove it. FIRST: the next step.
 * PARKED: what it pushes aside. OPEN NOW: what is in the way today (the lead keeps that one up to date).
 * SHIP BY: the date it is out (YYYY-MM-DD): work is planned back from it, and a project past it is cut down to what ships,
 * not given more time to drift (the owner, 6 Dec 2026: finishing and shipping, not babysitting projects for months).
 * CARE: how much attention the project gets (care levels below), set by the owner; bots never change it (the engine
 * keeps it when a bot rewrites the description). Anything before the first mark is what the project is. This reads those parts out for the project
 * page, and writes them back the same way when the owner edits the goal, so the lead reads it as before.
 */

const MARKS = [
  ['goal', /GOAL(?:\s*\(([^)]*)\))?\s*:/],
  ['doneWhen', /DONE WHEN(?:\s+([^:.]{1,40}))?\s*:/],
  ['shipBy', /SHIP BY\s*:/],
  ['first', /FIRST\s*:/],
  ['parked', /PARKED\s*:/],
  ['open', /OPEN NOW\s*:/],
  ['care', /CARE\s*:/],
]
const ANY = new RegExp(`\\b(?:${MARKS.map(([, re]) => re.source).join('|')})`, 'g')
const LABEL = { goal: 'GOAL', doneWhen: 'DONE WHEN', shipBy: 'SHIP BY', care: 'CARE', first: 'FIRST', parked: 'PARKED', open: 'OPEN NOW' }
export const GOAL_FIELDS = ['about', 'goal', 'doneWhen', 'shipBy', 'care', 'first', 'parked']
const MAX = { about: 1200, goal: 1500, doneWhen: 1500, shipBy: 10, care: 40, first: 600, parked: 600 }

/**
 * How much attention a project gets (the owner, 8 Dec 2026: a finished site kept getting jobs that re-checked the same
 * Lighthouse score). The planner, the slot filler, the unsticker and the engine's own job guard all read it:
 *   build   the default: the lead plans toward DONE WHEN.
 *   keep    done, fixes allowed: no planned work; a job is opened only by the owner (or a bot he asked: OWNER ASKED: line).
 *   watch   done and checked by a script every few days (no AI, no job); a job is opened only when a check turns red,
 *           one at a time, never twice for the same failing check.
 *   frozen  nothing runs and no job is opened, the watch check's included.
 */
export const CARE_LEVELS = ['build', 'keep', 'watch', 'frozen']
export const WATCH_EVERY = 7
const CARE_TEXT = /^(build|keep|watch|frozen)\b(?:[\s,;]+every\s+(\d{1,3})\s*d(?:ays?)?\b)?/i

/** { level, every } from the CARE mark's text ('watch every 3 days'), or null when it names no level. */
export function parseCare(text) {
  const m = CARE_TEXT.exec(tidy(text))
  if (!m) return null
  const level = m[1].toLowerCase()
  const every = level === 'watch' ? Math.min(Math.max(Number(m[2]) || WATCH_EVERY, 1), 365) : 0
  return { level, every }
}

/** The CARE mark's text for a level: 'watch every 3 days' ('watch' at the default). */
export function careText(level, every = WATCH_EVERY) {
  if (!CARE_LEVELS.includes(level)) return ''
  return level === 'watch' && Number(every) && Number(every) !== WATCH_EVERY ? `watch every ${Number(every)} days` : level
}

/**
 * A project's care: { level, every, set, proposed, why }. `set` is false when the description has no CARE mark; the level
 * is then build, and `proposed` names the level that would fit (keep for one with nothing to finish or check, watch
 * for one that reads done, frozen for one parked whole), for the owner to take or leave. Nothing is changed by a proposal.
 */
export function careOf(goal, { status = '' } = {}) {
  const said = parseCare(goal?.care)
  if (said) return { ...said, set: true, proposed: '', why: '' }
  const done = String(goal?.doneWhen || '')
  let proposed = ''
  let why = ''
  if (status === 'completed') [proposed, why] = ['watch', 'the project is marked completed']
  else if (/^\s*parked\b/i.test(done) || /^\s*everything\b/i.test(goal?.parked || '')) [proposed, why] = ['frozen', 'its goal is parked whole']
  else if (/^\s*none\b/i.test(done)) [proposed, why] = ['keep', 'it has nothing left to finish or to check']
  else if (/\bcompleted\b|\b(?:is|are) met\b/i.test(done)) [proposed, why] = ['watch', 'its DONE WHEN reads done']
  return { level: 'build', every: 0, set: false, proposed, why }
}

const tidy = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()

/** The parts of a description. A description with no marks is all "about", and has no goal. */
export function readGoal(description) {
  const text = String(description ?? '')
  const out = { about: '', goal: '', doneWhen: '', shipBy: '', care: '', first: '', parked: '', open: '', setBy: '' }
  const hits = [...text.matchAll(ANY)]
  out.about = tidy(text.slice(0, hits[0]?.index ?? text.length))
  hits.forEach((hit, n) => {
    const [field, re] = MARKS.find(([, r]) => new RegExp(`^${r.source}`).test(hit[0]))
    const said = tidy(text.slice(hit.index + hit[0].length, hits[n + 1]?.index ?? text.length))
    // "DONE WHEN Phase 1: …" keeps what it is qualified by.
    const by = field === 'doneWhen' ? tidy(hit[0].match(re)?.[1] || '') : ''
    const body = by ? `${by}: ${said}` : said
    // A mark that comes twice keeps both: nothing the owner or the lead wrote is dropped.
    out[field] = out[field] ? `${out[field]} ${body}` : body
    if (field === 'goal') out.setBy = tidy(hit[0].match(re)?.[1] || '')
  })
  // The date alone: "SHIP BY: 2027-01-20 (the test's stop line)" keeps the date, the rest is the lead's note.
  out.shipBy = /\b(\d{4}-\d{2}-\d{2})\b/.exec(out.shipBy)?.[1] || ''
  // The level alone, as the mark writes it: "CARE: watch every 3 days" stays that; a word it does not know is dropped.
  const care = parseCare(out.care)
  out.care = care ? careText(care.level, care.every) : ''
  return out
}

/** How a project stands against its ship date: { shipBy, daysLeft, overdue } or null when it has none. */
export function shipStanding(goal, now = new Date()) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(goal?.shipBy || '') ? Date.parse(`${goal.shipBy}T23:59:59Z`) : NaN
  if (Number.isNaN(day)) return null
  const daysLeft = Math.ceil((day - now.getTime()) / 86_400_000)
  return { shipBy: goal.shipBy, daysLeft, overdue: daysLeft < 0 }
}

/**
 * The description from its parts, in the order the lead's rules write it. OPEN NOW is kept as it was. `setBy` keeps who
 * set the goal and when (a save that changes only the care level is not a new goal).
 */
export function writeGoal(parts, { now = new Date(), by = 'owner', setBy = '' } = {}) {
  const day = now.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  const said = (field) => tidy(parts[field])
  return [
    said('about'),
    said('goal') ? `GOAL (${tidy(setBy) || `${by}, ${day}`}): ${said('goal')}` : '',
    ...['doneWhen', 'shipBy', 'care', 'first', 'parked', 'open'].map((f) => (said(f) ? `${LABEL[f]}: ${said(f)}` : '')),
  ].filter(Boolean).join(' ')
}

/**
 * What the owner sent, checked: only the known fields, as plain text, each within its length. A field not sent is left
 * out (the save keeps what the description had), so a form that does not show a field never blanks it.
 */
export function goalInput(body) {
  const out = {}
  for (const field of GOAL_FIELDS) {
    if (body?.[field] === undefined) continue
    let value = tidy(body[field])
    if (field === 'care' && value) {
      const care = parseCare(value)
      if (!care) throw Object.assign(new Error(`Care is one of ${CARE_LEVELS.join(', ')}`), { status: 400 })
      value = careText(care.level, Math.min(Math.max(Number(body.careEvery ?? care.every) || WATCH_EVERY, 1), 365))
    }
    if (field === 'shipBy' && value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value)))) throw Object.assign(new Error('Ship by is a date: YYYY-MM-DD'), { status: 400 })
    if (value.length > MAX[field]) throw Object.assign(new Error(`${field === 'about' ? 'About' : LABEL[field][0] + LABEL[field].slice(1).toLowerCase()} is limited to ${MAX[field]} characters`), { status: 400 })
    out[field] = value
  }
  return out
}

const CARE_SAID = {
  keep: 'It is done: plan nothing for it; open a job only when I ask or something is broken.',
  watch: 'It is done: plan nothing for it. A script checks it; a job is opened only when that check turns red.',
  frozen: 'Nothing runs on it and no job is opened for it until I change this.',
}

const CARE_MARK = /(^|[ \t]*\n?[ \t]*)\bCARE\s*:\s*(build|keep|watch|frozen)\b(?:[\s,;]+every\s+\d{1,3}\s*d(?:ays?)?\b)?\.?/gi

/**
 * The description with its CARE mark set to `care` ('' takes it out), everything else as it was, line breaks included:
 * a change of care alone is not a rewrite of the goal. The mark goes on a line of its own at the end.
 */
export function withCare(description, care) {
  const text = String(description ?? '')
  const kept = text.replace(CARE_MARK, (all, lead) => (lead.includes('\n') ? '\n' : lead && /\S/.test(lead) ? lead : '')).replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trimEnd()
  const c = parseCare(care)
  return c ? `${kept}${kept ? '\n' : ''}CARE: ${careText(c.level, c.every)}` : kept
}

/** The CARE mark's text in a description, '' when it has none. */
export const careIn = (description) => readGoal(description).care

/** The note the lead gets when the owner changes only how much care a project gets. */
export function careNote(project, care) {
  const c = parseCare(care) || { level: 'build', every: 0 }
  if (c.level === 'build') return `${project} is back to build: plan toward its DONE WHEN again.`
  return `${project} is now at care level ${careText(c.level, c.every)}. ${CARE_SAID[c.level]}`
}

/**
 * A note the studio posts for the owner carries the script mark, so the crew's said-twice check (said-twice.py)
 * never reads it as the owner saying something: two projects set to Watch were reported as the owner repeating himself
 * (NGE-6698, 8 Dec 2026).
 */
export const asScript = (note) => `${note}\n\n<!-- ngen-script: studio goal form -->` // release-check: allow

/** The note the lead gets in his chat when the owner changes a goal, so he works toward it from his next wake. */
export function goalNote(project, parts) {
  const lines = [`I changed the goal of ${project}.`]
  if (parts.goal) lines.push(`GOAL: ${parts.goal}`)
  else lines.push('It has no goal now: work from what the project is and its own docs.')
  if (parts.doneWhen) lines.push(`DONE WHEN: ${parts.doneWhen}`)
  if (parts.shipBy) lines.push(`SHIP BY: ${parts.shipBy}. Plan back from it; what does not fit goes to PARKED.`)
  if (parts.first) lines.push(`FIRST: ${parts.first}`)
  if (parts.parked) lines.push(`PARKED: ${parts.parked}`)
  const care = parseCare(parts.care)
  if (care && care.level !== 'build') lines.push(`CARE: ${careText(care.level, care.every)}. ${CARE_SAID[care.level]}`)
  lines.push('It is already in the project\'s description. Work toward it from now on: if nothing is running or queued for it, brief its next step.')
  return lines.join('\n\n')
}

/**
 * The newest plan the lead wrote for a project: a "Plan:" job, its goal (from the job's own brief) and his
 * report of the steps (his last comment that starts with PLAN:). Null when there is none.
 */
export function planOf(job, comments = []) {
  if (!job) return null
  const report = [...comments].reverse().find((c) => /^\s*PLAN\s*:/.test(c?.body || ''))
  const brief = readGoal(String(job.description || '').replace(/^#.*$/m, ''))
  return {
    id: job.id,
    title: String(job.title || '').replace(/^Plan:\s*/, ''),
    status: job.status || '',
    at: job.updatedAt || job.createdAt || null,
    goal: brief.goal,
    doneWhen: brief.doneWhen,
    report: report ? String(report.body).trim().slice(0, 6000) : '',
  }
}
