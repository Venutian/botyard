# A yard that stands still

Every check on the Health page looks at one part of Botyard. A yard can do nothing while each part reads as fine: a
planning job that made nothing stays open and holds the next plan, a queue that looks full of work no bot can start.
So Botyard also looks at the yard as a whole, every five minutes.

## The rule

The yard stands still when all of this is true:

- The pace is not Stop, and has been the same for a whole hour.
- Botyard has been running through that hour.
- At least one job is in a bot's hands: to do, in progress or in review. Chats, hidden jobs, blocked jobs and the
  backlog do not count.
- All bot runs of the last hour add up to less than 30 minutes. Runs side by side each count, so three bots working
  the whole hour are 180 minutes.

It ends when an hour holds 45 minutes of runs again, when the pace goes to Stop, or when no job is in a bot's hands.

## What happens

- A fault is listed under "Needs you": "The yard has stood still since 14:05 on 3 Dec", with the minutes measured,
  the number of jobs in bots' hands, the three jobs untouched the longest and the number of cards waiting on you.
- The phone app alerts on it through its live line (the notification channel "Yard stands still").
- ntfy pushes it when pushes and "Faults" are on ([ntfy.md](ntfy.md)). Without "details" the push says only that the
  yard has stood still.
- The helpers that failures switched off are tried again once.
- The Health page's row "The crew is working" shows the last hour's minutes at any time, and is not ready while the
  yard stands still.
- The service's log says when it began and when the yard moved again.

A yard that stands still again later is a new fault and a new alert.

## Settings

In `config/runs.json` in Botyard's home, all optional (these are the defaults):

```json
{ "standingStill": { "on": true, "minutes": 30, "overMinutes": 60 } }
```

`overMinutes` is the span looked at, `minutes` the runs under which that span counts as standing still.
