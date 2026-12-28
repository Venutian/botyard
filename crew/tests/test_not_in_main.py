"""Jobs marked done whose code never reached main are listed; notes, open jobs and fresh ones are not.
Tests cover: multi-commit branch file listing, timeout hang handling, cherry-picked branch detection.
"""
import contextlib
import datetime as dt
import importlib.util
import io
import json
import os
import subprocess
import tempfile
import unittest
import urllib.error
import urllib.parse
from unittest import mock
from no_yard import setUpModule, tearDownModule  # noqa: E402,F401

HERE = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
spec = importlib.util.spec_from_file_location('not_in_main', os.path.join(HERE, 'not-in-main.py'))
nim = importlib.util.module_from_spec(spec)
spec.loader.exec_module(nim)


def git(repo, *args):
    subprocess.run(['git', '-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', *args],
                   check=True, capture_output=True, env={**os.environ, 'PATH': '/usr/bin:/bin'})


class NotInMain(unittest.TestCase):
    def setUp(self):
        self.repo = tempfile.mkdtemp()
        git(self.repo, 'init', '-q', '-b', 'main')
        self.write('app.js', 'one\n')
        git(self.repo, 'add', '-A')
        git(self.repo, 'commit', '-q', '-m', 'start')

    def write(self, name, text):
        path = os.path.join(self.repo, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'w') as f:
            f.write(text)

    def branch(self, name, files, merge=False):
        git(self.repo, 'checkout', '-q', '-b', name, 'main')
        for f, text in files.items():
            self.write(f, text)
        git(self.repo, 'add', '-A')
        git(self.repo, 'commit', '-q', '-m', name)
        git(self.repo, 'checkout', '-q', 'main')
        if merge:
            git(self.repo, 'merge', '-q', '--no-ff', '-m', 'merge', name)

    def test_only_job_branches_with_code_not_in_main_are_found(self):
        self.branch('LH-1-left-behind', {'app.js': 'two\n'})
        self.branch('LH-2-landed', {'b.js': 'x\n'}, merge=True)
        self.branch('LH-3-notes-only', {'notes/plan.md': 'a\n', 'shot.png': 'p'})
        self.branch('feature-x', {'c.js': 'y\n'})
        found = nim.left_behind(self.repo)
        self.assertEqual([(c, b, n) for c, b, n, _ in found], [('LH-1', 'LH-1-left-behind', 1)])
        self.assertEqual(found[0][3], ['app.js'])

    def test_a_branch_whose_work_reached_main_under_other_commits_is_not_listed(self):
        # Jobs whose fixes were re-applied on main by later jobs, so git cherry still saw their
        # own commits as missing, but merging them would change nothing.
        self.branch('LH-5-reapplied', {'app.js': 'five\n'})
        self.write('app.js', 'five\n')
        self.write('other.js', 'also\n')
        git(self.repo, 'add', '-A')
        git(self.repo, 'commit', '-q', '-m', 'the same fix, applied again on main inside a bigger commit')
        self.branch('LH-6-conflicts', {'six.js': 'six\n'})
        self.write('six.js', 'seven\n')
        git(self.repo, 'add', '-A')
        git(self.repo, 'commit', '-q', '-am', 'main moved on')
        found = [c for c, _, _, _ in nim.left_behind(self.repo)]
        self.assertNotIn('LH-5', found)
        self.assertIn('LH-6', found)

    def test_only_code_the_branch_itself_changes_counts(self):
        # A ruling branch whose one commit out of main is a notes entry, cut before main's history was rewritten: the
        # diff from its merge base shows old code, but none of it is the branch's own (as with some rulings).
        git(self.repo, 'checkout', '-q', '-b', 'LH-7-ruling', 'main')
        self.write('app.js', 'old history\n')
        git(self.repo, 'commit', '-q', '-am', 'a commit main later holds under another hash')
        self.write('docs/DECISIONS.md', 'ruled\n')
        git(self.repo, 'add', '-A')
        git(self.repo, 'commit', '-q', '-m', 'ruling entry')
        git(self.repo, 'checkout', '-q', 'main')
        self.write('app.js', 'old history\n')
        git(self.repo, 'commit', '-q', '-am', 'the same change under a new hash (a rewrite)')
        self.write('more.js', 'later\n')
        git(self.repo, 'add', '-A')
        git(self.repo, 'commit', '-q', '-m', 'main moves on')
        self.assertNotIn('LH-7', [c for c, _, _, _ in nim.left_behind(self.repo)])
        # A branch with code of its own out of main is still listed, with only that code.
        self.branch('LH-8-own', {'eight.js': '8\n'})
        found = {c: files for c, _, _, files in nim.left_behind(self.repo)}
        self.assertEqual(found.get('LH-8'), ['eight.js'])

    def test_only_done_jobs_done_long_enough_ago_are_listed(self):
        now = dt.datetime(2026, 11, 18, 12, tzinfo=dt.timezone.utc)
        projects = [{'workspaces': [{'cwd': self.repo}]}, {'archivedAt': '2026-11-01', 'workspaces': [{'cwd': '/nowhere'}]}]
        jobs = [{'identifier': 'LH-1', 'id': 'a', 'status': 'done', 'completedAt': '2026-11-18T01:00:00Z', 'title': 'Old', 'assigneeAgentId': 'b1'},
                {'identifier': 'LH-2', 'id': 'b', 'status': 'done', 'completedAt': '2026-11-18T10:00:00Z', 'title': 'Fresh'},
                {'identifier': 'LH-3', 'id': 'c', 'status': 'in_progress', 'title': 'Open'},
                {'identifier': 'LH-4', 'id': 'd', 'status': 'cancelled', 'title': 'Dropped'}]
        scan = lambda repo: [(code, f'{code}-x', 1, ['a.js']) for code in ('LH-1', 'LH-2', 'LH-3', 'LH-4', 'LH-9')]
        rows = nim.measure(projects, jobs, hours=6, now=now, scan=scan, bots={'b1': 'Builder'})
        self.assertEqual([r['job'] for r in rows], ['LH-1'])
        self.assertEqual(rows[0]['repo'], os.path.realpath(self.repo))
        self.assertEqual(rows[0]['bot'], 'Builder')

    def test_an_older_try_whose_goal_landed_later_is_superseded_not_lost(self):
        now = dt.datetime(2026, 11, 24, 12, tzinfo=dt.timezone.utc)
        projects = [{'workspaces': [{'cwd': self.repo}]}]
        jobs = [{'identifier': 'LH-1', 'id': 'a', 'status': 'done', 'completedAt': '2026-11-20T01:00:00Z', 'title': 'Fix 1 of Crew: lamp lands'},
                {'identifier': 'LH-2', 'id': 'b', 'status': 'done', 'completedAt': '2026-11-21T01:00:00Z', 'title': 'Crew: lamp lands · Build (round 2)'},
                {'identifier': 'LH-3', 'id': 'c', 'status': 'done', 'completedAt': '2026-11-20T01:00:00Z', 'title': 'Crew: door opens'},
                {'identifier': 'LH-4', 'id': 'd', 'status': 'done', 'completedAt': '2026-11-22T01:00:00Z', 'title': 'Fix 1 of Crew: door opens'}]
        # LH-2 landed (nothing left of it): LH-1, an earlier try of the same goal, is superseded. LH-3's goal has a
        # later done job too, but that one (LH-4) is not in main either: both stay lost work.
        scan = lambda repo: [(code, f'{code}-x', 1, ['a.js']) for code in ('LH-1', 'LH-3', 'LH-4')]
        rows = {r['job']: r for r in nim.measure(projects, jobs, hours=6, now=now, scan=scan)}
        self.assertEqual(rows['LH-1'].get('superseded'), 'LH-2')
        self.assertNotIn('superseded', rows['LH-3'])
        self.assertNotIn('superseded', rows['LH-4'])

    def test_a_branch_left_out_on_purpose_is_listed_apart_with_why(self):
        now = dt.datetime(2026, 12, 9, 12, tzinfo=dt.timezone.utc)
        projects = [{'workspaces': [{'cwd': self.repo}]}]
        jobs = [{'identifier': f'LH-{n}', 'id': str(n), 'status': 'done', 'completedAt': '2026-12-01T01:00:00Z', 'title': f'Lamp {n}'} for n in (1, 2)]
        scan = lambda repo: [(code, f'{code}-x', 1, ['a.js']) for code in ('LH-1', 'LH-2')]
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, 'dropped.json')
            nim.drop('LH-1', 'the shade it changes was redone in LH-7', path=path, now=now)
            with self.assertRaises(ValueError):
                nim.drop('LH-2', 'old', path=path)
            rows = {r['job']: r for r in nim.measure(projects, jobs, hours=6, now=now, scan=scan, left_out=nim.dropped(path))}
        self.assertEqual(rows['LH-1'].get('dropped'), 'the shade it changes was redone in LH-7')
        self.assertNotIn('dropped', rows['LH-2'])

    def test_what_counts_as_code(self):
        for path in ('src/a.ts', 'crew/x.py', 'data/goods.json', 'notes.mdx'):
            self.assertTrue(nim.is_code(path), path)
        for path in ('notes/a.md', 'README.md', 'reports/LH-1/x.json', 'art/shot.PNG', 'docs/notes/x.txt'):
            self.assertFalse(nim.is_code(path), path)

    def test_multi_commit_branch_files_are_found(self):
        # A branch with 3 commits adding a.py, b.py, c.py - batched lookup must find all files
        git(self.repo, 'checkout', '-q', '-b', 'LH-9-multi', 'main')
        self.write('a.py', 'a\n')
        git(self.repo, 'add', '-A')
        git(self.repo, 'commit', '-q', '-m', 'add a')
        self.write('b.py', 'b\n')
        git(self.repo, 'add', '-A')
        git(self.repo, 'commit', '-q', '-m', 'add b')
        self.write('c.py', 'c\n')
        git(self.repo, 'add', '-A')
        git(self.repo, 'commit', '-q', '-m', 'add c')
        git(self.repo, 'checkout', '-q', 'main')
        found = nim.left_behind(self.repo)
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0][0], 'LH-9')
        self.assertEqual(set(found[0][3]), {'a.py', 'b.py', 'c.py'})

    def test_time_box_skips_a_repo_that_times_out_and_keeps_the_others(self):
        # One repo times out: it is skipped with a printed line naming it, and the other repo's jobs are still
        # listed, so the run finishes with exit 0 instead of failing whole.
        import contextlib
        import io
        second = tempfile.mkdtemp()
        git(second, 'init', '-q', '-b', 'main')
        now = dt.datetime(2026, 11, 18, 12, tzinfo=dt.timezone.utc)
        projects = [{'workspaces': [{'cwd': self.repo}]}, {'workspaces': [{'cwd': second}]}]
        jobs = [{'identifier': 'LH-1', 'id': 'a', 'status': 'done', 'completedAt': '2026-11-18T01:00:00Z', 'title': 'Old'}]

        def scan(repo):
            if repo == os.path.realpath(second):
                raise nim.RepoTimeout(f'{repo}: past its budget')
            return [('LH-1', 'LH-1-x', 1, ['a.js'])]

        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            rows = nim.measure(projects, jobs, hours=6, now=now, scan=scan)
        self.assertEqual([r['job'] for r in rows], ['LH-1'])
        self.assertIn('skipped', err.getvalue())
        self.assertIn(os.path.realpath(second), err.getvalue())

    def test_time_box_deadline_stops_a_slow_repo(self):
        # left_behind checks its deadline between git steps: a repo whose git calls are slow raises RepoTimeout
        # instead of running on, so the pool skips it rather than stalling.
        import time as _time
        real_git = nim.git

        def slow_git(repo, *args, **kwargs):
            _time.sleep(0.05)
            return real_git(repo, *args, **kwargs)

        self.branch('LH-1-x', {'a.js': 'a\n'})
        nim.git = slow_git
        try:
            with self.assertRaises(nim.RepoTimeout):
                nim.left_behind(self.repo, deadline=_time.monotonic() + 0.01)
        finally:
            nim.git = real_git

    def test_a_repo_that_fails_for_another_reason_is_skipped_with_its_reason(self):
        import contextlib
        import io
        now = dt.datetime(2026, 11, 18, 12, tzinfo=dt.timezone.utc)
        projects = [{'workspaces': [{'cwd': self.repo}]}]

        def scan(repo):
            raise RuntimeError('bad repository')

        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            rows = nim.measure(projects, [], hours=6, now=now, scan=scan)
        self.assertEqual(rows, [])
        self.assertIn('bad repository', err.getvalue())
        self.assertIn(os.path.realpath(self.repo), err.getvalue())

    def test_a_repo_whose_git_hangs_is_skipped_while_another_repo_still_returns_and_exit_is_0(self):
        # A fake git on PATH sleeps for the hanging repo only. That repo is skipped with "skipped ...: timed out"
        # on stderr, the other repo's job is still listed, and main() returns 0 (not an exception).
        import contextlib
        import io
        import shutil
        self.branch('LH-1-left-behind', {'app.js': 'two\n'})
        hang = tempfile.mkdtemp()
        git(hang, 'init', '-q', '-b', 'main')
        with open(os.path.join(hang, 'x.js'), 'w') as f:
            f.write('x\n')
        git(hang, 'add', '-A')
        git(hang, 'commit', '-q', '-m', 'start')
        real = shutil.which('git')
        bindir = tempfile.mkdtemp()
        fake = os.path.join(bindir, 'git')
        with open(fake, 'w') as f:
            f.write(f'#!/bin/sh\ncase "$*" in *"{os.path.realpath(hang)}"*) sleep 30;; esac\nexec {real} "$@"\n')
        os.chmod(fake, 0o755)
        projects = [{'workspaces': [{'cwd': hang}]}, {'workspaces': [{'cwd': self.repo}]}]
        jobs = [{'identifier': 'LH-1', 'id': 'a', 'status': 'done', 'completedAt': '2026-11-18T01:00:00Z', 'title': 'Old'}]
        out = tempfile.mkdtemp()
        saved = (os.environ['PATH'], nim.GIT_TIMEOUT, nim.CACHE, nim.OUT, nim.call, nim.botyard_home.studio_id)
        os.environ['PATH'] = bindir + os.pathsep + os.environ['PATH']
        nim.GIT_TIMEOUT = 1
        nim.CACHE = os.path.join(out, 'cache.json')
        nim.OUT = os.path.join(out, 'out.json')
        nim.botyard_home.studio_id = lambda: 'studio'
        nim.call = lambda path: jobs if 'issues' in path else (projects if 'projects' in path else [])
        err = io.StringIO()
        try:
            with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
                code = nim.main(['--hours', '0'])
        finally:
            os.environ['PATH'], nim.GIT_TIMEOUT, nim.CACHE, nim.OUT, nim.call, nim.botyard_home.studio_id = saved
        self.assertEqual(code, 0)
        self.assertIn('timed out', err.getvalue())
        self.assertIn(os.path.realpath(hang), err.getvalue())
        with open(os.path.join(out, 'out.json')) as f:
            self.assertEqual([r['job'] for r in json.load(f)['jobs']], ['LH-1'])

    def test_a_cache_hit_after_main_moves_does_not_keep_a_branch_that_is_now_in_main(self):
        # First scan lists LH-1 and caches it. Then the same work reaches main as a cherry-pick (another commit
        # id), so the branch tip is unchanged but main's tip moved: the old answer must not be used.
        cache = {}
        self.branch('LH-1-x', {'a.js': 'a\n'})
        first = nim.left_behind(self.repo, cache=cache)
        self.assertEqual([c for c, _, _, _ in first], ['LH-1'])
        again = nim.left_behind(self.repo, cache=cache)  # nothing moved: a hit gives the same list
        self.assertEqual(again, first)
        self.write('other.js', 'o\n')  # main moves first, so the pick is a new commit, not the same one
        git(self.repo, 'add', '-A')
        git(self.repo, 'commit', '-q', '-m', 'other')
        git(self.repo, 'cherry-pick', 'LH-1-x')
        self.assertNotEqual(subprocess.run(['git', '-C', self.repo, 'rev-parse', 'main'], capture_output=True, text=True).stdout.strip(),
                            subprocess.run(['git', '-C', self.repo, 'rev-parse', 'LH-1-x'], capture_output=True, text=True).stdout.strip())
        after = nim.left_behind(self.repo, cache=cache)
        self.assertEqual(after, [])

    def test_a_cache_hit_when_nothing_moved_skips_the_cherry_step(self):
        cache = {}
        self.branch('LH-1-x', {'a.js': 'a\n'})
        nim.left_behind(self.repo, cache=cache)
        real = nim.git
        calls = []
        nim.git = lambda repo, *a, **k: (calls.append(a[0]), real(repo, *a, **k))[1]
        try:
            nim.left_behind(self.repo, cache=cache)
        finally:
            nim.git = real
        self.assertNotIn('cherry', calls)


class AskingTheEngine(unittest.TestCase):
    """A busy engine answers late. The run asks only for done jobs, asks again once, and lists what it listed before."""

    JOBS = [{'identifier': 'LH-1', 'id': 'a', 'status': 'done', 'completedAt': '2025-01-02T01:00:00Z', 'title': 'Lamp'},
            {'identifier': 'LH-2', 'id': 'b', 'status': 'done', 'completedAt': '2026-11-20T01:00:00Z', 'title': 'Door'},
            {'identifier': 'LH-3', 'id': 'c', 'status': 'done', 'completedAt': '2026-11-21T01:00:00Z', 'title': 'Fix 1 of Door'},
            {'identifier': 'LH-4', 'id': 'd', 'status': 'in_progress', 'title': 'Open'},
            {'identifier': 'LH-5', 'id': 'e', 'status': 'cancelled', 'title': 'Gone'}]

    def run_main(self, fails):
        """main() against a stand-in engine that filters by status as the real one does. `fails` is raised, one
        entry per ask, before it answers. Returns (exit code, listed rows, paths asked)."""
        asked, pending = [], list(fails)

        def urlopen(url, timeout=None):
            asked.append(url)
            if pending:
                raise pending.pop(0)
            split = urllib.parse.urlsplit(url)
            query = dict(urllib.parse.parse_qsl(split.query))
            if split.path.endswith('/issues'):
                body = [j for j in self.JOBS if 'status' not in query or j['status'] in query['status'].split(',')]
            elif split.path.endswith('/projects'):
                body = [{'workspaces': [{'cwd': repo}]}]
            else:
                body = []
            return io.BytesIO(json.dumps(body).encode())

        with tempfile.TemporaryDirectory() as d:
            repo = os.path.join(d, 'repo')
            os.mkdir(repo)
            git(repo, 'init', '-q', '-b', 'main')
            git(repo, 'commit', '-q', '--allow-empty', '-m', 'start')
            for code in ('LH-1', 'LH-2', 'LH-4', 'LH-5'):  # LH-3 has no branch left: its goal landed
                git(repo, 'checkout', '-q', '-b', f'{code}-x', 'main')
                with open(os.path.join(repo, f'{code}.js'), 'w') as f:
                    f.write(code)
                git(repo, 'add', '-A')
                git(repo, 'commit', '-q', '-m', code)
            git(repo, 'checkout', '-q', 'main')
            with mock.patch.object(nim.urllib.request, 'urlopen', urlopen), \
                    mock.patch.object(nim.botyard_home, 'studio_id', lambda: 'studio'), \
                    mock.patch.object(nim.botyard_home, 'state', lambda name: os.path.join(d, name)), \
                    contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                code = nim.main(['--hours', '0'])
            with open(os.path.join(d, nim.OUT)) as f:
                rows = json.load(f)['jobs']
        return code, [(r['job'], r['branch'], r['commits'], r['sample'], r.get('superseded')) for r in rows], asked

    EXPECTED = [('LH-1', 'LH-1-x', 1, ['LH-1.js'], None),  # done long ago: still found
                ('LH-2', 'LH-2-x', 1, ['LH-2.js'], 'LH-3')]

    def test_the_done_jobs_alone_give_the_same_rows_as_before(self):
        code, rows, asked = self.run_main([])
        self.assertEqual((code, rows), (0, self.EXPECTED))
        issues = [a for a in asked if '/issues' in a]
        self.assertEqual(len(issues), 1)
        self.assertIn('status=done&limit=100000', issues[0])
        self.assertNotIn('settledSince', issues[0])

    def test_a_first_ask_that_times_out_is_asked_again_and_the_run_completes(self):
        for late in (TimeoutError('timed out'), urllib.error.URLError(TimeoutError('timed out'))):
            code, rows, asked = self.run_main([late])
            self.assertEqual((code, rows), (0, self.EXPECTED))
            self.assertEqual(asked[0], asked[1])

    def test_the_timer_outlasts_the_time_a_slow_repo_and_a_late_engine_are_given(self):
        with open(os.path.join(HERE, 'timetable.json'), encoding='utf8') as f:
            limit = next(t['limit'] for t in json.load(f)['jobs'] if t['name'] == 'not-in-main')
        self.assertGreaterEqual(int(limit.rstrip('m')) * 60, nim.REPO_TIMEOUT + 2 * nim.API_TIMEOUT)

    def test_a_second_timeout_fails_the_run(self):
        with self.assertRaises(TimeoutError):
            self.run_main([TimeoutError('timed out'), TimeoutError('timed out')])


if __name__ == '__main__':
    unittest.main()
