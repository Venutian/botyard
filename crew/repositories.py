"""Whose repository is this? Asked before every git call of the crew's scripts, and answered without starting git.

The same question as studio/server/lib/repositories.mjs, of the same record ($BOTYARD_HOME/repositories.json, which the
service writes and a sandboxed run does not see): git runs only in a project folder whose repository is the one written
down. Any other may be a run's making, and waits for the owner. Change the two together.
"""
import json
import os
import re
import stat
import sys

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import botyard_home  # noqa: E402

RECORD = 'repositories.json'
NONE = 'none'
DATA = {'objects', 'refs', 'logs', 'info', 'lfs', 'rr-cache', 'reftable'}
DOUBTS = {
    'jobs': 'is in a folder that jobs have worked in directly, so a run may have made it',
    'gone': 'was missing or damaged when a job worked in the folder, so a run may have made it',
    'away': 'was not there when Botyard wrote its folder down, so you have not seen it yet',
    'added': 'is in a folder a bot or a script put on the project, so you have not seen it yet',
}


class Waits(ValueError):
    """Git is not run here until the owner accepts the repository. The words say so."""


def _inside(path, folder):
    return path == folder or path.startswith(folder if folder.endswith(os.sep) else folder + os.sep)


def _read(path, most=64 * 1024):
    """A plain file's text, or None for anything else: reading a pipe a run left there would wait for ever."""
    fd = None
    try:
        fd = os.open(path, os.O_RDONLY | getattr(os, 'O_NONBLOCK', 0))
        found = os.fstat(fd)
        if not stat.S_ISREG(found.st_mode) or found.st_size > most:
            return None
        return os.fsdecode(os.read(fd, most))  # a path that is no text stays the one git opens
    except OSError:
        return None
    finally:
        if fd is not None:
            os.close(fd)


def _whole(own, common):
    """Does git take this folder for a git folder? HEAD, objects and refs."""
    head = os.path.join(own, 'HEAD')
    if os.path.islink(head):
        good = os.readlink(head).startswith('refs/')
    else:
        good = bool(re.match(r'(ref:\s*refs/|[0-9a-f]{40})', _read(head) or ''))
    return good and all(os.path.isdir(p) and os.access(p, os.X_OK)
                        for p in (os.path.join(common, 'objects'), os.path.join(common, 'refs')))


def _git_folder(at, folder):
    own = os.path.realpath(folder)
    commondir = os.path.join(own, 'commondir')
    if os.path.lexists(commondir):
        said = _read(commondir)
        common = os.path.realpath(os.path.join(own, said.rstrip('\r\n'))) if said and '\0' not in said else ''
    else:
        common = own
    return {'at': at, 'own': own, 'common': common, 'whole': bool(common) and _whole(own, common)}


def find_git(folder):
    """The git folder git would use in `folder`, {at, own, common, whole}, or None. Read from files alone."""
    at = os.path.realpath(folder)
    while True:
        dot = os.path.join(at, '.git')
        if os.path.lexists(dot):
            if not os.path.isfile(dot):
                return _git_folder(at, dot)
            named = re.fullmatch(r'gitdir: ([^\r\n\0]+)[\r\n]*', _read(dot) or '')
            if not named:
                return {'at': at, 'own': dot, 'common': dot, 'whole': False}
            return _git_folder(at, os.path.join(at, named.group(1)))
        shared = os.path.lexists(os.path.join(at, 'commondir'))
        if os.path.lexists(os.path.join(at, 'HEAD')) and all(
                shared or os.path.lexists(os.path.join(at, name)) for name in ('objects', 'refs')):
            return _git_folder(at, at)
        up = os.path.dirname(at)
        if up == at:
            return None
        at = up


def _submodule_of(folder, git):
    if not _inside(folder, git):
        return False
    steps = os.path.relpath(folder, git).split(os.sep)
    if steps[0] == 'worktrees':
        steps = steps[2:]
    return len(steps) > 1 and steps[0] == 'modules' and not DATA.intersection(steps)


def same_repository(found, git):
    """Is what was found the repository at `git`: itself, one of its linked worktrees, or a submodule of it?"""
    if not found or not found['whole'] or not git or git == NONE:
        return False
    own, common = found['own'], found['common']
    if common != git and not _submodule_of(common, git):
        return False
    return own == common or os.path.dirname(own) == os.path.join(common, 'worktrees')


def _record(home):
    """(state, folders): 'written', 'broken', 'unwritten' (the service has not written it yet) or 'no yard'."""
    try:
        with open(os.path.join(home, RECORD), encoding='utf8') as f:
            folders = json.load(f)['folders']
        return ('written', folders) if isinstance(folders, dict) else ('broken', {})
    except FileNotFoundError:
        return ('unwritten' if os.path.exists(os.path.join(home, 'studio.db')) else 'no yard', {})
    except (OSError, ValueError, KeyError, TypeError):
        return 'broken', {}


def why_no_git(folder, outside=False):
    """Why the crew's scripts run no git in `folder`, or ''. `outside`: only a look at a folder that is in no project."""
    home = botyard_home.places()['home']
    state, folders = _record(home)
    if state == 'no yard':
        return ''
    if state == 'broken':
        return f'Botyard runs no git: {os.path.join(home, RECORD)}, where it writes down which repositories are yours, cannot be read.'
    found, at = find_git(folder), os.path.realpath(folder)
    near = max((f for f in folders if _inside(at, f)), key=len, default=None)
    if near is not None:
        entry = folders[near] if isinstance(folders[near], dict) else {}
        git = str(entry.get('git') or NONE)
        if same_repository(found, git):
            return ''
        # One deeper in the project folder, which is not the one that folder uses: no yes on that project's page is for it.
        if found and (find_git(near) or {}).get('at') != found['at']:
            return (f"Botyard runs no git in {found['at']}: the repository there is not the one of the project folder it is in "
                    f"({near}), so a run may have made it. If it is yours, add {found['at']} as a project of its own.")
        if not found:
            return f'{near} is not a git repository.' if git == NONE else f'{near} has no git repository any more: {git} is gone.'
        if same_repository(dict(found, whole=True), git):
            return f'Botyard runs no git in {near}: its repository ({git}) is damaged. Repair it, and git goes on.'
        was = (f'is not the one Botyard has written down ({git}), so a run may have made it' if git != NONE else
               DOUBTS.get(entry.get('why'), 'was not there when Botyard last looked, so a run may have made it'))
        return f"Botyard runs no git in {near} yet: the repository at {found['common']} {was}. Accept it on the project's page, on the PC or the phone."
    if not found or any(isinstance(e, dict) and same_repository(found, str(e.get('git') or NONE)) for e in folders.values()):
        return ''
    # The checkout this very code runs from, when it is no project: no run is given it.
    if same_repository(found, (find_git(botyard_home.repo()) or {}).get('common')):
        return ''
    if state == 'unwritten':
        return 'Botyard runs no git yet: which repositories are yours is written down when it starts. Restart Botyard once.'
    return '' if outside else f'Botyard runs no git in {at}: it is in no project folder. Add the folder to a project first.'
