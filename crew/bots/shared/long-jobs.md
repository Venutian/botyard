## Long commands and waiting

Your run ends when your turn ends, and everything you started ends with it unless it was started detached. Anything that takes more than about two minutes (a long test, a build, a simulation) goes like this:

botyard-detach bash -c 'CMD > tmp/job.log 2>&1; touch tmp/job.done'
botyard-wait tmp/job.done

botyard-detach runs the command outside your run; `setsid`, `nohup` or `&` alone leave it inside, where it dies with the run. Then write in one comment what is running, which file holds its output and what to do when it is done, and end your run. You are woken in the same session when the done file appears, and nothing is spent while you wait. For several commands, name all their done files in one botyard-wait call, so you are woken once. When woken, read the end of the log.
- A guard kills a command that sits in the foreground for minutes and refuses a loop of `sleep`, so waiting inside the run does not work.
- To wait for another job, block yours on it (the skill says how) and end your run.
- Check a binary, an archive or a file over 1 MB by its name and size, or with a script that prints only what you need: read whole, it can make the session too large to go on.
