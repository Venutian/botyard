#!/usr/bin/env python3
"""Refuses what only the owner may approve: sending mail or messages, and publishing anything online.
No AI. Every Claude bot has it as a PreToolUse hook (claude-bot.sh, bot-settings.json), and the free and
Gemini bots meet the same list through the stand-ins in agy-bin.

Bots never send mail or publish online without the owner's approval, which comes as a card. So store
submissions, app updates sent to users, package and release uploads, mail, and messaging or posting
tools are refused here. It also keeps bots out of the folders that hold keys.
"""
import json
import os
import re
import shlex
import sys

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import botyard_home  # noqa: E402

# Commands that send or publish, matched anywhere in a shell command (npx, a path, after && all count).
SENDS = re.compile(r'''(?x)
    \b(sendmail|mailx|msmtp|mutt|swaks|ssmtp)\b
  | (^|[;&|]\s*|\s)mail\s+-
  | \beas(-cli)?\s+(submit|update)\b
  | \bfastlane\s+\S*\s*(deliver|supply|pilot|upload_to|release)
  | \bnpm\s+publish\b | \bpnpm\s+publish\b | \byarn\s+(npm\s+)?publish\b
  | \bgh\s+release\s+(create|upload|edit)\b
  | \btwine\s+upload\b | \bcargo\s+publish\b | \bbutler\s+push\b
  | \bsteamcmd\b.*\+run_app_build
  | smtps?://
  | api\.(sendgrid|mailgun|postmarkapp|resend)\.
  | api\.telegram\.org/bot | hooks\.slack\.com | discord(app)?\.com/api/webhooks
''')
# Connector tools that send or post for the owner (mail, chat, social), whatever their server is called.
SEND_TOOLS = re.compile(r'^mcp__.*(send|reply|forward|draft|post|publish|tweet|share)', re.I)
# The keys of the services the owner connected in Botyard. Botyard's gateway adds a key to a bot's call; no
# bot reads, copies or uses the folder itself.
KEYS_TOLD = ('Refused: the folder with the keys is read by Botyard only. Use the service through its '
             'tools (mcp__<service>__...); if a tool you need is missing or refused, ask the owner on a card.')
CLOSED_TOLD = 'Refused: that folder is closed to bots. Ask the owner on a card if the job needs something from it.'
# The PC load setting names the program the owner's PC load button runs, so no bot may point it elsewhere.
PC_LOAD_TOLD = ('Refused: the PC load setting is the owner\'s. The level is set with the owner\'s button on the page '
                'or phone; a run never changes it or the tool it names.')


def run_bot():
    """The bot this Claude run is for, as its slug, from its own settings file (`<slug>.claude.json`, skill_sets.write_for); '' when
    the run has none. Only a Claude run has one: a run on any other AI is never one of a folder's readers."""
    name = os.path.basename(os.environ.get('BOTYARD_BOT_SETTINGS') or '')
    return name[:-len('.claude.json')] if name.endswith('.claude.json') else ''


def _slug(name):
    return str(name).lower().replace(' ', '-')


def closed_folders():
    """Folders no bot may touch, each with what a bot is told and the bots that may read it all the same (on Claude only): Botyard's
    keys folder, and the ones a studio names itself in its crew/own/guard.json,
    {"closed": [{"folder": "name-or-path", "told": "why", "readers": ["Bot Name"]}]}."""
    places = botyard_home.places()
    keys = places['keys']
    out = [(mark, KEYS_TOLD) for mark in {keys, botyard_home.short(keys), os.path.join(os.path.basename(places['home']), 'keys')}]
    load = os.path.join(places['config'], 'pc-load.json')
    out += [(mark, PC_LOAD_TOLD) for mark in {load, botyard_home.short(load), os.path.join(os.path.basename(places['home']), 'config', 'pc-load.json')}]
    try:
        with open(os.path.join(places['crew'], 'own', 'guard.json'), encoding='utf8') as f:
            for row in json.load(f).get('closed') or []:
                if row.get('folder'):
                    out.append((str(row['folder']), row.get('told') or CLOSED_TOLD, [r for r in row.get('readers') or [] if isinstance(r, str)]))
    except (OSError, ValueError, AttributeError):
        pass
    return out


COMMAND_TOLD = 'Refused: that command is the owner\'s alone. Ask the owner on a card if the job needs it.'


def closed_commands():
    """Shell commands no bot runs, each with what it is told: the ones a studio names in its crew/own/guard.json,
    {"commands": [{"pattern": "a regular expression", "told": "why"}]} (a PC setting only the owner changes, say)."""
    out = []
    try:
        with open(os.path.join(botyard_home.places()['crew'], 'own', 'guard.json'), encoding='utf8') as f:
            for row in json.load(f).get('commands') or []:
                try:
                    out.append((re.compile(str(row['pattern'])), row.get('told') or COMMAND_TOLD))
                except (KeyError, re.error):
                    continue
    except (OSError, ValueError, AttributeError):
        pass
    return out


TOLD = ('Refused: the folder with the connectors\' keys is read by Botyard only. Use the service through its '
                    'tools (mcp__<service>__...); if a tool you need is missing or refused, ask the owner on a card.')
KEY_TOLD = ('Refused: the support inbox\'s key folder is read by support-mail.py only. To answer support mail '
            'run support-mail.py (fetch, list, show, reply); to change its settings, ask the owner.')
TOLD = ('Refused: {what} needs the owner\'s approval first (sending mail or messages, or publishing '
        'online). Put it to the owner on a choice card saying exactly what would go out and where, and '
        'carry on with the rest.')


WORKTREE_TOLD = ('Refused: a worktree goes under its repo, in <repo>/.botyard/worktrees/, never beside the projects. '
                 'Run repo-worktree.py REPO NAME (in the crew folder; it prints the path and makes the worktree there).')


def worktree_at_root(command, cwd=None, root=None, depth=0):
    """True when a `git worktree add` in this shell command makes its folder directly in the projects folder.
    Follows `cd` between the parts of the command and looks inside `bash -c "..."`."""
    root = os.path.realpath(root or botyard_home.projects())
    here = cwd or os.getcwd()
    for part in re.split(r'&&|\|\||;|\n|\|', command):
        try:
            words = shlex.split(part)
        except ValueError:
            words = part.split()
        if words[:1] == ['cd'] and len(words) > 1:
            here = os.path.join(here, os.path.expanduser(os.path.expandvars(words[1])))
            continue
        if depth < 3 and len(words) > 2 and os.path.basename(words[0]) in SHELLS and '-c' in words[1:3]:
            if worktree_at_root(words[words.index('-c') + 1], here, root, depth + 1):
                return True
        if 'git' not in words or 'worktree' not in words:
            continue
        rest = words[words.index('worktree') + 1:]
        if rest[:1] != ['add']:
            continue
        where = here
        before = words[:words.index('worktree')]
        if '-C' in before and before.index('-C') + 1 < len(before):
            where = os.path.join(where, os.path.expanduser(before[before.index('-C') + 1]))
        paths, skip = [], False
        for w in rest[1:]:
            if skip:
                skip = False
            elif w in ('-b', '-B', '--reason'):
                skip = True
            elif not w.startswith('-'):
                paths.append(w)
        if paths:
            folder = os.path.realpath(os.path.join(where, os.path.expanduser(os.path.expandvars(paths[0]))))
            if os.path.dirname(folder) == root:
                return True
    return False


MAIN_TOLD = ('Refused: that file is in a repository\'s main checkout, which the service runs from. Work in your job\'s '
             'worktree (it is your working folder); the change reaches main through the landing, with its tests.')
# Shell writes the hook can see: a redirect, tee, sed -i.
WRITES = re.compile(r"""(?:>>?|\btee\s+(?:-a\s+)?)\s*(["']?)([^\s|;&<>"']+)\1""")


def main_checkout_of(path, root=None):
    """The main checkout a file is in (a repository directly in the projects folder whose .git is a folder), or ''.
    A job worktree (its .git is a file) and anything outside the projects folder are free."""
    root = os.path.realpath(root or botyard_home.projects())
    here = os.path.realpath(path)
    while True:
        dot = os.path.join(here, '.git')
        if os.path.exists(dot):
            return here if os.path.isdir(dot) and os.path.dirname(here) == root else ''
        up = os.path.dirname(here)
        if up == here:
            return ''
        here = up


def written_paths(command, cwd=None):
    """The files a shell command visibly writes (redirects, tee, sed -i), as absolute paths."""
    here = cwd or os.getcwd()
    out = []
    for part in re.split(r'&&|\|\||;|\n', command):
        words = part.split()
        if words[:1] == ['cd'] and len(words) > 1:
            here = os.path.join(here, os.path.expanduser(os.path.expandvars(words[1])))
            continue
        targets = []
        for piece in part.split('|'):
            try:
                w = shlex.split(piece)
            except ValueError:
                w = piece.split()
            if w[:1] == ['sed'] and any(x.startswith('-i') or x.startswith('--in-place') or (x.startswith('-') and not x.startswith('--') and 'i' in x[1:]) for x in w[1:]):
                targets.append(w[-1])
        for m in WRITES.finditer(part):
            targets.append(m.group(2))
        for target in targets:
            if target.startswith('&') or target in ('/dev/null', '/dev/stderr', '/dev/stdout') or target.isdigit():
                continue
            out.append(os.path.normpath(os.path.join(here, os.path.expanduser(os.path.expandvars(target)))))
    return out


# A bot whose settings say it may not edit or commit (the lead, a judge, a checker on Claude) never makes a commit. Claude
# Code's own deny rule (Bash(git commit:*)) matches only a command's first words, so `git -C dir commit`, a commit after
# `cd x &&`, or one after a heredoc slipped past it (26 Nov 2026: the lead built and committed two accepted
# improvements this way, closed them done, and they never landed). Matched on the words the bot typed, wherever git's
# options or the shell's separators sit; a script the bot runs (crew-land.py) keeps its own git.
GIT_MAKES_WORK = {'commit', 'commit-tree', 'merge', 'rebase', 'cherry-pick', 'revert', 'am', 'pull'}
# What a check does to test a build makes no work of its own: a fast-forward, a merge it aborts, a pick it does not commit,
# a detached worktree (the lead's checks: `git worktree add --detach /tmp/chk`, `git merge --ff-only`).
CHECKS_ONLY = {'merge': {'--ff-only', '--no-commit', '--abort', '--quit'}, 'cherry-pick': {'-n', '--no-commit', '--abort', '--quit'},
               'rebase': {'--abort', '--quit'}, 'revert': {'-n', '--no-commit', '--abort', '--quit'}, 'am': {'--abort', '--quit'}}
GIT_TAKES_VALUE = {'-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env', '--super-prefix'}
NO_COMMIT_TOLD = ('Refused: you never build, so your git makes no commits and no branch worktrees (your rules: the '
                  'builder does the edits and commits). Brief the build the way your rules say; its job commits and lands. '
                  'To test a commit: git worktree add --detach, git merge --ff-only or --no-commit, git cherry-pick -n.')
# A heredoc's opening: `<<EOF`, `<<-EOF`, `<<'EOF'`, `<<\EOF`.
HEREDOC = re.compile(r"<<-?[ \t]*(['\"\\]?)([\w.-]+)['\"]?")
# Words that run the command after them, and their options that take the next word.
LEADS = {'env', 'command', 'nohup', 'setsid', 'time', 'timeout', 'nice', 'ionice', 'stdbuf', 'exec', 'xargs', 'sudo',
         'if', 'then', 'elif', 'else', 'while', 'until', 'do', '{', '}', '!'}
LEAD_TAKES_VALUE = {'-s', '--signal', '-k', '--kill-after', '-u', '--unset'}


SHELLS = ('bash', 'sh', 'zsh')
# A script under these is one of the command's own inputs (/dev/stdin, /dev/fd/3), not a file of its own.
INPUTS = ('/dev/', '/proc/')


def bot_spec(slug, crew=None):
    """The run bot's own file in the crew's bots folder ({} when there is none); a lane of a bot on another AI
    (`<bot>-on-claude`) is its bot's file with that AI's fallback settings over it."""
    crew = crew or botyard_home.places()['crew']
    for name, ai in [(slug, '')] + [(slug[:slug.rfind('-on-')], slug[slug.rfind('-on-') + 4:])] * ('-on-' in slug):
        try:
            with open(os.path.join(crew, 'bots', name + '.json'), encoding='utf8') as f:
                spec = json.load(f)
        except (OSError, ValueError):
            continue
        if not isinstance(spec, dict):
            return {}
        lane = (spec.get('fallbacks') or {}).get(ai) or {}
        return {**spec, **{k: v for k, v in lane.items() if k == 'mayNot'}}
    return {}


def may_not_commit(slug, crew=None):
    """True when commits are taken from this run's bot: mayNot holds 'edit' or 'commit', in the bot's own file or in
    what the engine says of this run (BOTYARD_MAY_NOT, the owner's choice on the page)."""
    may_not = bot_spec(slug, crew).get('mayNot') if slug else None
    told = os.environ.get('BOTYARD_MAY_NOT', '').split(',')
    return bool({'edit', 'commit'} & set(told + (may_not if isinstance(may_not, list) else [])))


def _body_end(text, at, delimiter):
    """For a heredoc body after the newline at `at`: where its text ends and where its closing line ends."""
    last = re.compile(r'^[ \t]*%s[ \t]*$' % re.escape(delimiter), re.M).search(text, at + 1)
    return (last.start(), last.end()) if last else (len(text), len(text))


def _closing(text, at):
    """Where the `$(` opened just before `at` closes (the end of the text when it never does)."""
    depth, quote, heredocs = 1, '', []
    while at < len(text):
        c = text[at]
        if c == '\\' and quote != "'":
            at += 1
        elif quote:
            quote = '' if c == quote else quote
        elif c in '\'"':
            quote = c
        elif c == '#' and text[at - 1] in ' \t\n;&|(':
            at = (text + '\n').index('\n', at) - 1
        elif c == '<' and text[at - 1] != '<' and HEREDOC.match(text, at):
            heredocs.append(HEREDOC.match(text, at).group(2))
            at = HEREDOC.match(text, at).end() - 1
        elif c == '\n' and heredocs:
            # A heredoc's text holds no quotes or brackets that count.
            for delimiter in heredocs:
                at = _body_end(text, at, delimiter)[1]
            heredocs = []
        elif c in '()':
            depth += 1 if c == '(' else -1
            if not depth:
                return at
        at += 1
    return at


def _script_of(args):
    """The script file a shell with these arguments runs; '' when it takes, or may take, its commands from its input."""
    i = 0
    while i < len(args):
        a = args[i]
        if a in ('-', '--'):
            i += 1
            break
        if a[:1] not in ('-', '+'):
            break
        if a.startswith('--'):
            i += 2 if a in ('--rcfile', '--init-file') else 1
        elif {'s', 'c'} & set(a[1:]):
            return ''
        else:
            i += 2 if {'o', 'O'} & set(a[1:]) else 1
    script = args[i] if i < len(args) else ''
    # A bare variable may hold options, or nothing.
    return '' if script.startswith(INPUTS) or (script.startswith('$') and '/' not in script) else script


def _runs_its_input(words, targets):
    """True when a shell on this line may read a heredoc's text as commands: one with no script file, or one whose
    script is named twice on the line, so it may be the file the text was just written to."""
    named = [os.path.normpath(w) for w in words + targets if w]
    for k, w in enumerate(words):
        args = words[k + 1:]
        args = args[:args.index(None)] if None in args else args
        if w in ('.', 'source') and args[:1] and args[0].startswith(INPUTS):
            return True
        if w and os.path.basename(w) in SHELLS:
            script = _script_of(args)
            if not script or named.count(os.path.normpath(script)) > 1:
                return True
    return False


def _read(command):
    """A shell command as (words, inner): its words, whole, with None where one command ends and the next may start; and
    the texts the shell runs from inside it (`$(...)`, backticks, a heredoc a shell reads as commands). Comments,
    redirections and heredoc text are left out."""
    text = str(command)
    words, inner, heredocs, targets = [], [], [], []
    word, quote, target, line, i = None, '', False, 0, 0

    def end_word():
        nonlocal word, target
        if word is not None:
            (targets if target else words).append(word)
            word, target = None, False

    while i < len(text):
        c, pair = text[i], text[i:i + 2]
        if quote == "'":
            quote, word = ('', word) if c == "'" else (quote, word + c)
        elif c == '\\':
            if pair != '\\\n':
                word = (word or '') + pair[1:]
            i += 1
        elif pair == '$(' or c == '`':
            # The word keeps its place (`-C $(pwd)` is one value); what runs inside is read on its own.
            start = i + len(pair if c == '$' else c)
            close = _closing(text, start) if c == '$' else text.find('`', start)
            close = len(text) if close < 0 else close
            inner.append(text[start:close])
            word = (word or '') + '$()'
            i = close
        elif quote:
            quote, word = ('', word) if c == quote else (quote, word + c)
        elif c in '\'"':
            quote, word = c, word or ''
        elif c == '#' and word is None:
            i = (text + '\n').index('\n', i) - 1
        elif c in ' \t\r':
            end_word()
        elif c in '<>' or pair == '&>':
            if word is not None and word.isdigit():
                word = None
            end_word()
            heredoc = HEREDOC.match(text, i) if pair == '<<' and text[i:i + 3] != '<<<' else None
            if heredoc:
                heredocs.append((heredoc.group(2), bool(heredoc.group(1))))
                i = heredoc.end() - 1
            else:
                while text[i + 1:i + 2] and text[i + 1] in '<>&|':
                    i += 1
                target = True
        elif c in ';&|()\n':
            end_word()
            target = False
            words.append(None)
            if c == '\n':
                shell = bool(heredocs) and _runs_its_input(words[line:], targets)
                for delimiter, quoted in heredocs:
                    stop, end = _body_end(text, i, delimiter)
                    body, i = text[i + 1:stop], end
                    if shell:
                        inner.append(body)
                    elif not quoted:
                        # The shell still runs the substitutions in this text.
                        inner += _read('"' + body.replace('"', '') + '"')[1]
                heredocs, targets = [], []
                line = len(words)
        else:
            word = (word or '') + c
        i += 1
    end_word()
    return words, inner


def git_makes_work(command, depth=0):
    """The first git subcommand in a shell command that makes a commit or a branch worktree ('commit', 'worktree add'),
    or ''. Reads inside `bash -c`, `eval` and `$(...)`; other quoted words and heredoc text are not commands."""
    if depth > 5:
        return ''
    words, inner = _read(command)

    def until_end(at):
        out = []
        while at < len(words) and words[at] is not None:
            out.append(words[at])
            at += 1
        return out

    start, led, i = True, False, 0
    while i < len(words):
        w = words[i]
        name = os.path.basename(w or '')
        if w is None:
            start, led = True, False
        elif not start or w == '':
            pass
        elif led and w in LEAD_TAKES_VALUE:
            i += 1
        elif name in LEADS:
            led = True
        elif re.match(r'^([A-Za-z_]\w*\+?=|-)', w) or re.match(r'^\d+(\.\d+)?[smhd]?$', w):
            pass
        else:
            start = False
            rest = until_end(i + 1)
            if name in SHELLS:
                flag = next((k for k, a in enumerate(rest) if re.match(r'^-[a-z]*c$', a)), None)
                if flag is not None:
                    inner += rest[flag + 1:flag + 2]
            elif name == 'eval':
                inner.append(' '.join(rest))
            elif name == 'git':
                j = 0
                # An unquoted variable before the subcommand may hold options, or nothing.
                while j < len(rest) and rest[j].startswith(('-', '$')):
                    j += 2 if rest[j] in GIT_TAKES_VALUE else 1
                sub, args = (rest[j], rest[j + 1:]) if j < len(rest) else ('', [])
                if sub in GIT_MAKES_WORK and not set(args) & CHECKS_ONLY.get(sub, set()):
                    return sub
                if sub == 'worktree' and args[:1] == ['add'] and not {'--detach', '-d'} & set(args):
                    return 'worktree add'
        i += 1
    return next((found for found in (git_makes_work(text, depth + 1) for text in inner) if found), '')


def check(event):
    """The refusal text for this tool call, or None."""
    tool = event.get('tool_name') or ''
    given = event.get('tool_input') or {}
    # Where a tool points, not what it writes: the script's own source names the folder and may be edited.
    aimed = [given.get('command')] if tool == 'Bash' else [given.get(k) for k in ('file_path', 'path', 'pattern', 'notebook_path')]
    me = run_bot()
    for folder, told, *rest in closed_folders():
        if any(folder in str(a) for a in aimed if a):
            readers = {_slug(r) for r in (rest[0] if rest else [])}
            if me and me in readers:
                continue
            return told
    if SEND_TOOLS.search(tool):
        return TOLD.format(what=tool)
    # A bot never edits a main checkout in place: job worktrees only.
    if tool in ('Edit', 'Write', 'MultiEdit', 'NotebookEdit'):
        target = given.get('file_path') or given.get('notebook_path')
        if target and main_checkout_of(os.path.join(event.get('cwd') or os.getcwd(), os.path.expanduser(str(target)))):
            return MAIN_TOLD
    if tool == 'Bash':
        command = str((event.get('tool_input') or {}).get('command', ''))
        if may_not_commit(me) and git_makes_work(command):
            return NO_COMMIT_TOLD
        if 'worktree' in command and worktree_at_root(command, event.get('cwd')):
            return WORKTREE_TOLD
        if any(main_checkout_of(p) for p in written_paths(command, event.get('cwd'))):
            return MAIN_TOLD
        m = SENDS.search(command)
        if m:
            return TOLD.format(what=f'"{m.group(0).strip()}"')
        for pattern, told in closed_commands():
            if pattern.search(command):
                return told
    return None


def main():
    try:
        event = json.load(sys.stdin)
    except ValueError:
        return 0
    told = check(event)
    if told:
        sys.stderr.write(told + '\n')
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
