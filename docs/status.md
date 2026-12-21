# Status: what the crew is doing and where every project stands

Botyard's **Status** page is the one place to see how the yard stands: what the crew is doing now, where every
project stands (what is done, what is left and how much), whether everything Botyard depends on works, and what
happened that you did not start. The owner reads one screen on a phone or a PC. Everything on it is
read by script when the page opens. No bot writes a word of it at run time, and no number is ever typed in by
hand: a number the script cannot read shows "not measured" with the reason.

## Words

| Word | Means |
|---|---|
| **project** | One row. Its name is the project's name in the engine, in the owner's ranking (the map's order). |
| **DONE WHEN** | The checks that prove a project's goal, in its description in the engine (`GOAL`, `DONE WHEN`, `FIRST`, marked parts, read by `server/lib/goal.mjs`). The source of truth for what "done" means; each reader is handed its project's text. |
| **reader** | One script per project, kept in the readers folder. It prints one JSON object on stdout. Nothing else feeds the page. |
| **percent** | Items done over items in DONE WHEN, computed by the reader and never by the page. `percentHow` says how, in plain words ("133 of 152 judged rows met"). |
| **left** | What is still to do, each with its number ("judged rows not met, 19"). |
| **waits** | Who the next step waits on: the crew, you (the owner), or a ruling. |

## What the page shows

The first time the page is opened it asks for a quick answer (`GET /api/studio/status?quick=1`): the crew's part at
once, with the projects as they were last read, or none yet, under "Reading every project…". The readers then run
(at most once a minute) and the projects are swapped in. So whether everything works is never held back by a slow reader.
The phone app does the same (`GET /v1/status?quick=1`, then the full answer).

From the top:

- **Botyard now**: one line (working, standing still, or how many things need a fix) and the numbers: running now,
  up next, blocked, waiting for you, the last finished run. "Up next" and "Blocked" are the Work list's own tabs,
  counted in its unit (a piece of work), so the tile and the tab say one number; a project's "blocked" and the
  sentence "N pieces of work are blocked" use it too. "Waiting for you" is the number of cards
  the Needs you page shows, counted by the same rule as the bell (`server/lib/cards.mjs`).
- **In line to start**: the first jobs whose run waits its turn, in the order the engine starts them, each
  with its place ("2nd in line for Builder") and why. Left out when no job waits. Work, Up next has every one.
- **Projects**: one card per project, below.
- **What your own pages add**: sections from your own pages that say `"status": true` (below).
- **Does everything work**: Botyard's health checklist (the same checks as Setup), what needs a fix first.
- **Refused outside their lane this week**: the bots that tried what is not theirs to do (a push or a commit by a
  bot kept from it, a change on GitHub, a call that is the owner's), how often and what. Each was refused and
  nothing went out; left out when no bot was refused anything.
- **The crew**: what runs now, and each bot's last run, runs kept and failed in 24 hours, and jobs waiting.
- **While nobody was watching**: what bots, scripts and Botyard started in the last day, and your standing rules
  for cards.
- **The last seven days**: runs that finished well and jobs finished, a day.
- **Timers**: any switched off after failing, and how the last runs went.

Everything but the projects is read from Botyard's own store, its health checks and the timetable's state file
(`server/lib/status-crew.mjs`), and is the same on the PC and in the phone app (`GET /v1/status`). The waiting
jobs and the refusals are the engine's own answers (`server/engine/start-line.mjs`, `server/engine/refusals.mjs`),
passed on by `server/lib/line.mjs`.

A line over the cards counts the projects moving, with nothing open, blocked, stalled and past their ship date,
and names the next one to ship. Then one card per project being worked, in the owner's ranking, with:

- its name, one word for where it is (moving, nothing open, blocked, stalled) and its ship date with days left or late;
- **Heading to**: its GOAL, with DONE WHEN and FIRST folded under the card;
- the goal's percent and how it was computed, when a reader measures it;
- its pace, read from the engine's jobs: how many finished in the last 7 days and how long the open ones take at
  that pace. Open jobs are only what is planned so far, so the page never calls a project "on track" from jobs;
- the newest plan and how many of its jobs are done, and OPEN NOW as "In the way";
- its jobs: working now (with the bot), blocked (rounds included), next, finished lately, each opening the job;
- from its reader, if it has one: what is done, what is left, the single next step and who it waits on;
- when a job last moved, and when the goal was measured.

Quiet projects (Keep, Watch, Frozen, shelved, parked or finished) fold into "Quiet: N" under the cards, each with its care level and, at Watch, its check's last result; a Watch project whose check is red comes back as the first card (docs/care.md). A new project shows up by itself the moment it
is in the engine: the jobs, goal and ship date need no reader. The phone app shows the same (`GET /v1/status`). A project with no reader, or whose reader failed, stopped or printed nothing readable, shows
"not measured" with the reason, and is named under "No reader yet". The one exception: a project held at care level Keep or Frozen has no open goal, so with no reader its row reads 100% "Done, care: keep, no open goal" (a reader that failed is never covered this way). The cards stack, so the page reads on a phone
without scrolling sideways.

## The work mix

Under the line over the cards, the page shows how much of what the crew opened in the last days was a project's own
work, how much was the crew looking after itself (audits, improvement findings, digests, model grading, second reads,
notices, jobs in no project), and how much was looking for new work, with the most common kinds of upkeep. A check,
fix, ruling or answer that names another job counts as that job's kind, and a job in no project that opened project jobs
under itself (a plan of the next work) counts as work; a plan that opened none is upkeep (`server/lib/work-mix.mjs`).

A yard can hold the crew to it in `<config>/work-mix.json`:

```json
{ "upkeepShare": 0.1, "days": 7, "repeatLimit": 3, "huntPerDay": 4, "hunt": ["^Scout:"], "upkeep": ["^Tidy\\b"] }
```

- `upkeepShare`: while the crew's own upkeep is at this share of the jobs opened in `days` days, the engine refuses
  every new upkeep job from a bot or script (a 429). Project work, critical jobs, the steps that land finished work and
  the owner's own jobs are never refused. It holds from `minJobs` jobs (30) on.
- `repeatLimit`: the same work (the same title, whatever date, time, round or job number it carries) is opened at most
  this many times in the window, so a loop that keeps reopening what did not work stops.
- `huntPerDay` and `hunt`: jobs looking for new work (titles matching `hunt`) are held to this many a day.
- `work`: titles that are project work wherever they are filed (never refused by the share; the repeat limit still holds). A title that also matches `upkeep` stays upkeep.
- `kept`: upkeep titles the yard keeps whatever the share, such as its one daily audit or digest. They still count as upkeep in the mix; the share never refuses them, and the repeat limit still holds.

With no file nothing is refused; the page still shows the mix. A helper that stops on one of these refusals is told to
wait, not counted as failing (docs: the timetable in `server/lib/timetable.mjs`).

## Writing a reader

A project keeps its reader in its own repository as `.botyard/status.mjs` (or `.js`, `.py`), so a builder writes
and merges it like any other code. The readers folder, the yard's own `status` folder (`~/.botyard/status` by
default) or the folder named by `BOTYARD_STATUS_READERS`, can hold one too, and its file wins. One file per project, named after the project's name the way the engine names its
address: `Lamp` is `lamp.mjs`, `Garden Wall` is `garden-wall.mjs`. A `.mjs` or `.js` file runs with `node`, a
`.py` file with `python3`. Each is run with:

```
node ~/.botyard/status/lamp.mjs --project "Lamp" --done-when "DONE WHEN: (1) ... (2) ..."
```

and prints one JSON object:

```json
{
  "project": "Lamp",
  "headline": "19 of 152 judged rows not met",
  "done": ["First load within both size limits"],
  "left": [{ "what": "judged rows not met", "number": 19 }],
  "percent": 88,
  "percentHow": "133 of 152 judged rows met",
  "nextStep": "Fix the 19 failing rows",
  "waits": "crew",
  "updated": "2026-12-01T09:00:00Z"
}
```

Every field but `project` may be left out: the page then says what is missing. A reader reads a product's own
measured files (its release report, its scorecard, its store listing) and never guesses: read the file, count what
it says, and print the count. A reader is stopped after 20 seconds; a reader that is slow, fails or prints no JSON
leaves its row "not measured" with the reason. A reader that exits with any status but 0 did not finish its read:
whatever it printed on the way out is refused, so a failed read can never show as progress.

Readers are looked for in the readers folder, then in `studio/status-readers/` (the readers this repository ships, one per
project, sharing `_kit.mjs`: parts that are measured or "not measured" with a reason, the percent being the mean of the
measured ones), then in the project's own `.botyard/status.mjs`. Suites too slow for a page (`_refresh.mjs`) run detached
and leave their counts in `status-results/` in the yard; a reader whose count is missing or old says "not measured" and
starts a new run. Botyard runs whatever readers it finds and renders them.

## Adding your own sections

A page of your own (see "Pages of your own" in `studio/docs/how-botyard-works.md`) can add sections to the
Status page instead of having a screen of its own. Put `"status": true` in its `page.json`, with a `"server"`
file that answers `GET /status` with `{ "blocks": [...] }` in the phone's view format (`src/ownView.ts`). The
page needs no script and gets no entry on the rail or the phone; its old address opens the Status page. A page
whose server fails or takes over eight seconds adds one line saying so, and the rest of the page is shown.
