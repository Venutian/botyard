# Botyard's design system

One look for every page. This file says what the look is, where it lives in the code, and the rules a
new page follows so that it does not drift from the others.

The code is in `src/ui/system/` (the system) and `src/ui/pages/` (each page's own styles):

| File | What it holds |
|---|---|
| `system/tokens.css` | Every colour, size, radius and shadow, by day and by night |
| `system/base.css` | The window, plain text, links, focus, scrolling |
| `system/controls.css` | Button, tabs, chip, count, dot, face, field, switch, key cap, fold |
| `system/patterns.css` | The sheet, section headings, rows, tables, cards, facts, figures, bars, the three states of a list |
| `system/shell.css` | The frame: top bar, rail, sheets, roster, yard controls, and the narrow (phone) layout |
| `system/yard-labels.css` | The words on the yard: bay signs, bot names |
| `pages/*.css` | One file per page: only what that page has and no other page has |

## The look

Botyard is a yard where bots build things. Its controls borrow from yard wayfinding: a signage face
for names and numbers, a plain face for reading, flat calm surfaces with hairline edges, and colour
kept for meaning. The yard itself is the one loud thing on the screen; everything round it is quiet.

**Type.** Two faces, both from npm (`@fontsource`):

- `--font-head` Barlow Semi Condensed 600: page titles, section headings, names, job codes, big numbers.
- `--font-body` IBM Plex Sans 400/500/600: everything that is read, and every control.
- `--font-mono` IBM Plex Mono: code, paths, commands. Nothing else.

Sizes are tokens (`--t-caption` 12, `--t-small` 13, `--t-body` 14, `--t-lead` 16, `--t-h3` 18,
`--t-h2` 22, `--t-h1` 28, `--t-figure` 34). Text is sentence case. No capitals for labels, no letter
spacing on small text, no text smaller than 11px.

**Colour.** Named by what it is for, never by its hue in a page's own CSS:

- Surfaces: `--bg` (the frame), `--surface` (a sheet), `--raise` (a card, a field), `--sunk` (a well, a hover).
- Lines: `--line` (hairline), `--line-strong` (a stronger rule), `--field` (the edge of a field or a switch: 3:1 on its ground).
- Text: `--text`, `--muted`, `--dim`.
- `--accent`: links, the focus ring, what is picked.
- `--go`: the owner's yellow. It marks **what waits for you** and **the one main action** of a page. Nothing else is yellow.
- State: `--green` working or done well, `--blue` being checked, `--amber` waits or is slow, `--red` stopped or failed.
  Each has a `-soft` ground and a `-paint` fill.
- `--bot` / `--bot-ink`: a bot's own colour, set on the element that shows the bot. Worn small: a face, a dot, a rule down a row.

Day and night are the same tokens with other values. A page never writes a hex code.

**Space and shape.** A 4px step (`--s-1` … `--s-12`). Corners: 4 key caps, 7 controls, 10 cards, 14 sheets.
Edges are 1px. Shadows are three steps (`--shadow-1` a card, `-2` a popover, `-3` a sheet).

## The frame

- **Top bar**: the mark, one sentence on what the crew is doing, then pace, PC load, AI usage, New job.
- **Rail**: every page, in groups (Yard; Now; Bots; Studio; System; Yours). Under 1180px it keeps its icons.
- **Home**: the yard. The crew map and Engram are pages that stand where the yard stands.
- **Sheets**: a page opens as a sheet over the home. A list beside the yard is 440px; the page of what was
  picked opens beside it; a wide page fills the well. A sheet that leaves no home to see shades it, and the
  yard is not drawn under it.
- **Narrow window (760px and under)**: no rail and no yard. A bar of five along the bottom (Home, Needs you,
  Work, Chats, More), the manager's home, and every sheet full-screen.

## The parts, and when to use each

| Part | Class | Use it for |
|---|---|---|
| Button | `.btn`, `.btn.primary`, `.btn.ghost`, `.btn.danger`, `.btn.icon`, `.btn.small` | One `.primary` per page or card. `.ghost` for a row of small actions. An icon button always has `aria-label` |
| Link button | `button.link` | An action inside a sentence |
| Tabs | `.seg` with `aria-pressed` buttons | Switching what one page shows |
| Chip | `.chip` / `.state` / `.stage` + `go`, `look`, `warn`, `bad`, `yours`, or none | A state in a word. The colour says the kind, the word says the state |
| Count | `.count`, `.count.yours` | How many, beside a name |
| Dot | `.dot` + `go`, `look`, `warn`, `bad` | A state with no room for a word; always with a title or beside the word |
| Face | `.face` (from `botFace()` / `_face()`) | A bot, wherever it is named |
| Field | `input`, `textarea`, `select`, `label.stack`, `.fields`, `.hint` | Forms. The name over the field, the hint under it |
| Setting row | `.row` with `.label` | One setting on a line: what it is left, its control right |
| Switch | `input.toggle` | On or off |
| Key cap | `kbd` | A key |
| Fold | `details` / `summary` | More, on request |
| Card | `.card` | One thing with a few facts and its own actions |
| Job row | `.line` in `.row` | A job in a list |
| Table | `table.grid` in `.grid-wrap`; cells `.n` number, `.t` time; rows `tr.go-row` | Anything with columns |
| Facts | `dl.facts` | A name and its value |
| Figure | `.tile`, in a `.tiles` row | One number that matters, and what it counts |
| Pills | `.pills` > `button.pill` with `aria-pressed` | Filters that can be on or off, each with a count |
| Banner | `.banner` + `yours`, `bad`, `warn`, `good` | One thing the page must say before anything else |
| Page bar | `.page-bar` | Top of a body: what was read and when on the left, the page's own actions on the right |
| Meta | `.meta` | Small facts about one thing, side by side |
| Bar | `.bar-track` > `.bar-fill` | How far along |
| Said | `.said` | Text a bot or the owner wrote (markdown) |
| Empty | `p.none` | Nothing here: one plain line, and what to do if there is something to do |
| Loading | `.skeleton` | Still reading |
| Error | `p.none.err` | Could not read: what happened, and what to try |
| Popover | `.pop` | A small sheet under the button that opened it |

Some parts are kept beside the page they were first built for. Use them from there; do not draw a second one:

| Part | Class | Where | Use it for |
|---|---|---|---|
| Choice card | `.choice-card` (a label round a radio) | `shape.css` | A choice of one where each option needs a sentence |
| Status list | `ul.parts` > `.part` | `shape.css` | Parts of a system, each with one line and a state chip |
| Form section, save bar | `.form-sec`, `.save-bar` | `shape.css` | A long form in sections, with its Save always in reach |
| Pick row | `.pick-list` > `.pick-row` | `shape.css` | A grid of things to start from |
| Template card | `.tpl-list` > `.tpl-card` (from `templateCard()`) | `pages/templates.css` | A ready-made bot to add in one click: its face, what it does, its first message as a chat bubble, what it works better with |
| Priority mark | `i.prio` + `critical`, `high`, `low` (from `prioMark()`) | `start-line.css` | A job's priority in a row, before its title. Never for medium, never on finished work |
| Priority control | `.sl-prio` (from `prioritySeg()`) | `start-line.css` | The four priorities as one `.seg`; a click sets it. One on a page |
| Text to copy | `[data-copy-box]` > `pre > code[data-copy-text]` + `button[data-copy]` | `mcp-section.css`, `start-line-acts.js` | A command or a settings snippet the owner pastes elsewhere |
| Folded rest | `details.chat-rest` (from `chatList()`) | `pages/chat.css` | The rows of a list that have nothing in them yet, under one line that counts them |
| Flow | `.flow` | `tracks.css` | Steps in order, as boxes with arrows that wrap |
| Timeline | `.timeline` > `.tl-step` | `tracks.css` | What happened, step by step, with who, when and how long |
| Legend | `.legend` > `.swatch` | `tracks.css` | What the colours of a bar or a picture mean |
| Dialog | `.mk-sheet` > `.mk-frame`, `.mk-head` | `marks.css` | Something that must be finished or closed before going on |
| View blocks | `.vb-*` (drawn by `view-blocks.js`) | `status.css` | Sections sent as data: tiles, bars, charts, rows, tables |
| Run feed | `.run-feed` (drawn by `run-feed.js`) | `pages/crew.css` | What a bot did, step by step, like its own transcript |
| Job summary | `.job-summary` | `pages/work.css` | What was done and where it stands, in two sentences |

## Rules for a page

1. **Say what it is, what needs the owner, what is moving, in that order.** The title and one line under it;
   then anything that waits for the owner; then the rest.
2. **One main action.** One `.btn.primary` in view. The rest are plain or ghost.
3. **Use the parts.** If a page needs something the table above does not have, add it to the system, not to the page.
4. **Colour means state.** Do not tint a row, a card or a heading for decoration. A bot's colour is a face, a dot or a 3px rule.
5. **Every list has four states**: here it is, still reading (`.skeleton`), nothing here (`.none`), could not read (`.none.err`).
6. **It works in a narrow column.** A sheet's body is a container named `sheet`: use `@container sheet (max-width: …)`,
   not the window's width, to restack. Nothing scrolls sideways except a table inside `.grid-wrap`.
7. **Keyboard and reader.** Everything clickable is a `button` or an `a`. Focus is always visible. A state shown by
   colour is also said in words. Text is at least 4.5:1 on its ground.
8. **Copy is plain.** Say what a thing is. Sentence case. No taglines, no exclamation marks, no "simply".
   A button says what happens when it is pressed.
9. **Motion answers the hand.** A sheet slides in once; a page swap fades. Nothing moves by itself outside the yard,
   and everything respects `prefers-reduced-motion`.
10. **One fact, one answer.** A count or a state shown on two pages comes from one place on the server, never worked
   out again on a page: who is working (`server/lib/manager.mjs`), the cards that wait for the owner (`waitingCount`
   in `server/lib/cards.mjs`), a waiting job's place (the engine's start line), work that is blocked (the Work list's
   Blocked tab, `workCounts`: the Status tile, a project's line and the "N pieces of work are blocked" sentence all
   say that number). A bot with no run going is never said to be working: its job reads "Holds", and its light is
   amber (its lamp in the yard, a ring on the crew bar), never green. What a bot is on is worded in one file, `src/ui/bot-words.js` (`botDoing`: four lengths from the same
   facts), for the crew bar, the yard's name tags, the manager's home, a project's Here now and the chat's head.
11. **A cut is at a word and is marked.** Words the owner reads are shown whole where there is room. A text that
   must be cut ends at the end of a word with "…", never mid-word and unmarked; a list of paths is a list under the
   sentence, not part of it; a path under the home folder is written with `~` (`homeShort` in `server/lib/home.mjs`).

## The yard

The yard is the home and the one place with life in it: bots walk and work, bays glow, clouds and fireflies
drift. It is capped at 30 frames a second, backs off when idle, and has a Motion setting (yard settings).
It is drawn only while some of it can be seen. Its colours by day and by night match the frame's.
