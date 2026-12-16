# Is it Botyard or my computer?

When the crew stops or a page looks wrong, the cause is most often one thing on this computer: a paused bot, an AI
tool that is signed out or out of its limit, memory, the network, or a page from before an update. Botyard checks
most of these itself and says so in plain words. This page starts with what you see, then the checks in order,
quickest first. Every check names the page, button or command to use.

Most answers are on two pages of the map: **Setup** (the health checklist, "N things need a fix" at the top) and
**Status** ("Does everything work", the same checks). **Check again** on Setup asks every part again.

## What you see

| What you see | Most likely cause | Check |
|---|---|---|
| The map does not open at http://127.0.0.1:5274 | Botyard is not running, or is restarting | [1](#1-is-botyard-running) |
| The map shows an old page after an update | The page in your browser is from the build before | [2](#2-an-old-page-after-an-update) |
| Nothing starts: jobs sit in Work, **Up next** | The pace is at Stop, memory is short, a limit on runs at once, or no internet | [4](#4-nothing-starts) |
| Needs you says "The yard has stood still since ..." | Jobs are in bots' hands, but under 30 minutes of runs in the last hour | [4](#4-nothing-starts), then [5](#5-one-bot-is-stuck-and-the-others-are-fine) |
| One bot does nothing while the others work | The bot is paused, its AI is signed out or out of its limit, or its job was stopped | [5](#5-one-bot-is-stuck-and-the-others-are-fine) |
| A job is blocked with a note that its last runs changed nothing | The breaker stopped it: four runs in a row left nothing | [5](#5-one-bot-is-stuck-and-the-others-are-fine) |
| A run ends saying the AI is out of its limit, or asks for a sign-in | The AI tool's own allowance or sign-in, not Botyard | [6](#6-a-bot-is-out-of-its-limit-or-needs-a-sign-in) |
| A bot says "No free model answers now", or a job shows **Waiting for a free model** | The free models' daily allowance is used up, or the provider is busy | [7](#7-a-free-model-does-not-answer) |
| The phone app cannot reach the yard | Not on the same Wi-Fi, the firewall, or no way set up for away from home | [8](#8-the-phone-cannot-reach-the-yard) |
| A tool on the Tools page stops: "The system killed it, almost always because the computer ran out of memory" | The computer ran out of memory during the run | [9](#9-a-run-was-killed-for-memory) |

## The checks, in order

### 1. Is Botyard running?

Open http://127.0.0.1:5274 (the demo is on 5275).

- Nothing answers: start it. The desktop app starts it when you open the app. From the source, run `npm start` in
  `studio/`. As a service on Linux, `systemctl --user status botyard.service` says whether it runs, and
  `journalctl --user -u botyard.service -f` shows its log.
- "Port 5274 is in use": Botyard is already running, in a terminal, as a service or in the app. Open the address above.
- The desktop app says Botyard did not start: press **Log** in its top bar for what Botyard wrote.
- The first start after a clone builds the map, which takes about a minute.

Restarting Botyard never stops a bot in the middle of its work: each run has a small keeper process of its own, and
the engine books the run when it is back.

### 2. An old page after an update

A page left open checks which build the service hands out. When the service has a new build, the page waits until
that build has stood for ten minutes and you are not typing, then shows **Updated, reloading** with a **Later**
button, and reloads. To see the new page at once, reload it yourself.

- From the source: after you pull a newer version, run `npm install` and `npm run build`, then start again. Without
  the build, the service keeps handing out the old page.
- The desktop app: **Restart to update** (Windows and the AppImage) installs the update and opens Botyard again. On
  macOS, **Install update** opens the new disk image. With the .deb, **Get update** downloads it.
- While the service restarts, the page does not answer for a moment. Wait, then reload.

### 3. Read the health checklist

Open **Setup**. What needs a fix is at the top, each with one sentence that says what to do. Each row is **Works**,
**Needs a fix**, or **Not checked** (set up, but not asked yet). Press **Check again** after you fix something. The
rows that answer most questions on this page:

| Row | It says |
|---|---|
| The engine | Whether the engine answers. If not, start Botyard again; its log says why on a line that starts with `[botyard]` |
| Internet | Whether this computer reaches the internet, and how many runs wait for it |
| Memory available | Memory free, and whether new runs are held because it is short |
| Swap in use | Who holds the swap and what frees it |
| The crew is working | Minutes of runs in the last hour |
| Free models | Whether a free model answered in the last day |
| One row per AI tool | Installed, and signed in where the tool can say |
| Jobs that run without changing anything | The jobs the breaker stopped |
| The phone's door | Whether a phone is paired and the door answers |

### 4. Nothing starts

Open **Work**, then **Up next**. Each waiting job says why it waits, in the order the engine starts them: "The bot is
paused", "It waits on LH-12 to finish", "Starts now". **Status** shows the first ones under "In line to start".

Then look for what holds every bot at once:

- **The pace.** When your yard has a throttle for this computer, the top bar shows the level (Sprint, Run, Jog, Walk,
  Crawl or Stop). At Stop, heavy work is paused and the top bar shows **Resume**. Press it, or pick another level.
  A yard without a throttle tool has no pace control, and nothing is held by it.
- **Memory.** The engine starts no new run while memory is short (under 2 GB or 8% free, a nearly full swap with
  little memory free, or programs waiting on memory). The **Memory available** row says "New runs are held since ...".
  They start by themselves when there is room; your chats with a bot still run. Close heavy programs, set a bot's
  **Jobs at once** lower, or set the pace lower.
- **Runs at once.** `maxRuns` in `config/runs.json` in Botyard's home holds the whole crew to that many runs (0, the
  default, means only each bot's own limit). Each bot has its own **Jobs at once** in **Crew**, the bot, **Change its
  settings**.
- **The internet.** Runs on an AI service wait while the computer is offline and start by themselves when it is back.
  The **Internet** row says so.
- **The helpers.** The helper scripts move finished work on to its check. If **The helper timetable** row needs a fix,
  open **Routines and helpers** and press **Turn the timetable on**. A helper that failed ten times in a row is
  switched off; **Turn on again** starts it.

### 5. One bot is stuck and the others are fine

Open **Crew** and press the bot.

- **Paused**: press **Resume**.
- Press **All its runs** and open the newest. It says how the run ended and why, and the log shows what the bot read,
  ran and said. A sign-in or limit error shows there (check 6).
- A run with no sign of life for 45 minutes (no output, no work on the processor) is stopped and started again once.
  A second quiet stop on the same job within a day blocks the job with the reason.
- **The breaker.** When a bot's last four runs on a job ended well but left nothing (no commit, no new status, no
  document, card or new job) and nothing new came in, the job is blocked and its note says why. The row **Jobs that
  run without changing anything** lists these jobs. Open the job and do one of these: write what is missing
  (**Comment**), set it back to todo, or give it to another bot. It starts again by itself.
- A job waiting for you is in **Needs you**, not stuck: answer its card.

### 6. A bot is out of its limit or needs a sign-in

These come from the AI tool, not from Botyard. Each tool keeps its own sign-in, and Botyard never sees a password.

- Open **Setup**. Under AI tools, each tool says whether it is found and signed in. A signed-out tool has a sign-in
  button, which opens the tool's own sign-in in a terminal. Where no terminal can be opened, the page shows the
  command to run. Botyard cannot tell for every tool: a row that reads "Not checked" is answered by the bot's next run.
- **Usage** in the top bar shows each AI's use and what is left.
- To keep a bot working while its AI is out of its limit, move it to another AI: **Crew**, the bot, **Change its
  settings**, **Which AI runs it**. Its instructions and limits stay. The helper **fallback** in **Routines and
  helpers** does this by itself and moves it back later.
- Botyard has limits of its own too: a job, a track or a bot over its token budget does not start a run. The job says
  why once, and starts by itself when the reason is gone. The helper **token-guard** pauses Claude bots at your token
  limit, so the week's allowance lasts.

### 7. A free model does not answer

Free models have a daily allowance per provider. When none answers, the job is not failing: it shows **Waiting for a
free model** and when Botyard asks again by itself (about ten minutes after the last try). After six tries in a row it
waits for you. The run says, for each model it asked, the provider, the HTTP status and what the provider said.

- **Retry now** on the job, on the map or the phone, asks at once.
- More free models at once: **Setup**, **Get a free key** beside a provider, then **Paste a key**.
- Or move the bot to Claude, Codex or Gemini (check 6), or wait until the next day.
- The **Free models** row says when one last answered, and **Free runs and the pace** how many wait for one.

### 8. The phone cannot reach the yard

- **Setup**, the row **The phone's door**. "No phone has been paired" means press **Pair a phone** and point the
  phone's camera at the code. If the door does not answer, restart Botyard; if port 5288 is taken by another program,
  set `BOTYARD_PHONE_PORT` to a free one.
- At home, the phone must be on the same Wi-Fi as the computer, and the computer's firewall must let port 5288 in.
- Away from home the phone needs one of the ways in the README's "Away from home": WireGuard, Tailscale or Cloudflare.
  Each has its own row on Setup once it is set up, with what to fix.
- The app shows **Update the app** when it is older than the yard can serve: install the newer app from the latest
  release.
- If the app says the two clocks disagree, set the phone's or the computer's clock to the right time.

### 9. A run was killed for memory

- **A tool on the Tools page.** "The system killed it, almost always because the computer ran out of memory" means the
  system stopped it from outside. Try again when less is running. A tool that needs much memory can say
  `"heavy": true` in its `tool.json`: it then goes through the yard's heavy-job wrapper when `config/tools.json` names
  one, which decides when it runs. See [tools.md](tools.md).
- **A bot's run** (Linux with systemd). Each run has its own memory limit, half of the computer's memory unless set,
  and a run that goes past it is stopped by the system, not the rest of the computer. Open the run (**Crew**, the bot,
  **All its runs**) to see how it ended. To give runs more, set `memoryGb` in `config/runs.json` in Botyard's home.
- The **Memory available** and **Swap in use** rows say what holds the memory now, and what frees it.

## When it is Botyard

If every check above passes and it still fails, it may be Botyard. Open an issue at
https://github.com/Venutian/botyard/issues with:

- what you saw, and what you did just before;
- the rows on **Setup** that need a fix, copied as they read;
- your system (Windows, macOS or Linux) and how you run Botyard (the app, `npm start` or the service);
- the lines of the service's log around the time it went wrong: the app's **Log** button, the terminal, or
  `journalctl --user -u botyard.service` on Linux.

Leave out keys, tokens and anything private in the log. A security problem goes by the way in
[SECURITY.md](../SECURITY.md), not an issue.

More on each part: [getting-started.md](getting-started.md) (installing, and a short table of first-day problems),
[standing-still.md](standing-still.md), [breaker.md](breaker.md), [status.md](status.md) and
[How Botyard works](../studio/docs/how-botyard-works.md).
