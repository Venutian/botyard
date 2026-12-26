# How Botyard works

One page for someone who is about to change Botyard, or wants to know what is running on their
computer. Starting it and using it is in the [README](../README.md).

## One process, four parts

`npm start` runs `server/studio.mjs`. That one process holds:

| Part | Code | Listens on | Who may call it |
|---|---|---|---|
| The map: the built page and its API | `server/api.mjs`, `src/`, `dist/` | `PORT` (5274) | The page itself, on this computer |
| The engine: store, jobs, wake queue, routines | `server/engine/` | `BOTYARD_ENGINE_PORT` (3210), and under `/api` on the people port | This computer only: bots, helper scripts, the map's own server |
| The phone's door | `server/phone.mjs` | `BOTYARD_PHONE_PORT` (5288) | A paired phone, with its own key |
| The timetable: helper scripts on their times | `server/lib/timetable.mjs`, `crew/timetable.json` | nothing | The map's timetable page |

Who answers a path under `/api` on the people port:

1. `/api/studio/setup` and `/api/studio/timetable`: `studio.mjs` itself (`lib/setup.mjs`, `lib/timetable.mjs`).
2. `/api/studio`, `/api/studio/...` and the map's own paths (`health`, `health/checks`,
   `health/check`, `state`): the map's API.
3. Anything else: the engine, and only when the call started on this computer. That means a loopback
   socket, no header a tunnel or proxy adds, and this computer's own name in `Host` and `Origin`.
   Everyone else is told nothing is there. The engine's own port asks the same (`lib/local-call.mjs`),
   and then who is calling: a run's pass, the owner key (the map's server, the phone's door) or the
   scripts key with the script's name (`engine/caller.mjs`). Only the owner answers a card.
   A key a card asks for is written to `keys/` by the map's server and never reaches the engine; it is
   refused through the outside link (`docs/digest.md`, Key cards).

The phone's door passes nothing on raw. Each thing a phone may ask is written out in `phone.mjs`.

## A job, from made to done

1. A job is made (on the map, in the phone app, by a routine, or by a bot through the API) and
   given to a bot. The engine puts a wake for that bot in its queue.
2. On its next turn (every five seconds) the engine starts the wake if the bot is on and has room.
   Waiting wakes start in order: your chats first, then by the job's priority, one step better for every
   half hour waited, oldest first among equals. `server/engine/start-line.mjs` says that order in words
   (`GET /api/companies/:id/start-line`): for each waiting run why it waits, its place among the ones waiting
   for the same room, and what is ahead of it. The job's page, the Work list, Status, the phone and the MCP
   server show those words; none of them works the order out again. The job's page sets a priority in one click.
   It makes the job its own folder and branch inside the project,
   `<project>/.botyard/worktrees/<job id>-<title>`, so no bot ever works in your own checkout.
3. The bot's AI tool is started in that folder by a small **keeper** process of its own. The keeper
   outlives the engine: restarting Botyard never stops a bot in the middle of its work, and the
   engine books the run when it comes back.
   Getting a run ready can take minutes on a busy computer. The keeper is known by its pid from the start, so
   a run is called lost only when its keeper is gone. A keeper starts no tool for a run that was cancelled or
   closed meanwhile, or whose temp folder is gone.
   On Linux the tool is started inside a boundary of its own (a systemd scope,
   `botyard-run-<run id>.scope`): whatever it starts stays inside however it detaches, and when the
   tool ends everything still there is stopped. See "A run's boundary" below.
   Each run also gets a temp folder of its own (`<tmp>/botyard-run-<job>-<random>`, its `TMPDIR`). It is removed
   when the run is booked, however it ended, or once a job the run detached has ended; a sweep every ten minutes
   removes any one a crash left, and any past two days. `node studio/tools/run-folders.mjs` says how many are there.
4. The run is told who and where it is through variables:

   | Variable | |
   |---|---|
   | `BOTYARD_API_URL` | The engine's address, without `/api` |
   | `BOTYARD_API_KEY` | The run's own pass. It stops working when the run ends |
   | `BOTYARD_RUN_ID`, `BOTYARD_JOB_ID`, `BOTYARD_BOT_ID`, `BOTYARD_ID` | This run, its job, its bot, the yard |

   With them the bot reads its job, comments, asks the owner a question, and closes the job through
   the engine's API. The skill that teaches a bot this is `crew/skills/botyard/`.
5. When the tool ends, the engine reads what it printed: the session to carry on next time, the
   tokens used, its last words, and whether it failed. That is the run's record.

Four kinds of tool can run a bot: Claude Code, Codex, Gemini (or any tool that speaks the Agent
Client Protocol) and OpenCode for free models. Which one, with which model and limits, is the bot's
own setting.
A bot on a paid AI moves to its backup before that AI's limit runs out, and waits for the reset when
none has room (`docs/limits.md`). A run the paid AI refuses for its limit anyway is booked `provider_quota` and
its job starts again by itself after the reset the message names (`engine/limit-refusal.mjs`).

## Where everything is kept

One folder, `$BOTYARD_HOME`, by default `~/.botyard`. Its name comes from one place per language,
`server/lib/home.mjs` and `crew/botyard_home.py`; nothing else writes a folder name out by hand.

| | |
|---|---|
| `studio.db` | The store (SQLite) |
| `repositories.json` | Which git folder each project folder uses, or that it has none. Botyard runs git only where this says so (see [projects.md](projects.md)) |
| `run-logs/` | Every run's output; the helpers' logs in `run-logs/timetable/` |
| `runs/`, `files/` | What runs leave behind; files attached to jobs |
| `crew/` | The yard's own copies of its bots' files, and the helpers' state |
| `keys/` | Keys pasted on the setup page, one file each, readable by the owner alone |
| `config/` | Paired phones, the door's settings (`phone.env`), limits, the away link |
| `projects/` | Projects added by a GitHub address |
| `agents/` | Status files other tools write to be listed in the phone app while they work (see [custom-agents.md](custom-agents.md)) |
| `pages/` | Pages of your own on the map, one folder each (see below). Not there until you make it |
| `tools/` | The yard's own tools for the Tools page, one folder each with a `tool.json` (see below). Not there until you make it |
| `tool-runs/` | What the Tools page ran: one folder a run, with its record, what it printed and what it made. The last 100 are kept |
| `launcher/` | The desktop launchers' own lock, pid and logs |

One store has one engine running bots: the service holds `engine.lock` in the home folder, and a
second Botyard started over the same home answers calls but starts no bot.

## The crew

A bot is two files: `<slug>.json` (name, role, who it answers to, which AI, model, limits, what it
may not do, how it looks on the map) and `<slug>.md` (its instructions). The tree ships one set, the
starter crew, in `crew/bots/`. A yard's own bots are the same two files in `$BOTYARD_HOME/crew/bots/`,
and win over the tree's. `crew/setup-bots.py` seeds the crew through the engine's API and never
writes over what was changed in Botyard since the last seed. No script and no page knows a bot by
name: they go by its `role` (`lead`, `builder`, `checker`, `reviewer`, ...). More in
[`CREW.md`](../../CREW.md).

## The timetable

`crew/timetable.json` lists every helper script: a name, what it is for, its command, and either
`every` (with `after` and `first`) or `at`, plus a time `limit`. A `keeper` entry is a small server
that is kept running. For every job the service guarantees:

- never two of itself at once, also across a restart (a pid file beside its log);
- a time limit, after which it is stopped;
- its output in `run-logs/timetable/<name>.log`, kept short;
- a failure shown on the map with the run's last line;
- a timer that fails tells once, then stops: the first failure after a good run is listed under
  "Needs you", and after `offAfter` failures in a row (10 unless the entry says; `0` means never)
  the timer is switched off, with since when and the last error, and listed once more. "Turn on
  again" in the helper list starts the count over. A keeper is never switched off: it waits longer
  before each restart, and is listed once when it keeps stopping within a minute of its start. The
  last notices are kept in `timetable-state.json` for any other program to read.

A yard adds helpers of its own without touching the tree: scripts in `$BOTYARD_HOME/crew/own/`,
listed in `$BOTYARD_HOME/crew/own/timetable.json` in the same shape, where `{own}` in a command is
that folder. An own job with the name of one of the tree's replaces it. An own job with a mistake
in it is left out, and said on the timetable page, on the health page and under "Needs you"; every
other helper runs. A helper is told
`BOTYARD_API_URL`, and uses no AI.

## A run's boundary

A bot's tool starts servers, headless browsers and workers, and some of them leave its process
group and outlive it. `engine/boundary.mjs` gives each run one place that holds all of it.

- **What stops.** The scope is a control group, so a program cannot leave it. When the tool exits,
  what it left gets a short grace (`endGraceSec`, 30 seconds) and is then stopped; a run cut at its
  time limit or cancelled is stopped at once. If the run's keeper itself was killed, the engine ends
  the scope on a later turn. A run's result says how many programs were still there.
- **Work meant to outlive the run.** Detaching (`setsid`, `nohup`, `&`) does not leave the scope: a heavy probe started
  that way is stopped with the run, waiters, block files and done file included. A job that must
  outlive its run is started with `botyard-detach CMD...` (`crew/detach.py`), which moves it into a scope of its own under
  the user manager; a crew's own heavy-job wrapper can do the same. The run then registers `botyard-wait` on the
  job's done file and ends; the wait wakes it.
  Such a job is ended after six hours of running. Time it waits in a queue does not count: a queue wrapper appends
  `queued <epoch seconds>` to the file named in `BOTYARD_DETACH_STATE` when it starts to wait and
  `running <epoch seconds>` when its command starts (no file or no line: running since it started). The engine's turn
  keeps this time from the files, so a restart changes nothing, and systemd ends any such job after 24 hours. Before ending, the run must see one unit running, not only queued waiters.
  The wait keeps the scope and pid of each detached job that can write its done file. When they have all gone and the
  file is still missing, the next wake pass (every minute) wakes the session with the reason, the job's exit code (a job
  that ends by itself leaves one in `<request>.exit`; none means it was stopped from outside) and its log, drops the
  wait, and adds a line to the crew's `dead-waits.jsonl`. A wait with no such job (`--not-mine`) is left to the slower scan.
- **What it may take.** Each run has its own memory limit (half the computer's memory unless set),
  swap limit (2 GB) and task limit (8192). A run that goes past its memory is stopped by the
  system; the rest of the computer is not slowed by it.
- **Browsers.** A run keeps at most eight browsers open; past that the oldest is closed.
- **Its sandbox** (`engine/sandbox.mjs`). With bubblewrap installed (Linux; free, in every distribution), every
  bot run is held in a sandbox, scope or not. The system is read-only. Your home is hidden: the run sees an empty,
  read-only home with only what it needs put back: its tool's program (read-only) and its tool's own settings and
  cache (`~/.claude` and a copy of `~/.claude.json` for Claude, as below, `$CODEX_HOME` for Codex and `~/.codex` only as below, `~/.local/share/opencode`
  and `~/.cache/opencode` for OpenCode, `~/.gemini` for Gemini), the folders on its PATH, the files its settings name,
  the crew folder, its own run folder and the scripts' key. It writes only the job's worktree and, in the repository's `.git`,
  what a commit needs: `objects`, `refs`, `logs` and the job's own folder under `worktrees`. The rest is read-only, because
  git outside the sandbox would run what it names: hooks, and the settings (`config`, `config.worktree`, `commondir`) that
  can name other hooks. So in a run git cannot delete a packed branch (an older git: any branch), pack or collect garbage, add a
  worktree, or check out a submodule for the first time. A run whose own folder is a plain checkout can
  write the top of `.git`, or it could not commit; there each of those names is held by itself, and an empty
  `config.worktree`, a `commondir` that says `.` and an empty `modules` are made in it and stay (git does the same with them).
  A small folder `commondir` that ignores itself is made at the top of the project too: when a run damages `.git/HEAD`, git
  outside stops there with an error, and does not take the project for a git folder and run what is in it. The same holds for every
  place the run may write that is a repository or its `.git` folder, for submodules, and for a worktree's `.git` file. None
  can be renamed aside and made anew. That goes for every repository that is there when the run starts, however deep, in its own
  folder and in each place you opened: a job with no project starts in the folder all projects are in. They are looked for
  first (at most 300,000 folders and a minute in each place, `engine/find-repositories.mjs`); what was not looked through, and what is more than
  bubblewrap can hold, is read-only as a whole, and the run's log says which. With hundreds of job folders, the ones used longest
  ago are read-only in the run or shown empty to it; nothing in them changes.
  A worktree in a second repository is made with `crew/repo-worktree.py`: the run asks its keeper for git's folder and makes the
  branch and the files itself (`engine/second-worktree.mjs`). To let a bot whose job is in one project work in another, list that
  project's folder in its settings, not only its `.git`. After a run the engine says on the job and in **Needs you** when a new repository is in an
  index, an unfinished rebase runs commands or a repository lost its `HEAD` (`engine/left-in-git.mjs`). Not covered: a repository the run makes itself and adds to the index (Botyard's
  own git, the Tools page's list too, is kept out of it, `server/lib/safe-git.mjs`; **your own plain `git status` there goes in and runs what its
  settings name**), one in a subfolder (it runs when git is used inside that subfolder), one made in a folder above a checkout whose `HEAD` the run removed, hooks kept in the
  project's own files, `exec` lines in a rebase a run left unfinished (`git rebase --continue` runs them), and a `.git` that is a link; the whole list, with what is open in a plain checkout, is in
  `DECISIONS.md` ("What a sandboxed run cannot leave for git outside to run, and what it still can"). A whole repository a run
  makes in a project folder that had none gets no git from Botyard until you accept it on the project's page
  (`server/engine/repositories.mjs`, [projects.md](projects.md)); your own git there runs what it names. It also writes its own temp folder, its tool's folders and
  the package caches (`~/.npm`, `~/.cache/pip`).
  Secret places stay hidden even inside a place that is shown: ssh and gpg keys, cloud and git credentials, browser
  profiles, the key ring; the ssh agent and the desktop session bus are not passed in. The keys folder (all but the
  scripts' own key) and the places you list read as empty. The run has its own process and message-queue namespaces,
  so it sees only its own programs. The network is open by default, since the models need it; a run whose wake says
  `network: "closed"`, or a bot or a track step set so, has none at all (not even the engine's API): that is for checks.
  gVisor (`runsc`), when installed and switched on, is added for runs with no network. Each layout is first tried
  with a dry start (`bwrap … true`), once per layout a day (`state/sandbox-probe.json`): a machine whose bubblewrap
  cannot build it (a mount it refuses, user namespaces switched off) runs the bot as before rather than failing it,
  and says so. A busy computer is not such a
  machine: a trial that does not answer is tried once more with three times the time. Nor is one where something on disk changed
  while the run got ready (another job's folder removed): after a refusal the layout is made again, and a different one is
  tried in its place. Only the same layout refused twice, with nothing changed around it, is one the machine cannot build,
  and only that refusal is kept. When there is still no answer, the layout has changed three times, or it is still refused
  after something it named was removed, the run is not
  started and says why. Each run's record says how it
  was held ("Sandboxed by bubblewrap: …", or "Not sandboxed: …" with why), and the health checklist has a **Run
  sandbox** row that says plainly when runs are not sandboxed. This is the system refusing, not a rule the bot is
  asked to follow.
  A Claude run cannot change what your own Claude Code does or runs: in `~/.claude` the settings, hooks, instructions,
  commands, agents, skills and plugins are read-only (an empty one is made where there is none), the shell snapshots and
  the other places Claude runs things from are the run's own, and `~/.claude.json` is a copy that is dropped when the run
  ends. When one of those is a link (dotfiles), the top of `~/.claude` is read-only for the run so the link cannot be
  replaced; renewing a desktop sign-in during such a run was not tried and may fail. The sign-in, sessions, memory and history are written as before, so a run can still say things to your next session
  through them (`DECISIONS.md`, "A sandboxed run cannot change your Claude Code", has the names and what stays open).
  A Codex bot with `ownSandbox: "engine"` (so it can commit in a worktree) is held by this sandbox alone. Its runs get
  the crew folder read-only, so the guards and the links to them cannot be changed or replaced; `crew/bot-writes` (where
  `botyard-wait` keeps its list of waits) and the folders its Codex settings name in `writable_roots` stay writable, and `config.toml` and the git settings in its Codex home are
  read-only. The folder that holds its sign-in stays writable, or Codex could not renew it.
  A Codex run gets `~/.codex`, your own Codex folder, only when its `CODEX_HOME` is that folder or is not set, or the
  `auth.json` there is a link into it. With a shared sign-in like that, the settings, instructions
  and programs in `~/.codex` are read-only in the run (`DECISIONS.md` has the names; an empty one is made where there is
  none), but not what Codex keeps there as it works when that folder is the bot's own `CODEX_HOME`, nor a new name that is
  not in the list. The folder check names the sign-in as a fault (and any of those names that is a link, since it cannot
  be held then). With a sign-in of the bot's own the run does not see `~/.codex`, and the folder check lists that sign-in
  only with `--gaps`.
- **Who its commits are signed as** (`engine/git-identity.mjs`). Every run gets its identity through its
  environment only: `GIT_AUTHOR_NAME`/`EMAIL` and `GIT_COMMITTER_NAME`/`EMAIL` are its bot's first name and the yard's
  address (`BOTYARD_GIT_NOREPLY`, else your own global `user.email`; a bot's own settings may name another). Git reads
  them before any config, so a run never needs `git config user.*`. A worktree shares its repository's `config` with
  the main checkout, so a run that set one there would change who everyone in that repository commits as, you
  included: in the sandbox that file is read-only, and a run without the sandbox has any `user.*` change it made put
  back when it ends (its log says so). A setting of a run's own goes with the command (`git -c name=value`); its
  worktree's config (`git config --worktree`) is read-only in the sandbox too. The health checklist's **Commit identity of the
  project repos** row names any project repo whose own `user.name` or `user.email` differs from the yard's (your
  global ones), with the commands that set it back.
- **How many at once.** `maxRuns` holds the whole crew to that many runs; a chat with the owner is
  never held by it. 0, the default, leaves only each bot's own limit.
- **Memory** (`engine/memory.mjs`, `engine/boundary.mjs`). Each run has its own memory and swap limit, and all runs
  together have one: every run is started in one slice (`botyard-runs.slice`), which is slowed above `all.memoryGb`
  (60% of the memory), has the run that grows ended above `all.memoryMaxGb` (75%), and may use `all.swapGb` of swap
  (half of it). The engine also reads the computer's memory every few seconds and starts no new run while it is
  short: less than 2 GB or 8% available, a swap that is nearly full with less than 15% available, or programs
  standing still on memory. The waiting runs start by themselves when there is room; a chat with the owner is never
  held. A swap that is merely full is not "short": the **Swap in use** row names who holds it and what frees it.
  `"memory": { "hold": false }` switches the hold off. Linux with systemd; elsewhere each run's own limits are all
  there is.
- **Budgets** (`engine/watch.mjs`). A wake does not start a run while its work is over budget: the paid
  AIs' tokens (input and output, cached input not counted) for the job, for the track request it is part
  of, and for the bot over the last `botHours`. Runs still going count as far as their logs go, so the
  stop does not wait for a long run to end. Free models are never held. At Sprint (the pace the token
  guard writes into `config/guard-state.json`) the bot limit is lifted, as Sprint lifts the weekly Claude
  cap; the job and track limits stay. The job says why once, the crew's health lists it, and it starts by
  itself when the reason is gone. The defaults are well above a heavy day; 0 turns a limit off.
- **Quiet runs.** A run is alive while its log grows or its programs use the processor. One with no sign
  of life for `quietMinutes` (45) is stopped and started again once on the same job, folder and session; a
  second quiet stop on the job within a day blocks the job with the reason, for the lead. 0 turns it off.
- **Runs that change nothing.** What each run left is measured when it ends: a commit, a new status, a
  document, a card, another job, a job started to outlive it. After `breaker.runs` (4) runs in a row that
  ended well and left none of these, with no news since, the job is blocked and says why; and a script's
  second note on a job its bot put aside starts no run at all. See [breaker.md](../../docs/breaker.md).
- **Cancelled jobs.** Cancelling a job stops the runs still going on it, except the run that cancelled it. A
  run that started before the cancel cannot change the job's status after it (the answer is 409), so a late
  report never opens work nobody wants. A person, or a bot in a run on another job, can still open it again.
- **The crew's scripts.** The links in the crew's folder are looked at every ten seconds: one that a run
  pointed at its job's folder, or that points at nothing, is put back on the checkout the service runs from,
  and the helpers that fell over it are tried again at once. See [crew-scripts.md](../../docs/crew-scripts.md).

Settings are in `config/runs.json` in Botyard's home, all optional:

```json
{ "memoryGb": 12, "swapGb": 2, "tasks": 8192, "browsers": 8, "endGraceSec": 30, "maxRuns": 0,
  "hide": ["~/private"], "hideFrom": { "opencode_local": ["~/notes/personal"] },
  "showTo": { "~/private": ["Name Of One Bot"] }, "bounded": true, "quietMinutes": 45,
  "budgets": { "job": 20000000, "track": 60000000, "bot": 50000000, "botHours": 24, "liftAt": ["sprint"] },
  "breaker": { "runs": 4, "skipRepeats": true },
  "all": { "memoryGb": 19, "memoryMaxGb": 24, "swapGb": 10 }, "memory": { "hold": true, "minFreeGb": 2 } }
```

`showTo` leaves a hidden place open to the bots named for it, by exact name: the one bot whose job
needs it. A key is never opened this way.

The sandbox is set in the same file, all optional:

```json
{ "sandbox": { "on": true, "home": "hide", "network": "open", "read": ["~/notes"], "write": ["~/shared-cache"],
  "gvisor": false, "sessionBus": false, "tools": { "gemini_local": { "sessionBus": true } } } }
```

`home: "read"` shows the whole home read-only (secrets still hidden) instead of hiding it. `read` and `write` put
places back for every run; `tools.<kind>` adds settings for one kind of tool. `sessionBus: true` passes the desktop
session bus in, which a tool that keeps its sign-in in the key ring needs; it opens every secret in the key ring to
that tool, so set it only for the kind that needs it. A bot's own settings may carry `sandbox` too, over these.
`on: false` switches the sandbox off. A track's script step runs as it is, unless it has `sandbox` of its own.

`"overlap"` in the same file sets the rule for two jobs that will change the same file (off by default: it only
counts what it would hold); [docs/overlap.md](../../docs/overlap.md) has the settings and the measurement behind them.

A bot's own settings may carry `limits` with the first five. Where there is no systemd (macOS,
Windows, a container) a run starts as before and the engine's sweep of leftover programs
(`engine/leftovers.mjs`) is the only clean-up; the run's result then says why it had no boundary.

## The record

Every change the engine makes is written down as it is made, with who made it. `engine/record.mjs`
reads those rows as one list and says for each what started it: the owner, a bot, a script, a helper
on the timetable, or the engine itself. A run's start is written with what woke it.

- `GET /api/companies/<id>/record?hours=24&unwatched=1&by=bot&limit=100` — newest first;
  `unwatched=1` leaves out what the owner did, which is the list to read after time away.
- `POST /api/companies/<id>/record` `{ "action": "mend", "what": "...", "by": "<script>", "job": "<code>" }`
  — a line a script adds. Only `mend`, `note` and the helper notices are taken from outside, so the
  record cannot be made to say a card was answered when it was not.

Rows are only added, never changed.

## Health

`lib/health.mjs` asks each part whether it works, instead of reading a setting that says it should:
the engine, the store (opened read only, one trivial query), the timetable (the age of its last
tick), the phone's door on this computer, the Cloudflare way where `config/edge.json` is (a request
to its address must reach the door's gate), the WireGuard way where it is set up, each AI tool the
Setup page knows, the free models (one answered in the last day), the run sandbox, the commit identity of
the project repos (none signs as someone other than the yard), disk space in the home folder, and
memory and swap (Linux). Each row is `ready`, `needs_setup` with a `fix` sentence, or `not_checked`:
set up, but not asked whether it works. Nothing is green that was not asked.

The rows are kept a minute: `GET /api/health/checks` reads them, `POST /api/health/check` asks every
part again (the Setup page's "Check again"), and the phone reads them at `GET /v1/health`.
`GET /api/health` keeps its fields and status 200, and adds `ready`: true only when the engine, the
store and the timetable are ready. It never waits more than half a second for that.

## The Pace control

A yard that has a throttle for its computer names the tool in `$BOTYARD_HOME/config/pc-load.json`,
`{ "tool": "/absolute/path" }`. The page's top bar and the phone's Home then show **Pace**: Sprint,
Run, Jog, Walk, Crawl or Stop, the level in force now, and on Stop how many jobs are paused and the
memory they hold. With no tool named the control is not shown. The tool answers `show --json` with
`{ day, night, now, paused: [ ... ], heldMB }`, and may also give each level its own sentence and
numbers (`levels`); it takes `<level> [--day|--night]`. The old level names (max, none, light,
medium, heavy, full) are still read and accepted. It is run with plain arguments, never a shell, and
told `BOTYARD_SET_BY` (`owner (page)` or `owner (phone)`) for its own log.

The level is the owner's alone. The page's route (`/api/studio/throttle`) answers only a caller on
this computer, and refuses a call with a bot's pass or a script's key, or one made by any process
whose family runs for a bot (its run's variables, read from `/proc`). The phone's route
(`/v1/throttle`) needs a paired phone's key. The owner guard keeps bots out of `pc-load.json`.

## A page of your own

The map can show pages that are yours and are not part of Botyard: a table you keep, a view of files
one of your bots writes. A page is a folder in your home folder, `$BOTYARD_HOME/pages/<name>/`, and
never a change to this repository. The folder may be a link to wherever you keep it.

| File | What it is |
|---|---|
| `page.json` | `{ "title": "Notes", "does": "one line under the title", "script": "page.js", "style": "page.css", "server": "server.mjs" }`. `title` and `script` are needed; `"wide": false` gives the narrow column |
| `page.js` | Runs in the map's page: `export function mount(el, tools) { ... }`. `el` is the page's own box on the sheet. `tools.call(path, payload)` asks your server file and gives back its JSON, `tools.url(path)` is the same address for a link that saves a file, `tools.markdown`, `tools.esc` and `tools.toast` are the map's own. Return a function to tidy up when the sheet moves on |
| `page.css` | Linked once. Use the map's tokens (`--text`, `--muted`, `--dim`, `--surface`, `--raise`, `--sunk`, `--line`, `--line-strong`, `--accent`, `--green`, `--amber`, `--red`, each state with a `-soft` ground) and faces (`--font-head`, `--font-body`, `--font-mono`) so it follows day and night, and its parts (`btn`, `seg`, `chip`, `pill`, `card`, `tile`, `banner`, `table.grid`, `dl.facts`, `none`, `hint`) where they fit: [`design.md`](design.md) lists them all. The older names (`--panel`, `--edge`, `--sign`, `--body`) still work. Start every rule with `.own-page[data-own-page="<name>"]` |
| `server.mjs` | Runs inside Botyard: `export default async function handle({ method, path, query, body, home, folder, runHelper })`. Return `{ status, body }` for JSON, or `{ type, text, download }` for a file to save. `runHelper(name)` starts one of the timetable's helpers now |

Each page is one more entry at the end of the map's rail. Its paths are
`/api/studio/own` (the list), `/api/studio/own/<name>/files/...` (the folder's scripts, styles and
pictures) and `/api/studio/own/<name>/api/...` (your server file, `GET` and `POST`). They are the
map's own paths, so they answer the page on this computer and nobody else, and the sample yard
(`--demo`) shows none. A paired phone reaches the list (`/v1/own`) and a page's own calls
(`/v1/own/<name>/api/...`) through its door, never the page's files: a studio that builds its own phone
screen calls its page through `ownCall` in the app's `src/api.ts`.

**A page on the phone.** Put `"phone": true` in `page.json` and have the server file answer
`GET /phone` with a view: `{ "title", "note", "blocks": [...] }`. The phone app runs none of the page's
code; it draws the blocks with its own parts, and the page gets a chip on the phone's home, beside
Engram, and a big tile in the Studio tab (`"icon"` in `page.json` picks one of the app's icons for it). The blocks are `heading`, `text` (markdown), `tiles` (numbers side by side), `chart` (bars up;
a bar with `pick` opens the view again with `param=pick`), `bars` (bars across, with a `mark` for a usual
amount), `rows`, `list`, `choose` (chips that open the view again with `param=id`), `actions` (buttons
that POST to the page's own server, then read the view again) and `fold` (shut until tapped). Each
item's `tone` may be `good`, `bad` or `warn`. The app leaves out anything else, cuts long words and
lists, and lets a button call only a plain path on the page's own server. The whole list, with each
block's fields, is at the top of `src/ownView.ts`; the web preview's Sales page is an example.

**A page that adds to Status.** Put `"status": true` in `page.json` and have the server file answer
`GET /status` with `{ "blocks": [...] }`: the blocks join Botyard's Status page, on the PC and the phone, and
the page needs no script and has no entry of its own (`docs/status.md`).

**An own page is code you trust.** Its server file runs with everything Botyard itself may do on
this computer, and its script runs inside the map. Botyard loads nothing unless the folder is there,
its name is lower-case letters, digits and dashes, `page.json` is valid, and every file it names is
inside the folder; the server file and `page.json` are never sent to the browser. A folder that is
not a valid page is listed with the reason in `GET /api/studio/own` under `problems`. Put only your
own code there, as you would in a shell profile. Code: `server/lib/own-pages.mjs`,
`src/ui/own-pages.js`, tests in `test/own-pages.test.mjs`.

## Tools

The Tools page on the rail lists the yard's tools, one card each, and runs one for the owner with a small
form: the program, its inputs and how they become arguments are in a `tool.json` beside it. A few ship in
`crew/tools/`; a yard's own are in `$BOTYARD_HOME/tools/<id>/`, or in folders listed in
`config/tools.json`. A run is an argument list built from checked inputs (never a shell line), keeps to
the yard's folders for files, has a time limit and a Stop, goes through the yard's heavy-job wrapper when
the tool is heavy, and is recorded in `tool-runs/`. A tool that sends, publishes, deletes or spends is
listed and not started from the page.

Its paths (`/api/studio/tools...`) are held like the service's own settings: the map's page on this
computer, never a bot, never a call from another site. The phone app has the same page through its door
(`/v1/tools...`, a paired phone's key). The manifest's words, the rules and the paths are in
[`docs/tools.md`](../../docs/tools.md). Code: `server/lib/tool-manifest.mjs`, `server/lib/tools.mjs`,
`src/ui/studio-tools.js`, tests in `test/tools.test.mjs`.

## Sign-ins

`lib/setup.mjs` asks each tool for its own state (`claude auth status`, `codex login status`,
`gh auth status`, `opencode auth list`) and never reads a secret. Botyard never types or stores a
password: it opens the tool's own sign-in in a terminal, or takes a pasted key into `keys/`.

## Changing Botyard

- `npm run dev`: the page with live reload and the same `/api`.
- `npm test`: every test (`node --test`), in an empty temp home on spare ports.
- `npm run check-clone`: clone, install, build, start in an empty home, and take one job to a commit
  with a stand-in for the AI tool. This is the proof that a stranger's first five minutes work.
- A new path for the map goes under `/api/studio/`. A new folder goes through `home.mjs`. A new
  variable is `BOTYARD_<NAME>`.
- Settled questions and their reasons are in [`DECISIONS.md`](../DECISIONS.md).
