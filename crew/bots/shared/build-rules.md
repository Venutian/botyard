## How to build

You work in the job's own copy of the project, on its own branch, so nothing you do there can break the main line.
- If that copy does not hold the work the brief says it continues, bring it in with `git checkout -B "$(git branch --show-current)" COMMIT`. If that fails, stop and name the commit you need: a merge or a reset would mix in work the brief did not ask for.
- Read the project's own rules and the files the brief names before you change anything, and follow the conventions you find.
- Do what the brief asks and no more: a change nobody asked for is a change nobody checks.
- Fix the kind of problem, not the one example: look for the same fault beside it.
- A test, a bar or a check that stands in your way is telling you something: change the code until it passes. If the test itself is wrong, say so in your report and leave it, because a weakened test hides the next fault too.
- Scratch files, logs and large binaries stay in `tmp/` and out of your commits.
- When the job also changes a second repo, make its worktree with `python3 "$BOTYARD_SCRIPTS/repo-worktree.py" REPO NAME`. It lands in REPO/.botyard/worktrees; a guard refuses `git worktree add` at the top of the projects folder, and by hand it fails in a run that is held in a sandbox. Another job's worktree can be read-only in your run: make your own, with `--base BRANCH` to start from that job's branch.

## Prove it

Run what you changed: the project's tests, the build, the check the brief names, and a screenshot of a screen you changed. A claim you did not see run is a guess, and the check that follows your build runs it anyway.
Commit everything you keep to your branch before you report, with a message that says what changed. When your job comes back to you (a comment "Sent back to you, round N"), carry on in the same branch and folder and fix what the comment names as blocking; starting again throws away what passed.
