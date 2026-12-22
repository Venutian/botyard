# Whole pieces: who owns a part of a project

A yard can cut work into many small jobs, each with its own brief, builder, check and ruling. For some work that
is right: a bug fix, a money test, a crew script. For work whose quality is judged as a whole (how a scene looks,
how a game system plays, how a page reads), many small pieces from different bots can each pass their own check
while the whole gets worse. Each piece judges one part, and the rulings stack.

`studio/server/engine/pieces.mjs` measures this on the yard's own record, with no model and no writes, and names
the piece that owns a part of a project, so new work on that part can go to the owner and not to a new piece.

## Words

| Word | Meaning |
|---|---|
| **piece** | One goal in one project: every job whose title has the same goal. "Fix 2 of X", "X · Build (round 3)" and "Check LH-12: X" are all piece X. |
| **area** | The folder a changed file is in, cut to four parts (`src/render/sky/haze.ts` is in `src/render/sky`). A file at the top is its own area. |
| **scattered** | An area that at least four pieces from at least two bots changed in the window. Nobody owned it. |
| **owner** | The piece with the most finished work in the areas a new job will change, lately. Its newest job is where a new round goes. |
| **common area** | An area more than a quarter of a project's pieces changed (a `tools` or `scripts` folder every piece adds to). Nobody owns it. |

The files are what the engine writes on each finished job (`changed.files`, see `overlap.mjs`), so the measure reads
real changes, not guesses from briefs. These are left out because they say nothing about which part of the product
a job was about: lists every job adds to (a changelog, a decisions list), lock files, files made from the code,
tests, and documents.

## The measure

```
node studio/tools/pieces-measure.mjs [--store <studio.db>] [--days 30] [--project <name>] [--top 10] [--json]
```

It opens the store read-only and writes nothing. For each project it prints the scattered areas (pieces, bots,
jobs, over how many days), then the replay:

- **replay**: the record is walked in time order. At the first finished job of each new piece, `ownerOf` is asked
  with only the work finished before that moment: did an earlier piece own the areas this one changed? The count is
  how many new pieces a "give it to the owner" rule would have sent to an earlier piece, and how many of those came
  from another bot. The rule is weighed on past work before anything is switched on.

An owner counts only when it worked in at least half of the new job's areas, so a job that touches one shared file
of a big piece is not handed to it.

## What the numbers do not say

- A routed piece is not proof the work would have been better with one owner. It says the work landed where
  another piece had just been working, which is where stacked rulings come from.
- An area is a folder. A large folder (all of a game's rendering) is one area. For looks that is intended: the look
  of a frame is one piece. For code it can join two unrelated pieces. Hand-check a sample before trusting a share.
- Only finished jobs with recorded files count. A yard that started recording `changed` recently has a short window.

## Using it

A planner that is about to open a new piece calls `ownerOf(files, jobs, { projectId, goal })` with the files the
brief names (or `overlap.predict`'s guess). When it returns an owner, the work becomes a new round on the owner's
job (`job`), for the owner's bot (`bot`), carrying the new goal as findings, the way a back-line sends work back to
the job it was built on (`docs/tracks.md`). Nothing in the engine does this by itself yet. The measure comes first.
