#!/usr/bin/env python3
"""Shorter command output for Claude bots, through RTK (github.com/rtk-ai/rtk, Apache-2.0), read-only commands only.

RTK's Claude Code hook rewrites a shell command to its own (`git status` to `rtk git status`, `pytest` to `rtk pytest`)
and prints a short form of the output: failures only for a test run, one line a commit for a log. Most of what a bot
reads is that output, so it is where its tokens go.

Left to itself RTK rewrites every command it knows, `git push` and `git branch -D` too, and a rewritten command no
longer starts with the words a bot's deny rules ("Bash(git push:*)") look for. So this hook asks RTK only when every
part of the command reads and changes nothing:

  - each part (split at && || ; and |) starts with a read-only command: git status, diff, log or show; ls, tree,
    find (without -delete, -exec, -ok), grep, rg, cat, head, tail, wc; a test, build or lint run (pytest, cargo
    test/check/build/clippy, go test, tsc, ruff check, eslint, mypy); or cd;
  - what is piped on goes only to a reader (head, tail, grep, wc, sort, uniq), never to a program that needs the
    whole output (git apply, xargs, a file);
  - there is no output redirection to a file, no $( ) or backticks, no leading VAR=value.

Anything else gets no answer, so the command runs as written. RTK keeps the full output of a trimmed command (`rtk
recall`), and counts what it saved (`rtk gain`). Without rtk on the PATH, or with BOTYARD_TOKEN_TRIM=off, this does
nothing. skill_sets.py adds it to each Claude bot's settings when rtk is installed.
"""
import json
import os
import re
import shlex
import shutil
import subprocess
import sys

GIT_READS = {'status', 'diff', 'log', 'show'}
READS = {'ls', 'tree', 'find', 'grep', 'rg', 'cat', 'head', 'tail', 'wc', 'pytest', 'tsc', 'eslint', 'mypy'}
TWO_WORD = {('cargo', 'test'), ('cargo', 'check'), ('cargo', 'build'), ('cargo', 'clippy'), ('go', 'test'), ('ruff', 'check')}
PIPE_READERS = {'head', 'tail', 'grep', 'wc', 'sort', 'uniq'}
FIND_WRITES = {'-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprintf', '-fls'}
SEPARATORS = {'&&', '||', ';', '|', '&', '\n'}
SAFE_REDIRECTS = re.compile(r'\d?>&\d|\d?>\s*/dev/null')


def parts(command):
    """[(separator before it, [words])] of a command, or None when it cannot be read safely."""
    if '$(' in command or '`' in command or '<<' in command:
        return None
    command = SAFE_REDIRECTS.sub(' ', command)          # 2>&1 and >/dev/null change nothing a bot reads from a file
    if '>' in command or '<' in command:
        return None
    try:
        lex = shlex.shlex(command.replace('\n', ' ; '), posix=True, punctuation_chars=';&|')
        lex.whitespace_split = True
        tokens = list(lex)
    except ValueError:
        return None
    out, words, sep = [], [], ''
    for t in tokens:
        if t in SEPARATORS or set(t) <= set(';&|'):
            if t not in SEPARATORS or t == '&':      # a job sent to the background is never trimmed
                return None
            if words:
                out.append((sep, words))
            words, sep = [], t
        else:
            words.append(t)
    if words:
        out.append((sep, words))
    return out


def reads_only(words):
    """True when the command these words start reads and changes nothing."""
    if not words or '=' in words[0]:
        return False
    head = os.path.basename(words[0])
    rest = [w for w in words[1:] if not re.fullmatch(r'\d?>&\d|\d?>/dev/null|/dev/null', w)]
    if head == 'cd':
        return True
    if head == 'git':
        sub = next((w for w in rest if not w.startswith('-')), '')
        return sub in GIT_READS and not any(w in ('--output', '-o') or w.startswith('--output=') for w in rest)
    if head in ('python', 'python3') and rest[:2] == ['-m', 'pytest']:
        return True
    if head == 'find':
        return not FIND_WRITES & set(rest)
    if head in READS:
        return True
    return bool(rest) and (head, rest[0]) in TWO_WORD


def may_trim(command):
    """True when every part of the command only reads, and what is piped on goes to a reader."""
    got = parts(str(command or ''))
    if not got:
        return False
    for sep, words in got:
        if sep == '&':
            return False
        if sep == '|':
            if os.path.basename(words[0]) not in PIPE_READERS:
                return False
        elif not reads_only(words):
            return False
    return True


def rtk():
    path = os.pathsep.join([os.path.expanduser('~/.local/bin'), os.environ.get('PATH', '')])
    return shutil.which('rtk', path=path)


def main(stdin=sys.stdin, stdout=sys.stdout, run=subprocess.run, find=rtk):
    if os.environ.get('BOTYARD_TOKEN_TRIM') == 'off':
        return 0
    raw = stdin.read()
    try:
        event = json.loads(raw)
    except ValueError:
        return 0
    if event.get('tool_name') != 'Bash' or not may_trim((event.get('tool_input') or {}).get('command')):
        return 0
    tool = find()
    if not tool:
        return 0
    try:
        got = run([tool, 'hook', 'claude'], input=raw, capture_output=True, text=True, timeout=8)
    except (OSError, subprocess.SubprocessError):
        return 0
    answer = (got.stdout or '').strip()
    try:
        rewritten = json.loads(answer)['hookSpecificOutput']['updatedInput']['command']
    except (ValueError, KeyError, TypeError):
        return 0
    # RTK's answer is passed on only when it is the same command line: as many parts, joined the same way, each
    # either as it was or handed to rtk.
    was, now = parts(event['tool_input']['command']), parts(str(rewritten))
    if not now or [s for s, _ in was] != [s for s, _ in now] or \
            any(w != n and n[:1] != ['rtk'] for (_, w), (_, n) in zip(was, now)):
        return 0
    stdout.write(answer)
    return 0


if __name__ == '__main__':
    sys.exit(main())
