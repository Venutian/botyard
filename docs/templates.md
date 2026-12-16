# Bot templates: the gallery of ready-made bots

A template is a bot someone has already written: its settings, its instructions, and a short card
that says what it does. The templates are listed on **Add a bot**, on the map and in the phone app,
under "Start from a template". One click adds the bot to your crew. Its chat opens, and the bot has
already spoken: its first message says what it does and asks the one thing it needs to start.

Anyone can add a template to the gallery with a pull request. This page says what a template is, how
to write one, how to send it, and what the check refuses.

## What ships

| Template | What it does |
|---|---|
| Release Notes | Writes release notes from what landed since your last release, for the people who use the product |
| Dependency Updater | Updates a project's packages one at a time, runs the tests after each, and says which are safe to land |
| Flaky Test Finder | Runs your tests many times, names each one that passes and fails with no change, and says why |
| Docs Keeper | Runs every command your docs give and checks every name they use, then fixes what no longer matches |
| Morning Briefer | Writes you a short note on the crew: what finished, what is stuck and why, what waits for you |

They all run on free models, so they cost nothing and need no account. After a bot is added you can
change anything about it on its page: its AI, its limits, its instructions.

## How a bot speaks first

When a bot is added from a template, Botyard opens its chat and puts the card's first message there,
in the bot's own name. No AI run is spent on it: the words come from the template. The bot is woken
when you answer, and that run is shown both its own first message and your answer, so it knows what
it asked. A template's instructions say what the bot does with the answer: most make themselves a job
on the project you named, then tell you in a sentence or two what they will do.

## What a template is

One folder in [`crew/templates/`](../crew/templates), named in small letters with dashes
(`release-notes`), holding exactly three files:

```text
crew/templates/release-notes/
  bot.json    its settings
  bot.md      its instructions
  card.json   what the gallery shows
```

### bot.json: its settings

The same words as a bot of the starter crew (`crew/bots/<slug>.json`), and only these:

| Setting | What it is |
|---|---|
| `name` | Its name, 2 to 40 characters. A second copy in one crew gets a number after it |
| `title` | A few words under its name |
| `does` | One or two sentences on what it does. The bot that hands out work reads this |
| `role` | `builder`, `checker`, `reviewer`, `researcher` or `general` |
| `ai` | `free`, `claude`, `codex` or `gemini`. Prefer `free`: it needs no account |
| `model` | The model id, or `auto` on free models |
| `effort` | `low`, `medium`, `high` or `xhigh` |
| `minutes` | The most one run may take, 5 to 120 |
| `turns` | The most turns in one run, up to 300, or leave it out |
| `atOnce` | How many of its jobs may run at once: 1 or 2 |
| `mayNot` | What its tools refuse: always `push`, and `commit` or `edit` for a bot that only reads |
| `skills` | The skills it uses, by name, from those that ship in `crew/skills` (`botyard` is the job skill) |
| `look` | How the yard draws it: `colour` (`#2f7cf6`), `hat`, `build`, `gear`, `face` |

Anything else is the owner's to give, never a template's: variables and keys, a folder of its own,
who it answers to, leading the crew, longer runs, more runs at once.

### bot.md: its instructions

Write them to the standard in [bot-instructions.md](bot-instructions.md): what to do and why, in plain
sentences, in the order of a run, and short, since every word is read on every run. A template's
instructions are whole: they do not pull in the starter crew's shared parts, so they work in any yard.

- Start with `You are {{name}}, {{title}} at {{studio}}.`
- The only marks are `{{name}}`, `{{title}}`, `{{studio}}` and `{{minutes}}` (the run's time limit).
- Say what the bot does when the owner answers its first message, in a part of its own. A bot that
  works in a project usually finds the project's id, makes itself a job there with the answer in its
  brief, and says so in one or two sentences. Your `botyard` skill says how to make a job.
- Say how a run goes, how to prove the work, how to report and close the job (with the `OUTCOME:`,
  `CHANGE:` and `COMMIT:` lines when it commits), and what is the owner's alone.
- Under 12,000 characters. No em-dashes.

### card.json: what the gallery shows

```json
{
  "name": "Release Notes",
  "does": "Writes release notes from what landed since your last release, for the people who use the product.",
  "hello": "Hello, I'm {{name}}. I write release notes from ... Which project should I write them for, and where do they go?",
  "worksWith": ["A project that tags its releases in git", "A reviewer bot to read the notes before you do"],
  "tags": ["releases", "changelog"]
}
```

| Field | What it is |
|---|---|
| `name` | The same as `name` in bot.json |
| `does` | One line, up to 140 characters |
| `hello` | Its first message, 60 to 600 characters. Say what it does, then end with the one question it needs answered to start, and ask no other. `{{name}}` is its name |
| `worksWith` | One to four things it works better with: a kind of project, another bot, a routine |
| `tags` | Up to six short words, for the search |

## Try it, then send it

1. Make the folder and its three files.
2. Run the check from the top of the repository:

   ```bash
   node tools/template-check.mjs
   ```

3. Try it in the demo yard (`npm run demo` in `studio/`): open Add a bot, find your template, add it,
   and read its first message in its chat. The demo starts no AI run, so to see the bot answer, add it
   to a yard of your own and reply in its chat.
4. Run the tests (`npm test` in `studio/`) and the release check (`node tools/release-check.mjs`).
5. Open a pull request with the folder and nothing else. Say in it what the bot is for and what you
   tried it on. CI runs the same check, and a template that fails it is not merged.

## What the check refuses

`tools/template-check.mjs` reads every template and prints one line per fault. The tests run it, and
so does CI. The service also refuses to list a template with anything wrong, so a broken one is never
offered.

| It refuses | For example |
|---|---|
| A malformed template | A missing or extra file, a file that is not valid JSON, a setting it does not know, a card whose name is not the bot's, a first message with no question or two questions, instructions that do not start with who the bot is, a mark other than the four |
| A secret | A key, a token or a private key, by the release check's own patterns, and long random-looking strings |
| A path on one computer | A home folder (`/home/…`, `/Users/…`, `C:\…`) or `~/…` |
| One person's set-up | A name, a product or an address from one person's yard, by the release check's own lists |
| More than a bot may have | No `push` in `mayNot`, a role that leads the crew, variables, a folder, who it answers to, `"skills": "all"`, a skill that does not ship, over 120 minutes, over 2 runs at once, over 300 turns |
| Two templates with one name | A second "Release Notes" |
