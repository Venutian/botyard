/**
 * The screens that shape a studio, as HTML: a bot's editor and its instructions, adding a bot,
 * Setup, the first run, a project's own settings, and when a routine runs. Pure functions of what
 * the server sent, like `studio-crew.js`; the Studio class fetches, routes clicks and asks first.
 */
import { botStyle, inkOn } from './crew-colours.js'
import { esc, when } from './studio-crew.js'

const opt = (value, name, picked) => `<option value="${esc(value)}" ${String(picked ?? '') === String(value) ? 'selected' : ''}>${esc(name)}</option>`
const tag = (cls, words) => `<span class="state ${cls}">${esc(words)}</span>`
/** One thing the page says before the rest: a banner with a light, in words. `tone` is good, warn, bad or none. */
const note = (tone, html) => `<p class="banner ${tone}">${tone ? `<span class="dot ${tone === 'good' ? 'go' : tone}" aria-hidden="true"></span>` : ''}<span>${html}</span></p>`

// ── when a routine runs ─────────────────────────────────────────────────────────────

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/**
 * The plain choices of when, one line each, with the five-field form behind "Advanced". `plan` is
 * what the routine runs on now; a new routine starts on "every day at 07:00". `{ kind: 'none' }` is a
 * routine with no timetable: it starts by hand, or by a webhook added on its page.
 */
export function whenPicker(plan) {
  const p = plan || { kind: 'daily', at: '07:00' }
  const on = (kind) => (p.kind === kind ? 'checked' : '')
  const at = (kind) => esc(p.kind === kind ? p.at : '07:00')
  const row = (kind, inner) => `<label class="when-row"><input type="radio" name="kind" value="${kind}" ${on(kind)}><span>${inner}</span></label>`
  return `<fieldset class="when" data-part="when">
    <legend>When it runs</legend>
    ${row('minutes', `Every <input type="number" name="n-minutes" min="5" max="59" value="${p.kind === 'minutes' ? p.n : 30}" aria-label="Minutes"> minutes`)}
    ${row('hours', `Every <input type="number" name="n-hours" min="1" max="23" value="${p.kind === 'hours' ? p.n : 4}" aria-label="Hours"> hours, on the hour`)}
    ${row('daily', `Every day at <input type="time" name="at-daily" value="${at('daily')}" aria-label="Time of day">`)}
    ${row('weekdays', `Monday to Friday at <input type="time" name="at-weekdays" value="${at('weekdays')}" aria-label="Time on weekdays">`)}
    ${row('weekly', `Every <select name="day" aria-label="Day of the week">${DAYS.map((d, n) => opt(n, d, p.kind === 'weekly' ? p.day : 1)).join('')}</select> at <input type="time" name="at-weekly" value="${at('weekly')}" aria-label="Time on that day">`)}
    ${row('none', 'Not on a timetable: only by hand, or by a webhook')}
    <details class="advanced" ${p.kind === 'cron' ? 'open' : ''}><summary>Advanced: write the timetable yourself</summary>
      ${row('cron', `<input name="cron" value="${esc(p.kind === 'cron' ? p.cron : '')}" placeholder="30 7 * * 1-5" spellcheck="false" autocomplete="off" aria-label="Timetable in five parts">`)}
      <p class="hint">Five parts: minute, hour, day of the month, month, day of the week. <code>30 7 * * 1-5</code> is 07:30 on weekdays.</p>
    </details>
  </fieldset>`
}

/** The plan a picker holds, as the server takes it. */
export function readWhen(root) {
  const el = root.querySelector('[data-part="when"]')
  const kind = el?.querySelector('input[name="kind"]:checked')?.value
  const v = (name) => el.querySelector(`[name="${name}"]`)?.value ?? ''
  if (kind === 'minutes') return { kind, n: Number(v('n-minutes')) }
  if (kind === 'hours') return { kind, n: Number(v('n-hours')) }
  if (kind === 'daily' || kind === 'weekdays') return { kind, at: v(`at-${kind}`) }
  if (kind === 'weekly') return { kind, day: Number(v('day')), at: v('at-weekly') }
  if (kind === 'cron') return { kind, cron: v('cron') }
  if (kind === 'none') return { kind }
  return null
}

/** The helper scripts the service runs for the crew: each one's last run, its next, run now, and on or off. */
export function helpersTable(h) {
  if (!h) return '<div class="skeleton" aria-busy="true"><i></i><i></i><i></i></div>'
  if (!h.available) return `<p class="none">${esc(h.why)}</p>`
  if (!h.jobs.length) return `<p class="none">${esc(h.why || 'This studio has no helpers.')}</p>`
  const off = h.state !== 'on'
  const rows = h.jobs.map((j) => {
    const stopped = j.offBy === 'failures'
    const state = !j.ready ? tag('dim', 'Not ready') : j.running ? tag('go', 'Running') : stopped ? tag('bad', 'Switched off') : !j.on || off ? tag('dim', 'Off') : j.lastAt && !j.lastOk ? tag('bad', 'Failed') : j.found ? tag('warn', 'Found something') : tag('done', 'On')
    const last = j.lastAt ? `${esc(when(j.lastAt))}${j.lastOk ? (j.found ? `<small class="warn">${esc(j.found)}</small>` : '') : `<small class="warn">${esc(j.lastError || 'It ended with an error')}</small>`}` : '<span class="dim">Not yet</span>'
    // A timer that fails tells once, then stops: say how far along that it is, in words.
    const streak = stopped
      ? `<small class="warn">Switched off${j.offSince ? ` ${esc(when(j.offSince))}` : ''} after ${j.failing} failures in a row. Fix what the last error says, then turn it on again.</small>`
      : j.failing > 1 && j.on ? `<small class="warn">Failed ${j.failing} times in a row.${j.offAfter ? ` It is switched off after ${j.offAfter}.` : ''}</small>` : ''
    const toggle = j.on ? 'Turn off' : stopped ? 'Turn on again' : 'Turn on'
    return `<tr><td><b>${esc(j.name)}</b><small>${esc(j.what)}</small>${j.notReady ? `<small class="warn">${esc(j.notReady)}</small>` : ''}</td>
      <td>${state}<small>${esc(j.when)}</small>${streak}</td>
      <td class="t opt">${last}</td>
      <td class="t opt">${j.nextAt && j.on && !off ? esc(when(j.nextAt)) : ''}</td>
      <td class="n nowrap"><button class="btn small" data-act="helper" data-do="run" data-name="${esc(j.name)}" aria-label="Run ${esc(j.name)} now" ${j.running || !j.ready ? 'disabled' : ''}>Run now</button><button class="btn small ${j.on ? 'ghost' : ''}" data-act="helper" data-do="${j.on ? 'off' : 'on'}" data-name="${esc(j.name)}" aria-label="${toggle} ${esc(j.name)}">${toggle}</button></td></tr>`
  }).join('')
  const bar = off
    ? `<div class="banner warn"><span>The helper timetable is off${h.why ? `: ${esc(h.why)}` : '.'} “Run now” still works.</span><button class="btn small" data-act="helper" data-do="on">Turn the timetable on</button></div>`
    : `<div class="page-bar"><span>The timetable is on: ${h.jobs.length} helper${h.jobs.length === 1 ? '' : 's'}.</span><button class="btn small" data-act="helper" data-do="off">Turn the whole timetable off</button></div>`
  return `${bar}
    <div class="grid-wrap"><table class="grid helpers"><thead><tr><th>Helper</th><th>Now</th><th class="opt">Last run</th><th class="opt">Next</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`
}

// ── a bot's form: the editor, and "Add a bot" ───────────────────────────────────────

/** What depends on which AI is picked: its models, its effort, its turns. Drawn again when the AI changes. */
export function aiDetail(s, choices, aiId) {
  const ai = choices.ais.find((a) => a.id === aiId)
  if (!ai) return '<p class="hint">Pick which AI runs it first.</p>'
  const mine = aiId === s.ai
  const model = mine ? s.model : ai.models[0]?.id || ''
  const known = ai.models.some((m) => m.id === model)
  return `<label class="stack">Model
      <select name="modelPick">${ai.models.map((m) => opt(m.id, m.name, known ? model : '')).join('')}<option value="" ${known ? '' : 'selected'}>Another model…</option></select></label>
    <label class="stack other-model" ${known ? 'hidden' : ''}>Its id, as the tool names it<input name="modelOther" value="${esc(known ? '' : model)}" maxlength="120" spellcheck="false" autocomplete="off" placeholder="provider/model-name"></label>
    ${ai.effort ? `<label class="stack">Effort<select name="effort">${opt('', 'The tool\'s own', mine ? s.effort : '')}${choices.efforts.map((e) => opt(e.id, e.name, mine ? s.effort : '')).join('')}</select></label>` : ''}
    ${ai.turns ? `<label class="stack">Most turns in one run<input type="number" name="turns" min="1" max="2000" value="${esc(s.turns ?? '')}" placeholder="No limit"></label>` : ''}`
}

/**
 * The form both the editor and "Add a bot" show. `ready` says which AIs are signed in (from Setup),
 * so a bot is not put on one that cannot run.
 */
export function botForm(s, choices, { adding = false, ready = null } = {}) {
  const aiState = (ai) => {
    if (!ready || !(ai.setup in ready)) return ''
    const st = ready[ai.setup]
    return st === 'ok' ? tag('done', 'Ready') : st === 'unknown' ? tag('dim', 'Installed') : tag('warn', st === 'missing' ? 'Not installed' : 'Not signed in')
  }
  const ais = choices.ais.map((ai) => `<label class="ai-plate choice-card"><input type="radio" name="ai" value="${ai.id}" ${s.ai === ai.id ? 'checked' : ''} required>
      <span><b>${esc(ai.name)}</b>${aiState(ai)}<small>${esc(ai.about)}</small></span></label>`).join('')
  const top = (s.mayNot || ['push']).at(-1)
  const mayNot = choices.mayNot.map((m, n) => `<label class="may-row"><input type="${n ? 'radio' : 'checkbox'}" ${n ? `name="mayNot" value="${m.id}" ${top === m.id ? 'checked' : ''}` : 'checked disabled'}>
      <span><b>${esc(m.name)}</b><small>${esc(m.about)}</small></span></label>`).join('')
  return `<form class="fields bot-form" data-part="${adding ? 'bot-add' : 'bot-edit'}" novalidate>
    <section class="form-sec"><h3>Who it is</h3>
      <div class="two"><label class="stack">Name<input name="name" value="${esc(s.name)}" maxlength="80" required autocomplete="off"></label>
      <label class="stack">Title<input name="title" value="${esc(s.title)}" maxlength="160" placeholder="A few words under its name" autocomplete="off"></label></div>
      <label class="stack">What it does<textarea name="does" rows="2" maxlength="600" placeholder="One or two lines">${esc(s.does)}</textarea>
        <span class="hint">The bot that hands out work reads this to decide who gets a job.</span></label>
      <div class="two"><label class="stack">Kind of work<select name="role">${choices.roles.map((r) => opt(r.id, r.name, s.role)).join('')}</select></label>
      <label class="stack">Answers to<select name="reportsTo">${opt('', 'Nobody: it leads the crew', s.reportsTo)}${choices.bosses.map((b) => opt(b.id, b.name, s.reportsTo)).join('')}</select></label></div>
    </section>
    <section class="form-sec"><h3>Which AI runs it</h3>
      <div class="ai-plates" role="radiogroup" aria-label="Which AI runs it">${ais}</div>
      <div class="two ai-detail" data-part="ai-detail">${aiDetail(s, choices, s.ai)}</div>
      ${adding ? '' : '<p class="hint">Moving a bot to another AI keeps its instructions, variables and limits. Its next run starts a fresh conversation there.</p>'}
    </section>
    <section class="form-sec"><h3>Limits</h3>
      <div class="two"><label class="stack">Longest one run may take<span class="unit"><input type="number" name="minutes" min="1" max="600" value="${esc(s.minutes)}" required> minutes</span></label>
      <label class="stack">Jobs at once<span class="unit"><input type="number" name="atOnce" min="1" max="10" value="${esc(s.atOnce || 1)}" required> side by side</span></label></div>
    </section>
    <section class="form-sec"><h3>What it may not do</h3>
      <div class="may-rows" role="group" aria-label="What it may not do">${mayNot}<label class="may-row"><input type="radio" name="mayNot" value="push" ${top === 'push' ? 'checked' : ''}><span><b>Nothing more</b><small>It may change files and commit its work.</small></span></label></div>
      ${s.keysRule && !adding ? `<p class="hint" data-part="keys-rule">Botyard's keys and settings: ${esc(s.keysRule.words)} Where runs are sandboxed (Linux with bubblewrap) the folders are hidden from this bot whatever its tool does; Setup says which holds here.</p>` : ''}
      ${s.ai && !s.mayNotKept && !adding ? '<p class="hint">Kept on every AI: git refuses its push, and its commit where it may not commit. On this AI a bot that may not change files can still write in the job\'s own folder, but nothing it writes reaches the branch.</p>' : ''}
    </section>
    ${adding ? '' : `<section class="form-sec"><h3>Projects</h3>
      <div class="may-rows"><label class="may-row"><input type="checkbox" name="shapesProjects" ${s.shapesProjects ? 'checked' : ''}>
        <span><b>May shape projects</b><small>It may make, change and archive projects, and add, move or remove the folders they are worked in. A folder on a project is a folder the crew can be given work in, so this is for the bot that leads. A bot without it asks its lead or you.</small></span></label></div>
    </section>`}
    ${adding ? '' : skillsPart(s.skills)}
    <div class="save-bar"><span class="changed chip warn" data-part="changed" hidden>Changed, not saved</span>
      ${adding ? '' : '<button class="btn" type="button" data-act="bot-edit-undo">Put it back as it was</button>'}
      <button class="btn primary" type="submit">${adding ? 'Add the bot' : 'Save changes'}</button></div>
  </form>`
}

function skillsPart(skills) {
  if (!skills) return ''
  const list = skills.all.length
    ? `<div class="skill-ticks" data-part="skill-list" ${skills.mode === 'list' ? '' : 'hidden'}>${skills.all.map((k) => `<label title="${esc(k.about)}"><input type="checkbox" name="skill" value="${esc(k.name)}" ${k.on ? 'checked' : ''}><span>${esc(k.name)}</span></label>`).join('')}</div>`
    : ''
  return `<section class="form-sec"><h3>Skills</h3>
    <div class="seg" role="radiogroup" aria-label="Which skills it is given">
      <label><input type="radio" name="skillsMode" value="set" ${skills.mode === 'set' ? 'checked' : ''}><span>What its job needs</span></label>
      <label><input type="radio" name="skillsMode" value="all" ${skills.mode === 'all' ? 'checked' : ''}><span>Every skill</span></label>
      ${skills.all.length ? `<label><input type="radio" name="skillsMode" value="list" ${skills.mode === 'list' ? 'checked' : ''}><span>Only the ones I tick</span></label>` : ''}
    </div>
    ${list}
    <p class="hint">${skills.all.length ? `${skills.all.filter((k) => k.on).length} of ${skills.all.length} skills on this computer are given to it now.` : 'No skills are on this computer yet.'} A skill is a folder of instructions a bot reads when a job calls for it; the Library lists them.</p>
  </section>`
}

/** What the form holds, as the fields the server takes. */
export function readBotForm(form) {
  const v = (name) => form.elements[name]?.value ?? ''
  const ai = form.querySelector('input[name="ai"]:checked')?.value || ''
  const out = {
    name: v('name').trim(), title: v('title').trim(), does: v('does').trim(), role: v('role'), reportsTo: v('reportsTo'),
    ai, model: (v('modelPick') || v('modelOther')).trim(), minutes: Number(v('minutes')), atOnce: Number(v('atOnce')),
    mayNot: [form.querySelector('input[name="mayNot"]:checked')?.value || 'push'],
  }
  if (form.elements.effort) out.effort = v('effort')
  if (form.elements.turns) out.turns = v('turns') === '' ? null : Number(v('turns'))
  if (form.elements.shapesProjects) out.shapesProjects = form.elements.shapesProjects.checked
  const mode = form.querySelector('input[name="skillsMode"]:checked')?.value
  if (mode) out.skills = mode === 'list' ? [...form.querySelectorAll('input[name="skill"]:checked')].map((i) => i.value) : mode
  return out
}

/** Only what differs from the bot as it was read: a save touches nothing else. */
export function changedFields(now, was) {
  const same = (a, b) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '')
  const before = {
    name: was.name, title: was.title, does: was.does, role: was.role, reportsTo: was.reportsTo || '', ai: was.ai, model: was.model,
    minutes: was.minutes, atOnce: was.atOnce, mayNot: [(was.mayNot || ['push']).at(-1)], effort: was.effort || '', turns: was.turns ?? null,
    shapesProjects: was.shapesProjects === true,
    skills: was.skills ? (was.skills.mode === 'list' ? was.skills.all.filter((k) => k.on).map((k) => k.name) : was.skills.mode) : undefined,
  }
  const out = {}
  for (const [key, value] of Object.entries(now)) if (!same(value, before[key])) out[key] = value
  // A new AI always comes with its model, and the old AI's effort means nothing there.
  if (out.ai) { out.model = now.model; if (now.effort !== undefined) out.effort = now.effort }
  if (out.effort === '') delete out.effort
  if (out.turns === null) delete out.turns
  return out
}

/** One bot's editor: the form, then what is saved by itself (connectors, variables), then removing it. */
export function botEditScreen(s, { ready = null } = {}) {
  const LEVEL = { off: 'No', read: 'May look', write: 'May change things' }
  const connectors = s.connectors.length
    ? `<div class="grid-wrap"><table class="grid"><tbody>${s.connectors.map((c) => `<tr class="go-row" data-act="open-connector" data-id="${esc(c.id)}" tabindex="0"><td><b>${esc(c.name)}</b></td><td>${tag(c.level === 'off' ? 'dim' : c.level === 'write' ? 'warn' : 'done', LEVEL[c.level] || c.level)}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="none">Nothing is connected yet.</p>'
  const variables = s.variables.map((v) => `<tr><td><code>${esc(v.name)}</code></td><td>${v.set ? tag('done', 'Set') : tag('warn', 'No value')}</td>
      <td class="n nowrap"><button class="btn small" data-act="var-replace" data-name="${esc(v.name)}">Replace</button><button class="btn small ghost" data-act="var-remove" data-name="${esc(v.name)}">Remove</button></td></tr>`).join('')
  return `<div class="bot-edit" style="${botStyle(s.name)}">
    ${botForm(s, s.choices, { ready })}
    <section class="form-sec"><h3>Connectors it may use</h3>
      ${connectors}
      <div class="acts"><button class="btn small" data-act="to-connectors">Open Connectors</button></div>
    </section>
    <section class="form-sec"><h3>Variables</h3>
      <p class="hint">Named values its runs are given, like a key for a service. A value is written once and never shown again, here or anywhere: replace it if it changes.</p>
      ${variables ? `<div class="grid-wrap"><table class="grid vars"><tbody>${variables}</tbody></table></div>` : '<p class="none">It has none.</p>'}
      <form class="fields var-add" data-part="var-add" autocomplete="off">
        <label class="stack">Name<input name="name" maxlength="64" required pattern="[A-Za-z_][A-Za-z0-9_]*" placeholder="SHOP_API_KEY" spellcheck="false" autocomplete="off"></label>
        <label class="stack">Value<input name="value" type="password" required maxlength="8000" autocomplete="new-password" placeholder="Written once, never shown"></label>
        <button class="btn" type="submit">Set it</button>
      </form>
    </section>
    <section class="form-sec danger-sec"><h3>Remove ${esc(s.name)}</h3>
      <p class="hint">Its runs stop and it is given nothing more. Its past jobs, runs and conversations stay in the studio's history.${s.openJobs ? ` It has ${s.openJobs} open job${s.openJobs === 1 ? '' : 's'}.` : ''}</p>
      <div class="acts"><button class="btn danger" data-act="bot-remove">Remove this bot…</button></div>
    </section>
  </div>`
}

// ── a bot's instructions ────────────────────────────────────────────────────────────

const size = (bytes) => (bytes ? (bytes < 1024 ? `${bytes} bytes` : `${(bytes / 1024).toFixed(1)} KB`) : '')

/** A real editor for what the bot reads before every run, and every earlier version one click away. */
export function rulesScreen(bot) {
  const ins = bot.instructions
  if (!ins) return `<p class="none">${bot.pending ? 'Its instructions are still being read. This page fills in a moment.' : 'This bot has no instructions yet.'}</p>`
  if (!ins.managed) return `${note('warn', 'These instructions cannot be changed in Botyard on this engine yet. They are shown as the bot reads them.')}<pre class="rules-read">${esc(ins.content)}</pre>`
  const history = ins.history.length
    ? `<ol class="versions">${ins.history.map((h, i) => `<li>
        <span class="v-what"><b>${esc(when(Date.parse(h.at)))}</b><small>${esc(h.by)}${h.bytes ? `, ${esc(size(h.bytes))}` : ''}</small></span>
        ${i === 0 ? tag('done', 'Current') : `<button class="btn small" data-act="rules-restore" data-id="${esc(h.id)}">Take this back</button>`}
        ${i < ins.history.length - 1 ? `<button class="btn small ghost" data-act="rules-diff" data-from="${esc(ins.history[i + 1].id)}" data-to="${esc(h.id)}">What it changed</button>` : ''}
      </li>`).join('')}</ol>`
    : '<p class="none">No earlier versions yet. Every save keeps the one before it.</p>'
  return `<div class="rules" style="${botStyle(bot.name)}">
    <div class="rules-edit">
      <textarea data-part="rules-text" spellcheck="false" aria-label="${esc(bot.name)}'s instructions" maxlength="200000">${esc(ins.content)}</textarea>
      <div class="save-bar"><span class="count" data-part="rules-count"></span><span class="changed chip warn" data-part="changed" hidden>Changed, not saved</span>
        <button class="btn" data-act="rules-undo">Put it back as it was</button><button class="btn primary" data-act="rules-save">Save</button></div>
    </div>
    <aside class="rules-side"><h3>Versions</h3>
      <p class="hint">Every save keeps the one before it. A save takes effect on the bot's next run.</p>
      ${history}
      <div data-part="rules-diff"></div>
    </aside>
  </div>`
}

// ── adding a bot ────────────────────────────────────────────────────────────────────

/** Where a person reads how to write a template and send it as a pull request. */
export const TEMPLATES_DOC = 'https://github.com/Venutian/botyard/blob/main/docs/templates.md'

/** The words a template is found by: its name, what it does, its first message, what it works with, its tags. */
export const templateWords = (t) => [t.name, t.title, t.does, t.hello, ...(t.worksWith || []), ...(t.tags || []), t.aiName].join(' ').toLowerCase()

/** One template of the gallery as a card: its face, what it does, its first message, what it works better with, and the one button. */
export function templateCard(t) {
  const paint = /^#[0-9a-f]{6}$/i.test(t.colour || '') ? t.colour : ''
  const face = paint ? `<i class="face" aria-hidden="true">${esc(t.name.slice(0, 1))}</i>` : '<i class="face empty" aria-hidden="true"></i>'
  return `<li data-words="${esc(templateWords(t))}"><article class="tpl-card" aria-label="${esc(t.name)}"${paint ? ` style="--bot:${paint};--bot-ink:${inkOn(paint)}"` : ''}>
      <header class="tpl-top">${face}<div class="tpl-name"><b>${esc(t.name)}</b><small>${esc(t.title)}, on ${esc(String(t.aiName || '').toLowerCase())}</small></div></header>
      <p class="tpl-does">${esc(t.does)}</p>
      <figure class="tpl-hello"><figcaption>Its first message</figcaption><blockquote>${esc(t.hello)}</blockquote></figure>
      <div class="tpl-with"><span>Works better with</span><ul>${(t.worksWith || []).map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>
      <div class="acts"><button class="btn small" data-act="template-add" data-from="${esc(t.id)}">Add ${esc(t.name)}</button></div>
    </article></li>`
}

/** "Start from a template": the gallery with its search, each template one click from a bot that speaks first. */
export function galleryHtml(list = []) {
  if (!list.length) return ''
  return `<section class="tpl-gallery" data-part="gallery">
      <h3>Start from a template <small>${list.length}</small></h3>
      <p class="hint">Bots others have written and checked. One click adds it to your crew, and it opens its chat to ask the one thing it needs to start. <a href="${TEMPLATES_DOC}" target="_blank" rel="noopener noreferrer">Write your own and send it as a pull request</a>.</p>
      <label class="tpl-search"><span class="sr-only">Find a template</span><input class="search" type="search" data-template-search placeholder="Find a template by what it does" autocomplete="off" spellcheck="false"></label>
      <p class="hint tpl-found" hidden></p>
      <ul class="tpl-list">${list.map(templateCard).join('')}</ul>
      <p class="none tpl-nomatch" hidden>No template does that yet. Start from a blank bot below, or write the template and send it in.</p>
    </section>`
}

/** First what to start from: a template of the gallery, nothing, or a bot of the default crew. */
export function botNewScreen(d) {
  const sets = [...new Set(d.templates.map((t) => t.setName))]
  const group = (name) => `<h3>${esc(name)}</h3><div class="pick-list">${d.templates.filter((t) => t.setName === name).map((t) => `<button class="pick-row" data-act="bot-new-from" data-from="${esc(t.id)}"><b>${esc(t.name)}</b><span>${esc(t.does || t.title)}</span><i>${esc(t.aiName)}</i></button>`).join('')}</div>`
  const gallery = galleryHtml(d.gallery || [])
  return `${gallery}${gallery ? '<h3>Or start from</h3>' : ''}<div class="pick-list"><button class="pick-row other" data-act="bot-new-from" data-from=""><b>A blank bot</b><span>You say what it is for and write its instructions.</span><i>Blank</i></button></div>
    ${sets.map(group).join('') || (gallery ? '' : '<p class="none">This copy of Botyard ships no templates yet.</p>')}`
}

/** A blank bot's starting fields, or a template's. */
export function newBotFields(d, from) {
  const t = d.templates.find((x) => x.id === from)
  const base = { name: '', title: '', does: '', role: 'general', reportsTo: d.lead || '', ai: 'free', model: 'auto', effort: '', minutes: 60, turns: null, atOnce: 1, mayNot: ['push'], mayNotKept: true }
  if (!t) return base
  const f = t.fields || {}
  return { ...base, ...f, reportsTo: f.role === 'ceo' ? '' : d.lead || '', effort: f.effort || '', turns: f.turns ?? null, atOnce: f.atOnce || 1 }
}

/** The line that says a bot starts from a template, above its form. */
export const templateNote = (t) => (t ? note('good', `From the template <b>${esc(t.name)}</b>. Its instructions come with it; you can edit them once it is added.${t.needs ? ` It starts switched off until ${esc(t.aiName)} is signed in.` : ''}`) : '')

// ── Setup ───────────────────────────────────────────────────────────────────────────

const STATE_TAG = { ok: 'done', missing: 'bad', 'signed-out': 'warn', unknown: 'dim', checking: 'dim', failing: 'warn' }
/** The three states of a health row, in words: only what was asked just now and answered says it works. */
const HEALTH_WORDS = { ready: ['go', 'Works'], needs_setup: ['warn', 'Needs a fix'], not_checked: ['dim', 'Not checked'] }
const GROUPS = [['itself', 'Botyard itself'], ['ai', 'AI tools'], ['phone', 'Your phone'], ['git', 'Git and keys']]
const HEALTH_GROUP = { door: 'phone', 'git-identity': 'git', free: 'ai', 'free-keys': 'ai' }
const setupGroup = (r) => (r.kind === 'ai' || r.id === 'opencode' ? 'ai' : r.id === 'git' || r.id === 'github' ? 'git' : 'itself')
const PAIR_BUTTON = '<button class="btn" data-act="first-open" data-step="phone">Pair a phone</button>'

/**
 * One list of parts out of the two things the server knows: the probes (does it work now) and the
 * setup rows (what to do about it). A tool both know of is one part, so nothing is said twice.
 */
function setupParts(d, health) {
  const setups = d?.available ? d.rows : []
  const bySetup = new Map(setups.map((r) => [r.id, r]))
  const used = new Set()
  const parts = []
  for (const h of health?.rows || []) {
    const sid = h.id.startsWith('ai-') ? h.id.slice(3) : ''
    const r = sid ? bySetup.get(sid) : null
    if (r) used.add(r.id)
    // A row that answers a question (is the owner key hidden from bots?) shows its answer, not "Not checked".
    const [tone, words] = h.answer ? [h.state === 'ready' ? 'go' : 'warn', h.answer] : HEALTH_WORDS[h.state] || HEALTH_WORDS.not_checked
    parts.push({ id: h.id, group: HEALTH_GROUP[h.id] || (h.id.startsWith('ai-') ? 'ai' : 'itself'), name: r?.name || h.title, what: r?.what || '', detail: h.detail || r?.detail || '', fix: h.fix, tone, words, bad: h.state === 'needs_setup', r, health: h })
  }
  for (const r of setups) {
    if (used.has(r.id)) continue
    // A thing that is optional and missing is not an alarm: only what Botyard cannot work without is a fix.
    const tone = r.state === 'missing' && !r.needed ? 'dim' : STATE_TAG[r.state] || 'dim'
    const key = r.kind === 'free' && r.id !== 'opencode'
    parts.push({ id: r.id, group: setupGroup(r), name: r.name, what: r.what, detail: r.detail, fix: '', tone, words: r.state === 'ok' ? 'Works' : r.stateWords, bad: r.needed && r.state !== 'ok' && r.state !== 'unknown', key, r })
  }
  if (!parts.some((p) => p.group === 'phone')) parts.push({ id: 'door', group: 'phone', name: 'Pair a phone', what: '', detail: 'Follow the crew, answer its questions and give it jobs from a phone.', tone: '', words: '', bad: false, phone: true })
  return parts
}

/** The buttons a part's own setup row offers: where to get a key, the sign-in, the install. */
function partActs(p, open) {
  const a = p.r?.action
  let acts = ''
  // A key not there yet: where to make one free, beside the box to paste it (two steps, both in sight).
  if (a?.kind === 'key') acts = `${p.r.state !== 'ok' && a.keysPage ? `<a class="btn small" href="${esc(a.keysPage)}" target="_blank" rel="noopener noreferrer">Get a free key</a>` : ''}<button class="btn small" data-act="setup-key" data-id="${esc(p.r.id)}" aria-expanded="${open === p.r.id}">${p.r.state === 'ok' ? 'Replace the key' : 'Paste a key'}</button>`
  else if (a?.kind === 'start') acts = a.here === false ? '' : `<button class="btn small" data-act="setup-start" data-id="${esc(p.r.id)}">${esc(a.label)}</button>`
  else if (a?.kind === 'link') acts = `<a class="btn small" href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">${esc(a.label)}</a>`
  if (p.group === 'phone' && (p.health || p.phone) && p.id === 'door') acts += PAIR_BUTTON.replace('class="btn"', 'class="btn small"')
  if (p.r?.forget) acts += `<button class="btn small ghost" data-act="setup-forget" data-id="${esc(p.r.id)}">Forget the key</button>`
  return acts
}

/** The command to run by hand, when the button opens a terminal. */
function byHand(r) {
  const a = r?.action
  return a?.kind === 'start' && a.command ? `<small class="by-hand">${a.here === false ? 'On the computer Botyard runs on, run' : 'Or run it yourself:'} <code>${esc(a.command)}</code></small>` : ''
}

/** The lines a check found (the three worst), under a part's detail. */
const foundLines = (p) => (p.health?.lines?.length ? `<ul class="found">${p.health.lines.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>` : '')

function partRow(p, open) {
  const acts = p.bad ? '' : partActs(p, open)
  const a = p.r?.action
  const keyForm = a?.kind === 'key' && open === p.r.id ? `<form class="fields key-form" data-part="setup-key" data-id="${esc(p.r.id)}" autocomplete="off">
      <label class="stack">The key<input name="key" type="password" required minlength="8" maxlength="4000" autocomplete="new-password" spellcheck="false"></label>
      <button class="btn primary" type="submit">Save the key</button>
      <p class="hint">It is kept in a file only you can read on this computer, and is never shown again.${a.keysPage ? ` <a href="${esc(a.keysPage)}" target="_blank" rel="noopener noreferrer">Where keys are made</a>` : ''}</p>
    </form>` : ''
  // What a part is for is said once it has something to fix or is optional; a part that works needs only its name.
  const why = p.what && (p.bad || p.key || p.tone !== 'done' && p.tone !== 'go') ? `<span>${esc(p.what)}</span>` : ''
  // A key that is not there yet says so in its chip; its detail would only say it again.
  const line = p.detail && !(p.key && p.r?.state === 'missing') ? `<small>${esc(p.detail)}</small>` : ''
  const hint = !p.bad && p.fix && p.health && p.health.state !== 'ready' ? `<small class="fix">${esc(p.fix)}</small>` : ''
  return `<li class="part ${p.bad ? 'needs' : ''}" data-setup="${esc(p.r?.id || p.id)}"${p.health ? ` data-health="${esc(p.health.id)}"` : ''}>
    <div class="what"><b>${esc(p.name)}</b>${why}${line}${foundLines(p)}${hint}${p.bad ? '' : byHand(p.r)}</div>
    ${p.words ? tag(p.tone, p.words) : '<span></span>'}
    <div class="do">${acts}</div>
    ${keyForm}
  </li>`
}

/** What needs a fix, with what to do and the button for it, as the first thing the page says. */
function fixBanner(fixes) {
  const items = fixes.map((p) => `<li data-fix="${esc(p.id)}"><div class="what"><b>${esc(p.name)}</b><span>${esc(p.detail)}</span>${foundLines(p)}${p.fix ? `<small class="fix">${esc(p.fix)}</small>` : ''}${byHand(p.r)}</div><div class="do">${partActs(p, '')}</div></li>`).join('')
  return `<div class="banner ${fixes.some((p) => p.group === 'itself' || p.r?.needed) ? 'bad' : 'yours'} fixes" role="status"><div><b>${fixes.length === 1 ? '1 thing needs a fix' : `${fixes.length} things need a fix`}</b><ul>${items}</ul></div></div>`
}

/** Every part as a list under its plain heading. Free models' own keys fold away: they are optional. */
function partGroups(parts, open) {
  return GROUPS.map(([g, title]) => {
    const rows = parts.filter((p) => p.group === g && !p.key)
    const keys = g === 'ai' ? parts.filter((p) => p.key) : []
    if (!rows.length && !keys.length) return ''
    const added = keys.filter((p) => p.r.state === 'ok').length
    return `<section class="part-group" data-group="${g}"><h3>${title}</h3>
      <ul class="parts">${rows.map((p) => partRow(p, open)).join('')}</ul>
      ${keys.length ? `<details class="keys" ${keys.some((p) => p.r.id === open) ? 'open' : ''}><summary>Keys for more free models <small>${added} of ${keys.length} added</small></summary>
        <p class="hint">Work with no key. A key raises the daily limits of that provider's free models.</p><ul class="parts">${keys.map((p) => partRow(p, open)).join('')}</ul></details>` : ''}
    </section>`
  }).join('')
}

/** The Setup rows alone, grouped: the first run's second step shows them without the probes. */
export function setupRows(d, { open = '', health = null } = {}) {
  if (!d) return '<div class="skeleton" aria-busy="true"><i></i><i></i><i></i></div>'
  if (!d.available) return `<p class="none">${esc(d.summary)}</p>`
  return partGroups(setupParts(d, health), open)
}

const STEP_NAMES = { name: 'Name your yard', setup: 'Connect an AI', crew: 'Pick a crew', chat: 'Say hello to a bot', project: 'Add a project', job: 'Give a first job', phone: 'Pair a phone' }
/** Where the phone app is to be had: the release page of the repository this copy came from. */
const APP_PAGE = 'https://github.com/Venutian/botyard/releases/latest'

/** What to try when a step does not go as it says, in a fold of its own under the step. */
const stuck = (title, tips) => `<details class="first-stuck"><summary>${esc(title)}</summary><ul>${tips.map((tip) => `<li>${tip}</li>`).join('')}</ul></details>`
/** A warning when no AI tool is ready: no bot can run until one is. */
const noAi = (setup) => (setup?.available && !setup.ready ? note('warn', `${esc(setup.summary)} Until one is ready, no bot can run. <button class="link" type="button" data-act="first-open" data-step="setup">Go to Connect an AI</button>`) : '')

/** A plain row with a name, a line, and one button: what is left of setting up, and what was put away. */
export const plainRow = (name, line, button) => `<li class="part"><div class="what"><b>${esc(name)}</b><span>${esc(line)}</span></div><span></span><div class="do">${button}</div></li>`

/** The Setup page: what needs a fix first, then every part in its group, then the rest of setting up. */
export function setupScreen(d, first, opts) {
  const health = opts && 'health' in opts ? opts.health : null
  const parts = setupParts(d, health)
  const fixes = parts.filter((p) => p.bad)
  const checkedAt = health?.checkedAt || d?.checkedAt
  const bar = d?.available || health ? `<div class="page-bar"><span>${checkedAt ? `Checked ${esc(when(checkedAt))}. “Not checked” means set up, but not asked yet.` : 'Not checked yet.'}</span><button class="btn small" data-act="setup-check">Check again</button></div>` : ''
  const head = fixes.length ? fixBanner(fixes) : d?.available || health ? note('good', esc(d?.summary || 'Everything that was checked works.')) : ''
  const left = first?.left || []
  return `${bar}${head}
    ${left.length ? `<section class="part-group"><h3>Still to do from the first run</h3><ul class="parts">${left.map((s) => plainRow(STEP_NAMES[s], '', `<button class="btn small" data-act="first-open" data-step="${s}">Do it now</button>`)).join('')}</ul></section>` : ''}
    ${d && !d.available && !health ? `<p class="none">${esc(d.summary)}</p>` : partGroups(parts, opts?.open || '')}
    <section class="part-group"><h3>Also in setup</h3><ul class="parts">
      ${plainRow('Connectors', 'Services the crew may reach outside this computer, like GitHub or a shop, and who may use each.', '<button class="btn small" data-act="to-connectors">Open Connectors</button>')}
      ${plainRow('The crew', 'Add a bot, change which AI runs one, edit its instructions.', '<button class="btn small" data-act="to-crew">Open Crew</button>')}
      ${plainRow('Helpers', 'The small scripts that keep the crew moving, and when each runs.', '<button class="btn small" data-act="to-routines">Open Routines</button>')}
    </ul></section>`
}

// ── the first run ───────────────────────────────────────────────────────────────────

/** The steps as a numbered row: a tick for each one done, the open one marked. */
function stepCard(first, at) {
  return `<ol class="step-card" aria-label="Steps">${first.steps.map((s, n) => `<li class="${s.state} ${s.id === at ? 'now' : ''}">
    <button data-act="first-open" data-step="${s.id}" ${s.id === at ? 'aria-current="step"' : ''}>
      <i aria-hidden="true">${s.state === 'done' ? '✓' : n + 1}</i><span>${STEP_NAMES[s.id]}</span><small>${s.state === 'done' ? 'Done' : s.state === 'skipped' ? 'Skipped' : s.id === at ? 'Now' : ''}</small>
    </button></li>`).join('')}</ol>`
}

const skip = (step, words = 'Skip this step') => `<button class="btn" type="button" data-act="first-skip" data-step="${step}">${words}</button>`

/**
 * The first run: the card of steps, and the open step's own page. `x` carries what a step needs:
 * the setup rows, the templates, the crew and projects made so far, and the first job as the map sees it.
 */
export function firstScreen(first, at, x = {}) {
  const done = first.steps.find((s) => s.id === at)?.state === 'done'
  let body = ''
  if (!at) {
    body = `<section class="first-step"><h2>Your yard is set up</h2>
      <p class="lead">Everything here stays in Setup. The map is your yard from now on: a bay for each project, the crew standing where their work is.</p>
      <div class="acts"><button class="btn primary" data-act="first-close">Go to the map</button><button class="btn" data-act="to-setup">Open Setup</button></div></section>`
  } else if (at === 'name') {
    body = `<section class="first-step"><h2>What is your yard called?</h2>
      <p class="lead">A yard is your crew of AI bots and the projects they work on. Its name hangs over the gate on the map and is in what the bots are told.</p>
      <form class="fields" data-part="first-name"><label class="stack">Yard name<input name="name" value="${esc(first.studio.name === 'My studio' ? '' : first.studio.name)}" maxlength="80" required placeholder="Like “Tea Shop Yard”" autocomplete="off"></label>
      <div class="acts"><button class="btn primary" type="submit">${done ? 'Change the name' : 'Name the yard'}</button>${done ? '<button class="btn" type="button" data-act="first-next">Next step</button>' : skip('name', 'Keep “My studio” for now')}</div></form></section>`
  } else if (at === 'setup') {
    body = `<section class="first-step"><h2>Connect an AI, or start on free models</h2>
      <p class="lead">Bots need an AI to run on. Free models need no account, so a crew can start today; sign in your own subscriptions when you want stronger ones.</p>
      ${x.setup?.available ? note(x.setup.ready ? 'good' : 'warn', esc(x.setup.summary)) : ''}
      <div class="acts"><button class="btn primary" data-act="first-seen" data-step="setup">${x.setup?.ready ? 'Next step' : 'Carry on anyway'}</button>${x.setup?.available ? '<button class="btn" data-act="setup-check">Check again</button>' : ''}</div>
      ${setupRows(x.setup, { open: x.open })}
      ${stuck('If a sign-in does not work', [
        'A sign-in opens in a terminal window. Finish it there, close it, then press <b>Check again</b>.',
        'No terminal opened? Run the command shown in the row yourself, in any terminal on this computer, then check again.',
        '<b>Install</b> commands use npm, which comes with Node.js. If <code>npm</code> is not found, install Node.js 22.13 or newer from nodejs.org first.',
        'A tool you just installed is not found? Close and open Botyard again, so it reads the new PATH.',
        'Git missing: every job ends in a commit, so Botyard needs it. Get it from git-scm.com, then check again.',
      ])}</section>`
  } else if (at === 'crew') {
    const starter = (x.templates || []).filter((t) => t.default)
    const have = first.crew.length ? note('good', `The crew so far: ${esc(first.crew.map((b) => `${b.name}${b.paused ? ' (off)' : ''}`).join(', '))}.`) : ''
    body = `<section class="first-step"><h2>Pick a crew</h2>
      <p class="lead">A crew is a set of bots with different jobs: a lead hands out the work, builders do it, a checker checks it. Start with the default crew or with nothing; every bot can be changed later.</p>
      ${have}
      <div class="choice-plates">
        <div class="choice-plate"><h3>The default crew</h3>
          ${starter.length ? `<ul>${starter.map((t) => `<li><b>${esc(t.name)}</b><span>${esc(t.does || t.title)}</span><i>${esc(t.aiName)}${t.needs ? ', off until signed in' : ''}</i></li>`).join('')}</ul>
          <button class="btn primary" data-act="first-starter">Add the default crew</button>` : '<p class="none">This copy of Botyard has no default crew: its crew/bots folder is empty. Start blank instead.</p>'}
        </div>
        <div class="choice-plate"><h3>Start blank</h3>
          <p class="hint">Make your own bots one at a time: you name each, pick its AI and write what it does.</p>
          <button class="btn" data-act="bot-new">Add a bot</button>
        </div>
      </div>
      <div class="acts">${done ? '<button class="btn primary" data-act="first-next">Next step</button>' : skip('crew')}</div></section>`
  } else if (at === 'chat') {
    const greet = first.greet
    const chat = first.chat
    const said = chat?.answered
      ? note('good', `${esc(chat.bot)} answered: “${esc(chat.text.length > 240 ? `${chat.text.slice(0, 240)}…` : chat.text)}”`)
      : chat ? note('', `${esc(chat.bot)} has your message. A first answer can take a minute or two while its AI starts up. This page checks by itself.`) : ''
    body = `<section class="first-step"><h2>${chat?.answered ? 'A bot answered you' : 'Say hello to a bot'}</h2>
      <p class="lead">This is the quickest proof that everything works: the bot's AI starts on this computer, reads what you wrote and answers in the chat. Ask it what it can do, or who is in the crew.</p>
      ${greet ? '' : note('warn', 'There is no bot switched on to talk to yet. Go back a step and pick a crew first.')}
      ${noAi(x.setup)}${said}
      <div class="acts">${greet ? `<button class="btn ${chat?.answered ? '' : 'primary'}" data-act="first-chat" data-id="${esc(chat?.botId || greet.id)}">${chat ? `Open the chat with ${esc(chat.bot)}` : `Say hello to ${esc(greet.name)}`}</button>` : '<button class="btn" data-act="first-open" data-step="crew">Pick a crew</button>'}
        ${done ? '<button class="btn primary" data-act="first-next">Next step</button>' : skip('chat')}</div>
      ${stuck('If no answer comes', [
        'Give it five minutes: a free model may have to wait its turn, and the first start of an AI tool is slow.',
        'Open <b>Setup</b> and check that the AI this bot runs on says <b>Ready</b>. A bot on Claude, Codex or Gemini needs that tool installed and signed in.',
        'A bot marked <b>Off</b> does not answer. Switch it on in <b>Crew</b>, or say hello to another one.',
        'In <b>Crew</b>, open the bot and its last run: the log shows what its AI said, and a sign-in or limit error shows there first.',
      ])}</section>`
  } else if (at === 'phone') {
    const p = x.pair
    const qr = x.pairQr
    const addresses = p?.addresses || []
    body = `<section class="first-step"><h2>${first.phones && !qr ? 'A phone is paired' : 'Pair a phone'}</h2>
      <p class="lead">Follow the crew, answer its questions and give it jobs from your phone. The phone talks to this computer through a locked door of its own, with a key for each phone. This step is optional.</p>
      ${first.phones && !qr ? note('good', `${first.phones === 1 ? 'One phone has' : `${first.phones} phones have`} a key${p?.open === false && p?.why ? `, but the door is closed: ${esc(p.why)}` : ''}. Keys can be taken back in Settings, under Phones.`) : ''}
      ${qr ? `<div class="pair-code">
          <div class="qr" role="img" aria-label="Pairing code for the phone">${qr}</div>
          <ol class="pair-how">
            <li>Install the Botyard app on the phone (Android): the APK is on the <a href="${APP_PAGE}" target="_blank" rel="noopener">release page</a>.</li>
            <li>Point the phone's camera at this code and open the link it finds. The app opens and connects.</li>
            <li>No camera to hand? Copy the link below to the phone and paste it on the app's first screen.</li>
            <li>The phone has to be on the same Wi-Fi as this computer, which it finds at <code>${esc(x.pairAt || '')}</code>.</li>
          </ol>
          <p class="pair-link"><label class="stack">Pairing link<input readonly value="${esc(x.pairLink || '')}" aria-label="Pairing link, to copy to the phone"></label></p>
        </div>
        ${note('warn', 'This code pairs one phone, once, and runs out 10 minutes after it was made. Until then it lets a phone into your yard, so do not share a picture of it.')}
        <div class="acts"><button class="btn primary" data-act="first-pair-done">The phone is connected</button><button class="btn" data-act="first-pair-hide">Hide the code</button></div>`
      : `<form class="fields" data-part="first-pair">
          <div class="two"><label class="stack">Name of the phone<input name="name" maxlength="40" placeholder="Like “My Pixel”" autocomplete="off"></label>
          ${addresses.length > 1 ? `<label class="stack">This computer's address<select name="host">${addresses.map((a, n) => opt(a, a === p?.tailnet ? `${a} (Tailscale)` : a, n === 0 ? a : '')).join('')}</select></label>` : ''}</div>
          ${p?.tailnet ? `<p class="hint">This computer is on a tailnet at <code>${esc(p.tailnet)}</code>${p.tailnetName ? ` (${esc(p.tailnetName)})` : ''}. A phone with Tailscale on reaches it there away from home, and the pairing code tells the app.</p>` : ''}
          ${p && !addresses.length ? note('warn', 'This computer is on no network a phone could reach. Connect it to your Wi-Fi, then come back.') : ''}
          <div class="acts"><button class="btn ${first.phones ? '' : 'primary'}" type="submit" ${p && !addresses.length ? 'disabled' : ''}>${first.phones ? 'Pair another phone' : 'Make a pairing code'}</button>
          ${done ? '<button class="btn primary" type="button" data-act="first-next">Finish</button>' : skip('phone', 'No phone for now')}</div></form>`}
      ${stuck('If the phone cannot connect', [
        'Check that the phone is on the same Wi-Fi as this computer, not on mobile data.',
        `The computer's firewall may block the door. Allow incoming connections on port <code>${esc(String(p?.port || 5288))}</code> for your home network (on Windows, say yes when it asks about Botyard).`,
        'The address can change when the computer joins another network. Make a new code; the old phone key can be taken back in Settings, under Phones.',
        'Away from home, the phone needs WireGuard, Tailscale or a Cloudflare link: see <b>Away from home</b> in the README.',
      ])}
      <h3>Pushes to the phone</h3>
      <div data-part="pair-ntfy"><div class="skeleton" aria-busy="true"><i></i><i></i></div></div></section>`
  } else if (at === 'project') {
    const have = first.projects.length ? note('good', `Projects so far: ${esc(first.projects.map((p) => p.name).join(', '))}.`) : ''
    body = `<section class="first-step"><h2>Add a project</h2>
      <p class="lead">A project is a folder of code the crew works in. Each job gets its own branch there, so nothing touches your work until you take it.</p>
      ${have}${projectAddForm()}
      <div class="acts">${done ? '<button class="btn primary" data-act="first-next">Next step</button>' : skip('project')}</div>
      ${stuck('If the project is not added', [
        'A folder has to be a git repository. If it is not yet, Botyard offers to start git in it.',
        'Have no project at hand? Make an empty folder, add it here, and let the first job be \u201cWrite a README for this project\u201d.',
        'A private GitHub address needs GitHub signed in first, in <b>Setup</b>.',
        'On Windows, write the folder in full, like <code>C:\\Users\\you\\projects\\tea-shop</code>.',
      ])}</section>`
  } else if (at === 'job') {
    const line = x.line
    const watch = first.firstJob ? `<div class="watch"><h3>Your first job</h3>
        <button class="line" data-line="${esc(first.firstJob.id)}"><span class="ref">${esc(line?.ref || first.firstJob.ref)}</span><span class="title">${esc(line?.title || first.firstJob.title)}</span>
        <span class="stage ${line ? esc(x.stage?.[1] || '') : 'wait'}">${esc(line ? x.stage?.[0] || line.stage : 'Waiting')}</span><span class="note">${esc(line ? [line.bot, line.note].filter(Boolean).join(': ') : 'Nobody has taken it yet')}</span></button>
        <p class="hint">${line?.bot ? `${esc(line.bot)} has it. Open it to read what the bot says and see its changes; this line follows it as it moves.` : first.crew.some((b) => !b.paused) ? 'A bot takes it within a minute. This line follows it as it moves.' : 'No bot is switched on to take it. Add one, or switch one on, from Crew.'}</p>
        <div class="acts"><button class="btn primary" data-act="first-close">Go to the map</button><button class="btn" data-act="open-job" data-id="${esc(first.firstJob.id)}">Open the job</button></div></div>` : ''
    body = `<section class="first-step"><h2>${first.firstJob ? 'The crew has your first job' : 'Give a first job'}</h2>
      <p class="lead">${first.firstJob ? 'On the map, the sign over the project\u2019s bay counts the job as it is built and checked, and the bot that has it stands in the bay. When it is done, its commits wait for you on a branch of their own: nothing is merged without your yes.' : 'Say what you want done, as you would to a person. The bot that leads the crew takes it and hands it on, unless you pick who does it. Start with something small, so you can see the whole way from job to commit.'}</p>
      ${noAi(x.setup)}
      ${watch ? `${watch}${first.steps.some((s) => s.id === 'phone' && s.state !== 'done') ? '<div class="acts"><button class="btn" data-act="first-open" data-step="phone">Pair a phone next</button></div>' : ''}` : `<form class="fields" data-part="first-job">
        <label class="stack">What should be done<input name="title" maxlength="180" required placeholder="Like “Add a README that says what this project is”" autocomplete="off"></label>
        <label class="stack">Details<textarea name="description" rows="4" placeholder="What done looks like, where to look, what not to touch"></textarea></label>
        <div class="two"><label class="stack">Project<select name="projectId">${opt('', 'None', '')}${first.projects.map((p, n) => opt(p.id, p.name, n === 0 ? p.id : '')).join('')}</select></label>
        <label class="stack">Who<select name="botId">${opt('', first.crew.length ? 'The lead decides' : 'Nobody yet', '')}${first.crew.map((b) => opt(b.id, `${b.name}${b.paused ? ' (off)' : ''}`, '')).join('')}</select></label></div>
        ${first.crew.length ? '' : note('warn', 'There is no bot to take a job yet. Go back a step and pick a crew first.')}
        <div class="acts"><button class="btn primary" type="submit" ${first.crew.length ? '' : 'disabled'}>Give the job</button>${skip('job')}</div>
      </form>`}
      ${stuck('If the job does not move', [
        'Nobody takes it after a few minutes: check in <b>Setup</b> that the AI the lead runs on is ready, and in <b>Crew</b> that the lead is switched on.',
        'A job waits in <b>Needs you</b> when a bot asks you something: answer the yellow card and it carries on.',
        'Open the job and its runs to read what the bot did and said. A run that ended badly says why.',
        'The work is on a branch of its own in your project, under <code>.botyard/worktrees/</code>; your own checkout is never touched.',
      ])}</section>`
  }
  return `<div class="first-run">${stepCard(first, at)}${body}</div>`
}

// ── projects ────────────────────────────────────────────────────────────────────────

/**
 * Add a project: a folder that is already on this computer, or a repository's address to copy here.
 * `bar` puts its button on a bar that stays at the foot of a sheet of its own.
 */
export function projectAddForm({ from = 'folder', error = null, bar = false } = {}) {
  return `<form class="fields project-add" data-part="project-add">
    <div class="seg" role="radiogroup" aria-label="Where the project is">
      <label><input type="radio" name="from" value="folder" ${from === 'folder' ? 'checked' : ''}><span>A folder on this computer</span></label>
      <label><input type="radio" name="from" value="repo" ${from === 'repo' ? 'checked' : ''}><span>A GitHub address</span></label>
    </div>
    <label class="stack from-folder" ${from === 'folder' ? '' : 'hidden'}>Folder<input name="folder" placeholder="~/projects/tea-shop" spellcheck="false" autocomplete="off"></label>
    <label class="stack from-repo" ${from === 'repo' ? '' : 'hidden'}>Address<input name="repo" placeholder="https://github.com/you/tea-shop" spellcheck="false" autocomplete="off">
      <span class="hint">It is copied into the <code>projects</code> folder inside Botyard's own folder. A private one needs GitHub signed in first, in Setup.</span></label>
    <label class="stack">Name<input name="name" maxlength="14" placeholder="Like “Tea Shop”" autocomplete="off">
      <span class="hint">One or two words, 14 characters at most: the name every page, the phone and the crew show. Left empty, it is made from the folder.</span></label>
    ${error?.canInit ? note('warn', `${esc(error.message)}. <button class="link" type="button" data-act="project-init">Start git in that folder and add it</button>`) : ''}
    <div class="acts ${bar ? 'form-bar' : ''}"><button class="btn primary" type="submit">Add the project</button></div>
  </form>`
}

/** A project's own settings: its name, its folder, and putting it away. */
export function projectEditScreen(p, { error = null } = {}) {
  const main = p.folders.find((f) => f.primary) || p.folders[0]
  return `<form class="fields" data-part="project-rename"><section class="form-sec"><h3>Name</h3>
      <label class="stack">Project name<input name="name" value="${esc(p.name)}" maxlength="${Math.max(14, String(p.name || '').length)}" required autocomplete="off" title="One or two words, 14 characters at most">
        <span class="hint">One or two words, 14 characters at most.</span></label>
      <div class="acts"><button class="btn primary" type="submit">Save the name</button></div></section></form>
    <form class="fields" data-part="project-move"><section class="form-sec"><h3>Folder</h3>
      <label class="stack">Folder<input name="folder" value="${esc(main?.folder || '')}" required spellcheck="false" autocomplete="off" placeholder="~/projects/tea-shop">
        <span class="hint">Where its code is on this computer. New jobs branch from here; jobs already going stay where they are.</span></label>
      ${error?.canInit ? note('warn', `${esc(error.message)}. <button class="link" type="button" data-act="project-move-init">Start git in that folder and use it</button>`) : ''}
      <div class="acts"><button class="btn" type="submit">Use this folder</button></div></section></form>
    <section class="form-sec danger-sec"><h3>${p.archived ? 'Bring it back' : 'Archive'}</h3>
      <p class="hint">${p.archived ? 'It is archived: off the map and out of every list. Its jobs and folder are as you left them.' : 'Takes it off the map and out of every list. Nothing is deleted: its jobs, history and folder stay, and it can be brought back from Setup.'}</p>
      <div class="acts">${p.archived ? `<button class="btn primary" data-act="project-restore" data-id="${esc(p.id)}">Bring ${esc(p.name)} back</button>` : `<button class="btn danger" data-act="project-archive" data-id="${esc(p.id)}">Archive ${esc(p.name)}…</button>`}</div>
    </section>`
}

// ── a repository that waits for the owner's yes ─────────────────────────────────

/** On the project's page: each folder Botyard runs no git in, why, and the way to look at it. (data-project opens a project's page.) */
export const repositoriesHtml = (p) => (p?.repositories || []).map((r) => `<div class="repo-waits">${note(r.state === 'waiting' ? 'warn' : 'bad', esc(r.words))}
    ${r.state === 'waiting' ? `<div class="acts"><button class="btn primary" data-act="repository" data-pid="${esc(p.id)}" data-folder="${esc(r.folderId)}" data-name="${esc(p.name)}">Look at the repository</button></div>` : ''}</div>`).join('')

const setting = (row) => `<li class="part"><div class="what"><code>${esc(row.value || row.file)}</code><span>${esc(row.name)}${row.when ? `, ${esc(row.when)}` : ''}</span>${row.value ? `<small>Set in ${esc(row.file)}</small>` : ''}</div></li>`

/** What a repository a run may have made would start, and the owner's yes to it (docs/projects.md). */
export function repositoryScreen(r, { busy = false } = {}) {
  if (!r) return '<p class="none">Reading…</p>'
  if (r.state === 'known' || r.state === 'none') return note('good', r.state === 'known' ? `Botyard runs git here: <code>${esc(r.git)}</code> is yours.` : 'There is no repository in this folder. Jobs go on in the folder itself.')
  if (r.state !== 'waiting') return note('bad', esc(r.words))
  const starts = r.programs.length + r.hooks.length
  const all = `${r.others.length} other setting${r.others.length === 1 ? '' : 's'}`
  return `<div class="repo-look"><section class="form-sec"><dl class="facts">
      <dt>Repository</dt><dd><code>${esc(r.git)}</code></dd>
      <dt>Project folder</dt><dd><code>${esc(r.folder)}</code></dd>
      <dt>Fetches from</dt><dd>${r.origin ? `<code>${esc(r.origin)}</code>` : 'Nowhere: it has no origin'}</dd></dl>
      <p class="hint">${esc(r.words)}</p>
      ${r.above ? note('warn', 'It is in a folder above the project\'s. Git in the project would use all of it.') : ''}</section>
    <section class="form-sec"><h3>What git would start here</h3>
      ${starts ? `<ul class="parts">${r.programs.map(setting).join('')}${r.hooks.map((h) => setting({ name: `Hook ${h.name}`, file: h.file })).join('')}</ul>` : '<p class="hint">Its settings name no program Botyard knows of, and it has no hooks.</p>'}
      ${r.others.length ? `<details class="details-fold"><summary>${all}</summary><ul class="parts">${r.others.map(setting).join('')}</ul></details>` : ''}
      ${r.more ? note('bad', 'More is set here than this page can show. It cannot be accepted like this: tidy up its settings on the computer, then look again.') : ''}
      ${r.unread.length ? note('bad', `Not every settings file could be read: ${r.unread.map((f) => `<code>${esc(f)}</code>`).join(', ')}. It cannot be accepted like this.`) : ''}</section>
    <section class="form-sec"><h3>Your yes</h3>
      <p class="hint">Accept it only if you know who made it. From then on Botyard makes job folders, lands, fetches and pushes here, as you, and git may start what is named above. If it is not yours, move the repository away: the project goes on without git.</p>
      ${r.works ? note('warn', `Not now: ${esc(r.works)} is in this folder and could still change the repository. Look again when that is over.`) : ''}
      <div class="acts"><button class="btn primary" data-act="repository-accept" ${busy || r.works || r.more || r.unread.length ? 'disabled' : ''}>Accept this repository</button><button class="btn" data-act="repository-again">Look again</button></div></section></div>`
}
