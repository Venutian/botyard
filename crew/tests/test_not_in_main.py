"""Jobs marked done whose code never reached main are listed; notes, open jobs and fresh ones are not.
Tests cover: multi-commit branch file listing, timeout hang handling, cherry-picked branch detection.
"""
import datetime as dt
import importlib.util
import os
import subprocess
import tempfile
import unittest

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


if __name__ == '__main__':
    unittest.main()
