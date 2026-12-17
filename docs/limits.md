# A bot's AI limit and its backup

Claude and Codex give a subscription a share of use per window (five hours, a week), and Antigravity has its own
allowance. A bot that starts a run with too little left gets the run refused, and the job waits for nothing. Botyard
moves the bot to its backup AI before that happens, says so on each of its jobs, and brings it back after the reset.
A bot with no backup left waits for the reset instead of failing, and the map and the phone say until when.

## The chain

A bot's file names its backups: each of its `fallbacks` marked `"for": "backup"`, in the order the file gives. The
bot's own AI comes first, then the first backup, then that backup's backup, and so on:

```json
{
  "name": "Lead",
  "ai": "claude",
  "fallbacks": {
    "gemini": { "model": "gemini-3.8-flash-high", "for": "backup" },
    "codex": { "for": "backup" }
  }
}
```

Lead runs on Claude; when Claude is low it moves to Gemini; when Gemini is out too it moves to Codex. Each AI is in a
chain once, so a move never loops. A fallback without `"for": "backup"` is not a backup (it is there for a person to
pick, or for a checker's lanes). A Codex bot that names none keeps the old way: Gemini, then Claude. The art bot has
no backup.

## When a bot moves

`crew/fallback.py` (every two minutes, `crew/timetable.json`) asks `crew/limit_ahead.py` for each bot on a paid AI:

- **What is left.** The tool's own reading of each window (`crew/usage.py`: Claude writes it in every run's log,
  Codex in its session files), less what this yard's runs on that AI used since the reading. Antigravity only says
  which of its models are used up, and until when.
- **What the bot's next run needs.** The bigger end (three in four) of what this bot's last 20 runs on that AI used,
  as a share of the window. The share a run takes is learned from the window's reading and the runs booked in it:
  Claude's limit follows a run's cost, Codex's its tokens. A bot with fewer than three runs there is judged by all
  runs on that AI; with nothing measured, a run is taken as 2 % of a week or 10 % of a five-hour window.
- **The decision.** The bot runs on the first AI of its chain whose every window has at least that much left. So
  the last part of a window is used by the bots whose runs fit in it, and only the bot whose runs do not fit moves:
  a limit is used up on real work before it resets, not stranded by a flat 10 %.
- **Near the reset, it waits.** An AI that is short and resets within 30 minutes is waited for instead of moved off.
- **Back.** A bot on a backup goes back up its chain only once the AI it left has reset, so a reading that moves a
  little does not send it to and fro.

A move rewrites the bot through `setup-bots.py` (the move is kept in `limit-moves.json` in the crew folder, which
`setup-bots.py` reads) and writes one line on each of its open jobs:

> Claude was low on its limit, so this job moved to Gemini until 14:00.

> Claude has room again, so this job is back on Claude.

A check that moves to another AI says so the same way: "This check moved from the free models to Gemini because the
free models are busy or resting." When Codex refuses a run anyway (the old safety net), the job says "Codex ran out
of its limit, so this job moved to Gemini until 14:00." The same lines go to `fallback.log` in the crew folder.

## When nothing has room

When no AI in the chain covers the run, or the one it would wait for resets within 30 minutes, `fallback.py`
writes a wait on the bot (`metadata.limitWait: { until, why, ai, kind }`) and clears it when the AI has room again.
The engine (`studio/server/engine/limit-wait.mjs`) holds the bot's runs until then: the wake stays queued, no run is
made, and it starts by itself once the time is past. The owner's chats with the bot are not held.

- The map's Bots list and the bot's page: "Out of its limit. Runs again at 14:00." (or "Waits for its limit to
  reset. Runs again at 14:00."), with the reason under it. A bot that moved says why it runs on its backup.
- The job's page: "Waits for its bot's AI limit, no run is spent: ..." and its place in the line says the same.
- The phone: the same words on the Bots screen and the bot's screen, tagged "Out of its limit".

## When a run is refused anyway

A run that Claude, Codex or Gemini refuses because its limit is used up is booked `provider_quota`
(`studio/server/engine/limit-refusal.mjs`), not as the bot failing, and leaves one wake (`retry_after_limit`) held until
the reset the message names ("try again at 9:13 PM", "resets 5pm", "in 2 hours"), else the bot's `limitWait`, else 30
minutes, in this computer's time. The job says "Codex is out of its limit: this job runs again at 21:13". The wake goes
at once on Retry or when `fallback.py` has moved the bot to another AI; after 6 refusals in a row the job says once that
it waits for a Retry.

## Try it without changing anything

```
python3 crew/fallback.py --dry-run
```

prints each move or wait it would make now from the real readings, and writes, moves and notes nothing.

## Not covered

Free-model bots are not judged this way: their limits are learned per model by `crew/free-limits.py` and paced by
the free pace. A reading is only as new as the last run that wrote it, so a window read hours ago is corrected by the
runs booked since, not read again.
