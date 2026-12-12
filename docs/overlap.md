# Two jobs on the same files

Two jobs cut from the same main can both pass their checks and still not merge: the second one to land conflicts
with the first. Botyard has a rule for it, a measurement of how often it happens, and a replay of the rule over a
real month. The short version: **the rule is off by default, and on the record it should stay off.** It watches and
counts instead. What cured more is in "What the measurement found".

## The rule

Before a job's first run, Botyard guesses which files it will change, with no model:

| How sure | From |
| --- | --- |
| likely | the brief names the file: a path in backticks, or on a `FILES:` / `AREA:` / `TOUCHES:` line. A file the brief says to leave alone ("do not change `x`") is not counted |
| maybe | at least half of the finished jobs of its kind in the repository changed the file (the kind is the title with codes and numbers taken out) |
| sure | only for a job that has started: the file is changed in its folder already |

A job whose guess, at the confidence the settings name, meets a file of a job under way in the same repository waits
for that job to be in main, and then starts from the new main. The job says why: "Waits for LH-12: both change
`src/map.js`". It is on the job's page (the row "Waits for"), on Status under "Waiting for another job", and the same
at phone width. A waiting job is not a run and not a failure, and the jobs behind it start in their usual order.

Never held: a critical job; a landing step (title matches `never`); a job told which commit to start from; a job whose
brief names nothing; a check, fix round or ruling of the job under way; your chats. A wait ends when the other job is
in main, when its branch is gone, or after `waitMinutes`, and a job that waited its limit is not held again.

## Settings

In `config/runs.json` in Botyard's home, all optional (these are the defaults):

```json
{ "overlap": { "on": false, "watch": true, "waitMinutes": 45, "landMinutes": 30, "confidence": "likely",
               "never": "^(Land|Merge)\\b", "shared": [], "off": [] } }
```

- `on`: hold jobs. With `on: false` and `watch: true` nothing is held, and what would have been held is written down.
- `waitMinutes`: the longest a job waits, in all.
- `landMinutes`: how long after its last run a job that is not in main yet still counts as under way.
- `confidence`: the weakest guess that holds a job (`maybe`, `likely`, `sure`).
- `shared`: files every job may change at once (a changelog, a scorecard). Files that 15% of a repository's jobs change are left out by themselves.
- `off`: projects, by name, the rule never holds in.

## The Health row

"Jobs on the same files" says how many jobs wait now and for how long, how the waits of the last seven days ended, the
share of waits where the two jobs did change a file in common, and the share of guessed files that were changed. It
turns red when most waits were for nothing or a job waits past its limit. While the rule only watches, it says how
many jobs it would have held and how many of those would have met.

Every finished job has what it really changed written on it, so the guess is scored on your own yard's work.

## Measure your own yard

Both read only: the store is opened read-only, and trial merges write to a temporary folder.

```bash
node studio/tools/conflicts-measure.mjs --days 30 --list
```

finds every merge the yard's scripts refused, makes each merge again against main as it stood, and says which were
real, what stood on main's side, and what each cost in runs.

```bash
node studio/tools/overlap-replay.mjs --days 30 --wait 45,120 --confidence likely,maybe --list
```

replays the rule over the same days: jobs held, job-hours waited, held for nothing, conflicts prevented.
`--cache <file>` keeps the trial merges between runs.

## What the measurement found

One yard, 30 days to 11 December 2026, eight projects, about 3,700 jobs with a folder of their own:

| | |
| --- | --- |
| comments saying a merge was refused | 313, about 126 commits |
| real conflicts (the merge conflicts when made again, or the landing script refused it) | 59, on 42 jobs; 96 runs and 22 run-hours afterwards |
| said to conflict, merge cleanly when made again | 67 commits; 201 runs and 20 run-hours afterwards |

**More than half of the "conflicts" were not conflicts.** A check treated any failure of `git merge-tree` as a
conflict. On a repository the run may not write to, git ends with 128 ("insufficient permission for adding an
object"), not 1, and the work went back to its builder for a merge that was clean. Botyard's own landing step had the
same shape; it now says "git could not make the trial merge" and does not call it a conflict
(`studio/server/engine/track-tools/land.mjs`). A check script of your own should do the same: only exit 1 with file
names is a conflict.

**Most real conflicts were old branches, not two jobs at once.** Of the 54 whose files are known:

| What stood on main's side | |
| --- | --- |
| a job that ran entirely before or after (the branch was old) | 31 |
| this job was built and waited to land; the other started after | 6 |
| the other job was built and not yet in main when this one started | 8 |
| the two ran side by side | 6 |
| a commit made straight on main | 3 |

Work took a median of 196 minutes from first run to main, a quarter of it over 11 hours. For the 14 conflicts a wait
could have touched, the later job would have had to wait 22 and 37 minutes in two cases and 6 to 39 hours in the rest.

**No one kind of file is to blame.** Source or tests were in 47 of the 54. Lists every job adds to and files made
from the code were each in 11, never alone, so a merge driver or keeping such files out of branches would not have
cured one conflict.

## What the replay found

The rule as set by default (`likely`, 45 minutes), over the same 30 days:

| | |
| --- | --- |
| first starts the rule could hold | 2,588 (929 more named their starting commit, 100 were landing steps, 81 critical) |
| with a guess | 179 (7%): most briefs name no file |
| held | 13, for 8.4 job-hours; 6 to the limit |
| the two jobs did change a file in common | 1 of 13 |
| real conflicts prevented | 0 of 59 |

At `maybe` and with waits up to eight hours it holds 21 jobs for 18 job-hours and still prevents none. The guess
itself: 46% of files named in a brief were changed, 20% of files guessed from jobs of the same kind.

So on this record the rule costs waiting and lands nothing sooner. It would start to pay on a yard whose briefs name
their files and whose work lands within the hour; the Health row shows when that is so. Until then: fix checks that
call a git failure a conflict, and land finished work sooner.
