"""send_back.py: failed work goes back to the same job and bot with what failed on it, the round trips are read
from the job's own comments, and past the cap nothing is written so the caller raises it."""
import os
import sys
import unittest

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
sys.path.insert(0, CREW)
import send_back  # noqa: E402
from no_yard import setUpModule, tearDownModule  # noqa: E402,F401


class SendBackTest(unittest.TestCase):
    def setUp(self):
        self.calls, self.comments = [], []

    def call(self, method, path, body=None):
        self.calls.append((method, path, body))
        if method == 'GET':
            return self.comments
        if method == 'PATCH':
            self.comments.append({'body': body['comment'], 'createdAt': f'2026-11-30T10:0{len(self.comments)}:00Z'})
        return {}

    def test_it_reopens_the_same_job_with_the_findings_and_a_mark(self):
        job = {'id': 'j1', 'identifier': 'LH-1'}
        self.assertEqual(send_back.send(self.call, job, 'tests', '3 failed: test/save.test.mjs', commit='abc1234'), 'sent')
        method, path, body = self.calls[-1]
        self.assertEqual((method, path, body['status']), ('PATCH', '/issues/j1', 'todo'))
        self.assertIn('its tests failed', body['comment'])
        self.assertIn('from commit abc1234', body['comment'])
        self.assertIn('3 failed', body['comment'])
        self.assertIn('NO CHANGE NEEDED', body['comment'])
        self.assertEqual(send_back.rounds(self.comments), 1)
        self.assertEqual(send_back.marks(self.comments), [(1, 'tests')])

    def test_after_the_cap_nothing_is_written(self):
        job = {'id': 'j1'}
        for kind in ('check', 'merge', 'check'):
            self.assertEqual(send_back.send(self.call, job, kind, 'x'), 'sent')
        writes = len([c for c in self.calls if c[0] == 'PATCH'])
        self.assertEqual(send_back.send(self.call, job, 'check', 'x'), 'over')
        self.assertEqual(len([c for c in self.calls if c[0] == 'PATCH']), writes)
        self.assertEqual(send_back.rounds(self.comments), 3)
        self.assertEqual(send_back.last_sent_at(self.comments), '2026-11-30T10:02:00Z')

    def test_a_job_never_sent_back_has_no_rounds(self):
        self.assertEqual(send_back.rounds([{'body': 'OUTCOME: MET'}]), 0)
        self.assertEqual(send_back.last_sent_at([]), '')


class LandedBranchKept(unittest.TestCase):
    """NGE-11534: a job landed (branch deleted) and then sent back by a later check had its folder cut again from its
    first start commit, so the bot found none of its own work. The send-back makes the branch again at its commit."""

    def setUp(self):
        import subprocess
        import tempfile
        self.repo = tempfile.mkdtemp()
        self.git = lambda *a: subprocess.run(['git', '-C', self.repo, *a], capture_output=True, text=True, check=True).stdout.strip()
        self.git('init', '-q', '-b', 'main')
        self.git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'start')
        self.start = self.git('rev-parse', 'HEAD')
        self.git('checkout', '-q', '-b', 'LH-7-held-landings')
        self.git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'the work')
        self.work = self.git('rev-parse', 'HEAD')
        self.git('checkout', '-q', 'main')
        self.git('merge', '-q', '--ff-only', 'LH-7-held-landings')   # landed
        self.git('branch', '-D', 'LH-7-held-landings')                # and its branch deleted by the landing
        self.report = {'body': f'Done.\n\nOUTCOME: MET\nCHANGE: SMALL\nCOMMIT: {self.work} LH-7-held-landings', 'createdAt': '2026-12-22T14:32:00Z'}
        self.patched = []

    def tearDown(self):
        import shutil
        shutil.rmtree(self.repo, ignore_errors=True)

    def call(self, method, path, body=None):
        if method == 'PATCH':
            self.patched.append(body)
        return {}

    def test_a_landed_and_deleted_branch_is_made_again_at_the_sent_back_commit(self):
        job = {'id': 'j7', 'identifier': 'LH-7'}
        self.assertEqual(send_back.send(self.call, job, 'check', 'add the test', comments=[self.report], commit=self.work[:8],
                                        repos=[self.repo]), 'sent')
        self.assertEqual(self.git('rev-parse', 'refs/heads/LH-7-held-landings'), self.work)
        self.assertNotEqual(self.work, self.start)
        self.assertEqual(self.patched[-1]['status'], 'todo')

    def test_a_branch_still_there_is_left_where_it_is(self):
        self.git('branch', 'LH-7-held-landings', self.start)
        self.assertEqual(send_back.keep_branch(self.work, 'LH-7-held-landings', [self.repo]), 'there')
        self.assertEqual(self.git('rev-parse', 'refs/heads/LH-7-held-landings'), self.start)

    def test_no_branch_named_or_no_repo_with_the_commit_changes_nothing(self):
        self.assertEqual(send_back.branch_of([{'body': f'COMMIT: {self.work}'}], self.work), '')
        self.assertEqual(send_back.keep_branch(self.work, '', [self.repo]), '')
        self.assertEqual(send_back.keep_branch('deadbeefcafe', 'LH-7-held-landings', [self.repo]), '')
        self.assertEqual(self.git('branch', '--list', 'LH-7-held-landings'), '')

    def test_the_branch_is_read_from_the_newest_report_naming_that_commit(self):
        older = {'body': 'COMMIT: 1111111 LH-7-old-name', 'createdAt': '2026-12-22T10:00:00Z'}
        self.assertEqual(send_back.branch_of([older, self.report], self.work[:10]), 'LH-7-held-landings')
        self.assertEqual(send_back.branch_of([{'body': 'COMMIT: abcdef1 on `LH-9-x`'}], 'abcdef1'), 'LH-9-x')


class PausedOnTheHealthLine(unittest.TestCase):
    def test_open_jobs_a_budget_holds_are_listed_with_their_reason(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location('crew_health', os.path.join(CREW, 'health.py'))
        health = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(health)
        jobs = [{'identifier': 'LH-1', 'title': 'Map', 'status': 'todo', 'budgetHold': {'kind': 'job', 'why': 'Paused by the job budget: this job used 21M of 20M tokens.'}},
                {'identifier': 'LH-2', 'title': 'Sea', 'status': 'done', 'budgetHold': {'why': 'old'}},
                {'identifier': 'LH-3', 'title': 'Sky', 'status': 'todo'}]
        self.assertEqual(health.paused_by_budget(jobs), ['LH-1 Map: Paused by the job budget: this job used 21M of 20M tokens.'])
        self.assertIn('paused', health.CHECKS)


if __name__ == '__main__':
    unittest.main()
