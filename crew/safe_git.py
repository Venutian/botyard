"""The one way the crew's scripts run git: studio/server/lib/safe-git.mjs says why.

A bot can write its job's folder. A repository it makes there and adds like a submodule is entered by a plain
`git status` or `git switch`, which then runs the programs that repository's settings name. `command` pins off what leads
to a program, keeps git out of nested repositories and refuses a command nobody has checked for this.

Before that it asks whose repository this is (repositories.py): one a run may have made gets no git at all until the owner
accepts it. `run` is subprocess.run with that answer as a failed git; `command` raises repositories.Waits.
"""
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
from repositories import Waits, why_no_git  # noqa: E402

# Which repository git uses follows from the folder, and that is what is checked: these would lead it to another one.
for _name in ('GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE'):
    os.environ.pop(_name, None)

PINNED = ['core.fsmonitor=false', 'submodule.recurse=false', 'diff.submodule=short', 'status.submoduleSummary=false',
          'diff.ignoreSubmodules=dirty', 'log.showSignature=false', 'core.hooksPath=/dev/null']
STAY_OUT = ['--ignore-submodules=dirty']
COMMANDS = {'status': STAY_OUT, 'diff': STAY_OUT, 'log': STAY_OUT, 'show': STAY_OUT, 'switch': [],
            'rev-parse': [], 'rev-list': [], 'merge-base': [], 'merge-tree': [], 'cat-file': [], 'symbolic-ref': [],
            'for-each-ref': [], 'ls-files': [], 'branch': [], 'cherry': [], 'config': [], 'remote': [], 'worktree': []}
WORKTREE = ('add', 'list', 'prune', 'remove')
# What may be asked of a repository in no project (one that is only looked at). `log` could fetch a missing commit with a
# program the repository names, so `run` gives it NO_FETCH: fetch no missing object, and (for a git too old to be told)
# no transport a repository can name. '!' is no transport's name; an empty list still allows the empty name.
NO_FETCH = {'GIT_NO_LAZY_FETCH': '1', 'GIT_ALLOW_PROTOCOL': '!'}
LOOKS = ('rev-parse', 'remote', 'config', 'log')


def must_be_known(folder, outside=False):
    why = why_no_git(folder, outside)
    if why:
        raise Waits(why)


def _ask(folder, *args):
    must_be_known(folder)
    return subprocess.run(['git', '-C', folder, '-c', PINNED[0], *args], capture_output=True, text=True, timeout=10)


def _listed(done):
    if done.returncode == 1:  # none is set
        return []
    if done.returncode != 0:
        raise ValueError(f"not running git here: the folder's settings could not be read. {done.stderr.strip()}")
    return [word for word in done.stdout.split('\0') if word]


def settings_files(folder):
    """The repository's settings files and all they can include, whatever an includeIf's condition says."""
    done = _ask(folder, 'rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir')
    if done.returncode != 0:  # no repository
        return []
    common, git_dir = done.stdout.split('\n')[:2]
    # A new folder gets a copy of config.worktree, in a folder of its own under worktrees/.
    todo = [(os.path.join(common, 'config'), [common]),
            (os.path.join(git_dir, 'config.worktree'), [git_dir, os.path.join(common, 'worktrees', '_')])]
    seen = []
    while todo:
        file, froms = todo.pop()
        if file in seen or not os.path.exists(file):
            continue
        seen.append(file)
        for entry in _listed(_ask(folder, 'config', '--file', file, '--no-includes', '--type=path', '-z',
                                  '--get-regexp', r'^include(if)?\.')):
            value = entry[entry.find('\n') + 1:]
            for start in froms:
                # As git opens it: `link/../x` is not `x` when the link leads elsewhere.
                part, name = os.path.split(os.path.join(start, value))
                part = os.path.realpath(part)
                todo.append((os.path.join(part, name), [part]))
    return seen


def _names(section, keys):
    """The <name>s of the <section>.<name>.<key> settings, the empty name among them."""
    return sorted({key[len(section) + 1:key.rfind('.')] for key in keys if key.rfind('.') > len(section)})


def own_filter_names(folder, any_condition=False):
    """The filters the folder's own settings define: programs git runs on its files. Your account's are not listed."""
    words = _listed(_ask(folder, 'config', '--show-scope', '--name-only', '-z', '--get-regexp', r'^filter\.'))
    keys = [key for scope, key in zip(words[::2], words[1::2]) if scope in ('local', 'worktree')]
    if any_condition:
        for file in settings_files(folder):
            keys += _listed(_ask(folder, 'config', '--file', file, '--no-includes', '--name-only', '-z',
                                 '--get-regexp', r'^filter\.'))
    return _names('filter', keys)


def _no_set_hooks(folder, any_condition=False):
    """Git 2.54 and later take hooks from settings, which core.hooksPath does not stop: each is off by its name."""
    if not os.path.isdir(folder):
        return []
    listing = ['--name-only', '-z', '--get-regexp', r'^hook\.']
    done = _ask(folder, 'config', *listing)
    if done.returncode not in (0, 1):  # the command itself will refuse
        return []
    keys = _listed(done)
    if any_condition:
        for file in settings_files(folder):
            keys += _listed(_ask(folder, 'config', '--file', file, '--no-includes', *listing))
    pins = []
    for name in _names('hook', keys):
        if '=' in name:
            raise ValueError(f'not running git: the hook name "{name}" holds "=". Rename it.')
        pins.append(f'hook.{name}.enabled=false')
    return pins


def submodule_names(folder, targets=()):
    """The names every .gitmodules of the folder gives (the file, the index, the last commit) and each target's."""
    def read(*args):
        done = _ask(folder, *args)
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


def run(*args, folder=None, outside=False, **options):
    """subprocess.run of `git ARGS`. A git that waits for the owner ends like one that failed, with the words for it."""
    try:
        words = command(*args, folder=folder or options.get('cwd'), outside=outside)
    except Waits as why:
        text = options.get('text')
        return subprocess.CompletedProcess(list(args), 128, '' if text else b'', str(why) if text else str(why).encode())
    if outside:
        options['env'] = dict(options.get('env') or os.environ, **NO_FETCH)
    return subprocess.run(words, **options)


def command(*args, folder=None, outside=False):
    """The whole command line for `git ARGS`. `folder` is where it runs when ARGS does not say with -C. `outside`: it may
    look (LOOKS) at a repository that is in no project. Raises Waits where the repository is not known to be the owner's."""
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
    # Settings in a file it names, or in your account, are read from no repository.
    alone = name == 'config' and bool({'--global', '--system', '-f', '--file'}.intersection(rest))
    looks = outside and (name in LOOKS or (name == 'worktree' and rest[0] == 'list'))
    if not alone:
        must_be_known(folder, looks)
    pins = list(PINNED)
    adds = name == 'worktree' and rest[0] == 'add'
    if not alone and not looks:
        pins += _no_set_hooks(folder, adds)
    if adds:
        for filt in own_filter_names(folder, any_condition=True):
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
