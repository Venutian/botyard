#!/usr/bin/env python3
"""Jobs marked done whose code is still not in main. No AI.

A job's work is on a branch named after the job (`<CODE>-<title>`, the engine's own naming, also in any other
project repo the job touched). When the job is done but such a branch still holds commits that are not in main and
that change code (not only notes, reports or pictures), the work never landed: a merge that failed, a second repo
nobody merged, a hold that was never ruled on. This lists every one, so none stays "done" unseen.

    python3 not-in-main.py              measure, write crew/not-in-main.json, one line per job
    python3 not-in-main.py --hours 6    only jobs done at least this long ago (default 6: a landing in progress is not
                                        a fault)
    python3 not-in-main.py --check      exit 1 when any job is listed (for health.py)
    python3 not-in-main.py --drop LH-12 --why "what made it not worth landing"
                                        a lander's word that a job's branch is not landed on purpose: it is listed apart

The page reads crew/not-in-main.json: a listed job shows "Done, not in main" and the list says how many there are.
Branches of jobs that are not done (open, cancelled) are not listed: a cancelled job's branch is the owner's to keep
or drop. Read-only on every repo: it runs git cherry, git diff and git for-each-ref, nothing that writes.
"""
import argparse
import datetime as dt
import inspect
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, HERE)
import botyard_home  # noqa: E402
import repositories  # noqa: E402
import safe_git  # noqa: E402

JOB_BRANCH = re.compile(r'^([A-Z][A-Z0-9]*-\d+)(?:-|$)')
PICTURES = ('.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif')
NOTES = ('.md', '.txt')
NOTE_DIRS = ('notes/', 'reports/', 'docs/notes/')
OUT = 'not-in-main.json'
CACHE = 'not-in-main-cache.json'

# A repo past either of these is left out of the list, so both allow for a busy PC (at load 64, 30s and 240s dropped two).
REPO_TIMEOUT = 900  # seconds per repo, the whole scan of one repo (safety net only; under the timer's limit)
GIT_TIMEOUT = 180   # seconds per git command
API_TIMEOUT = 180   # seconds per engine ask: a busy PC serves the done jobs slowly (asked twice at most)


class RepoTimeout(Exception):
    """A repo's scan ran past its deadline: the repo is skipped, the run goes on."""


def git(repo, *args, timeout=None):
    """One git command. A timeout raises RepoTimeout (the repo is skipped), never '' which would read as
    'nothing left behind' and silently drop the repo's work."""
    timeout = timeout or GIT_TIMEOUT
    try:
        done = safe_git.run('-C', repo, *args, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise RepoTimeout(f'{repo}: git {args[0] if args else ""} timed out after {timeout}s')
    return done.stdout if done.returncode == 0 else ''


def is_code(path):
    low = path.lower()
    return not (low.endswith(PICTURES) or low.endswith(NOTES) or any(low.startswith(d) or f'/{d}' in low for d in NOTE_DIRS))


def main_of(repo):
    for name in ('main', 'master'):
        if git(repo, 'rev-parse', '--verify', '--quiet', f'refs/heads/{name}').strip():
            return name
    return ''


def load_cache():
    path = botyard_home.state(CACHE)
    try:
        with open(path, encoding='utf8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_cache(cache):
    path = botyard_home.state(CACHE)
    with open(path + '.tmp', 'w', encoding='utf8') as f:
        json.dump(cache, f, indent=1)
    os.replace(path + '.tmp', path)


def lands_nothing(repo, base, branch):
    """True when merging the branch into main would leave main's tree as it is: its work reached main under other
    commits (a re-applied fix, a squash, a later job's merge), which git cherry cannot see. A merge with conflicts is
    never "nothing": that branch still holds work, and stays listed."""
    try:
        done = safe_git.run('-C', repo, 'merge-tree', '--write-tree', base, branch, capture_output=True, text=True, timeout=GIT_TIMEOUT)
    except subprocess.TimeoutExpired:
        raise RepoTimeout(f'{repo}: git merge-tree timed out after {GIT_TIMEOUT}s')
    tree = done.stdout.split('\n', 1)[0].strip()
    return done.returncode == 0 and bool(tree) and tree == git(repo, 'rev-parse', f'{base}^{{tree}}').strip()


def own_code(repo, base, branch):
    """The code files the branch's own commits not in main change. Uses git cherry to find commits not in main
    (by patch-id, so re-applied fixes are detected), then gets files for all ahead commits in one batched call."""
    # Use git cherry to find commits in branch that are not in main (patch-id comparison, marked with +)
    cherry_out = git(repo, 'cherry', base, branch)
    if not cherry_out.strip():
        return []
    ahead_commits = [line[2:].strip() for line in cherry_out.splitlines() if line.startswith('+')]
    if not ahead_commits:
        return []
    # Batched git show for all ahead commits at once (much faster than per-commit diff-tree)
    files_out = git(repo, 'show', '--name-only', '--pretty=format:', *ahead_commits)
    files = []
    for f in files_out.split():
        if is_code(f) and f not in files:
            files.append(f)
    return files


def left_behind(repo, deadline=None, cache=None):
    """[(job code, branch, commits not in main, code files changed)] for every job-named branch of one repo.
    Raises RepoTimeout when the repo's deadline passes, so one slow repo is skipped instead of stalling the run.
    The cache is keyed by (repo, branch, branch tip, main tip): when either tip moves the entry is not used, so a
    branch whose work has since reached main is never kept from an old answer."""
    def check():
        if deadline is not None and time.monotonic() > deadline:
            raise RepoTimeout(f'{repo}: past its {REPO_TIMEOUT}s budget')
    why = repositories.why_no_git(repo)
    if why:
        raise RepoTimeout(why)  # said and skipped, like a repo that did not answer
    base = main_of(repo)
    if not base:
        return []
    out = []
    main_tip = git(repo, 'rev-parse', base).strip()
    branches_raw = git(repo, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads')
    repo_key = os.path.realpath(repo)
    repo_cache = cache.get(repo_key, {}) if cache else {}
    new_repo_cache = {}
    for line in branches_raw.splitlines():
        check()
        parts = line.split(' ', 1)
        if len(parts) != 2:
            continue
        branch, commit_hash = parts
        match = JOB_BRANCH.match(branch)
        if not match or branch == base:
            continue
        # Early skip: if branch tip is already an ancestor of main, it's fully merged
        try:
            merged = safe_git.run('-C', repo, 'merge-base', '--is-ancestor', commit_hash, base,
                                  capture_output=True, timeout=GIT_TIMEOUT)
            if merged.returncode == 0:
                # Branch is fully merged into main, nothing to do
                new_repo_cache[branch] = {'tip': commit_hash, 'main': main_tip, 'jobs': []}
                continue
        except subprocess.TimeoutExpired:
            raise RepoTimeout(f'{repo}: git merge-base timed out after {GIT_TIMEOUT}s')
        # Check cache
        cached = repo_cache.get(branch)
        if cached and cached.get('tip') == commit_hash and cached.get('main') == main_tip and main_tip:
            # Cache hit: same branch tip and same main tip, so git cherry and the merge check would answer the same
            for job_code, job_branch, commits, files in cached.get('jobs', []):
                if files:
                    out.append((job_code, job_branch, commits, files))
            new_repo_cache[branch] = cached
            continue
        # git cherry (patch-id): a commit already in main, even under another id, is not ahead.
        cherry_out = git(repo, 'cherry', base, branch)
        ahead = [line for line in cherry_out.splitlines() if line.startswith('+')]
        if not ahead:
            new_repo_cache[branch] = {'tip': commit_hash, 'main': main_tip, 'jobs': []}
            continue
        check()
        # Check if branch lands nothing (work already in main under different commits)
        if lands_nothing(repo, base, branch):
            new_repo_cache[branch] = {'tip': commit_hash, 'main': main_tip, 'jobs': []}
            continue
        files = own_code(repo, base, branch)
        jobs_data = []
        if files:
            out.append((match.group(1), branch, len(ahead), files))
            jobs_data.append((match.group(1), branch, len(ahead), files))
        new_repo_cache[branch] = {'tip': commit_hash, 'main': main_tip, 'jobs': jobs_data}
    if cache is not None:
        cache[repo_key] = new_repo_cache
    return out


def project_repos(projects):
    """The git folder of every live project, once each."""
    seen = []
    for p in projects:
        if p.get('archivedAt'):
            continue
        for w in p.get('workspaces') or []:
            cwd = w.get('cwd')
            if cwd and os.path.exists(os.path.join(cwd, '.git')):
                real = os.path.realpath(cwd)
                if real not in seen:
                    seen.append(real)
    return seen


def done_at(job):
    text = job.get('completedAt') or job.get('updatedAt') or ''
    try:
        return dt.datetime.fromisoformat(text.replace('Z', '+00:00'))
    except ValueError:
        return None


# What a job's title says beyond its goal: a fix round, a check, a track's step or round.
GOAL_NOISE = re.compile(r'^(?:fix \d+ of |check [a-z]+-\d+(?: \([^)]*\))?: |review [a-z]+-\d+: )|\s*·.*$|\s*\(round \d+\)$', re.I)


def goal_of(title):
    """The goal a job works on, from its title: "Fix 2 of Crew: X", "Crew: X · Build (round 3)" and "Crew: X" share one."""
    text = (title or '').strip()
    for _ in range(3):
        text = GOAL_NOISE.sub('', text).strip()
    return text.lower()


DROPPED = 'not-in-main-dropped.json'


def dropped(path=None):
    """{job code: {why, at}}: done jobs whose branch a lander looked at and left out of main on purpose."""
    try:
        with open(path or botyard_home.state(DROPPED), encoding='utf8') as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def drop(code, why, path=None, now=None):
    """Record that a job's branch is not landed on purpose, with why (at least a few words)."""
    if not re.match(r'^[A-Z][A-Z0-9]{1,9}-\d+$', code or '') or len((why or '').strip()) < 10:
        raise ValueError('give the job code and why in a few words')
    path = path or botyard_home.state(DROPPED)
    data = dropped(path)
    data[code] = {'why': why.strip()[:300], 'at': (now or dt.datetime.now(dt.timezone.utc)).isoformat()}
    with open(path + '.tmp', 'w', encoding='utf8') as f:
        json.dump(data, f, indent=1)
    os.replace(path + '.tmp', path)
    return data[code]


def scan_repo_with_timeout(repo, scan_fn, cache):
    """Scan one repo under its own deadline. A timeout or any other failure is printed with the repo's name and
    the repo is skipped: it never vanishes silently, and it never fails the whole run."""
    try:
        if 'deadline' in inspect.signature(scan_fn).parameters:
            return repo, scan_fn(repo, deadline=time.monotonic() + REPO_TIMEOUT, cache=cache)
        # A scan that takes no deadline (a test's stub): still bounded by the per-git-call timeouts.
        return repo, scan_fn(repo)
    except RepoTimeout as e:
        print(f'skipped {e}', file=sys.stderr)
        return repo, None
    except Exception as e:
        print(f'skipped {repo}: {type(e).__name__}: {e}', file=sys.stderr)
        return repo, None


def measure(projects, jobs, hours=6, now=None, scan=left_behind, bots=None, left_out=None):
    """The rows to list: done jobs, done at least `hours` ago, with a branch whose code is not in main. A row is
    `superseded` when its goal has a later done job whose work is in main (another round or fix of the same goal
    landed): its branch is an older try, not lost work, and it is listed apart."""
    now = now or dt.datetime.now(dt.timezone.utc)
    by_code = {j.get('identifier'): j for j in jobs}
    rows = []
    repos = project_repos(projects)
    
    # Load cache once
    cache = load_cache()
    
    # Scan repos in parallel; each repo bounds itself (per-git-call timeout + its own deadline).
    with ThreadPoolExecutor(max_workers=4) as executor:
        future_to_repo = {executor.submit(scan_repo_with_timeout, repo, scan, cache): repo for repo in repos}
        for future in as_completed(future_to_repo):
            repo, results = future.result()
            if results is None:
                continue
            for code, branch, commits, files in results:
                job = by_code.get(code)
                if not job or job.get('status') != 'done':
                    continue
                when = done_at(job)
                if when and now - when < dt.timedelta(hours=hours):
                    continue
                rows.append({'job': code, 'id': job.get('id'), 'title': (job.get('title') or '')[:140], 'repo': repo,
                             'branch': branch, 'commits': commits, 'files': len(files), 'sample': files[:5],
                             'doneAt': when.isoformat() if when else None,
                             'bot': (bots or {}).get(job.get('assigneeAgentId'), '')})
    
    # Save cache after all repos scanned
    save_cache(cache)
    
    rows.sort(key=lambda r: (r['doneAt'] or '', r['job']))
    listed = {r['job'] for r in rows}
    landed = {}
    for j in jobs:
        if j.get('status') == 'done' and j.get('identifier') not in listed:
            when = done_at(j)
            goal = goal_of(j.get('title'))
            if goal and when and (goal not in landed or when > landed[goal][1]):
                landed[goal] = (j.get('identifier'), when)
    for r in rows:
        later = landed.get(goal_of(by_code[r['job']].get('title')))
        when = done_at(by_code[r['job']])
        if later and when and later[1] > when:
            r['superseded'] = later[0]
        elif r['job'] in (left_out or {}):
            r['dropped'] = (left_out[r['job']] or {}).get('why') or 'left out on purpose'
    return rows


def call(path):
    """One engine ask. A slow or dropped answer is asked once more; a second one fails the run."""
    for attempt in (1, 2):
        try:
            with urllib.request.urlopen(botyard_home.api() + path, timeout=API_TIMEOUT) as res:
                return json.load(res)
        except (TimeoutError, urllib.error.URLError) as e:
            if attempt == 2 or isinstance(e, urllib.error.HTTPError):
                raise
            print(f'the engine did not answer ({e}): asking once more', file=sys.stderr)


def main(argv=None):
    parser = argparse.ArgumentParser(description='Jobs marked done whose code is still not in main.')
    parser.add_argument('--hours', type=float, default=6)
    parser.add_argument('--check', action='store_true', help='exit 1 when any job is listed')
    parser.add_argument('--drop', metavar='CODE', help="a job whose branch is left out of main on purpose")
    parser.add_argument('--why', default='', help='why it is left out (with --drop)')
    args = parser.parse_args(argv)
    if args.drop:
        print(f"{args.drop} left out of main: {drop(args.drop, args.why)['why']}")
        return 0
    studio = botyard_home.studio_id()
    if not studio:
        print('Botyard is not running: nothing measured')
        return 0
    bots = {a['id']: a.get('name', '') for a in call(f'/companies/{studio}/agents')}
    # Only done jobs: measure() lists no other, and only a done job can supersede one. Every one of any age.
    rows = measure(call(f'/companies/{studio}/projects'), call(botyard_home.jobs_path(studio, status='done')),
                   hours=args.hours, bots=bots, left_out=dropped())
    out = {'at': dt.datetime.now(dt.timezone.utc).isoformat(), 'hours': args.hours, 'jobs': rows}
    path = botyard_home.state(OUT)
    with open(path + '.tmp', 'w', encoding='utf8') as f:
        json.dump(out, f, indent=1)
    os.replace(path + '.tmp', path)
    missing = [r for r in rows if not r.get('superseded') and not r.get('dropped')]
    for r in missing:
        print(f"{r['job']} done {(r['doneAt'] or '?')[:16]}: {r['commits']} commit(s), {r['files']} code file(s) not in main "
              f"on {r['branch']} in {botyard_home.short(r['repo'])}")
    print(f'not in main: {len(missing)} done job(s)' if missing else 'not in main: none')
    older = sum(1 for r in rows if r.get('superseded'))
    if older:
        print(f'superseded: {older} older tries whose goal landed later (their branches are kept)')
    left = sum(1 for r in rows if r.get('dropped'))
    if left:
        print(f'left out on purpose: {left} (not-in-main-dropped.json says why)')
    return 1 if args.check and missing else 0


def faults():
    """For health.py: one line per done job whose code is not in main, from the last measure (measured again when
    it is older than a day)."""
    path = botyard_home.state(OUT)
    try:
        with open(path, encoding='utf8') as f:
            data = json.load(f)
        fresh = dt.datetime.now(dt.timezone.utc) - dt.datetime.fromisoformat(data['at']) < dt.timedelta(days=1)
    except (OSError, ValueError, KeyError):
        data, fresh = None, False
    if not fresh:
        try:
            main([])
            with open(path, encoding='utf8') as f:
                data = json.load(f)
        except (OSError, ValueError):  # OSError covers a timeout and an engine that is not there
            return []
    return [f"{r['job']} is done but {r['commits']} commit(s) on {r['branch']} are not in main" for r in data.get('jobs', []) if not r.get('superseded') and not r.get('dropped')]


if __name__ == '__main__':
    sys.exit(main())