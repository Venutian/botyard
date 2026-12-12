/**
 * Setup's part on Botyard's MCP server (server/lib/mcp-setup.mjs): what it is in one line, the text that connects
 * each kind of tool with this copy's own path in it and a button that copies it, the tools it offers, and whether
 * it has been used. Read and copy only: nothing here changes anything. The copy button and the tabs answer their
 * own clicks (start-line-acts.js, which also brings the styles).
 */
const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

function ago(iso, now = Date.now()) {
  const ms = now - Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const min = Math.round(ms / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`
  return `${Math.round(min / 1440)} days ago`
}
const times = (n) => (n === 1 ? 'once' : `${n} times`)

/** "Used 14 times, 6 this week, last 2 h ago", "Not used yet", or that this engine cannot tell. */
export function usedLine(used, now = Date.now()) {
  if (!used) return { chip: ['', 'Not counted'], text: 'The engine that is running does not count calls yet. Restart Botyard to see whether a tool uses this.' }
  if (used.times) return { chip: ['go', 'Used'], text: `A tool has called it ${times(used.times)}${used.week !== used.times ? `, ${used.week ? times(used.week) : 'not'} in the last 7 days` : ''}${used.last ? `. Last ${ago(used.last, now)}` : ''}.` }
  if (used.calls) return { chip: ['go', 'Connected'], text: `A tool has connected and asked the engine ${times(used.calls)}${used.last ? `, last ${ago(used.last, now)}` : ''}.` }
  return { chip: ['', 'Not used yet'], text: 'No tool has called it. Connect one with the text below, then ask it “what is the crew doing?”.' }
}

export function mcpSection(d, now = Date.now()) {
  if (!d || !Array.isArray(d.ways)) return ''
  const used = usedLine(d.used, now)
  const ways = d.ways.map((w, i) => `<div class="mcp-way" data-panel="${esc(w.id)}" ${i ? 'hidden' : ''} data-copy-box>
        <p class="mcp-how"><span>${esc(w.how)}</span><button type="button" class="btn small" data-copy aria-label="Copy the text for ${esc(w.name)}">Copy</button></p>
        <pre class="mcp-text" tabindex="0"><code data-copy-text>${esc(w.text)}</code></pre>
      </div>`).join('')
  const tools = d.tools.map((t) => `<li class="part"><div class="what"><b><code>${esc(t.name)}</code></b><span>${esc(t.does)}</span></div>
      <span class="chip">${t.writes ? 'Adds' : 'Reads'}</span>
      <div class="do">${d.used ? `<small class="mcp-n">${t.times ? `${times(t.times)}${t.last ? `, last ${esc(ago(t.last, now))}` : ''}` : 'never'}</small>` : ''}</div></li>`).join('')
  return `<section class="part-group mcp" id="setup-mcp" data-picks>
      <h3>Use Botyard from another AI tool</h3>
      <p class="mcp-what">${esc(d.what)}</p>
      <p class="mcp-used"><span class="chip ${used.chip[0]}">${used.chip[1]}</span><span>${esc(used.text)}</span></p>
      ${d.found ? '' : `<p class="banner warn">The program is not where it should be: <code>${esc(d.script)}</code>. This copy of Botyard is not whole.</p>`}
      <div class="mcp-connect">
        <div class="seg" role="group" aria-label="Which tool to connect">${d.ways.map((w, i) => `<button type="button" aria-pressed="${!i}" data-pick="${esc(w.id)}">${esc(w.name)}</button>`).join('')}</div>
        ${ways}
      </div>
      <h4 class="mcp-over">The ${d.tools.length === 8 ? 'eight' : d.tools.length} tools it offers</h4>
      <ul class="parts mcp-tools">${tools}</ul>
      <p class="hint">${esc(d.cannot)}</p>
    </section>`
}
