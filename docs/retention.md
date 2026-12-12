# What Botyard keeps, and for how long

Botyard writes a log for every run, a small folder for every run, and one store file (`studio.db`). Left alone they
only grow. Once a day the timetable's `retention` job runs `crew/retention.py --apply`:

| What | Where (in Botyard's home, `~/.botyard`) | The rule |
| --- | --- | --- |
| Run logs | `run-logs/<studio>/<bot>/<run>.ndjson` | gzipped in place after 14 days, removed after 90 |
| Run folders | `runs/<run>/` | removed after 90 days |
| The store | `studio.db` | a checked copy in `backups/store/` once a day, the newest 3 kept |
| Kept work of cleared worktrees | `crew/prune-kept/` | never removed, unless you set a number of days |

A gzipped log still opens on the run's page and in its trace. Never touched: the log or folder of a run that is still
going or of a job that is still open, whatever its age; the timetable's own logs; any copy of the store you made yourself.
When the store cannot be read, nothing is compressed or removed, because nobody can say which jobs are open.

## See it first

```bash
python3 crew/retention.py
```

prints what is kept (logs by age and by bot, run folders, the store by table, backups, kept work) and what a pass would
do and free. It changes nothing. `--json` gives the same as JSON; `--apply` is the pass.

## Your own rules

The shipped values are in `crew/retention-rules.json`. Write the ones you want changed in `config/retention.json` in
Botyard's home, in the same shape; `0` days means never:

```json
{ "runLogs": { "removeAfterDays": 30 }, "storeBackup": { "keep": 7 }, "limits": { "diskFullPercent": 85 } }
```

To stop the daily pass, switch the `retention` job off on the Timetable.

## The Health row

"Data kept" on the Health page turns red when the disk is fuller than `limits.diskFullPercent` (90), the store is larger
than `limits.storeGb` (2), or the store has had no backup for three days.

## Getting a backup back

Stop Botyard, then:

```bash
gunzip -c ~/.botyard/backups/store/studio-YYYYMMDD-HHMMSS.db.gz > ~/.botyard/studio.db
```

and remove `studio.db-wal` and `studio.db-shm` beside it before you start Botyard again.
