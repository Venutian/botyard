# Bot evals

A bot's quality is measured, not guessed. Botyard gives a bot jobs the crew already finished, and grades what it
does with the tests the real fix made pass. No AI judges a replay.

## Cases

A case is one finished job, frozen:

- the repository and the commit the job's work started from
- the job's brief, as it was written
- a grader: the test files the merged fix changed (or a script), and the command that runs them

Cases are plain files in the crew folder, so any yard can read, copy or share them:

```
<home>/crew/evals/cases/<id>/case.json    the case
<home>/crew/evals/cases/<id>/files/...    the grader's test files, at their place in the repository
<home>/crew/evals/results.jsonl           one graded replay a line
<home>/crew/evals/settings.json           optional: { "auto": ["Bot name"], "most": 5 }
```

`case.json` (format `botyard-eval/1`):

```json
{
  "format": "botyard-eval/1",
  "id": "lh-7-adds-numbers-right",
  "title": "Adds numbers right",
  "brief": "add() subtracts. Make it add, with a test.",
  "repo": { "path": "/path/to/the/repository" },
  "start": "<commit the job started from>",
  "fix": "<the job's own last commit>",
  "grader": {
    "kind": "tests",
    "files": ["lib.test.mjs"],
    "cwd": ".",
    "links": ["node_modules"],
    "setup": [],
    "run": ["node", "--test", "lib.test.mjs"],
    "timeoutSec": 900
  },
  "default": true
}
```

`links` are folders linked from the repository into a fresh worktree when missing (installed packages). A
`script` grader has no `files`, only the command; it passes when the command ends with 0.

Make a case from a finished job whose work was merged:

```
node studio/tools/evals.mjs add LH-7
```

It finds the merge on the main line (`Merge: <job title>`, or the job's code; `--merge SHA` names it), takes the
test files the fix changed, and checks the case is fair: its tests must fail where the job started and pass on
the real fix, each in a throwaway worktree. A case that is not fair is kept out of the default set.

## Replays

A replay gives a case to a bot as a hidden job on the normal engine path: its own worktree cut at the case's
commit, the run's boundary, and the Pace (at Stop nothing starts). The bot is told it is a replay and may not
push. When the run ends (or the bot marks the job done), the case's test files are laid over the worktree, the
grader runs, the result is written, and the worktree and its branch are thrown away. Each replay is graded once,
whatever number of engines are running. A run that failed before the bot changed anything (the engine missing, a
sandbox fault) is written down as "could not start" and left out of the pass rate.

Replays start:

- on demand: **Replay past jobs** on a bot's page, or `node studio/tools/evals.mjs run Builder [--model M] [--instructions FILE] [--lean | --full] [--cases a,b]`
- on their own, when a free bot's model or instructions change and the change has held an hour (at most once
  every six hours a bot; a model swapped away and back asks for nothing)

The cost is capped. A set is the cases marked `default`, at most five. Bots on free models replay on their own;
a bot on Claude or another paid engine replays only when the owner asks (the page's confirm, or `--paid`).

A replay whose bot ended its run to wait for its own tests is graded after it has gone on, not before.

## The scoreboard

The Status page, on the PC and the phone, has a **Bot evals** section: each bot on each model with how many
cases passed, the cost, the time and when, and the history of sets. A result is booked on the model the bot was
set to; a free runner may hand the work to other models on the way, which the result keeps as `ranOn`. When a bot's newest setup passes fewer of the
same cases than its setup before a change of model or instructions, a **Worse than before** warning names the
change and the cases it now fails. The bot's own page shows the same line.

One failed replay is not proof: run again on the same setup, a case often comes out the other way. The board
counts how often that happened in your yard and says so under the table. So a case counts as lost only when it
passed before and failed every time it ran on the new setup, at least twice:

- A case that failed once puts the bot under **Not sure yet**, not under the warning. A bot that replays on its
  own gets those cases run once more by itself, on the same setup, once (reason `recheck`). A paid bot's case is
  run again only when you ask: `node studio/tools/evals.mjs run <bot> --cases <id> --paid`.
- A case that failed and passed on the new setup is noise and is not counted as lost.

## Limits

A replay runs in the same repository as the real job, so a bot that searches the history can find the real fix.
A brief that names the commit to land measures landing, not building: keep such a case out of the default set.
