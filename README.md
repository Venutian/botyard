<h1 align="center">Botyard</h1>

<p align="center">
  <strong>A crew of AI bots that works on your projects, on your own computer.</strong><br>
  You give the crew jobs. A bot builds each one, a second bot checks it, and you get a commit you can read.
</p>

> **New here?** Download the app from the [latest release](https://github.com/Venutian/botyard/releases/latest),
> open it, and follow its first-run guide. Free models work with no account and no subscription.
> Step by step for Windows, macOS and Linux: [Getting started](docs/getting-started.md).

Botyard is not a viewer of your coding-agent sessions. It is the thing that runs the work: an
engine that keeps the jobs, hands each one to a bot, starts the bot's AI tool in a folder of the
job's own, has another bot check what was built, asks you when a decision is yours, and keeps
count of what every run used. The map is how you see it and steer it.

<p align="center">
  <img src="studio/docs/images/map.png" alt="Botyard's yard for a made-up studio: a 3D floor with a six-sided bay for each project and the crew's robots standing where their work is. A sign over each bay gives the project's name and counts what is being built, checked and waiting, with a yellow tag where something waits for the owner. A bar across the top says what the crew is doing, a list of pages runs down the left, and the crew stands in a row along the bottom." width="100%">
</p>

<p align="center"><em>The sample yard that <code>npm run demo</code> starts: a made-up studio, nothing signed in, no bot started.</em></p>

## What you get

| | |
|---|---|
| <img src="studio/docs/images/needs-you.png" alt="The Needs you list beside the yard: three cards with a yellow edge, each a question from a bot with a button to answer it, and under them what else is going on."> | **What needs you, first.** Bots ask on cards and wait. A yellow card wants your answer; everything else is news. Nothing is merged or sent out of your computer without your yes. |
| <img src="studio/docs/images/work.png" alt="The Work list: tabs for Running now, Up next, Blocked, Backlog, Done, Cancelled and All, each with a count; filters for project, bot and words; and one row per piece of work with its code, its title, the step it is on, who is on it, its project and when it last moved."> <img src="studio/docs/images/work-night.png" alt="The same Work list after dark."> | **One list of work.** Every piece of work is one row: a build with its checks and fixes, the step it is on and who is on it. Tabs filter the list where it stands, and each count is the number of rows it shows. Narrow it by project or bot, or search titles, details and comments. |
| <img src="studio/docs/images/job.png" alt="A job's page beside the Work list: its five steps across the top, a two-sentence summary in the bot's own words, buttons to talk to the bot or review its work, and then what the bot did in its last run, step by step: what it said, each command it ran and each file it read or changed."> <img src="studio/docs/images/job-night.png" alt="The same job after dark."> | **A job reads like a session.** A short summary first, in the bot's own words, and what the job waits on. Then what the bot is doing, step by step: what it said, each command it ran, each file it read or changed; a line opens to what went in and what came out. Every job goes through the same steps: build, check by a second bot on another model, a final check when they disagree, then merge and push. |
| <img src="studio/docs/images/status.png" alt="The Status page: a line saying what needs a fix, figures for what is running, waiting and blocked, a bar showing how the week's work split between projects and the crew's own upkeep, and a card per project with its goal, a progress bar and a percent."> | **Where every project stands.** Whether everything works, how the week's work was split, and one card per project: its goal, a computed percent, what is done and what is left, and its pace. Measured at run time from each project's own files; a project with no reader says so, and no number is typed in by hand. |
| <img src="studio/docs/images/crew-map.png" alt="The crew map: you at the top with the number of cards waiting for your answer, the lead under you, and the rest of the crew in columns for ruling and research, building, and checking and reviewing; each bot a card with its state, its job and its counts; the projects in work order on the right."> <img src="studio/docs/images/crew-map-night.png" alt="The crew map after dark."> | **Who tells whom.** The crew as a chain of command: each bot with its job, its runs today, its share of the Claude week and how its work ended. Point at a bot to see who it briefed, who reported back and what each check said. |
| <img src="studio/docs/images/run.png" alt="One run's page: how it ended, how long it took, the tokens it used, and the log of what the bot read, ran and said."> | **Every run is on record.** How it ended and why, how long it took, what it used, and what the bot read, ran and said. |
| <img src="studio/docs/images/crew-editor.png" alt="A bot's settings: its name, title, what it does, who it answers to, and a choice of four AIs each marked ready or not signed in."> | **The crew is yours to shape.** A bot is a name, a role, who it answers to, which AI runs it, its limits and what it may not do. Change any of it on the page or the phone. |
| <img src="studio/docs/images/instructions.png" alt="A bot's instructions in a text editor, with a list of versions beside it and a button to take an older one back."> | **Instructions are plain text you edit.** Every save keeps the version before it, and one click takes an older one back. |
| <img src="studio/docs/images/setup.png" alt="The Setup page: what needs a fix at the top, then each part of Botyard and each AI tool with one line and a word saying whether it works."> | **Sign-ins in one place.** Free models work with no account. Claude, Codex and Gemini are signed in through their own tools; Botyard never sees a password. |
| <img src="studio/docs/images/engram.png" alt="Engram: a made-up notes vault drawn as a field of dots in the outline of a brain, each note a coloured dot in its area, lines joining notes that name each other, the area names beside them, a search and a New note button above, and a timeline along the bottom."> | **Your decisions, kept and found.** Engram reads any folder of markdown notes, such as an Obsidian vault: each note a neuron in its area's colour, each link a fibre, superseded notes joined to what replaced them. Search it, scrub the timeline back to see what you had decided on any day, or read the same notes as a list. |
| <img src="studio/docs/images/engram-note.png" alt="Engram with one note open beside the view: its title, area, kind and date, its text, and the notes it replaces, links to and is named by."> <img src="studio/docs/images/engram-night.png" alt="Engram after dark."> | **Read a note, or edit it.** A note opens beside the view with every note it names and every note that names it. Edit opens a real editor for its title, kind, area and text, and only the lines you changed are rewritten in the file. |
| <img src="studio/docs/images/map-night.png" alt="The yard after dark under floodlights, with the Work list open beside it."> | **By day or by night.** One switch changes the yard and every page. The yard has a little life in it: bots walk to their work and hammer, scan or idle, worked bays glow, clouds pass by day and fireflies by night, at a capped frame rate that backs off when you are away and stops when the yard cannot be seen (Motion: Lively, Calm or Still). |
| <img src="studio/docs/images/home-phone.png" alt="The page at a phone's width: the yard's name, a yellow block saying how many cards wait for your answer, who is working on what, and the projects, with a bar of five along the bottom."> <img src="studio/docs/images/work-phone.png" alt="The Work list at a phone's width."> <img src="studio/docs/images/job-phone.png" alt="A job at a phone's width: its steps, its summary and what the bot did."> <img src="studio/docs/images/status-phone.png" alt="Status at a phone's width."> <img src="studio/docs/images/engram-phone.png" alt="Engram at a phone's width."> | **At any width.** In a window as narrow as a phone there is no yard: a manager's home says what waits for you, who is working and how each project stands, a bar of five holds the pages you open most, and every page takes the whole window. |
| <img src="studio/docs/images/phone.png" alt="The phone app: the crew's state, what needs the owner, and the jobs in hand, in the same look as the page."> | **The same studio on your phone.** Follow the crew, answer its cards, give it jobs and edit a bot from the Android app, through a locked door of its own. |

Also in the box: routines (work that starts by itself, on a timetable you pick in plain words or when
an outside service such as GitHub calls a [webhook](docs/webhooks.md)),
connectors (services a bot may reach, and which bot may use which), weekly limits so the crew does
not use up your subscription, helper scripts that move a finished job on to its check, and an
[MCP server](docs/mcp.md), so Claude Code, Codex or any tool that speaks MCP can read the yard and give the crew
work (it cannot answer a card for you).

A gallery of ready-made bots (a release-notes writer, a dependency updater, a flaky-test finder, a docs keeper,
a morning briefer) is on Add a bot: one click adds one, and it opens its chat to ask the one thing it needs.
Anyone can add a bot to the gallery with a pull request: [docs/templates.md](docs/templates.md) says how.

## What it is

One program that you start on your computer. It holds four things:

- **The map.** A page in your browser. Its home is the yard: a bay for each project, each bot of your crew
  standing where its work is. Round it are the pages: what needs you, the work, each job with its summary and
  steps, the crew and who tells whom, status, your notes, and a chat with any bot. A chat message can carry
  pictures (a screenshot pasted, dropped or picked), and the bot opens them before it answers. The phone app
  does the same through the phone's own photo picker.
- **The engine.** It keeps the jobs, hands each one to a bot, starts the bot's AI tool in the job's
  own folder, and records what the run did and what it used.
- **The phone's door.** A separate, locked entrance for the phone app, so you can follow and steer
  the crew when you are away from the computer.
- **The timetable.** Small helper scripts that keep the crew moving: they send a finished job on to
  its check, free stuck ones, and watch your limits. They use no AI.

Bots run on the AI tools you already have: Claude, Codex, Gemini, and free models through OpenCode.
Free models need no key and no account, so a new yard can do its first job without signing in to
anything.

Nothing leaves your computer except what an AI tool sends to its own provider. Botyard has no
account of its own and no server of its own.

## Start in five minutes

**The quickest way:** download the desktop app for Windows, macOS or Linux from the
[latest release](https://github.com/Venutian/botyard/releases/latest), install one AI tool (OpenCode
is free, and its Setup page installs it for you on macOS and Linux; on Windows install
[Node.js](https://nodejs.org) first), open Botyard and follow its first-run guide. It walks you
from an empty yard to a bot answering you, a first job and a paired phone, and says what to do when
something is missing. [`docs/getting-started.md`](docs/getting-started.md) has the same steps, how to
open an unsigned app on each system, and what to do when something goes wrong.
[Is it Botyard or my computer?](docs/is-it-botyard-or-my-computer.md) goes from what you see to its cause and fix.
[Botyard and other tools](docs/compared.md) puts it beside five other open tools that run AI coding agents.
What changed in each version: [`docs/releases/`](docs/releases) and the
[GitHub releases](https://github.com/Venutian/botyard/releases).

**From the source**, to change Botyard or keep it running without a window, you need
**Node.js 22.13 or newer** (24 recommended) and **Git**.

**1. Look first.** This starts Botyard itself on the made-up studio in the pictures above, in a
throwaway folder, with nothing signed in and no bot started:

```bash
git clone https://github.com/Venutian/botyard.git
cd botyard/studio
npm install
npm run demo
```

Open **http://127.0.0.1:5275** and click around: the crew, a job, a bot's settings, Setup. The first
start builds the page, which takes about a minute. Stop it with Ctrl+C and the sample is gone.

**2. Start your own yard.** You need one AI tool that runs bots. The quickest is OpenCode, for free
models: `npm install -g opencode-ai`. Python 3 is used by the timetable's helper scripts; the map
and the bots work without it.

```bash
npm start
```

Then open **http://127.0.0.1:5274**. It makes an empty yard and walks you through the rest: name it,
connect an AI, take the starter crew, say hello to a bot, add a project (a folder on your computer or
a GitHub address), give the crew its first job, and pair a phone if you like.

After you pull a newer version, run `npm install` and `npm run build`, then start again.

The four commands above are the same on Linux, macOS and Windows (PowerShell or the Command
Prompt). To keep Botyard running after you close the terminal, from `studio/`:

| | Run | What it does |
|---|---|---|
| Linux | `npm run install-service` | Installs and starts `botyard.service`, which starts at login |
| macOS | `npm run install-service`, then the `launchctl load` line it prints | Writes a launch agent, `~/Library/LaunchAgents/org.botyard.plist` |
| Windows | `powershell -ExecutionPolicy Bypass -File tools\install-windows.ps1` | Adds Botyard to the Desktop and the Start menu, and starts it at login with no window |

`npm run install-service -- --dry` prints what would be installed and changes nothing; `-- --remove`
(on Windows, the same script with `-Remove`) takes it away. Restarting Botyard never stops a bot in
the middle of its work, because each run has a small keeper process of its own.

Two things differ by system. A sign-in is opened in a terminal window (the system's own on macOS
and Windows, the first one found on Linux); where none can be opened, as on a computer with no
screen, the Setup page shows the command for you to run. And the helper scripts need Python 3 on your PATH: on
Windows that is `python`, from python.org or the Store.

## The crew

A bot is a name, a role, who it answers to, which AI runs it, and its instructions. All of it can be
changed on the map and in the phone app: make a bot, pause it, move it to another AI, edit its
instructions (earlier versions are kept), or remove it.

A new yard is offered a starter crew: a lead that hands out work, a builder and a checker on free
models, and a Claude builder that stays off until Claude is signed in. Their files are in
[`crew/bots/`](crew/bots), and [`CREW.md`](CREW.md) says how a crew works.

Every job gets a folder and a branch of its own inside the project
(`<project>/.botyard/worktrees/`), so a bot never works in your own checkout, and bots are kept
from pushing: finished work waits for you as commits.

## Sign-ins

The setup page lists what Botyard needs, what state each thing is in, and how to fix it:

| | What it is for | How you sign in |
|---|---|---|
| OpenCode | Bots on free models | Nothing to do |
| Claude | Bots on your Claude plan | Botyard opens `claude auth login` in a terminal |
| Codex | Bots on your ChatGPT plan | Botyard opens `codex login` in a terminal |
| Gemini | Bots on your Google account | Botyard opens `gemini`, which asks you to sign in |
| GitHub | Fetching your repositories and pushing finished work | Botyard opens `gh auth login` in a terminal |
| OpenRouter, NVIDIA | More free models (optional) | You paste a key on the setup page |

Botyard never types or stores a password. It starts each tool's own sign-in, and the tool keeps its
own sign-in as it always does. A key you paste is saved in a file only you can read, and is never
shown again.

## The phone app

The app in this folder (Expo, Android first) talks only to the phone's door on port 5288. Each
release has a ready APK; to build it yourself with your own signing key: `npm install`, then
`npm run build:apk`; `npm run web` shows it in a browser on sample data.

The door is locked with a key per phone and stays closed until a phone has been paired. Pair one
from the map (the first-run guide's last step, or **Setup**): it shows a code to point the phone's
camera at, and the door opens at once. From a terminal instead:

```bash
npm install
npm run pair -- --name "My phone"
```

A first pairing from the terminal makes the door's settings, so start Botyard again afterwards and
the door opens. The phone has to be on the same Wi-Fi as the computer, and the computer's firewall
has to let port 5288 in. Each phone's key can be taken away again on the map.

**The pairing code works once.** The code on the screen is a link, `botyard://connect?host=...&code=...`.
It pairs one phone, once, and runs out ten minutes after it was made. The app hands it in at the
door (`POST /v1/pair`) and gets a key of its own back; neither the code nor the key is sent readable,
even on plain Wi-Fi. A code that is wrong, used or run out is refused with the reason, and repeated
bad tries are locked out for five minutes.

**No camera to hand? Paste the link.** The map shows the link under the code, and
`npm run pair -- --link` prints it. Copy it to the phone and paste it into **Pairing link** on the
app's first screen. That works from anywhere the link's addresses reach, including away from home
(`npm run pair -- --edge --link`, below). The two fields under it, **PC address** and **Token**, are
for home Wi-Fi only. For an app from before pairing codes, `npm run pair -- --key` makes a link with
a permanent key in it, as every link was until now.

**What is signed.** On home Wi-Fi and through the WireGuard tunnel the app talks plain HTTP, so it
does not send its key there. It signs each request instead: the device's id, the time, a number used
once, and an HMAC-SHA256 over the method, the path, the time, that number and a hash of the body,
keyed with the SHA-256 of the key. The door keeps exactly that SHA-256 of each key, so it checks the
signature without knowing the key. A signature is good for five minutes either side of the
computer's clock and only once; if the phone's clock is further off, the app says that the two clocks
disagree. Over HTTPS (the Cloudflare way) the app sends the key as before. What a signature does not
do is hide what is said: on plain HTTP someone on the same network can still read the traffic, only
not get in with it. The door still accepts a plain key on every way, so an older app keeps working.

**Versions.** The app says its version on every request, and the door's `GET /v1/hello` says the
service's version and what it can do, by name. The app decides what to show from those names. An app
older than the door can serve gets one **Update the app** screen instead of errors.

The phone app (1.x) and the studio and desktop app (2.x) have separate version numbers, because each is released on its own and its number counts only its own releases.

**Away from home.** On your home network pairing is all it needs. From elsewhere there are three ways,
and the app keeps whichever answers first:

- **WireGuard**, the private way: only the phone and the computer can read it, with no account and
  nobody in between.
  1. `node tools/away.mjs make` makes the computer's key and settings.
  2. `node tools/away.mjs show` prints what to enter in the WireGuard app on the phone. The phone
     makes its own key, so no private key is ever shown or sent anywhere.
  3. `node tools/away.mjs phone <key>` takes the public key the phone's WireGuard app shows.
  4. `sudo sh tools/away-install.sh` installs WireGuard, lets that phone in and starts the
     computer's end at every boot.

  Step 4 is for Linux: it does by script what you do by hand elsewhere. On macOS and Windows,
  install the WireGuard app, import the file step 1 made (`~/.botyard/config/away/pc.conf`, or the
  same place under your `BOTYARD_HOME`), add the phone to it as a peer, and switch the tunnel on:

  ```
  [Peer]
  PublicKey = <the public key the phone's WireGuard app shows>
  AllowedIPs = 10.88.0.2/32
  ```

  The timetable's `away` helper keeps the router's port open over UPnP.
- **Tailscale** (free personal plan) or **Headscale** (its free self-hosted server): join the
  computer and the phone to the same tailnet and Botyard finds the computer's tailnet address by
  itself. See [`docs/tailscale.md`](docs/tailscale.md).
- **Cloudflare**, with nothing to switch on in the phone, on a domain of your own: see
  [`edge/README.md`](edge/README.md). Cloudflare can read what passes through it.

**Pushes and the widget.** With alerts on, the app keeps one stream open to the computer. Decisions
then buzz with their answers on them, and the home-screen widget shows the pace, the cards waiting,
the jobs running and what the crew used today. Each number opens its own screen. For pushes that
do not need the app running, turn on **Pushes to the phone** in Settings: the free
[ntfy](https://ntfy.sh) app gets each card, finished job and fault. See [`docs/ntfy.md`](docs/ntfy.md).

## Your own bots and helpers

Everything a yard owns is in one folder, `~/.botyard` (set `BOTYARD_HOME` to choose another). What
you put there is yours: it is never part of this repository, and it wins over what the repository
ships.

| | |
|---|---|
| `~/.botyard/studio.db` | The store: projects, bots, jobs, comments, runs |
| `~/.botyard/run-logs/` | What every run printed, and the helpers' logs in `~/.botyard/run-logs/timetable/` |
| `~/.botyard/runs/`, `~/.botyard/files/` | What runs leave behind, and files attached to jobs |
| `~/.botyard/crew/bots/` | **Your own bots.** `<slug>.json` (settings) and `<slug>.md` (instructions) |
| `~/.botyard/crew/own/` | **Your own helper scripts**, and `timetable.json` saying when each runs |
| `~/.botyard/keys/` | Keys you pasted. Readable by you alone |
| `~/.botyard/config/` | Paired phones, the door's settings, your limits, `faces/` for your bots' pictures |
| `~/.botyard/projects/` | Projects you added by a GitHub address |

**A bot of your own.** The easy way is the crew editor on the map. By hand: write
`~/.botyard/crew/bots/<slug>.json` and `<slug>.md` in the shape of the ones in
[`crew/bots/`](crew/bots), then `python3 crew/setup-bots.py --only <slug>`. A file of yours with the
name of one of the starter bots replaces it. A bot's colour, build and gear on the map are the
`look` in its settings, with defaults by role. [docs/bot-instructions.md](docs/bot-instructions.md) says how
to write its instructions, and how a daily check finds what has gone stale in them.

**A helper of your own.** Put the script in `~/.botyard/crew/own/` and list it in
`~/.botyard/crew/own/timetable.json`, in the same shape as [`crew/timetable.json`](crew/timetable.json):

```json
{ "jobs": [
  { "name": "morning-report", "kind": "timer", "what": "Writes what the crew finished overnight.",
    "command": ["{python}", "{own}/morning-report.py"], "at": "07:00", "limit": "5m" }
] }
```

`{own}` is that folder and `{scripts}` is this repository's `crew/`. A helper is told
`BOTYARD_API_URL`, the engine's address on this computer. A job of yours with the name of one that
came with Botyard replaces it. The map's timetable page shows when each last ran and whether it
worked; each can be turned off or run by hand.

To move a yard to another computer, copy the home folder. To start again from nothing, stop Botyard
and delete it. Your projects are your own folders and are never inside it.

## How it works, and changing it

[`studio/docs/how-botyard-works.md`](studio/docs/how-botyard-works.md) is one page on the parts, a
job's life, and who may call what. [`CONTRIBUTING.md`](CONTRIBUTING.md) says how to work on Botyard,
and [`SECURITY.md`](SECURITY.md) what the service exposes and how to report a problem.

## Licence

MIT, see [LICENSE](LICENSE).
