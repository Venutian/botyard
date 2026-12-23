#!/bin/sh
# Runs Claude Code for the bots on the owner's long-lived token, made with `claude setup-token`, so
# they keep working when the desktop sign-in ends. Without the token file it uses that sign-in.
here=$(dirname "$(readlink -f "$0")")
. "$here/botyard-home.sh"
token="$BOTYARD_CREW_DIR/claude-token"
if [ -s "$token" ]; then
  CLAUDE_CODE_OAUTH_TOKEN=$(cat "$token")
  export CLAUDE_CODE_OAUTH_TOKEN
fi
# A lean start (skill_sets.py lean_for; "lean": true in the bot's file, or a replay that asks for one): the bot's own rules,
# skills and few tools, and nothing of the owner's personal Claude set-up. Its settings are the lean copy of the same file,
# picked before the studio's own additions below, which add their guards to whichever one it is.
lean=
if [ "$BOTYARD_LEAN" = 1 ] && [ -n "$BOTYARD_BOT_SETTINGS" ] && [ -s "$BOTYARD_LEAN_DIR/$(basename "$BOTYARD_BOT_SETTINGS")" ]; then
  lean=1
  BOTYARD_BOT_SETTINGS="$BOTYARD_LEAN_DIR/$(basename "$BOTYARD_BOT_SETTINGS")"
  export BOTYARD_BOT_SETTINGS
  # The project's memory folder is the owner's sessions' notebook: a bot has the project's rules file and its job.
  export CLAUDE_CODE_DISABLE_AUTO_MEMORY=1
fi
# A studio's own additions to every Claude bot's start (a browser profile, notes put in the job's folder):
# its crew/own/claude-bot.sh is read here, in this shell, when there is one.
[ -r "$BOTYARD_CREW_DIR/own/claude-bot.sh" ] && . "$BOTYARD_CREW_DIR/own/claude-bot.sh"
# Every bot commits under its own first name and the studio's GitHub no-reply address, nothing else (git_identity.py).
eval "$(python3 "$here/git_identity.py" --export 2>/dev/null)"
# A sandbox gitconfig that names any other address (a test's, a stranger's no-reply) stops the run here, before a
# commit could carry it (identity-check.py; setup-bots.py writes the file again).
if ! wrong=$(python3 "$here/identity-check.py" --sandbox 2>&1); then
  echo "$wrong" >&2
  exit 1
fi
# Every Claude bot gets the crew's loop guard through these settings. setup-bots.py
# gives each bot its own copy (BOTYARD_BOT_SETTINGS) that also hides the PC's skills outside its job (skill_sets.py).
# The job's own effort (job_effort.py: an EFFORT line or an effort: label on the job) replaces the bot's configured one
# in the --effort argument the engine passes; with none, the bot's default stays. A resumed run reads the same job.
effort=$(python3 "$here/job_effort.py" 2>/dev/null)
if [ -n "$effort" ]; then
  prev=
  for a in "$@"; do
    if [ "$prev" = --effort ]; then set -- "$@" "$effort"; else set -- "$@" "$a"; fi
    shift; prev=$a
  done
fi
# Only the project's own settings and rules are read beside the bot's file, its skills come from its own folder, and it has the
# tools it uses. A resumed session is started the same way it began.
[ -n "$lean" ] && set -- --setting-sources project --add-dir "$BOTYARD_LEAN_DIR" --tools "${BOTYARD_LEAN_TOOLS:-Bash,Read,Edit,Write,Skill,ToolSearch}" "$@"
settings="$BOTYARD_SCRIPTS/bot-settings.json"
[ -n "$BOTYARD_BOT_SETTINGS" ] && [ -s "$BOTYARD_BOT_SETTINGS" ] && settings="$BOTYARD_BOT_SETTINGS"
# Connectors the owner gave this bot in Botyard (the Connectors page). Botyard writes the list; the bot reaches
# each service through Botyard's own gateway and never holds a key. BOTYARD_CONNECTORS=off leaves them out.
if [ "$BOTYARD_CONNECTORS" != off ] && [ -n "$BOTYARD_BOT_SETTINGS" ]; then
  mine="${BOTYARD_BOT_CONNECTORS:-$BOTYARD_CREW_DIR/connectors}/$(basename "$BOTYARD_BOT_SETTINGS" .claude.json).claude.json"
  if grep -q '"url"' "$mine" 2>/dev/null; then
    claude=${BOTYARD_CLAUDE:-$(PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH" command -v claude)}
    exec "${claude:?Claude Code is not installed: npm install -g @anthropic-ai/claude-code}" --settings "$settings" --mcp-config "$mine" "$@"
  fi
fi
claude=${BOTYARD_CLAUDE:-$(PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH" command -v claude)}
exec "${claude:?Claude Code is not installed: npm install -g @anthropic-ai/claude-code}" --settings "$settings" "$@"
