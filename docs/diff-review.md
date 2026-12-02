# Diff review before landing

When a bot's work is ready to land, the reviewer reads the real change before it goes into main. The review shows
the files changed, each hunk with line numbers and syntax colour, the test and check results, and the job's brief
beside it. The reviewer can:

- **Approve and land.** It is merged into main now. Nothing is pushed.
- **Send back with comments.** Click or tap a line to comment on it. The comments and an optional note go to the
  builder as its next brief, in the same job and branch, one line each as `path:line: what to change`.
- **Reject.** The request stops and nothing is merged. Its jobs and branch are kept.

## Who reviews

The built-in track `build-check-land` has an optional input, `land_review`. Set it once in the track's defaults or
per request:

| `land_review` | Before landing |
|---|---|
| empty (default) | Nobody looks again: the passes are enough, as before. |
| `owner` | The step **Look at the change** waits on a card, *Ready to land: …*. The card's kind is *Merging finished work*. A standing card rule for that kind answers it as it answers any merge card, so whoever already rules still rules. The card has no default answer, so it never answers itself after a day. |
| `ruler` | The ruler (else the lead) reads `git diff main...<commit>` against the brief and the tests. It ends with `VERDICT: PASS` (land it), `VERDICT: FAIL` with `path:line: what to change` lines (sent back to the builder), or `VERDICT: STOP` (rejected). |

Any track can do the same. A gate or bot step with `landReview: true` is a look before landing, and
`onlyIf: "name=value"` runs a step only when that input says so. A look step is not a check, so it never blocks the
land guard by itself.

## Where it is

- **PC.** The card on a job, and the gate on a trip, have **Look at the change**. It opens the review sheet: the diff
  on the left, the answer, the checks, the brief and the commits on the right. Click a line to comment, or press
  Enter on it.
- **Phone.** The same button opens the review screen. The service sends it as view blocks: tiles, the checks, the
  brief in a fold, and a `diff` block (`src/ownView.ts`). Each file opens with a tap, long lines scroll sideways,
  and a tap on a line opens a comment. A change past 3000 lines shows what fits and says the PC shows all of it.
- Any own page can send a `diff` block too. The PC draws it read-only on a sheet.

## How it is read

The engine says which commit, project folder and main line (`GET /trips/:id/work`). The service reads the diff with
git, the same way it reads a job's change: settings that could run a program are pinned off, only two commits are
compared, and the working tree is never read. Syntax colour is done once on the service (`lib/code-colour.mjs`), so
the PC and the phone colour a line the same way: keywords, strings, comments and numbers.

| Path | What |
|---|---|
| `GET /api/studio/review?trip=` · `GET /v1/trips/:id/review` | the review (the phone's has its view blocks) |
| `POST /api/studio/review` · `POST /v1/trips/:id/review` | `{ action: approve \| back \| stop, note, comments: [{ path, line, side, text }] }` |
| `POST /trips/:id/gate` (engine) | the same answer at any gate; `stop` rejects, `comments` join the note |
