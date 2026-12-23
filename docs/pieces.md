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

## Holding a piece: claims

`studio/server/engine/claims.mjs` turns this into a rule. While somebody holds a piece, new work on it does not start
beside them: it is written down for the holder instead.

**Who holds one.** A request on a track, or a plain build, whose brief names its piece, until it ends:

```
PIECE: the look at dusk
AREA: src/render, data/look
```

A session outside the board (the owner's own coding session, or a person) holds one too. A worktree of a project's
repository that is not the yard's own and changed in the last hours is seen by itself, within five minutes. Work in the
project's main folder is not seen: take it by hand.

```
python3 crew/claim.py take --project Lighthouse --piece "the look at dusk" --area src/render
python3 crew/claim.py list
python3 crew/claim.py release <id>
```

**What meets a claim.** Work whose brief names the same piece, or whose folders are at least half inside the claim's
area. The folders are read from `AREA:`, else from the files and folders the brief names. A brief that names none meets
nothing: a claim never holds work it cannot show to be on the piece.

**What never waits.** Critical work, landings, the holder's own steps and checks, and an ask that says who decided it
(`"alongside": "The lead: a trial the holder asked for"`, or a line `ALONGSIDE:` in a plain job).

**Small work holds nothing.** Bugs and chores name no piece. On a real yard's record, two requests in the same folders
at the same time changed the same part of the product in only about four in ten cases, so a claim for every job would
have held a lot of good work. A named piece is judged as a whole; that is what makes two of them one too many.

| `claims` in `config/runs.json` | |
|---|---|
| `"mode": "watch"` | The default. Writes down what it would have held (`claim.would_hold`) and lets it start |
| `"mode": "block"` | A request for a held piece is refused with the holder's name; a plain build waits, with the reason on it |
| `"mode": "off"` | Nothing is looked at |
| `"projects": { "Lighthouse": "block" }` | One project ahead of the rest |
| `"sessionHours": 12` | How long after its last change a worktree still counts as somebody working |

The Status page lists who holds what, on the PC and the phone. `ownerOf` above is still there for a planner that wants
to know who worked on a part before, when nobody holds it now.
