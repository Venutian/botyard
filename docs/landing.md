# From first run to main

Work is finished when it is in main. This page is about the time between a builder's first run and that merge:
how to measure it, where it went on a real month, and the rule that came out of it. The short version: **a landing
is refused to the builder only for what the work did.** A main that fails its own tests, or a project folder with a
file in the way, is not the work's, so the work is not sent back for it.

## Measure it

```bash
node studio/tools/landing-measure.mjs --days 30
```

Reads only: the store is opened read-only and the repositories are only asked for their history. It ends with how
the tries of the landing step and the tests step ended, and whose each failure was. `--list` adds every
piece, slowest first; `--json` gives the same as data; `--until <ISO time>` ends the window somewhere else;
`--behind 20` sets what counts as far behind main.

A piece of work is found from the merges on main's own line: a merge named after a job landed that job's piece, with
its checks, fix rounds and rulings. The time from the builder's first run to the merge is split into legs. A moment
a run was going counts as what that run was. A moment nothing ran counts as waiting for whatever started next.

| Leg | What it is |
| --- | --- |
| building | the builder's runs before the first check |
| between the builder's runs | the builder stopped and started again later: a run that failed to start, a hold, a limit |
| waiting for a check to start, checking | the checks |
| waiting for a fix round to start, fix rounds | the builder's runs after a check |
| waiting for a ruling, waiting for the owner | a ruling bot at work, or a card |
| waiting for the landing step | everything was done and nothing ran until the merge |
| landing | the landing step or a landing job at work |

## What a month showed

One yard, 30 days to 11 December 2026, 606 pieces landed in 22 projects: median 1.6 hours, a quarter over 8.5 hours,
the worst 22 days.

| Leg | Hours | Share |
| --- | ---: | ---: |
| waiting for the landing step | 5,756 | 47% |
| between the builder's runs | 2,930 | 24% |
| waiting for a check to start | 1,506 | 12% |
| waiting for a fix round to start | 1,012 | 8% |
| building | 335 | 3% |
| waiting for a ruling | 309 | 3% |
| checking | 231 | 2% |
| fix rounds | 172 | 1% |
| waiting for the owner, landing | 51 | 0% |

The wait for the landing step is not a queue. 486 of the 606 pieces were merged within five minutes of their last
run. 28 pieces waited more than a day, and those hold nearly all of the hours: work that was done, refused at the
landing, and merged days later by a landing job somebody had to make. 82 pieces were more than 20 of main's commits
behind when they landed (median 2), and real conflicts were rare: 9 landings.

So the landing step was read try by try. Of 231 tries, 93 failed:

| Failed tries | Why |
| ---: | --- |
| 51 | main's own tests: the same tests failed for other work in the project too |
| 26 | the project's folder was in the way: a changed or untracked file the merge touches, or another branch |
| 9 | the work conflicts with main |
| 2 | the work's own tests, or it cannot be told |
| 5 | the guard (a pass was missing), or other |

77 of the 93 had nothing to do with the work. Each one took the track's fail line: back to the builder, who had
nothing to fix. 30 requests were first refused that way, 10 of them landed on that trip (a median of five hours
later), and about 400 runs followed the refusals.

## The rule

The landing step (`studio/server/engine/track-tools/land.mjs`, with `land-cause.mjs`) now tells whose failure it is.

**The checks fail on the merged tree.** The same check is run on main as it stands, apart from the project's folder.

| Main by itself | The landing |
| --- | --- |
| passes | fails: the work broke it, and the failure goes back to the builder, as before |
| fails the same tests | lands. The result says which tests main fails, and Health names the project until a landing there passes again |
| fails, and the merged tree fails more | fails, and the findings list only the tests the work added. The rest are named as not the builder's to fix |
| cannot be compared (one run names its tests, the other does not) | fails, as before |

Failing tests are read from the output of the usual runners (TAP, node:test, jest, vitest, mocha, pytest, go, cargo,
unittest). A check that names no tests is compared by its last lines. Main's result is kept per commit of main, so
ten landings on one red main run main's tests once; a failing result is kept for half an hour, a passing one until
main moves.

A request that must not land on a red main sets the input `red_main: hold` (on the request, or in the track's
defaults). The landing then waits until main passes.

**The project's folder is in the way.** The folder is on another branch, a tracked file the merge touches is
changed, or an untracked file sits where the merge adds one. The step fails with `wait` in its result, and the
engine (`studio/server/engine/step-wait.mjs`) tries it again as the same round: after 5, 10, 20 and then every 30
minutes, nine tries, about three hours. No fail line is taken and no round is used. The trip says what it waits for
("Waits, tried again in 10 min: The project's folder has changes to files this merge touches: …"). When the waits
are used up, the failure goes to the track's ruling step with the reason, never to the builder.

**The repository waits for your yes.** Botyard runs no git in a repository a run may have made
([projects](../studio/docs/projects.md)). The landing waits the same way, but for as long as it takes: only you can accept it,
so it never goes to a ruling.

**The tests step, before the checks.** The built-in track's `tests` step (`track-tools/tests.mjs`) runs the test
command in the builder's folder (which gets its own packages from its lockfile first when it has none) and follows the same table: when it fails there, main is asked, and work that fails
only what main fails goes on to its checks. Main's result is the one the landing step uses, so the two steps run
main's tests once between them. On the same month this step failed 22 of 370 tries, 10 of them the same way as for
other work in the project.

**Git cannot make the trial merge at all** (a repository it may not write to, a broken object). That is not a
conflict and not the work's: the landing waits the same way.

Any script step can do the same: leave `"wait": { "why": "folder", "files": [...] }` beside `"verdict": "fail"`.

A conflict with main, a missing pass and a failing test the work added go back as they did.

**Tests the work takes away.** A suite with a test file gone still passes, so no check that runs it can see the
loss. (One yard, 15 Dec 2026: a build deleted a test file of 43 tests while its message spoke of something else; it
landed, and only CI after the push turned red.) Before the checks, the landing step lists the test files the work
deletes (`track-tools/land-tests.mjs`: `*.test.*`, `*.spec.*`, `test_*.py`, `*_test.py`, `*_test.go`, `test_*.gd`; a
rename is no delete). Each must be named, by its path or its file name, in the work's own commit messages, on a line
that also says it was taken out (deleted, removed, dropped, moved, gone, folded ...): "the phone test is back" names
no deletion, and the wording "test", "file" or "back" never counts (one yard, 16 Dec 2026: a direct commit deleted a
70-test file under such a message and main ran under its floor). Else the work goes back with the list and nothing is merged. A yard's own landing scripts call the same tool:
`node land-tests.mjs --repo DIR --base main --commit SHA` ends with status 1 when a removed test is not named. A direct commit or a merge that never went through the landing
step is caught by a person with `node land-tests.mjs --repo DIR --check SHA` (a merge commit is checked as its second
parent against its first), then `node tools/test-floor.mjs` for the floor. Only a commit hook would stop a direct
commit before it lands, and `tools/hooks/` is not changed by a landing job.

**The repository's own test floor.** When the merged tree has `tools/test-floor.mjs`, the landing runs it after the
release check, whatever the request names as its test command, so a request made from a GitHub issue (which names
none) still runs every suite. Botyard's own floor runs both suites and fails when any test fails or fewer pass than
`tools/test-floor.json` says; in a fresh trial tree it installs the studio's packages first. A failing floor follows
the table above.

## How long the tests may take

One run of a project's checks (the test command, the release check, the test floor) may take 120 minutes, in the
tests step and in the landing, on the work and on main. `BOTYARD_TEST_LIMIT_MIN`, set for the service, changes it
(decimals allowed). A run past it is stopped and the findings name the limit; main stopped that way counts as not
run, and nothing is kept. The two steps that run the checks get at least two (tests) or four (landing) such runs and
an hour as their own limit, a day at most, whatever `timeoutSec` their track names.

## The number to watch

Health has the row **First run to main**: for the requests that reached main in the last seven days, the median and
the worst time from first run to main, and how the landing step's tries ended (merged, went back to the builder,
waited). It needs attention when a landing has waited an hour, when main fails its own tests in a project, or when
finished work has been out of main for a day.

On the day this was written the row read: 72 requests in seven days, median 2.5 hours, worst 3.9 days; 123 tries of
the landing step, 63 merged, 60 went back to the builder. The count that went back is the one that should fall. Run
the measurement again a week later for the legs.

## What this does not fix

- A main that stays red still needs its own fix. The row names the project and the tests; nobody is given the job by
  this change.
- Something keeps writing files in the project's folder. The landing now waits for it instead of failing, and the
  row names the files, but the writer is not found here.
- The second longest leg, "between the builder's runs", is work that stopped before it was done. It is not a landing
  matter and is not touched.
