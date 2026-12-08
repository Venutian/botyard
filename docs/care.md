# Care levels

A project that is done should not keep making work. Each project has a **care level** that says how much attention it
gets. You set it on the project's page (on the PC and on the phone), in the row under its goal.

| Level | What happens |
| --- | --- |
| **Build** | The default. The lead plans work toward the project's DONE WHEN. |
| **Keep** | Done, fixes allowed. Nothing is planned for it; a job is opened only when you ask for one. |
| **Watch** | Done, and checked by a script every few days (7 unless you say otherwise), with no AI and no job. A job is opened only when a check turns red. |
| **Frozen** | Nothing runs on it and no job is opened. |

A project with no level set is at Build. If its DONE WHEN reads done (or it is marked completed), its page proposes
Watch; if its DONE WHEN is "none" (nothing to finish or check), Keep; if its goal is parked whole, Frozen. A proposal changes nothing until you take it.

## Where it is kept

The level is a mark in the project's description, like the goal's other parts:

```
CARE: watch
CARE: watch every 3 days
```

Only you set it. When a bot or a script rewrites the description, the engine keeps the mark as it was. One exception: the bot or script that made a project (a script that opens a project for a test, say) may set its level too, so it can wind the project down when its work ends; you can hand a project's care to another one with `PATCH /projects/:id { "careBy": "script:<name>" }`, or take it back with `null`.

## How it is held

- **The engine** refuses a job a bot or a script opens in a project at Keep, Watch or Frozen, with the reason. Not
  refused: your own jobs, a job whose brief has an `OWNER ASKED:` line saying where you asked for it (not at Frozen),
  the watch check's own job (at Watch), a job made under an existing one, and the next step of work already open there
  (`X · Check`, `Fix 1 of X · Build` while `X` is open), so work in flight finishes. At Frozen no run starts on the
  project's jobs either; the wake waits until the level changes.
- **The lead** is told what the level means in his chat when you change it.
- **Your own planners** can read the level with `crew/care.py` (`care_of`, `quiet_names`, `allowed`) and leave such
  projects out before they try.

## Watch checks

`crew/care-watch.py` runs every hour from the timetable and runs each Watch project's checks when they are due. The
checks are commands, listed in `<config>/watch-checks.json` (or the file `--checks` names):

```json
{
  "projects": {
    "Website": [
      { "name": "links", "command": ["node", "~/tools/link-check.mjs", "https://example.org"], "timeout": 300 }
    ]
  }
}
```

A check passes when its command exits 0. When one fails:

- one job is opened in the project for the lead, with the end of the check's output; only one at a time per project;
- never a second job for the same failing check: if its job is closed while the check is still red, that is reported
  on the health report instead;
- when the check passes again, the script closes its job and says so.

## Health

`crew/health.py` reports (from the watch's last round): a Watch project with no check set, a check still red after its
job was closed, and a Keep, Watch or Frozen project where bots or scripts still opened jobs in the last week.
