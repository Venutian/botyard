#!/usr/bin/env python3
"""Makes a job worktree of a repo in the one place worktrees belong: <projects folder>/<repo>/.botyard/worktrees/<name>.
No AI. A job's own worktree is made by the engine; this is for the second repo a job needs (a job that also
changes a second repo, an audit), so nobody makes `tools-1029` or `wt-x` beside the projects.

    repo-worktree.py REPO NAME [--branch BRANCH] [--base REF]    prints the path of the new worktree
    repo-worktree.py REPO NAME --path                            prints the path it would use, creates nothing

REPO is a folder name under the projects folder. BRANCH defaults to NAME, BASE to main. When the branch exists it is
checked out as it is; a worktree already there is reused. When it cannot be made, no branch and no folder is left behind.

In a run that is held in a sandbox, the folder git keeps for a worktree is made by the run's keeper, outside it
(studio/server/engine/second-worktree.mjs), and the branch and the files are made here, inside it.
"""
import argparse
import json
import os
import re
import shutil
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import botyard_home  # noqa: E402
import safe_git  # noqa: E402

SAFE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]*$')


def target(repo, name, root=None):
    root = root or botyard_home.projects()
    for part in (repo, name):
        if not SAFE.match(part or '') or '..' in part:
            raise ValueError(f'"{part}" is not a plain folder name')
    return os.path.join(root, repo, '.botyard', 'worktrees', name)


def git(folder, *args):
    return safe_git.run('-C', folder, *args, capture_output=True, text=True)


def branch_there(folder, branch):
    return git(folder, 'rev-parse', '--verify', '--quiet', f'refs/heads/{branch}').returncode == 0


def ask_keeper(folder, request, wait=30, sleep=time.sleep, now=time.time):
    """(the keeper's answer, '') once it made room for the worktree, ({}, why) when it did not."""
    base = f'{int(now() * 1000)}-{os.getpid()}'
    request_file = os.path.join(folder, base + '.json')
    with open(request_file + '.tmp', 'w') as f:
        json.dump(request, f)
    os.replace(request_file + '.tmp', request_file)
    end = now() + wait
    while now() < end:
        for kind in ('made', 'refused'):
            try:
                with open(os.path.join(folder, f'{base}.{kind}')) as f:
                    said = json.load(f)
                return (said, '') if kind == 'made' else ({}, said.get('why') or 'no reason was given')
            except (OSError, ValueError):
                pass
        sleep(0.1)
    return {}, f'the run\'s keeper did not answer in {wait} seconds'


def make_held(folder, path, branch, base, exists, keeper):
    """The worktree, in a held run: the keeper makes git's folder for it, and the checkout is made here."""
    said, why = ask_keeper(keeper, {'repo': os.path.realpath(folder), 'name': os.path.basename(path), 'branch': branch})
    if why:
        raise RuntimeError(why)
    try:
        os.makedirs(path)
        with open(os.path.join(path, '.git'), 'x') as f:
            f.write(f'gitdir: {said.get("gitdir")}\n')
        done = git(path, 'switch', '--quiet', '--discard-changes', *([branch] if exists else ['-c', branch, base]))
        why = done.stderr.strip() or 'git switch failed' if done.returncode else ''
    except (OSError, ValueError) as e:
        why = str(e)
    if why:
        # The folder the keeper made is this run's to write: with it gone, the name can be asked for again.
        shutil.rmtree(path, ignore_errors=True)
        made = os.path.realpath(said.get('gitdir') or '')
        if os.path.basename(made).startswith('botyard-open-'):
            shutil.rmtree(made, ignore_errors=True)
        raise RuntimeError(why)


def make(repo, name, branch=None, base='main', root=None, dry=False):
    path = target(repo, name, root)
    folder = os.path.dirname(os.path.dirname(os.path.dirname(path)))
    if dry:
        return path
    keeper = os.environ.get('BOTYARD_WORKTREE_DIR') or ''
    keeper = keeper if os.path.isdir(keeper) else ''
    if os.path.isdir(path):
        if keeper and not os.access(path, os.W_OK):
            print(f'repo-worktree: {path} is another job\'s folder: read-only in this run, or shown empty. To change files, make your '
                  f'own: another NAME, with --base {name} to start from its branch.', file=sys.stderr)
        return path
    if not os.path.isdir(os.path.join(folder, '.git')) and not os.path.isfile(os.path.join(folder, '.git')):
        raise ValueError(f'{folder} is not a git repo')
    branch = branch or name
    if not SAFE.match(branch):
        raise ValueError(f'"{branch}" is not a plain branch name')
    if base.startswith('-'):
        raise ValueError(f'"{base}" is not a name of a commit')
    exists = branch_there(folder, branch)
    start = git(folder, 'rev-parse', '--verify', f'{base}^{{commit}}')
    if not exists and start.returncode:
        raise RuntimeError(f'nothing to start {branch} from: {start.stderr.strip()}')
    try:
        if keeper:
            make_held(folder, path, branch, base, exists, keeper)
        else:
            args = ['worktree', 'add', path, branch] if exists else ['worktree', 'add', '-b', branch, path, base]
            done = git(folder, *args)
            if done.returncode:
                raise RuntimeError(done.stderr.strip() or 'git worktree add failed')
    except RuntimeError:
        # Git makes the branch before the folder. One it made for this is not left behind when the folder cannot be.
        if not exists and branch_there(folder, branch):
            git(folder, 'branch', '-D', branch)
        raise
    return path


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('repo')
    ap.add_argument('name')
    ap.add_argument('--branch')
    ap.add_argument('--base', default='main')
    ap.add_argument('--path', action='store_true', help='print the path only, create nothing')
    a = ap.parse_args(argv)
    try:
        print(make(a.repo, a.name, a.branch, a.base, dry=a.path))
    except (ValueError, RuntimeError) as e:
        print(f'repo-worktree: {e}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
