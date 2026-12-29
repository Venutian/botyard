# Decisions

What is settled in Botyard, each with its reason. A change that goes against one of these is
welcome when it argues with the reason; working around a decision quietly is not.

## One home folder

Everything a yard owns is in `$BOTYARD_HOME` (`~/.botyard` unless chosen): the store, run logs,
the crew's own files, pasted keys, paired phones, the page's saved document. A folder's name comes
from `server/lib/home.mjs` (`crew/botyard_home.py` for the helpers) and nowhere else.

Why: a yard can be moved by copying one folder and removed by deleting it, a test gets an empty
yard by naming a temp folder, and the code never has to be searched for a path.

## The store's file is brought up to date when it is opened, by number

Opening the store adds every table, column and index the code describes and the file lacks, then
runs the numbered migrations the file has not had, once and in order, each in one transaction
(`server/engine/migrate.mjs`, the list in `server/engine/migrations.mjs`). The file is copied
beside itself before the first migration that changes anything. A file with a higher number than
this Botyard knows is refused. How to add a column or a migration: `docs/store-migrations.md`.

Why: a yard lives for months across many versions. Without this, a column added in the code made
the next write fail on every yard that already existed, one-off upgrades were scattered under
their own keys, and an older Botyard would open a newer store and guess.

## Botyard writes nothing into another tool's files

It starts the AI tools and reads what they print. Of a tool's own records it reads only what the
phone's list of live sessions needs: when a record was last written, the folder it works in, and
the first thing it was asked (`server/lib/sessions.mjs`).

Why: those records are somebody's work and their tool's to keep. A program that edits them is one
update of that tool away from damaging them.

## The engine answers this computer only

The engine listens on loopback. Under `/api` on the people port it answers a call that came over
loopback, was not handed on by a tunnel or proxy, and names this computer in `Host` and `Origin`.
The phone has a door of its own (`server/phone.mjs`) with every action written out and every
answer cut down to what the app shows; nothing is passed through to the engine as it came.

Why: the engine can start work and change a bot. Nothing on it was made to face another device,
and a written-out list is the only kind of entrance whose size is known.

## The page's API answers the page

`/api/studio...`, `/api/state` and `/api/health` answer a request whose `Host` names this computer,
and for anything that changes something, whose `Origin` does too (`server/lib/page-guard.mjs`).

Why: a website you happen to visit can make your browser send requests to your own computer. The
two headers are what tell the page Botyard served from every other page.

## Off this computer, the map asks for a sign-in

The map listens on loopback unless it is started with `BOTYARD_HOST`. When it listens on more, every
request that did not come over loopback, read or write, needs a session got with a pass phrase
(`server/lib/map-signin.mjs`): made and shown once at that start, kept as a salted hash in
`config/map-signin.json`, ten wrong tries and an address waits five minutes. A request from this
computer is as it always was. A session lets a device see the yard; it does not make it this
computer, so orders, setup and the engine stay refused. The connector gateway is the one path with
no session, because a bot's tool calls it with its run's pass.

Why: the two headers that tell Botyard's page from another page say nothing about who is holding
the device. On loopback the answer is "whoever is at this computer"; on a network it is anybody, and
the map shows every job, log and note in the yard.

## Shaping projects is a permission on the bot

Making, changing and archiving a project and adding, moving and removing its folders is allowed to
the owner, the crew's scripts, and a bot whose settings say **May shape projects**
(`server/engine/project-shape.mjs`, asked once at the top of each of those paths). The bot made to
lead starts with it; no other does. A yard from before the setting is brought over once: the lead
and each bot that had used those paths keep it, and Status says who. For every bot, a project's
folder is never Botyard's data folder or keys folder, inside either, or around either. On the map's port,
which calls the engine as the owner, a bot's own process is refused where bots and projects are
changed; that lookup works on Linux only.

Why: a folder on a project is a folder the crew can be given work in. A bot that can add one can
point a run at any folder its owner can read, the keys included, and the bot's own limits are set
per run, inside the folder it was given.

## No secret is read, shown or stored; sign-ins are the tool's own

Setup asks each tool for its own sign-in state and opens the tool's own sign-in in a terminal
(`server/lib/open-terminal.mjs`). A key a person pastes goes to a file only they can read and is
never sent back. A bot's secret variable is kept outside its record and shown as hidden.

Why: Botyard has no account and no server. It should never be the place a password was last seen.

## A run has a keeper of its own

Each run of a bot is started by a small process that outlives the service. Restarting or updating
Botyard does not stop a bot in the middle of its work; the engine books the run when it is back.

Why: a service that cannot be restarted without losing an hour of somebody's tokens does not get
restarted, and then it does not get fixed.

## A job works in a folder and branch of its own, and bots do not push

Every job gets `<project>/.botyard/worktrees/<job>` on its own branch. The default crew may not
push, merge or publish: finished work waits as commits, and merging is a helper's or the owner's.

Why: a bot must never be able to break the checkout a person is working in, and nothing a bot
made should leave the computer without a person, or a rule a person wrote, saying so.

## No page and no script knows a bot by name

A bot is told apart by its role (`lead`, `builder`, `checker`, `reviewer`, `ruler`, `researcher`),
its tier, and the look in its settings. Names, titles and instructions are the owner's to change.

Why: the crew that ships is a starting point. Code that knows "the lead" by a name breaks the day
an owner renames it.

## What is one yard's own stays out of the tree

A yard's own bots (`crew/bots/` in its home), helpers (`crew/own/`) and pages (`pages/`) are read
from the home folder and win over what the tree ships. The tree holds no name, path, address or
key of a real set-up, and `tools/release-check.mjs` fails if one appears.

Why: the same code runs a stranger's yard and its authors' own. The only way both stay true is
that neither needs to edit the tree to be itself.

## Helpers use no AI, and the service runs them

The helper scripts that keep a crew moving are plain programs. The service runs each on its time
(`server/lib/timetable.mjs`): never two of one at once, with a time limit, with its output kept
short, and with a failure shown on the map.

Why: a rule that must hold every minute should cost nothing and behave the same every time.

## The yard moves within a budget

The yard has a little life: bots walk and work, worked bays glow, clouds and fireflies drift. All of
it hangs on one clock (`src/yard/motion.js`) that is capped at 30 frames a second, slows down when
nobody touches the page, and stops when the yard cannot be seen: under the crew map or Engram, under
a page that fills the window, in a hidden tab, and in a window as narrow as a phone. Motion can be
set to Calm or Still in the yard's settings.

Why: it is open all day beside other work. It should read at a glance, feel alive, and still cost
next to nothing when nobody is looking.

## One design system, and every page uses it

Colours, type, spacing, corners and shadows are tokens in `src/ui/system/tokens.css`; buttons, chips,
tables, cards and the rest are in `controls.css` and `patterns.css`; the frame is `shell.css`. A page
has its own stylesheet only for what no other page has, and names no colour and no font of its own.
`docs/design.md` says what each part is for and the rules a new page follows.

Why: pages that are each styled by hand drift apart, and a page that looks unlike its neighbours has
to be learnt again. One set of parts is also the only way a fix to a button fixes every button.

## The page keeps one document, and it is the page's

`/api/state` keeps whatever object the page saves, stamped with a version (`server/lib/saved.mjs`).
A save says which version it started from; a save from an older one is not written and gets back
what is on disk.

Why: two windows are often open. The server cannot know which of two arrangements a person meant,
so it refuses to choose and lets the page that is behind catch up.

## Few dependencies, and none copied in

The service runs on Node's own modules and three.js. Fonts come from npm at build time. No file
from another project is copied into the tree.

Why: every copied file is somebody else's to licence and ours to keep current. A dependency says
whose it is and can be updated; a copy cannot.

## The hold on git folders goes in with its open routes named

(2026-12-24) The sandbox's hold on git folders is merged once the damaged `HEAD` route has been dealt with, though it does
not reach the goal it was built for: "a held run cannot make the person's own git run code the run wrote". That goal is
waived as written. Code in a project's own files, a repository the run makes in its folder and `exec` lines in a rebase
it leaves unfinished cannot be closed by a mount without stopping the work itself. Without the hold a run can do all of
that and more, so waiting for the rest protects nobody. If the `HEAD` route has no harmless fix either, it is named
as open, with the evidence, and the hold still goes in.

One route was not waived, because a mount can close it: a run that starts in a folder above several repositories (a job
with no project, whose bot's folder is the projects folder) had no hold on any of them. Tried: such a run wrote a
`pre-commit` hook into a repository there, and git outside ran it. The change after this one closed it: the repositories
that are there when the run starts are held, and a run gets a worktree in a second repository another way, since that hold
refuses the old one. The engine now also says, after a run, that a new repository is in an index, or that an unfinished
rebase has `exec` lines. That is a warning, not a guard. How each works, and what stays open, is under "What a sandboxed
run cannot leave for git outside to run".

Accepted: in a job's worktree a run cannot delete a branch or tag that is packed, pack or collect garbage, add a
worktree, or check out a submodule for the first time. Tidying up is the work of scripts outside the sandbox.

Why: each round closed one name and found another, and what is left is mostly not a name in a git folder at all. A guard
that says what it does not cover is worth more than one that is still waiting to be complete.

## A wait ends when its job ends, with or without its done file

A session that waits on a detached job (`botyard-wait`) keeps, in the wait, the scope and pid of each job that can
write its done file. Once they have all gone and the file is not there, the wake pass ends the wait in its next round:
it wakes the session with the reason, the exit code if the job wrote one and the job's log, and counts the death in a
log. It does not try to tell what killed the job.

Why: a job dies before its done file for many reasons (a command that failed before `touch`, a missing folder, a
`pkill` that matched itself, the time cap, a queue that waited past the cap, a crash). Fixing them one by one left
the next one to stand a wait still for hours until a scan noticed. Ending the wait when its job is gone covers every
cause at once, and the exit code and log say which one it was.

## Git that a run made in a project folder is not used until the owner accepts it

(2026-12-24) **What was open.** A project folder that was no repository, which a run made into one: Botyard's `status` and
`diff` there ran a filter the run had set, a landing its merge driver, a fetch or push its transport command, and
`worktree add`, though it runs no filter or hook, a planted transport command when an object is missing and git fetches it.
Botyard's own git was merged with that case open first; this closes it.

**What Botyard does.**

- It keeps, for each project folder, which git folder it uses, or that it has none: `repositories.json`, beside the store, where
  no sandboxed run can write (`server/engine/repositories.mjs`). It is written when a folder is put on a project and when
  you have Botyard start git there. A folder that was written down once keeps its line, also when it is taken off and put back.
- Before any git of its own, Botyard finds the git folder by reading files, without starting git
  (`server/lib/repositories.mjs`, `crew/repositories.py`). If it is not in the place written down (a new one, one in a
  folder above, one a `.git` file leads to somewhere else), no git is started there and the words say so. This sits in the one place Botyard's git
  goes through, so the service, the crew's scripts and the changed-files tool all ask, on every call. The repository's own
  linked worktrees and submodules pass. So does a partial clone, and it fetches what it is missing.
- Jobs in such a folder go on in the folder itself, as in one without git. Making job folders, landing, fetch and push wait. A
  landing is tried again every half hour at most, for as long as it takes: no ruling can give the yes.
- Only you accept it, once, on the project's page on the PC or the phone, after you see what its settings name. A bot's pass,
  the scripts' key and a call without a key are refused. It is no card, so no standing rule or default answer can give it.
  It is refused while a run works in that folder, is being started there or left a program there, and when a file that was
  shown has changed since. The page shows all of it or says that it cannot, and then there is no yes: a program after
  hundreds of settings, behind a long gap in one, or in a file only git knows the way to would not be seen.
- A path in a git file is followed as the system opens it, not tidied up as text: `link/../x` is another place than `x`
  when the link leads elsewhere, and a run can make one.
- A repository in a folder a bot or a script puts on a project waits too, the ones **Find projects** adds among them: a bot can
  call as a script. A folder you add yourself is written down with the repository it has, and does not wait, unless jobs
  worked in it, or in a project folder it is in, directly: then a run may have made that repository. A bot's own folder
  does not count: it is often the one all projects are in.
- A repository deeper in a project folder that is not that folder's own (several repositories in one folder) gets no git
  until you add it as a project of its own. It is then a folder you add, as above. A repository that waits can be added
  too: its new project's page asks for the yes.
- A yard from before this writes down what each folder has at its next start. A repository in a folder that jobs have
  worked in directly waits for you, because a run may have made it. So does one that was not on the disk then.
- A repository that is damaged or gone gets no git either. When a job works in the folder meanwhile, it waits for you
  once it is back: the path is the same, the repository may not be.
- When the record cannot be read, no git is run at all and no job is started in a project folder itself. Botyard runs otherwise.

Why: a list of dangerous settings was tried, and each round found one more: a filter without a name, one behind an `includeIf`,
hooks in settings, a fetch for a missing object. Git adds new ones. Who made the repository is one question with one answer.
The page you accept on has such a list, to sort what it shows; a setting that is not on it is shown too, under the others.

**What stays open.** Your own git in that folder. The record is a path: another repository put at the same path is taken for
the one written down, but where a job worked in the folder while there was none. A bot's chats and its jobs in no project
run in the bot's own folder. When that is above a project's folder or is that folder, and is the run's to write, such a run
can have made a repository there before the folder was written down, which is then taken for yours. A run that is not sandboxed (macOS, Windows, or the sandbox switched off) can
write the record itself. On macOS and Windows Botyard cannot tell which program made a call, so a run that calls the map's own
port, or holds the phone's key, is taken for you there, as for every other page that is yours alone. A repository you accept, or added yourself, is trusted as a whole: the pins below still hold for it, the
list of what a sandboxed run can leave in one is under "What a sandboxed run cannot leave for git outside to run". Between
the check and git's start there is a moment; a run at work in the folder could swap the repository in it.

## A Codex bot can write the sign-in it uses, so that Codex can renew it

(2026-12-24) A Codex bot that Botyard's sandbox holds in place of Codex's own (`ownSandbox: "engine"`) can write the
folder that holds the sign-in it uses. A sign-in of its own, a file in its `CODEX_HOME`, is named by the folder check as
a gap (`--gaps`), not as a fault, and the run does not get `~/.codex` at all. A person may instead keep one shared
sign-in, a link into `~/.codex`: the run then gets that folder, with the person's settings in it read-only, so renewal
still works, and the folder check keeps naming the shared sign-in as a fault, because the bot can damage it.

Why: Codex renews its sign-in by writing a new file beside the old one and swapping it in. With the file read-only, or
with only that one file open in a read-only folder, the renewal is used up at the server and never saved (tried with
Codex 0.169.0 against a stand-in server). So the folder that holds the sign-in must be writable, and it is better the
bot's than the person's. The guards are not part of this: a bot can never write those.

The same shared sign-in leaves the rest of `~/.codex` in reach, so these, which are its settings, its instructions and
what it runs, are held read-only: `config.toml`, profiles, `managed_config.toml`, `environments.toml`, `hooks.json`,
`rules/`, `AGENTS.md`, `AGENTS.override.md`, `.env`, `models_cache.json`, `skills/`, `prompts/`, `agents/`, `plugins/`,
`.tmp/` (plugins it fetched), `packages/` (Codex itself, where its installer put it there), `memories/`, `automations/` and
`app-server-daemon/`. One that is not there is stood in for by an empty one, which Codex reads as nothing said, and which
stays. Anything else that is there is read-only too, but the sign-in, and, when the bot's `CODEX_HOME` is `~/.codex`
itself, what Codex writes as it works: sessions, history, databases, `installation_id`. Codex also runs what it finds in
`shell_snapshots/` (lines a shell starts with) and `tmp/` (programs it puts on the PATH) and does not start without them:
a run with `~/.codex` as its `CODEX_HOME` gets empty ones of its own in memory, another run cannot write them. Tried with
Codex 0.169: it starts and keeps its session in both, and says it cannot install its own skills.

Open, and why the advice is a sign-in of the bot's own:

- The top of the folder must stay writable for the renewal, so a file that is not there and is not in this list can be made:
  a profile under a new name, or a name a later Codex starts to read.
- One of these that is a link can be swapped (the folder check says so), and one that Codex outside replaces while a run
  works is not held until the run ends.
- With `~/.codex` as `CODEX_HOME` the bot's Codex and the person's share sessions, history and databases (the one its
  memories are made from too): a session the person resumes can hold what a run wrote.

## A sandboxed run cannot change your Claude Code

(2026-12-24) A Claude run writes `~/.claude` for the sign-in, its sessions and its memory. Until now it could write all of it,
and a hook it added to `settings.json` ran outside the sandbox the next time the person used Claude. Now (`claudeHolds`;
the names are from Claude Code's pages "Explore the .claude directory" and "Scheduled tasks", and from the list of places
its own sandbox refuses to write, read in the program, 2.1.322):

| Under `~/.claude`, or beside it | In a held run |
|---|---|
| `settings.json`, `settings.local.json`, `cowork_settings.json`, `remote-settings.json`, `remote-settings-consent.json`, `policy-limits.json`, the `.signature.json` and `.signature-iat.json` of the last two and `policy-limits.json.stamp.json`, `daemon.json`, `keybindings.json`, `launch.json`, `scheduled_tasks.json`, `loop.md`, `CLAUDE.md`, `AGENTS.md` | read-only; one that is not there is stood in for by one that says nothing, which stays |
| `.config.json` (read instead of `~/.claude.json` when not empty) | missing: an empty one is made without the write bit (2.1.318 and 2.1.322 use an empty one they can write when `~/.claude.json` is missing); empty: read-only; in use: a copy of the run's own, as below |
| `hooks/`, `commands/`, `agents/`, `skills/`, `plugins/`, `cowork_plugins/`, `output-styles/`, `rules/`, `workflows/`, `routines/`, `themes/`, `local/` (a Claude program), `downloads/`, `chrome/` (a script the browser runs), `ide/`, `jobs/`, `daemon/`, `seed-admin/`, `scheduled-tasks/`, `dev-mods/` | read-only, or covered by an empty read-only folder that stays |
| `shell-snapshots/`, `session-env/`, `rm-guard/` (Claude runs shell lines and programs from them), `backups/`, `~/.cache/claude` | an empty folder of the run's own, gone with it |
| `~/.claude.json` (names MCP server programs; Claude rewrites it all the time) | a copy of the run's own, made beside its temp folder where it cannot reach it, mounted in its place and removed when the run ends |
| `.credentials.json`, `projects/` (sessions and their memory), `sessions/`, `agent-memory/`, `teams/`, `history.jsonl`, `todos/`, `tasks/`, `plans/`, `file-history/`, `paste-cache/`, `image-cache/`, `uploads/`, `debug/`, `logs/`, `statsig/`, `telemetry/`, `cache/`, `usage-data/`, `feedback*/`, `stats-cache.json`, `mcp-needs-auth-cache.json`, `.last-*`, `*.lock` | written, as before |
| anything else that is there | read-only |

`~/.claude.json` is a copy and not read-only because Claude writes it in place as it works: the run goes on as before, and
nothing it says reaches the person's file. The price: what a run would have kept there (a folder it was trusted in, an MCP
server it added, counts) is gone when it ends. The folder `CLAUDE_CONFIG_DIR` names is held the same when the run may write it.

**When a held name is a link** (settings kept with a person's dotfiles), the link itself cannot be mounted on, and in a
writable folder a run could remove it and write a file of that name. Then the whole top of `~/.claude` is read-only for
the run and the written names above are opened inside it; those that are folders, and `history.jsonl`, are made before
the start when missing, as are the held folders, and stay. The price, in this case only: a file Claude would replace at
the top by writing a new one beside it cannot be, and it cannot make its lock files there. **A desktop sign-in that has
to be renewed during such a run was not tried and may fail;** sign in again outside, or give the bots a long-lived token
(`claude setup-token`).

Tried with Claude Code 2.1.354 against a stand-in model server, with a made-up home, in a job's worktree and in a plain
checkout, with those files there and not, and with a linked `settings.json`: it starts, runs a command, writes its memory, resumes the same session and reads
the memory again. **Not tried:** a sign-in with a real account and its renewal.

Open:

- **The top of `~/.claude` stays writable** (but when a held name is a link), so that a sign-in can be renewed with a new
  file: a name that is not there and is not listed can be made, such as one a later Claude Code starts to read, or one
  that today's reads and neither its pages nor its own refused list name.
- **What is written as data** can still say things to your next session: the memory and transcripts of every project under
  `projects/` (also of the ones the run is not for), `agent-memory/`, the messages in `teams/`, `history.jsonl`. A run can
  also damage or replace the sign-in file.
- **A held file that Claude outside replaces** while a run works is not held until the run ends.
- **The project's own `.claude/`, `CLAUDE.md` and `.mcp.json`** in the run's own folder are project files: changing them is
  the job.
- **Other places the run writes:** `~/.cache/claude-cli-nodejs`, `~/.local/state/claude` and the package caches.

## What a sandboxed run cannot leave for git outside to run, and what it still can

(2026-12-24) Git outside the sandbox (yours, the landing's) runs hooks and the programs its settings name. So the names in the
git folder of a run's repository that lead git to such code are held, whether they are there or not, but for the ones this
table and the list after it call open. First only `hooks` and `config` were held, then the folders above them; each time a
file beside them did the same. Tried with git 2.43 and 2.56 (the hold on the project's own folder with 2.29 and 2.43):

| In the git folder | What it can do | From a job's worktree | From a plain checkout |
|---|---|---|---|
| `config` | name hooks, filters, programs, another file | read-only | read-only; one that is missing is made empty |
| `config.worktree`, here and in each `worktrees/<name>` | the same, with `extensions.worktreeConfig` | read-only; made empty in the job's own | read-only, made empty |
| `hooks/` | is run | read-only | read-only, or covered |
| `commondir`, here and in each `worktrees/<name>` | name another git folder, with its own `config` and hooks | read-only; one made here is in memory only | read-only; here it is made, naming its own folder |
| `worktrees/<name>/gitdir`, a worktree's `.git` file | tie a working tree to another git folder | read-only | read-only |
| `worktrees/` | a new or later job's folder | read-only but the job's own | read-only but those whose tree the run writes |
| `modules/`, here and in each `worktrees/<name>` | a submodule's git folder, all of this again | read-only, or covered; a submodule checked out in the job's own tree is written, held name by name | the same |
| `objects/info/alternates` | borrow from another repository, whose settings git then reads | read-only | read-only |
| `remotes/`, `branches/` | an address for a remote that `config` does not name | read-only, or covered | read-only, or covered |
| `HEAD`, `refs/`, `objects/` | name commits, not programs; but with one of them gone or damaged `.git` is no git folder to git, and it tries the folder around it, then the ones above | the job's own `HEAD`, `refs/`, `objects/` are open: git stops at the worktree's `.git` file | open; git is stopped at the project's own folder (below) |
| `index`, `logs/`, `packed-refs`, `shallow`, `info/` | data: they name commits and files, not programs | the job's own `index` and `logs/` are open, the rest read-only | open |
| `rebase-merge/git-rebase-todo` | `exec` lines, run by `git rebase --continue` | **open** in the job's own: a run could not rebase without it | **open**, the same |

**A job's worktree** does not get the shared git folder but a view of it: a folder in memory at its place, in it what a
commit writes (`objects`, `refs`, `logs`, and `reftable`, `lfs` and `rr-cache` where they are) and the job's own folder, all
open, and the rest read-only, each file a link to the real one. Holding single files was not enough: git replaces
`config` whenever a setting is changed or a branch deleted, and the system drops a mount on a replaced file from every
running sandbox, so the run could then write the new one. The whole folder read-only was too much: git ends a cherry-pick or
a rebase by locking `packed-refs` at the top of it, and with that refused the next merge failed. In the view the lock is made
in memory, and packing itself is refused, because the run would then drop branches that only its own copy still had. The
price: in a run git cannot delete a branch or tag that is in `packed-refs` (nor any other with git 2.43; 2.56 can), pack or collect
garbage, add a worktree, or check out a submodule for the first time (one that is checked out works; a clone at its path does too).
Each is refused when tried, in git's own words, which for a branch are only `packed-refs.5.new: File exists`. Anything else
a tool makes at the top of that folder is gone with the run.

**A plain checkout** cannot be held so: git makes the index, `HEAD` and their locks at the top of its folder. There each
name is held by itself, also in one an earlier run left without its `HEAD`. A file that is not there cannot be mounted on, and an empty `commondir` stops git, so one that
names its own folder (`.`) is made, whole at once, and stays, with an empty `config.worktree` and empty `remotes`,
`branches`, `worktrees`, `modules` or `hooks` folders where there were none. Status, commit, worktree add and remove, gc and fsck are
the same with them (a test does each); only `git rev-parse --git-common-dir` prints the full path instead of `.git`. In a folder under `worktrees` an empty `modules`
does matter (git then refuses `worktree remove`), so it is taken away when the last run that holds it ends; after a run that
was killed, or that left a job working outside, it stays until the next run there, and `worktree remove --force` works.

**A damaged `HEAD` in a plain checkout.** A run could remove `.git/HEAD` and put `HEAD`, `objects`, `refs` and a `config` of its
own at the top of the project: the next `git status` outside took the project for the git folder and ran what that `config`
names. `HEAD` cannot be held, because every checkout replaces it, and anything held at the top under the name `HEAD` makes git
call `git diff HEAD` ambiguous. An empty folder called `objects` or `refs` would be what git is looking for. But before
git takes a folder for a git folder it reads `commondir` in it, and stops with an error when that is a folder. So a folder
`commondir` is made at the top of the project, read-only to the run, with a `.gitignore` in it that says what it is and
ignores itself. It stays. Git outside then says `failed to read .../commondir: Is a directory` until `.git` is put right, and
runs nothing. Status, add, commit, diff, log, reset, checkout, merge, rebase, `stash -u` and `clean -fd` are the same with it (a test
does each); `git status --ignored` lists it. The price: `git clean -fdx` in the run cleans the rest but says it could not remove
this one and ends with 1 (`-e commondir` leaves it out). Outside, `git clean -fdx` takes it away, and the next run
makes it again. A project with a `commondir` folder of its own keeps it, writable, and is held the same.

**Every repository in a folder the run may write** (2026-12-25) is held too: the ones deeper in the run's own
folder and in each folder you opened, submodules and the worktrees of each, name by name as a plain checkout is. A bare one
gets the view a job's worktree gets. The main case is a job with no
project, whose run starts in the folder all projects are in. They are looked for when the run starts (`engine/find-repositories.mjs`),
level by level, links not followed, folders that tools fill (`node_modules`, build output) last. Tried from outside, after a
real run: a hook, a setting by git and by hand, a worktree's setting, a `commondir`, the git folder or the whole project moved
aside and made anew, a damaged `HEAD` with a git folder at the project's own top. Each fired without this and none does now, from the folder of projects, from a folder
opened for the run, and deeper in a plain checkout and in a job's worktree.

- *What bounds the search:* 300,000 folders and 60 seconds for each folder it looks in (the run's own and each you opened), and as much again
  for all the job folders together. What was not looked through, or cannot be read, is read-only in that
  run, and its log says which. It costs about 11 microseconds a folder once the disk's list is in memory (100,000 folders:
  a second) and far more the first time after a restart (94,000 folders took 21 seconds on a busy computer).
- *What bounds the hold:* 1000 mounts and 7000 of bubblewrap's words. Its time goes with the square of the mounts (400 take
  1.4 seconds, 820 take 5), and past 9000 words it refuses the whole layout, which would leave the run with no sandbox. So a hold
  is tried and measured, and one that does not fit is taken back: that repository, or the folder above it, is read-only as a
  whole. Other jobs' folders are opened up to 500 mounts: this job's own and the twelve used last first, then as many as fit.
  The next are read-only, up to 700 mounts, and the oldest are shown empty, which costs almost no time. Their files are there
  as before outside the run. With the folder they are all in read-only instead, no job could get a new one there: that happens
  only from about 1400 job folders on. 33 projects
  with 396 job folders start in 3.4 seconds on a busy computer. A run can fill a folder to make the next run's hold too big; it then gets a read-only folder, not a gap.
- *What such a run loses:* in each of these repositories it cannot change a setting (so no new remote, and no submodule set up for the
  first time), add a hook, or make a worktree but through its keeper (below). `git clean -fdx` ends with 1, and `git gc` packs and then ends with an
  error, because `objects/info` is read-only (both were so before, in a plain checkout). In a bare one it also cannot delete a
  branch or a tag that is packed (with git 2.43 none at all), or pack. It cannot delete or move a repository that was there
  when it started. `commondir` and the other empty names are made in each that is not bare, and stay.

**A worktree in a second repository** (`crew/repo-worktree.py`) can no longer be made by the run alone, since `.git/worktrees` is
read-only and mounts are fixed at the start. The run asks its keeper, outside the sandbox, through a file in its own temp folder
(`engine/second-worktree.mjs`). The keeper runs no git. It checks that the repository was there at the start and is the run's to
write, that the name and the branch are plain names and not in use, and makes git's folder for the worktree under a name at
the top of that `.git`, which the run could write before, with a link in its place. The branch and the checkout are made by the
run, inside its sandbox. So a request opens nothing the run could not write. When the run and the jobs it left are over, the folder
is made anew in its place and only plain files are copied into it: moved, it would stay open to another run that was in it.
A run that was killed leaves it to the engine's next turn. A request that fails leaves no branch and no folder.
A yard whose bot settings list only the `.git` of a second repository must list that repository's own folder instead: the
script says so.

**After a run the engine looks for what no mount can close** (`engine/left-in-git.mjs`): a repository in an index that was not
there before the run, `exec` lines in a rebase that changed while it worked, a repository that lost its `HEAD`, and a worktree
made as above whose `.git` file leads elsewhere. It says so in a comment on the job and on a card in "Needs you" until it is gone, for 30 days at most. The first is read with
Botyard's own git, so not in a repository that is in no project. A job the run left working is not looked at after the run. It is
a warning: a run can do the same in a way nobody looks for.

**Botyard's own git** (2026-12-24) goes through one place, `server/lib/safe-git.mjs` (and `crew/safe_git.py` for the crew's
scripts), because a mount cannot close this: a run can make a repository inside its own folder and add it to the index as a
submodule would be, and a plain `git status`, `git diff` or `git merge` there then runs what that repository's settings name.
Tried with git 2.43: `-c core.fsmonitor=false` leaves its clean filter; `diff.ignoreSubmodules` is beaten by `ignore = none`
in a `.gitmodules`; `--ignore-submodules=dirty` on the command line is not; `merge`, `switch` and `stash` have no such flag
and are kept out by each submodule's own setting; `add` goes in whatever is set. So every call gets `core.fsmonitor=false`,
`submodule.recurse=false` and the rest of the pins; `status`, `diff`, `log` and `show` get the flag, so a submodule whose
checked-out commit changed is still reported and the files in it are not looked at; `merge` and `switch` get each
submodule's setting; `fetch` and `push` do not recurse; `gh` gets the same pins in its environment; and a command not on
the list (`add`, `commit`, `stash`, `checkout` among them) is refused until someone has tried it. Hooks are off too, since
a relative `core.hooksPath` leads into the folder a bot writes, except in the landing's merge and push, which run the
project's own checks. The price: a `post-checkout` hook no longer runs when Botyard makes a job's folder.
Git 2.54 and later also take hooks from settings (`hook.<name>.command`), which `core.hooksPath` does not stop, so each
one set anywhere is switched off by its name (`hook.<name>.enabled=false`), in the same places. That follows git's
documentation; it was tried only with git 2.43, which has no such hooks, so no test has seen one stopped.

A filter needs no nested repository: the folder's own settings name it. So two more places switch off the filters those
settings define (a filter of your account, git-lfs as usually installed, still runs). **Making a job's folder**
(`worktree add`): a project folder that was no repository can have been made into one by a run. The price: a filter set
in a project's own settings (git-crypt, git-lfs installed for that one project) does not run there, so the job's folder
holds those files as git stores them. An `includeIf` can match the new folder and not the old one, so the filters of every
file the settings can include are switched off, whatever its condition. **The "Uncommitted changes" tool** on the Tools page, whose folder can be any project
folder you pick or one in it, with settings a run wrote among them: it runs git through the same place (`crew/tools/git-changes/changes.mjs`),
with git told to fetch no missing object (and, for a git too old to be told, with no transport a repository can
name), so where an object is missing it may say so and stop. It names the filters it left out, and may show their files
as changed.

**A repository that is in no project** is only looked at (**Find projects**, the identity check): git is told to fetch no
missing object and, for a git too old to be told, is allowed no transport (`crew/safe_git.py`). The check of a report's
COMMIT line, which reads every repository in the projects folder, is told the same. The allow list alone was tried with
a remote named by its address, by `remote.origin.vcs` and by an empty name, on git 2.43 only. **Botyard's own `status` and `diff` are not
told to fetch nothing:** they run in repositories that are yours, and a real partial clone needs the fetch (`git diff`
between two commits stops at the first missing file without it).

Open, because neither a mount nor that one place closes all of them:

- **A git folder the run builds in a folder below the project's top,** from a plain checkout or a job's worktree: git used inside
  that folder takes it and runs what its settings name; git used at the top does not. The run may make any folder in its
  own tree, so there is no name to hold. For one that is itself the git folder, `git config --global
  safe.bareRepository explicit` makes git refuse (tried with 2.43) and is worth setting; it does nothing for a folder
  with a `.git` in it.
- **A folder that holds a plain checkout, one you opened or the folder all projects are in:** the run can make a `.git` in that folder,
  and remove the checkout's own `HEAD`: git in the checkout then goes up to it and runs what its settings name (the folder
  `commondir` stops only a git folder made at the checkout's own top). Holding a `.git` in each folder above would make search
  tools and editors take your folder of projects for a repository, and a run could no longer make one there. The
  engine says after the run that the checkout is damaged. Open the checkouts themselves instead where you can.
- **While a run works, the worktree it was given in a second repository:** its folder in that `.git` is the run's to write until it is
  put back, so your own git used in that one new worktree can be led until then. Git in the repository itself is not.
  Botyard runs no git in it before that.
- **In a plain checkout, also one deeper in a folder you opened, a project whose top holds a file or a link called `commondir`:** it is the project's, so it is not
  replaced, and a damaged `HEAD` still leads git to the project's folder. The same until the run ends when git outside takes
  the made folder away while it works (`git clean -fdx`).
- **A repository the run makes in its own folder, for git you run yourself.** Botyard's own calls no longer go into it.
  When it is in the index the engine says so after the run (above). Your own `git status` or `git diff` in the job's folder still goes in, as do `git merge` and `git stash` where a
  `.gitmodules` says `ignore = none`, and `git submodule update` runs its hooks.
  `git status --ignore-submodules=dirty` does not go in.
- **A project folder that was no repository, for git you run yourself:** a run working in it can make one, and your own git there
  runs what it names. Botyard's own does not start in it until you accept it (the entry above), nor in a `.git` a run
  makes in a folder above a plain checkout.
- **Code in the project's own files that you had git run:** a `core.hooksPath` or an `include.path` that leads into the
  working tree, a hook or filter that calls a script there. Changing the project's files is the job, and holding a hooks
  folder would stop every merge that changes it. A full path into the main checkout is out of a job's reach. Botyard's own
  calls run no hook but in the landing's merge and push; a filter or a merge driver they run as your git does.
- **From a plain checkout only:** the hold on `config` or `config.worktree` is gone until the run ends once git outside
  replaces that file; a `hooks` or `config` that is a link can be swapped; an empty `worktrees` folder that git outside
  removes and makes again is not held.
- **In a job's own folder under `worktrees`:** `config.worktree`, once git outside replaces it during the run.
- **An unfinished rebase:** a run can leave one with `exec` lines in its list (`rebase-merge/git-rebase-todo`), which `git rebase
  --continue` outside runs. `git rebase --abort` does not. The engine says so after the run (above). It stays open because git itself writes that list at the start of
  every rebase and again after each step: held, no run could rebase. Botyard runs neither.
- **A `.git` that is a link, and a repository made after the run started** (by you or another run, in a folder it may write): the
  hold is on what was there at the start.
- **The data:** a run can still write any object and move any branch, `main` too, as before.

## The owner guard counts quoted text as a write

2026-12-28. `crew/owner-guard.py` treats every ">" and "tee" in a shell command as a write, inside quotes and heredocs too, so
a command that only reads can be refused in a main checkout. That stays. No reader of bash is added to tell text from
commands.

Why: a reader was built and each check found another real write it let through (heredoc endings, "<<" in arithmetic, a comment
after ")", a script named by a glob). Of 100 commands the guard had refused over two days in one yard, 82 could be replayed: it let 4
run, and a version kept to plain reading commands let 1. That is too little for a hole in a guard.

What would change it: a count showing that quoted text alone is a large share of the refusals. In that sample the larger
groups looked like a `cd` inside `( )` or `bash -c`, and a target held in a shell variable. A bot that is refused writes its
output to a file in its own worktree, by full path, or searches without the ">".
