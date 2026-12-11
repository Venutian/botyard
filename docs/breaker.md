# The breaker: runs that change nothing

A job can be run again and again without anything changing: a script wakes it, the bot looks, says something, and
ends. Each such run costs time and tokens and moves nothing. The engine measures what every run left and stops this
in two ways. It is in `studio/server/engine/breaker.mjs`, asked from the runner just before a run would start.

## What a run leaves

When a run ends, the engine writes down what it left, on the run as `progress.made`:

| | |
| --- | --- |
| `commit` | a commit in the run's folder, made after the run started |
| `state` | the run set the job's status, and not to what the run before it had already set |
| `document` | a document of the job got a new version |
| `card` | the run put a card before you |
| `job` | the run opened another job |
| `request` | the run started a request on a track |
| `work` | the run left a piece of work |
| `detached` | the run started a job that outlives it (a build, a test suite, a simulation) |

A comment is not on the list. A run that only says something has changed nothing. Work that is not committed is not
seen either.

## What counts as news

News gives a job another go:

- words from you or from another bot;
- a card answered;
- the job changed by you or by another bot (set to todo, a new brief);
- the job given to another bot;
- a run you or another bot asked for;
- a wake with a reason of its own, such as `heavy_job_done` or `card_answered` (anything but an assignment, a comment
  or a retry): something happened outside the job.

A script is heard once. Its first note since the job last changed is news. Its further notes are not, whatever they
say, until a run leaves something or a person or another bot speaks. The engine's own notes are never news.

## The two rules

**The stop.** When the bot's last 4 runs on a job ended well, left nothing from the list, and no news came since they
started, the next wake is not started. The job is blocked, and a note on it says why and what starts it again. A run
that failed, timed out or was cancelled is not counted either way: that is a fault of supply (no model, no network),
not of the job.

A stopped job starts again by itself on news. Until then every wake for it is skipped, and a script that only sets it
back to todo finds it blocked again.

**No news, no run.** A script's note on a job its bot has put aside (blocked or in review) starts no run when the
bot's last run there ended well, the job is as that run left it, and the script has been heard already. The job is
left as it is. An open job (todo, in progress) is not held this way: it is run, and the stop above ends it, so an
open job is never left waiting without a word.

Your chats with a bot are never judged by either rule.

## The limits

In `config/runs.json` in Botyard's home:

```json
{ "breaker": { "runs": 4, "skipRepeats": true } }
```

`runs` is how many runs in a row may leave nothing; `0` switches the stop off. `skipRepeats: false` switches the
second rule off.

## Where it shows

- **Health** has the row "Jobs that run without changing anything": the jobs stopped now, and how many wakes started
  no run in the last day.
- **The record** has a line for every stop, every wake not started and every job started again (`breaker.stopped`,
  `breaker.skipped`, `breaker.restarted`).
- **The engine's signals** (`GET /companies/:id/signals`) carry the same counts under `breaker`.

## Trying it on your own history

```bash
node studio/tools/breaker-replay.mjs --days 7 --jobs
```

It reads the store and your repositories, changes nothing, and says which runs the breaker would not have started,
which jobs it would have stopped, and whether any run it held back changed something in real life. `--runs 4,6,8`
shows several limits side by side; `--trace <job code>` shows one job run by run.
