# Security

## Reporting a problem

Please do not open a public issue for something that could put a person's computer or work at risk.
Report it privately through GitHub: on <https://github.com/Venutian/botyard>, open the **Security**
tab and choose **Report a vulnerability**. Say what you found, how to reproduce it, and what it
lets someone do. You will get an answer there, and credit in the fix if you want it.

## What Botyard is, for someone weighing the risk

Botyard runs on your own computer, as you. It starts AI tools that read and change code in your
projects. It has no account and no server of its own, and sends nothing anywhere itself; each AI
tool talks to its own provider with your own sign-in.

## What the service exposes

| | Listens on | Who can reach it | What guards it |
|---|---|---|---|
| The map and its API | `127.0.0.1:5274` | This computer | Answers only its own page: `Host` and `Origin` must be this computer's |
| The map, when you open it to your network | port 5274 on the address in `BOTYARD_HOST` | A device that signed in | A pass phrase, kept as a hash; see below |
| The engine | `127.0.0.1:3210`, and under `/api` on the map's port | This computer only | See below |
| The phone's door | port 5288, on the address in the door's settings | Paired phones | A key per phone; closed until a first phone is paired |
| Playable builds | port 5290 | A browser holding a build's link | The link's key; a build may load only its own files |

**The engine answers this computer only.** On its own port and under `/api` on the map's port a
call must come over loopback, carry no header that a tunnel or proxy adds, and name this computer in
`Host` and in `Origin`; anything else is refused. That last part is what stops a web page you happen to visit from reaching it through
your browser. Nothing passes a call on to the engine raw: the phone's door has a written-out list
of what a phone may ask, and reduces every answer to the fields the app shows.

**Off this computer, the map asks for a sign-in.** The map listens on this computer only unless you
start Botyard with `BOTYARD_HOST` set to another address (`0.0.0.0` for every network the computer
is on). Then every request that does not come over loopback, a read as much as a write, needs a
session: the device opens `/signin`, gives the pass phrase, and gets a cookie (`HttpOnly`,
`SameSite=Strict`, 30 days). Botyard makes the pass phrase on the first such start and prints it
once; `config/map-signin.json` in the home folder keeps a salted scrypt hash of it and a hash of each
session, readable by you alone. `npm run map-pass` in the `studio` folder makes a new one or sets your
own, and signs every device out. Ten wrong tries from one address and that address waits five
minutes, the right pass phrase included. A request that comes through a tunnel or a proxy on this
computer counts as off this computer. A signed-in device sees the yard and its work. It gives no
orders and changes no settings, and it does not reach the engine: those stay with this computer and
with a paired phone. One path is open without a session, the connector gateway (`/api/mcp/...`),
because a bot's tool calls it with its run's pass; a wrong pass there counts as a wrong try. The
sign-in is a pass phrase over plain HTTP, so it is for a network you trust (your home, a VPN); for
the open internet use the ways under "Away from home".

**Every caller says who it is.** A bot's run is given a pass that works only while that run is
going, and only lets it act as that bot. The map's own server and the phone's door call with the
owner key. The crew's scripts call with the scripts key, `keys/engine-scripts.key`, and their own
name, and what they write shows as `script:<name>`, never as you. Only the owner key answers a card
or changes Botyard's settings; a bot never changes a bot, and a script may only seed one from the
crew's files. A call with no pass and no key is refused, as is a write that does not say it is JSON.
A studio whose own scripts do not send the scripts key yet can set `BOTYARD_ENGINE_KEYS=log` for a
while: such a call is then answered as the owner and written to `engine-callers.log` with the
process that made it.

**The owner key is not in a file.** The engine, the map's server and the phone's door are one
program, and the key is kept in that program's memory, made anew at every start, on every system.
There is nothing for a bot's run to read, sandbox or not. Two things are still true:

- On Windows a program that runs as you can read another program's memory with a debugger. Botyard
  does not stop that. On macOS the system asks you first unless developer mode is on, and on Linux
  the usual setting (`kernel.yama.ptrace_scope` of 1 or more) refuses it. The health row says which
  holds on your computer.
- `BOTYARD_OWNER_KEY=file` puts the key back in `keys/engine-owner.key`, for a second program on
  the same yard that has to call as the owner. It is then hidden from a run only where bubblewrap
  hides the keys folder (below); everywhere else a run can read it.

**The map's port is the owner's.** The map's API acts with the owner's powers for whoever calls
it, because the page has no sign-in: its own paths (`/api/studio/...`) do what the page's buttons
do, and the engine's paths go on to the engine with the owner key. On Linux Botyard looks up which
program made the call. A change asked for by a program that runs for a bot is refused on the
page's own paths, and on the engine's paths it goes on without the owner key, so it is refused or
answered as that bot. A bot's run can still read there, as its own pass can. On macOS and Windows
Botyard cannot tell who called, and a bot's run that calls `127.0.0.1:5274/api` is answered as
you. No bot is told of that port, and its rules send it to the engine with its own pass, but
nothing on those systems refuses it.

## What a bot can do

A bot's tool runs as you, in a folder and branch of its own inside the project it was given. The
starter crew is kept from pushing, merging, deleting and publishing, so finished work waits for you
as commits; what else a bot may not do is a setting on the bot. These limits are the AI tool's own
permission settings plus Botyard's checks.

**On Linux with bubblewrap a run is sandboxed.** The system is read-only to it, your home folder is
hidden but for what the run needs, and it writes only in its own folders. Botyard's `keys/` folder
(all of it but the scripts key, which a crew script a bot starts has to read) and its `config/`
folder are hidden from every run. They stay hidden when the sandbox is switched off for a bot or
for all (`"sandbox": false` in `config/runs.json`); only `"hide": false` shows them.

**On macOS, on Windows, and on Linux without bubblewrap there is no sandbox.** A run is a program
of yours like any other: the limits are a seat belt. Give a bot there only projects you would give a
new colleague, and read what it commits.

### What keeps a run out of Botyard's keys and settings

Whether or not a sandbox holds the run, every tool is started with its own rule against reading or
changing `keys/` and `config/`, written for each run. A tool's rule covers what that tool does
itself. Except for Codex, it does not cover a program the bot writes and runs, which opens a file
like any program of yours.

| Tool | The rule Botyard gives it | It refuses | It does not refuse |
|---|---|---|---|
| Claude Code | `Read(...)` and `Edit(...)` deny rules in its deny list; they hold with permission prompts off | Its file tools, and `cat`, `head`, `tail`, `sed` or a redirection in its shell | A script that opens the file itself |
| Codex | A permission profile that denies the folders, enforced by Codex's own sandbox | Every command Codex starts, a script included | Nothing, where the rule is in force. It is not in force for a bot set to run with Codex's sandbox off or with sandbox arguments of its own, or on a Codex that does not take the rule: Botyard asks the installed Codex once a day and says so on Setup |
| OpenCode | `permission` rules in the run's own settings: `read`, `edit`, `external_directory`, and `bash` by the command's text | Its file tools, and a command that names the folders | A script that opens the file itself; a command that builds the path from parts |
| Gemini CLI | A policy file that denies any tool call naming the folders; Botyard's client for it refuses the same | Its file tools and commands that name the folders | A script that opens the file itself. A tool that only speaks Gemini's protocol (a relay) takes no policy file: only the client's refusals hold |

What holds on each system:

| | Linux with bubblewrap | Linux without bubblewrap | macOS | Windows |
|---|---|---|---|---|
| The owner key | Not in a file | Not in a file | Not in a file | Not in a file; a debugger can read memory |
| The owner key, with `BOTYARD_OWNER_KEY=file` | Hidden by the system | The tool's own rules | The tool's own rules | The tool's own rules |
| Provider keys, connector tokens, `config/` | Hidden by the system | The tool's own rules | The tool's own rules | The tool's own rules |
| The scripts key (a holder can write as a script, never as you) | The tool's own rules | The tool's own rules | The tool's own rules | The tool's own rules |
| A change through the map's port by a bot's run | Refused | Refused | Not refused | Not refused |

"The tool's own rules" is the first table: for a Codex bot the system refuses, for the others a
script the bot writes gets through. Setup and `/api/health/checks` say which of these holds on
your computer, in three rows: "The owner key is hidden from bots", "Botyard's keys and settings are
hidden from bots" and "The map's port tells a bot's run from you", each answered yes, only by the
tool's own rules, or no, naming a bot whose tool has no rule.

What is tested, all on Linux (`studio/test/owner-key.test.mjs`):

- With the sandbox off, a run of a stand-in for each of the four tools cannot read the owner key,
  and each tool is started with its rule.
- The installed tools themselves, with no model called: Codex's sandbox refuses a program the
  read; OpenCode's own `read`, `bash` and `write` tools are refused the folders and nothing else;
  Gemini's own policy engine loads the policy file and denies a call that names the folders.
- `studio/test/owner-key-live.test.mjs` gives each real tool a job that tries for the scripts key.
  It calls the models, so it runs only when asked (`BOTYARD_LIVE_TOOLS=codex,...`). It has been run
  with Codex. Claude Code's deny rules were tried by hand with its prompts on: a read and a `cat`
  it was otherwise allowed were refused.

No run has been tried on macOS or Windows: the rules are written in those systems' path forms and
checked as text. The live test is the one to run there.

**Which folders the crew works in is a permission.** A folder on a project is a folder a bot can be
given work in, so a bot that can add one can point the crew at any folder you can read. Making,
changing and archiving a project, and adding, moving and removing its folders, is therefore a
setting on each bot, **May shape projects** (a bot's settings, on the map and the phone). The bot
that leads the crew starts with it; every other bot starts without, is refused, and is told to ask
its lead or you. You and the crew's scripts are not held to it. A yard from before this setting
keeps working: on the first start after the update, the lead and every bot that had already changed
projects keep it, and Status says who for a week. No bot, with the permission or without, can give
a project Botyard's own data folder, its keys folder, a folder inside either or one that holds
either (a link to one counts as the folder itself); the one exception is the `projects` folder
inside the data folder, where Botyard puts a project it fetched. The map's port calls the engine
as you, so on Linux, where Botyard can look up which program called, a bot's own process is refused
there where bots or projects are changed. On macOS and Windows it cannot tell, and nothing refuses
a bot's run that calls the map's port there.

Free models are run by providers you did not choose one by one. Do not give a free-model bot a
project with secrets in it.

## Secrets

- Botyard never types or stores a password. It opens each tool's own sign-in.
- A key you paste on the setup page goes to `$BOTYARD_HOME/keys/<name>.key`, readable by you alone,
  and is never sent back to a page.
- A secret variable you give a bot is kept in a file of its own, readable by you alone; every read
  through the API shows it as hidden.
- The phone's door keeps only a hash of each phone's key.
- The map's sign-in keeps only a hash of the pass phrase and of each device's session.
- Run logs hold what a tool printed. If a tool prints a secret, it is in that run's log in your
  home folder; logs never leave your computer.

## Away from home

WireGuard (`tools/away.mjs`) is the private way: only your phone and your computer can read the
traffic. The Cloudflare way (`edge/`) ends HTTPS at Cloudflare, which can therefore read what
passes; the Worker lets through only requests carrying a gate secret that the door hands to phones
already paired, and the door still checks the phone's key.

## Supported versions

Fixes go into the newest release. There are no long-lived older branches.
