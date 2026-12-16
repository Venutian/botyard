---
name: botyard
description: How a bot works with its job in Botyard - read the job, report, close it, wait on another job, hand work to another bot, ask the owner on a card, attach a file. Use at the start and the end of every run.
---

# Working with your job

You were woken for one job. Botyard's engine holds it: its description, its thread of comments, its
status. You reach the engine over HTTP on this computer, with what your run was told. In a shell the
variables are read through one helper, so their names can change in one place:

```sh
. "$(dirname "$0")/scripts/run-vars.sh"     # or the full path of this skill's scripts folder
api=$(run_var API_URL)      # the engine's address
key=$(run_var API_KEY)      # your pass for this run
job=$(run_var JOB_ID)       # the job you were woken for
me=$(run_var BOT_ID)        # you
studio=$(run_var ID)        # this studio
```

Every call carries your pass, which also says which run it is:
`-H "Authorization: Bearer $key"`, and `-H 'Content-Type: application/json'` when it sends a body.

## Close your job

The command is at the end of your instructions, which also say why it is the last step of every run.
From this folder it is:

```sh
bash scripts/job-update.sh --status done <<'MD'
Summary: <one or two plain sentences: what changed, and where it stands>

What changed, how you checked it, what is not done.
MD
```

- The `Summary:` line is shown at the top of the job's page. Plain sentences, no headings, no lists,
  no job codes alone; when the job is blocked or waiting, say what on. Then a blank line, then the report.
- `--status` is one of `done`, `blocked`, `in_review`, `todo`, `in_progress`, `cancelled`.
- `--issue-id ID` is for another job than the one you were woken for. Close another bot's job only
  when your own job says to.
- A `done` report whose COMMIT line names no real commit, or not the tip of its branch, is refused
  before anything is sent, and the script says why.

## Read

- Your job: `GET $api/api/issues/$job`. Its thread: `GET $api/api/issues/$job/comments`.
- The studio's open jobs: `GET $api/api/companies/$studio/issues?status=backlog,todo,in_progress,in_review,blocked&limit=100000`
  (the plain list stops at 500). Finished ones since a time: `...issues?settledSince=2026-01-31T00:00:00Z&limit=100000`.
  One job by its code: `GET $api/api/issues/NGE-12`. Never ask for every job (`issues?limit=100000` alone): it is
  megabytes and holds the engine up.
- The bots and their ids: `GET $api/api/companies/$studio/agents`. Projects: `GET $api/api/companies/$studio/projects`.

## Hand work to another bot

```sh
curl -sf -X POST "$api/api/companies/$studio/issues" -H "Authorization: Bearer $key" \
  -H 'Content-Type: application/json' -d '{
  "title": "The product, then what will be different when it is done",
  "description": "The brief: the outcome, where to work, how to prove it.",
  "assigneeAgentId": "<the bot id>", "projectId": "<the project id>", "parentId": "'"$job"'", "status": "todo"}'
```

The bot is woken by the job. To wait for it, block your own job on it and end your run; you are woken
when it is done: `PATCH $api/api/issues/$job` with `{"status": "blocked", "blockedByIssueIds": ["<its id>"]}`.
A job blocked on nothing, or on yourself, wakes you again at once, every time.

A comment wakes whoever the job is assigned to, and they read the whole thread again. Comment only
when it changes what they do: `POST $api/api/issues/<id>/comments` with `{"body": "..."}`.

## Ask the owner on a card

The owner answers from "Needs you" in Botyard, which only shows cards. One card per decision, the
option you recommend first, each option saying what it costs.

```sh
bash scripts/ask-owner.sh --title "Short title of the decision" \
  --question "The question, in one or two plain sentences." \
  --option "Do this (recommended)|What it costs." --option "Do that|What it costs." \
  --kind choice --key what-it-is-about
```

Say what the decision is about with `--kind`, every time:

| `--kind` | The card is about |
|---|---|
| `money` | spending money |
| `release` | a store release |
| `delete` | deleting work that is not merged |
| `art` | final art |
| `signin` | something only the owner can sign in to |
| `merge` | merging finished work |
| `send` | sending or publishing something |
| `access` | a tool, folder or command you were refused |
| `choice` | a choice between ways to do the work |
| `other` | anything else (also what a card with no kind is) |

The first five are the owner's alone: nobody and nothing answers them for the owner. State the true
kind. Botyard still reads the card's words and makes a card about money, a release, deleting unmerged
work, final art or a sign-in the owner's own whatever kind it states, so a wrong kind gains nothing; a
kind that is not on the list is refused.

It refuses to send a card with no question or fewer than two options: something with no choices is a
comment on your job, not a card. `--multi` lets the owner pick more than one. If you send the card
yourself, the shape is `{"kind": "ask_user_questions", "decisionKind": "choice", "title": "...", "payload": {"questions": [{"id":
"choice", "prompt": "...", "selectionMode": "single", "options": [{"id": "a", "label": "...",
"description": "..."}]}]}}`; Botyard answers 400, saying what to send, when there is nothing to answer.

Mark the option you would choose with `(recommended)`: that is the card's default. The owner has a
day to answer; after that Botyard applies your default by itself and wakes you with it (the result says
`appliedByDefault`). The owner can still take it back for seven days, and you are told if they do. A
card with no recommended option, or one about money, deleting work that is not merged, a store release,
final art or a sign-in, is never answered for the owner: ask those only when you must. The same
question asked again while it waits is counted on the first card, not shown twice.

The owner may have a standing rule for an ordinary kind ("always yes to merging from this bot in this
project"). Then your card is answered the moment you send it: the card you get back is not `pending`,
has `answeredByRule`, and `ask-owner.sh` says so. Go on with that answer in the same run; it counts as
the owner's. The owner can take it back for seven days, and you are told if they do.

Say what the owner agrees to, above the answer: `--step` once per step in order, `--cost`, `--risk`
and `--undo`. Do it on every card that changes something. On a card only the owner may answer, a missing
undo is shown as "The bot did not say", and `ask-owner.sh` warns you.

```sh
bash scripts/ask-owner.sh --title "Move the site to the new host" --question "Move it this week?" \
  --option "Move it (recommended)|An hour of my time." --option "Wait|Nothing." --kind money \
  --step "Copy the files" --step "Point the name at the new host" \
  --cost "5 EUR a month" --risk "Up to an hour offline" --undo "Point the name back; the old host stays a month"
```

The owner may set a card aside for an hour, until tomorrow or until Monday. It comes back by itself,
and its default answer waits for it: four hours after it comes back at the earliest.

### Ask for a key

Never ask for a key, a password or a token in a question or a comment. Ask on a key card:

```sh
bash scripts/ask-owner.sh --asks-key lighthouse-deploy --title "Paste the deploy key" \
  --question "In the host's settings, under Keys. It lets me deploy the site." \
  --url "https://host.example/keys" --risk "It can deploy and delete the site" --undo "Delete the key at the host"
```

The owner pastes it into a hidden field, on the PC or on the phone (never through the outside link).
Botyard saves it to `keys/<name>.key` in its home folder, readable by the owner alone, and wakes you; the
card's result is `{"outcome": "stored", "file": "keys/<name>.key"}`. The key itself never passes through
the job, a chat or a run. The name is lower case letters, numbers and dashes. The owner may say no.

Otherwise set your job to `in_review` and end your run: you are woken with the answer. Withdraw a card that
went stale: `POST $api/api/issues/$job/interactions/<card id>/withdraw`.

## Where you may write

Your run writes its own job's folder and its temporary folder (`$TMPDIR`), nothing else. Another job's
folder and the project's main folder are read-only to you on purpose ("Read-only file system"): a
check reads the build and never changes it, and finished work reaches main by landing, not by a copy.
Keep a scratch script in your own folder; to use another folder's packages, link its `node_modules`
beside your script. If your job cannot be done without a write you were refused, say so in your
report, with the path, so it is seen; do not ask for the folder to be opened.

## Attach what you make

The owner sees your work in the Library, and the Library shows only files attached to a job. A file
saved in a repository or folder is not there. So attach every picture, gallery sheet, screenshot and
document the owner should see as soon as it is made, before you end a run that waits for something.
Do not keep them for the closing report.

```sh
curl -sf -F "file=@shot.png" -H "Authorization: Bearer $key" "$api/api/companies/$studio/issues/$job/attachments"
```

## Your pass

Your pass (`API_KEY`) and every other key stay out of what you print, log, commit and send: whoever
reads one can act as you.
