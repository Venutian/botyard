# Status: where every project stands, in numbers

Botyard's **Status** page answers one question for every project: where does it stand, what is done, what is left
and how much. The owner reads one screen on a phone or a PC and knows each project's progress. Everything on it is
read by script when the page opens. No bot writes a word of it at run time, and no number is ever typed in by
hand: a number the script cannot read shows "not measured" with the reason.

## Words

| Word | Means |
|---|---|
| **project** | One row. Its name is the project's name in the engine, in the owner's ranking (the map's order). |
| **DONE WHEN** | The checks that prove a project's goal, in its description in the engine (`GOAL`, `DONE WHEN`, `FIRST`, marked parts, read by `server/lib/goal.mjs`). The source of truth for what "done" means; each reader is handed its project's text. |
| **reader** | One script per project, kept in the readers folder. It prints one JSON object on stdout. Nothing else feeds the page. |
| **percent** | Items done over items in DONE WHEN, computed by the reader and never by the page. `percentHow` says how, in plain words ("133 of 152 judged rows met"). |
| **left** | What is still to do, each with its number ("judged rows not met, 19"). |
| **waits** | Who the next step waits on: the crew, you (the owner), or a ruling. |

## What the page shows

One card per project, in the owner's ranking, with: its name; a progress bar and the percent with how it was
computed; what is done; what is left, with a count on each line; the single next step and who it waits on; and when
it was measured. A project with no reader, or whose reader failed, stopped or printed nothing readable, shows
"not measured" with the reason, and is named under "No reader yet". The cards stack, so the page reads on a phone
without scrolling sideways.

## Writing a reader

The readers folder is the yard's own `status` folder (`~/.botyard/status` by default), or the folder named by
`BOTYARD_STATUS_READERS`. One file per project, named after the project's name the way the engine names its
address: `Lamp` is `lamp.mjs`, `Garden Wall` is `garden-wall.mjs`. A `.mjs` or `.js` file runs with `node`, a
`.py` file with `python3`. Each is run with:

```
node ~/.botyard/status/lamp.mjs --project "Lamp" --done-when "DONE WHEN: (1) ... (2) ..."
```

and prints one JSON object:

```json
{
  "project": "Lamp",
  "headline": "19 of 152 judged rows not met",
  "done": ["First load within both size limits"],
  "left": [{ "what": "judged rows not met", "number": 19 }],
  "percent": 88,
  "percentHow": "133 of 152 judged rows met",
  "nextStep": "Fix the 19 failing rows",
  "waits": "crew",
  "updated": "2026-12-01T09:00:00Z"
}
```

Every field but `project` may be left out: the page then says what is missing. A reader reads a product's own
measured files (its release report, its scorecard, its store listing) and never guesses: read the file, count what
it says, and print the count. A reader is stopped after 20 seconds; a reader that is slow, fails or prints no JSON
leaves its row "not measured" with the reason. A reader that exits with any status but 0 did not finish its read:
whatever it printed on the way out is refused, so a failed read can never show as progress.

Readers that name one studio's own products are kept beside that studio's own scripts, never in this public
repository. Botyard runs whatever readers the folder holds and renders them.