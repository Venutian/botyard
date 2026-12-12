# The crew's scripts stay on the checkout Botyard runs from

`crew/install.sh` links each of the crew's scripts into the crew's folder (`~/.botyard/crew`): the bots' launchers
and hooks, and what a yard's own helpers import, are found there by name. A bot's run can write that folder, because
the crew's state is kept there, and every job's folder holds its own copy of the installer. A run that installs the
crew from its job's folder points every link at that one job: the whole crew runs its unfinished code, and nothing
at all once the job's folder is removed.

Two things keep that from lasting.

**The installer refuses.** Run from a job's folder (a git worktree), `install.sh` does not replace a crew that
another checkout installed, linked or copied. It says so and changes nothing. A job that works on the installer
tries it with a home of its own:

    BOTYARD_HOME=$(mktemp -d) sh crew/install.sh

`--from-job-folder` does it all the same, for the rare case it is meant.

**The service puts the links back.** A job may be working on a commit whose installer has no refusal, so the
service looks at the links every ten seconds (`studio/server/lib/crew-links.mjs`; a few dozen `readlink` calls). A
link to one of its own scripts that points at nothing, or into a job's folder, is put back on the checkout the
service runs from. The helpers that failures switched off meanwhile are tried again at once, instead of an hour
later. The heal is written to the service's log and kept in `state/crew-links.json`.

A link that points at another whole clone of Botyard is left alone: someone may have meant it. A crew folder of
copies (`install.sh --copy`) is not looked at.

## Where it shows

Health, "The crew's scripts": how many links are watched, how often they were put back in seven days and from
where, and any that point at another clone or could not be put back.
