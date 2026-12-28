# Tracks: the way a job moves, kept as data

A **track** is a saved way for work to move through the yard: who starts, what is checked, where a
failed check sends the work back, where the owner is asked, and when the work counts as finished.
Before tracks, that knowledge lived in the crew's scripts and in the lead bot's instructions, so a
missed rule cost a whole job. With a track, the engine runs the rule.

## Words

| Word | Meaning |
|---|---|
| **track** | A saved flow: steps and the lines between them. Versioned, kept in the store, one set per studio. |
| **step** | One piece of a track. Four kinds, below. |
| **line** | An arrow from one step to the next, taken on a pass, a fail, or always. |
| **back-line** | A line to an earlier step, taken when a check fails. It carries the findings and has a round limit. |
| **request** | The job the owner or the lead asked for. Every trip belongs to one request. |
| **trip** | One run of a track for a request. It can be paused, resumed and rerun from a step. |
| **snapshot** | What a step left when it finished (files, a verdict, numbers, its cost), kept for good. |
| **gate** | A step where the trip waits for the owner. |

"Routines" stays the word for work that starts on a timetable. A routine may start a request whose
work then moves along a track.

## Step kinds

- **bot** — a role does the work: the step names a bot (its instructions, model, skills and
  connectors come with it) and the words for this step. The engine makes a job for it under the
  request, wakes the bot, and reads the result when the job closes.
- **script** — a plain command, no AI: tests, a lint, a size check, a merge. Used wherever a script
  will do. Exit code 0 is a pass; the script may also write a small JSON result (verdict, numbers,
  files) to the file named in `BOTYARD_STEP_OUT`.
- **gate** — the owner decides. The trip waits until the owner approves, sends the work back to a
  step with a note, or adds context and reruns a step. The gate also shows as a card in Needs you.
- **track** — runs another saved track as one step and takes its result.

## What a step needs and leaves

Each step says what it **needs** (names such as `brief`, `commit`, `findings`) and what it
**leaves** (`commit`, `verdict`, `report`, `tests`). The engine starts a step when every name it
needs is there, from the request or from an earlier step's snapshot, and keeps what it left as that
step's snapshot. A later step reads the newest value of each name.

## Lines, rounds and endings

- A line goes `from` one step `to` another, `on` pass, fail or always.
- A **back-line** goes to an earlier step on a fail. It hands over the failing step's findings,
  and has `rounds`: how many times it may be taken in one trip. When the earlier step makes the work (it
  leaves a `commit`), the work goes back to the job that step was built on: the same bot, branch and
  folder, with the findings written on it, so a bot whose tool keeps sessions carries on where it was. A
  new job is made only when that job is gone, was cancelled, or the round must start from another commit.
- A request starts from the commit it is handed (`base`), else the one its job was made with, else the one its brief
  names ("Start from commit 43a1b9d1"). With none it is cut from the main line.
- **A check blocks only with proof.** A check step's FAIL holds only when one of its blocking items
  carries a failing test or the command it ran and what that printed (`engine/findings.mjs`, the same rule
  as `crew/findings.py`). A FAIL that proves nothing is read as notes: the step passes, and the notes are
  kept with its try (`notes`) for the next brief. Past its rounds the trip takes its
  `then` step instead, which must be a gate or a ruling step (a bot asked to decide).
- **A track cannot end on a fail with nothing after it.** Every step that can fail has a fail line;
  a track that breaks this is refused when it is saved.
- A trip ends when a step passes and has no line out. A step's fail that finds no line (it cannot,
  by the rule above) would stop the trip as **stuck**, never as done.

## Requests and "finished"

A request says which project and which track. It is **finished only when its change is in the
project's main branch**: when the last step passes, the engine looks for the commit the trip left
(`commit`) in the main branch of the project's repo. Until it is there the request shows
**done, not in main** and the engine looks again on every turn. A track that delivers no change (a
report, a ruling) says `delivers: "nothing"` and finishes with its last step.

Cost is added up per request: every bot step's run cost (all rounds, all reruns) and any cost a
script reports, so the Work sheet can show what a request cost from start to main.

## Nothing lands without its passes

The step that merges into main (the `land.mjs` tool) has its own guard, whatever lines led to it. It
refuses the work when:

- **a check did not pass**: a check step's newest try on this work failed, or never ran;
- **a ruling said no**: FAIL or STOP. ASK OWNER counts as a no until the owner said yes at the gate;
- **the public will see the work and it has no scored review**: no passed try of the review step with
  its row in the `reviews` table.

A refusal is a failed try of the land step with the reason, and a state of the trip (`refusal`, shown on
the trip's page and the Work sheet). It never becomes a card for the owner. What happens next:

- Public work with no score goes to the track's review step, which **starts by itself**: the reviewer
  gets the job and is woken. Nobody presses anything.
- Anything else goes to the ruling step with the reason. A track with no ruling step is stuck, with the
  reason. A step is tried at most five times, as everywhere.

**The one way past is a waiver**, and only a ruling can give one: its verdict passes and carries a line
of its own, `WAIVER: what is waived and why`. A waiver covers the checks. It covers the scored review
only when it names it ("the review"). An owner's note on a rerun is not a waiver; an owner's yes at the
gate counts only together with the ruling's own WAIVER line. A waiver the work lands on is kept with the
trip (`waivers`: who, the reason, what was waived), on the land step's try, and in the activity log.

## Pause, resume, rerun

- **Pause** stops new steps from starting; a step already working finishes and its snapshot is kept.
- **Resume** goes on from where it stopped.
- **Rerun from a step** keeps every snapshot before that step and runs it again (and what follows).
  A late failure does not pay for the early steps again. The owner can add context to the rerun.
- **Replay a request** (`POST /api/requests/<request or job code>/replay` with `{ "step": "…", "note": "…" }`)
  is the same rerun, named by the request: its newest trip runs again from that step, whether it failed,
  is stuck or was stopped. Stopping a trip lets go of the step at work but keeps what every ended step
  left, so a replay never runs the steps before it again.

## Steps that survive a restart

The engine keeps each try of each step in the store, so an engine that stops in the middle of a job goes
on from the last step that ended when it starts again; nothing before it runs again. Three things make
that safe (`engine/journal.mjs`):

- **The step journal** (`step_journal`): every change of a try is a line, with what went in when it
  started, what came out when it ended, the try (round), the attempt and the time. A start of the engine
  writes a `resumed` line for each trip still moving, and a replay writes `replayed` with who and the note.
  Read it at `GET /api/trips/<id>/journal`.
- **Retry rules.** Each kind of step has a rule: how many attempts, the first wait (`backoffSec`), how
  much longer each wait is (`factor`), and which failures it covers (`on`): `error` (the step never got to
  answer: its script's keeper died with no result, as on a restart of the PC), `timeout` (also a step that
  ran out of time), or `fail` (any failure, for a flaky step). A retry is the same round, so it does not
  use up the step's five tries, and it is tried before any fail line is taken. A gate is never retried.

  | Kind | Attempts | First wait | On |
  |---|---|---|---|
  | script | 2 | 30 s | error |
  | bot, track | 1 | | |

  A track changes them for a kind (`"retry": { "script": { "attempts": 3, "backoffSec": 30, "factor": 2 } }`)
  or for one step (`"retry": { "attempts": 1 }` on the step). The built-in crew and release tracks give
  scripts three attempts.
- **Idempotency keys** (`effects`). A step's side effects are kept under a key made from its try: the job a
  bot step makes, the round written on a job sent back, the start of a script, the owner's card at a gate,
  an inner trip. A try started again after a restart finds its key and does not have the effect twice. A
  script is started at most once a try: its start is kept before its keeper is. Scripts get the key as
  `BOTYARD_STEP_KEY`, and keep their own side effects in the trip's file named by `BOTYARD_EFFECTS` with
  `once(name, work)` from `track-tools/release-lib.mjs`: the release scripts upload a bundle, release to a
  track and send for review once each, and the engine takes what they kept into `effects` when the step
  ends. `land.mjs` merges nothing that is already in main.

## Store

Seven tables, each row with its whole object kept as JSON next to the columns that are searched:

| Table | One row is | Key columns |
|---|---|---|
| `tracks` | a saved track (its newest version number) | id, company, key, title, status |
| `track_versions` | one saved version: steps, lines, `delivers` | id, track, version |
| `requests` | a job asked for, on a track | id, company, project, job, track, status, cost |
| `trips` | one run of a track version for a request | id, request, track, version, status, parent trip and step |
| `trip_steps` | one try of one step in a trip: its inputs, its snapshot, its job, its cost | id, trip, step, try, status |
| `step_journal` | one change of one try: queued, started, passed, failed, retried, dropped, resumed, replayed | id, trip, try row, step, event, try, attempt, time |
| `effects` | a side effect a step had, under its idempotency key, and what it left | key, trip, try row, kind |

## Built in

- **sample-check** — a script counts what is in the folder, then the owner looks. No bot, no key: the
  demo yard runs it on start.
- **build-check-land** — the crew's way. A brief check (the request's words, with the sections the
  studio asks for; a lead bot writes the brief when they are missing), a build, the tests, a check by
  another bot, back to the builder with the findings when a check fails (two rounds), a ruling when the
  rounds are used (a ruling that passes the brief itself, with no commit named, starts the build), the
  owner only when the ruling asks (a spend, deleting unmerged work, a final store release, final art, a
  sign-in), an optional look at the whole change before it lands (`land_review`: `owner` or
  `ruler`, see [diff review](diff-review.md)), and the landing in main, or a pull request ([issue to PR](issue-to-pr.md)). Its bots
  are named by role: `$builder`, `$checker` and `$lead` are inputs, which a studio fills once as the
  track's **defaults** (saved as its own copy) or a request names. A request may give `test_command`.
- **release-app** — a product's release to the stores: build, listing, art and score by bots, the
  store checks, upload to testing, the owner's gate, send for review and watch it. See
  [launch](launch.md#the-release-track).

A bot step's job ends with a line `TRACK STEP: <trip>/<step>/<try>`, so the crew's own scripts can
leave such a job to its track. A bot leaves its results as documents on its job, or as `NAME: value`
lines at the end of its last comment (`COMMIT: …`, `VERDICT: PASS`, `OUTCOME: MET`). A build that names
no commit leaves the head of its own branch when it moved.

A bot step fails when its bot's last run ended well six hours ago and the job is still open. It is left alone
while the job has a card waiting for you, or its bot is waiting for something it started (for up to three days);
after such a wait the six hours count from when the engine last saw it.

Script steps may call the tools in `studio/server/engine/track-tools/` through `$BOTYARD_TRACK_TOOLS`:
`brief.mjs [SECTION …]`, `tests.mjs` (the request's test command on the work; a failure main has by itself is not
sent back) and `land.mjs` (merge into main only after the repo's release check and the
test command pass on the merged tree, apart from the project's folder; nothing is pushed). A script
step is told the request's values as `BOTYARD_IN_<NAME>`, and `BOTYARD_PROJECT_FOLDER`, `BOTYARD_MAIN`,
`BOTYARD_REQUEST_TITLE`, and writes its result as JSON to `BOTYARD_STEP_OUT`.

A script that fails for a reason not in the work leaves `"wait": { "why": "folder", "files": [...] }` beside
`"verdict": "fail"`. The engine then tries the step again later as the same round and takes no fail line; when its
waits are used up, the failure goes to the ruling step, not the builder. `land.mjs` does this when the project's
folder is in the way or its repository waits for your yes, and it does not send work back for tests that main fails by itself ([landing](landing.md)).

## How today's crew maps onto a track

| Today | On a track |
|---|---|
| The lead writes a brief and starts a builder | a bot step `brief` (the lead) that leaves `brief`, then a bot step `build` |
| Tests, lint, size checks run by scripts | script steps that need `commit` and leave a verdict |
| A second bot checks the build | a bot step `check` (another bot) that leaves a verdict |
| A failed check gets a fix job | the back-line from `check` to `build`, with the findings, up to its rounds |
| Past the rounds, the lead or a judge decides | the back-line's `then`: a ruling step or a gate |
| A passed job is merged by a script | a script step `land` that leaves the `commit` in main |
| "Done, not in main" found later by a sweep | the engine refuses to call the request finished until the commit is in main |
| An owner card for the always-ask list | a gate step |

## Left out on purpose

- **Editing a track on the page.** The first view draws the track and is read-only; tracks are
  saved through the API and from files. Editing on the page comes later.
- **Steps in parallel inside one trip.** Steps run one after another; two requests run side by side.
- **Conditions written as code on lines.** A line is taken on pass, fail or always, nothing more.
- **Timers inside a track.** Starting work on a timetable stays with routines.
- **Moving every crew rule at once.** A project moves onto a track when it is ready; the others go on
  as before.

## Limits that keep work from going round

- **Five tries a step.** However many lines send work back to a step, a trip tries it at most five times
  (`maxTries` on a track sets another number). Past that the trip is stuck, and its request's job is blocked
  once with the reason, for a person to decide.
- **One request a goal.** A request for a goal that already has a request moving in the same project is
  refused, and the refusal names the one that carries it. A track is never started on one of its own steps.
- **No job left open.** On every turn, a round that ended has its job closed with why; a stuck request's
  job is blocked once; a stopped one is closed.
