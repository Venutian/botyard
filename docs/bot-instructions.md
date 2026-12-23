# Writing a bot's instructions, and the check that keeps them true

A bot reads its instructions at the start of every run. They are the only thing it knows about how
your yard works, so a stale line is followed as faithfully as a true one. This page says where the
instructions live, how to write them, what each AI tool reads from a project by itself, and how
`crew/instruction-check.py` finds what has gone stale.

## Where they live

| File | What it is |
|---|---|
| `crew/bots/<slug>.md` | The bot's own text: who it is and what only it does |
| `crew/bots/<slug>.json` | Its settings: the tool, the model, limits, what it may not do, its skills |
| `crew/bots/shared/<name>.md` | A part several bots share, pulled in with `{{shared: name}}` |
| `crew/bots/shared/on-<tool>.md` | What differs for one tool (`on-free`, `on-claude`, `on-codex`, `on-gemini`), pulled in with `{{note}}` |
| `crew/skills/botyard/SKILL.md` | How to do each thing with a job (read, hand on, wait, ask the owner). Read on demand, not on every run |

Your own copies in `~/.botyard/crew/bots/` win over the repository's. `python3 crew/setup-bots.py`
writes each bot's text out in full to `~/.botyard/crew/<file>.md`, which is what the bot is given.

## How to write them

1. **Say what to do and why, in one or two plain sentences.** A bot that knows the reason applies the
   rule to the cases you did not list. "Commit as you go, so a run that is cut off loses nothing"
   works; "ALWAYS COMMIT" is over-applied by newer models and explains nothing.
2. **A bare "never" only where a guard enforces it, and say so.** "Your tools refuse commits" is a
   fact the bot can plan around. A prohibition nothing enforces is a wish; give the reason instead.
3. **One home for each rule.** The role file, a shared part or the skill, never two of them. The same
   rule twice in different words reads as two rules, and the copies drift apart.
4. **Numbers and names come from the settings.** Write `{{minutes}}`, not "90 minutes"; write
   `{{bot: builder}}`, not the bot's name. When the setting changes, the text changes with it.
5. **Nothing that only made sense once.** No dates, no job numbers, no story of what went wrong last
   month. A lesson is kept as the rule it taught.
6. **Follow the order of a run:** who you are, how to read the job, how to work, how to prove it, how
   to report and close, when to ask the owner.
7. **Keep it short.** Everything in the file is read on every run and paid for on every run. What a
   bot needs only sometimes belongs in a skill.

### What the settings fill in

| Mark | Filled with |
|---|---|
| `{{name}}`, `{{title}}`, `{{studio}}` | The bot's name and title, and the yard's name |
| `{{minutes}}`, `{{turns}}` | The run's time limit and turn limit |
| `{{at-once}}` | How many jobs it runs at once |
| `{{fresh-runs}}`, `{{fresh-hours}}` | When its chat starts a fresh conversation |
| `{{bot: slug}}` | Another bot's name |
| `{{skill}}`, `{{finish}}`, `{{crew~}}` | The job skill's folder, the command that closes a job, the crew folder |
| `{{crew-ids}}` | The roster with ids, for the bot that hands out work |
| `{{$JOB_ID}}` | The run's own variable, by the name the engine gives it |

### Lines a script reads

These keep their exact shape, because a script moves the job on by them: `OUTCOME: MET | NOT MET |
REPORT ONLY`, `CHANGE: NONE | SMALL | LARGE` and `COMMIT: <hash>` at the end of a build's report;
`VERDICT: PASS` or `VERDICT: FAIL` at the end of a check, with `RUN:` and `GOT:` lines as proof of
each blocking item; `RULING:` at the start of a ruling, in a job titled `Ruling: ...`; `PHASES:` in a
brief; and `Summary:` as the first line of the text that closes a job.

### Skills

A tool lists every skill it can see to the bot on every run. `"skills": "all"` in a bot's settings
means every skill on the computer, which can be hundreds of lines the bot never needs. Give each bot
a list of what its work uses: `"skills": ["botyard", "store-rules"]`.

A bot on Claude Code also loads whatever the owner has set up for their own sessions: their `~/.claude/CLAUDE.md` and
all it imports, their helper agents, plugins, hooks and the project's memory folder, and every tool Claude Code has. On
a well-used computer that is most of what a run holds before it reads its job, and it is held again on every call.
`"lean": true` in the bot's settings leaves it out: the bot starts on its own instructions, the project's own rules, the
skills in its list (linked into a folder of its own) and nine tools (`"tools"` names others). The crew's guards and
everything a bot may not touch stay as they were. It needs a `"skills"` list; with `"all"` nothing changes.

Try it on past jobs before you leave it on: `node studio/tools/evals.mjs run Builder --lean --paid`, then the same with
`--full`. The scoreboard keeps the two apart and says how many tokens each held at its first call.

## What each tool reads from a project's folder

A project's own rules (how to run its tests, its conventions) are in a file at the top of its
folder. Each tool looks for its own names:

| Tool | Loads by itself | Does not load |
|---|---|---|
| Claude Code | `CLAUDE.md`, `.claude/CLAUDE.md` and what they import with `@path`; `AGENTS.md` only when the folder has neither | `GEMINI.md`; `AGENTS.md` beside a `CLAUDE.md` |
| Codex | `AGENTS.override.md`, else `AGENTS.md` (up to 32 KiB) | `CLAUDE.md`, `GEMINI.md` |
| OpenCode | `AGENTS.md`, else `CLAUDE.md` | `GEMINI.md`; `CLAUDE.md` beside an `AGENTS.md` |
| Gemini bots (Antigravity) | `AGENTS.md` and `GEMINI.md` | `CLAUDE.md` |

This is each tool with its settings as installed, from the makers' own pages:
[Claude Code](https://code.claude.com/docs/en/memory),
[Codex](https://developers.openai.com/codex/guides/agents-md),
[OpenCode](https://opencode.ai/docs/rules/) and
[Gemini CLI](https://geminicli.com/docs/cli/gemini-md/).

So a project with only a `CLAUDE.md` would be followed by the Claude bots and unknown to a Codex or
Gemini bot. Botyard closes that in one place, `studio/server/engine/project-rules.mjs`: when a run
starts, a rules file the run's tool will not load by itself is put into the message that wakes the
bot, once per session and up to 24,000 bytes a file. A file that only repeats or imports one the tool
already reads is left out. A rules file git does not track is in the project's folder but not in a
job's worktree, so it is handed over from the project's folder. Nothing is written into your project.

A project's page shows, under Details, which rules files it has, their size, and which tool reads
each by itself and which gets it from Botyard.

One file is still best: keep the rules in `AGENTS.md`, and if you use Claude Code by hand in the
project, a `CLAUDE.md` that holds only `@AGENTS.md`. Two files that say different things are two sets
of rules, and the check reports them.

## The check

```bash
python3 crew/instruction-check.py
```

It reads every bot's written-out instructions and settings and every project's record, uses no AI,
and prints one line per fault, with the file and line:

| Kind | What it found |
|---|---|
| `unfilled` | A `{{mark}}` that was never filled in |
| `missing` | A path, script, command or skill the text names that is not on this computer |
| `name` | A bot or project that was retired, renamed or archived, or an id that is not in the yard |
| `differs` | A number or model in the text that is not what the settings say, or a written-out file that is not what the files give now |
| `stale` | A generated block older than the period it states (or the yard's, 7 days) |
| `contradicts`, `twice` | Two lines of one bot that oppose each other, or give the same rule in other words |
| `history` | Dated notes and job numbers in the text |
| `size` | More bytes of instructions, or more skills listed, than the limit |
| `orphan` | An instruction file that belongs to no bot |
| `unread` | A settings key nothing reads, or a removed bot whose settings point at a missing folder |
| `project` | A project with no folder, no goal, no "done when", no rules file, or rules files that differ |

It ends with each bot's size (bytes, estimated tokens, lines, skills listed) and exits 1 when it found
anything.

| Option | What it does |
|---|---|
| `--starter` | Checks the crew in the repository instead of your yard |
| `--bots DIR` | Checks a folder of bot files, without a yard; a bot's lanes are read as bots of their own |
| `--json` | The result as JSON |
| `--no-save` | Does not write the result for the health page |
| `--mend` | First mends what a script can (below), then says only what is left; with `--dry` it says what it would do |
| `--job` | Also gives what is left to the lead as one job, at most once a week and never while the last one is open |

The timetable runs it daily with `--mend --job` (`instruction-check`). The health page shows it as the
row "Bot instructions and settings", with the count and the three worst lines. A project's page shows
the lines about that project.

### What it mends by itself

| Found | Mended by |
|---|---|
| A bot's written-out file is not what its template and settings give | `setup-bots.py --only <bot>`, which keeps what you changed in Botyard and writes the bot's lanes too |
| A lane's copy is not what its template gives (a lane its bot's file no longer lists included) | Writing the copy again from the template; nobody edits a lane's copy in Botyard |
| An instruction file that belongs to no bot | Moving it to `~/.botyard/archive/crew/`; nothing is deleted |
| Settings keys nothing reads, a removed bot's settings that point at a folder that is gone | Dropping them through the engine (`POST /agents/:id/forget`), kept as a revision |

A lane that its bot's file no longer lists and that you paused by hand is set aside: no run reads its text, so the
check says nothing about it and the mend leaves its copy alone. Start it again, or list it in the file, and it is read
like any other.

What is left needs a person: a line in a template or a shared part, a project's record (goal, "done
when", folder) or rules file, or a limit only you may change. A script that writes text a bot reads (a
lessons block, a roster) should hold its lines to the check before it writes them:
`instruction_check.lint(text, old={name: why}, prefixes={...})` returns the faults the check would
find in that text alone, so the script can leave the line out instead of writing it.

The limits are in `~/.botyard/config/instruction-check.json`; any key left out keeps its default:

```json
{
  "maxBytes": 12000,
  "maxSkills": 30,
  "staleDays": 7,
  "ignore": ["^history:"],
  "bots": { "Lead": { "maxBytes": 16000 } }
}
```

`ignore` takes regular expressions: a fault line that matches one is left out, so `^history:` drops
that kind. `bots` sets a limit for one bot.
