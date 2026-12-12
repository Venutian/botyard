#!/bin/sh
# Puts the crew's scripts in place for this studio. Safe to run again, from wherever the repository
# was cloned.
#
#   install.sh          link the crew's scripts into the crew's folder
#   install.sh --copy   copy instead of link, for a crew folder that must not point into a clone
#   install.sh --from-job-folder   install from a job's folder over a crew that another checkout installed
#
# Run from a job's folder (a git worktree), it does not replace a crew that another checkout installed: the
# whole crew would run that one job's code, and nothing once the folder is removed. A job tries its installer
# with BOTYARD_HOME set to a folder of its own.
#
# The crew's folder is $BOTYARD_HOME/crew (default ~/.botyard/crew). Nothing else is installed:
# Botyard's own timetable runs the helpers (crew/timetable.json), and setup-bots.py seeds the bots.
set -e
here=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
. "$here/botyard-home.sh"
copy=
from_job=
for arg in "$@"; do
  case "$arg" in
    --no-timers) ;;  # accepted for older callers: there are no timers to leave out
    --copy) copy=1;;
    --from-job-folder) from_job=1;;
    -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0;;
    *) echo "install.sh: unknown option $arg (try --help)" >&2; exit 1;;
  esac
done
crew=$BOTYARD_CREW_DIR
repo=$(dirname "$here")
# A job's folder is a linked worktree: its .git is a file. Whose the crew is, its links say (or .repo, for a copy).
theirs=
if [ -L "$crew/botyard_home.py" ]; then theirs=$(dirname "$(readlink "$crew/botyard_home.py")")
elif [ -s "$crew/.repo" ]; then theirs="$(head -n1 "$crew/.repo")/crew"
fi
if [ -z "$from_job" ] && [ -f "$repo/.git" ] && [ -n "$theirs" ] && [ "$theirs" != "$here" ]; then
  echo "install.sh: not installed. $here is a job's folder, and the crew in $crew runs from $theirs." >&2
  echo "Installing from here would point the whole crew at this one job. To try the installer, give it a home of" >&2
  echo "its own: BOTYARD_HOME=\$(mktemp -d) sh crew/install.sh. To do it all the same: --from-job-folder." >&2
  exit 1
fi
mkdir -p "$crew" "$HOME/.local/bin"

put() {  # put NAME: one script or folder of the crew's, linked or copied into the crew's folder
  if [ -n "$copy" ]; then
    rm -rf "$crew/$1"
    cp -R "$here/$1" "$crew/$1"
  else
    ln -sfn "$here/$1" "$crew/$1"
  fi
}
# Every script a bot, a timer or a person runs by name from the crew's folder, and what they import.
for f in "$here"/*.py "$here"/*.sh "$here"/bot-settings.json; do
  name=$(basename "$f")
  [ -e "$f" ] || continue
  [ "$name" = install.sh ] && continue
  put "$name"
done
put agy-bin
if [ -n "$copy" ]; then
  # Copies cannot find the repository from their own place, so they are told where it is. The bots'
  # files, the skills and the scout's test stay in the repository and are read from there.
  printf '%s\n' "$repo" > "$crew/.repo"
else
  rm -f "$crew/.repo"
fi
# The commands a bot calls by name (botyard-wait, botyard-detach). A studio whose home was chosen by hand (a second studio, a
# trial) leaves the computer's own command alone.
if [ "$BOTYARD_HOME_DIR" = "$HOME/.botyard" ]; then
  ln -sf "$crew/botyard-wait.py" "$HOME/.local/bin/botyard-wait"
  ln -sf "$crew/detach.py" "$HOME/.local/bin/botyard-detach"
else
  echo "Not linked: $HOME/.local/bin/botyard-wait $HOME/.local/bin/botyard-detach (this studio's home is not the default one)."
fi
echo "The crew's scripts are in $crew."
