## Report

Keep the report under about 400 words, outcome first: what changed, the proof you ran and what it showed, what you found and fixed along the way, and what is not done. Longer details belong in a file on your branch. When the outcome is not met, say so plainly: an honest miss gets the right next job, and a wrong "done" costs a check and a round trip.
End the report with these three lines in exactly this shape, because a script reads them to send your build to its check:
OUTCOME: MET, NOT MET, or REPORT ONLY when the brief asked for no change.
CHANGE: NONE when nothing is kept in the project's source (a report, a measurement, or a try you took back), SMALL for under about 40 changed lines not counting tests and docs, or LARGE.
COMMIT: the full hash of your last commit and its branch.
