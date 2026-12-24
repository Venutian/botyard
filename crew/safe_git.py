"""The one way the crew's scripts run git: studio/server/lib/safe-git.mjs says why.

A bot can write its job's folder. A repository it makes there and adds like a submodule is entered by a plain
`git status` or `git switch`, which then runs the programs that repository's settings name. `command` pins off what leads
to a program, keeps git out of nested repositories and refuses a command nobody has checked for this.
"""
import os
import subprocess

PINNED = ['core.fsmonitor=false', 'submodule.recurse=false', 'diff.submodule=short', 'status.submoduleSummary=false',
          'diff.ignoreSubmodules=dirty', 'log.showSignature=false', 'core.hooksPath=/dev/null']
STAY_OUT = ['--ignore-submodules=dirty']
COMMANDS = {'status': STAY_OUT, 'diff': STAY_OUT, 'log': STAY_OUT, 'show': STAY_OUT, 'switch': [],
            'rev-parse': [], 'rev-list': [], 'merge-base': [], 'merge-tree': [], 'cat-file': [], 'symbolic-ref': [],
            'for-each-ref': [], 'ls-files': [], 'branch': [], 'cherry': [], 'config': [], 'remote': [], 'worktree': []}
WORKTREE = ('add', 'list', 'prune', 'remove')


def own_filter_names(folder):
    """The filters the folder's own settings define: programs git runs on its files. Your account's are not listed."""
    done = subprocess.run(['git', '-C', folder, '-c', PINNED[0], 'config', '--show-scope', '--name-only', '-z',
                           '--get-regexp', r'^filter\.'], capture_output=True, text=True, timeout=10)
    if done.returncode == 1:  # none is set
        return []
    if done.returncode != 0:
        raise ValueError(f"not running git here: the folder's settings could not be read. {done.stderr.strip()}")
    words = done.stdout.split('\0')
    return sorted({key[len('filter.'):key.rfind('.')] for scope, key in zip(words[::2], words[1::2])
                   if scope in ('local', 'worktree')})


def submodule_names(folder, targets=()):
    """The names every .gitmodules of the folder gives (the file, the index, the last commit) and each target's."""
    def read(*args):
        done = subprocess.run(['git', '-C', folder, '-c', PINNED[0], *args], capture_output=True, text=True, timeout=10)
        return done.stdout if done.returncode == 0 else ''
    top = read('rev-parse', '--show-toplevel').strip()
    if not top:
        return []
    found = []
    for source in (['--file', os.path.join(top, '.gitmodules')], ['--blob', ':.gitmodules'], ['--blob', 'HEAD:.gitmodules'],
                   *(['--blob', f'{target}:.gitmodules'] for target in targets)):
        keys = read('config', *source, '--name-only', '-z', '--get-regexp', r'^submodule\.').split('\0')
        found += [key[len('submodule.'):key.rfind('.')] for key in keys if key]
    return sorted({name for name in found if name})


def command(*args, folder=None):
    """The whole command line for `git ARGS`. `folder` is where it runs when ARGS does not say with -C."""
    args = list(args)
    folder = folder or os.getcwd()
    at = 0
    while at < len(args) and args[at] in ('-C', '-c', '--no-pager'):
        if args[at] == '-C':
            folder = os.path.join(folder, args[at + 1])
        at += 1 if args[at] == '--no-pager' else 2
    name, rest = (args[at], args[at + 1:]) if at < len(args) else ('', [])
    if name not in COMMANDS or (name == 'worktree' and (not rest or rest[0] not in WORKTREE)):
        raise ValueError(f'the crew does not run "git {name}": it is not checked to stay out of a repository a bot '
                         'made in the folder (crew/safe_git.py)')
    pins = list(PINNED)
    if name == 'worktree' and rest[0] == 'add':  # a run can have made a folder that was no repository into one
        for filt in own_filter_names(folder):
            if '=' in filt:
                raise ValueError(f'not running "git worktree add": the filter name "{filt}" holds "=". Rename it.')
            pins += [f'filter.{filt}.{pin}' for pin in ('clean=', 'smudge=', 'process=', 'required=false')]
    if name == 'switch':  # no flag keeps it out, only each submodule's own setting
        targets = ['@{-1}' if word == '-' else word for word in rest if word == '-' or not word.startswith('-')]
        for sub in submodule_names(folder, targets):
            if '=' in sub:
                raise ValueError(f'not running "git switch": the submodule name "{sub}" holds "=". Rename it.')
            pins.append(f'submodule.{sub}.ignore=dirty')
    return ['git', *args[:at], *(part for pin in pins for part in ('-c', pin)), name, *COMMANDS[name], *rest]
