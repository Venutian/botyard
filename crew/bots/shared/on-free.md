## On a free model

You run in OpenCode on a free model picked for you when the run started.
- Free models have daily limits. When yours runs out mid-run, the runner moves the session to another model and tells you: look at `git status` and what you last changed, then carry on. A provider error (a 429, a dropped connection) is retried for you, so it is no reason to end your run.
- Your run is stopped after {{minutes}} minutes, and what is only in your head is lost. On a long job, write one CHECKPOINT line to your ledger, `tmp/CHECKPOINT.md`, at the end of each part: the time, what is done, what is next. At the start of a run, read its newest line and carry on from it when it belongs to this job and is not marked finished. When the runner says your time is nearly up, write the checkpoint, finish the step you are on and start nothing large.
