"""Care levels (care.py) and the watch checks (care-watch.py): a finished project is checked by script, not by AI jobs;
a red check opens one job, never two for the same streak, and the job is closed when the check passes again."""
import importlib.util
import os
import sys
import unittest

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
sys.path.insert(0, CREW)
import care  # noqa: E402

spec = importlib.util.spec_from_file_location('care_watch', os.path.join(CREW, 'care-watch.py'))
watch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(watch)

DAY = 86400
NOW = 1_765_195_200.0   # 8 Dec 2025, any fixed time
SITE = {'id': 'p1', 'name': 'Site', 'description': 'The site. DONE WHEN: Lighthouse 90.\nCARE: watch every 3 days'}
CONFIG = {'projects': {'Site': [{'name': 'lighthouse', 'command': ['true']}, {'name': 'links', 'command': ['true']}]}}


class Levels(unittest.TestCase):
    def test_the_mark_is_read_as_the_studio_reads_it(self):
        self.assertEqual(care.care_of('x'), ('build', 0, False))
        self.assertEqual(care.care_of('GOAL: y. CARE: Watch'), ('watch', 7, True))
        self.assertEqual(care.care_of('CARE: watch every 3 days FIRST: z'), ('watch', 3, True))
        self.assertEqual(care.care_of('CARE: frozen'), ('frozen', 0, True))
        self.assertEqual(care.care_of('CARE: loud'), ('build', 0, False))
        self.assertEqual(care.quiet_names([SITE, {'name': 'Game', 'description': 'GOAL: fun'}]), {'Site': 'watch'})

    def test_what_may_start_in_a_quiet_project(self):
        bot = {'title': 'Website: fresh Lighthouse check', 'createdByAgentId': 'lead'}
        owner = {'title': 'Fix the footer', 'createdByUserId': 'local-board'}
        self.assertTrue(care.allowed('build', bot))
        self.assertFalse(care.allowed('keep', bot))
        self.assertFalse(care.allowed('watch', bot))
        self.assertTrue(care.allowed('keep', owner))
        self.assertFalse(care.allowed('frozen', owner))
        self.assertTrue(care.allowed('keep', {**bot, 'description': 'OWNER ASKED: in chat\nGo.'}))
        self.assertTrue(care.allowed('watch', {'title': 'Watch: Site: links fails', 'createdByUserId': 'script:care-watch'}))
        self.assertFalse(care.allowed('keep', {'title': 'Watch: Site: links fails', 'createdByUserId': 'script:care-watch'}))
        step = {'title': 'Fix 1 of Fix the footer · Build', 'createdByUserId': 'script:review-guard'}
        self.assertTrue(care.allowed('keep', step, open_titles=['Fix the footer']))
        self.assertFalse(care.allowed('keep', step, open_titles=['Something else']))


class Watch(unittest.TestCase):
    def setUp(self):
        self.opened, self.closed, self.ran = [], [], []
        self.results = {'lighthouse': True, 'links': True}

    def run_check(self, check):
        self.ran.append(check['name'])
        return self.results[check['name']], f"{check['name']} said so"

    def open_job(self, project, title, text):
        self.opened.append((project['name'], title, text))
        return f'j{len(self.opened)}'

    def close_job(self, job_id, text):
        self.closed.append(job_id)

    def tick(self, state, now, jobs=(), projects=(SITE,), **kw):
        return watch.tick(list(projects), list(jobs), CONFIG, state, now, run_check=self.run_check, open_job=self.open_job, close_job=self.close_job, **kw)

    def test_passing_checks_open_nothing_and_rest_until_due(self):
        _, state = self.tick({}, NOW)
        self.assertEqual(self.ran, ['lighthouse', 'links'])
        self.assertEqual(self.opened, [])
        _, state = self.tick(state, NOW + 2 * DAY)
        self.assertEqual(len(self.ran), 2, 'not due again before three days')
        self.tick(state, NOW + 3 * DAY)
        self.assertEqual(len(self.ran), 4)

    def test_a_red_check_opens_one_job_never_two_for_the_same_streak(self):
        self.results.update(lighthouse=False, links=False)
        _, state = self.tick({}, NOW)
        self.assertEqual([t for _, t, _ in self.opened], ['Watch: Site: lighthouse fails'], 'one job per project at a time')
        self.assertIn('lighthouse said so', self.opened[0][2])
        self.assertIn('botyard-script: care-watch', self.opened[0][2])
        job = {'id': 'j1', 'identifier': 'LH-1', 'status': 'todo', 'projectId': 'p1', 'title': self.opened[0][1], 'createdByUserId': 'script:care-watch'}
        _, state = self.tick(state, NOW + 3 * DAY, jobs=[job])
        self.assertEqual(len(self.opened), 1, 'still red with its job open: nothing new')
        # The job is closed while the check is still red: a fault for the owner, not a second job for the same check.
        _, state = self.tick(state, NOW + 6 * DAY, jobs=[{**job, 'status': 'done'}])
        self.assertEqual([t for _, t, _ in self.opened], ['Watch: Site: lighthouse fails', 'Watch: Site: links fails'])
        self.assertTrue(any('still red after its job LH-1 was closed' in f for f in state['faults']))

    def test_the_job_is_closed_when_the_check_passes_again_and_a_new_red_streak_gets_a_new_job(self):
        self.results['links'] = False
        _, state = self.tick({}, NOW)
        job = {'id': 'j1', 'identifier': 'LH-1', 'status': 'in_progress', 'projectId': 'p1', 'title': 'Watch: Site: links fails'}
        self.results['links'] = True
        _, state = self.tick(state, NOW + 3 * DAY, jobs=[job])
        self.assertEqual(self.closed, ['j1'])
        self.results['links'] = False
        self.tick(state, NOW + 6 * DAY, jobs=[{**job, 'status': 'done'}])
        self.assertEqual(len(self.opened), 2)

    def test_keep_frozen_and_build_projects_run_no_check(self):
        for care_mark in ('keep', 'frozen', 'build', ''):
            self.tick({}, NOW, projects=[{**SITE, 'description': f'x\nCARE: {care_mark}' if care_mark else 'x'}])
        self.assertEqual(self.ran, [])

    def test_a_watch_project_with_no_check_is_a_fault(self):
        _, state = self.tick({}, NOW, projects=[{**SITE, 'name': 'Other'}])
        self.assertEqual(state['faults'], ['Other is at watch but has no check set (watch-checks.json): nothing checks it'])

    def test_dry_runs_nothing(self):
        said, _ = self.tick({}, NOW, dry=True)
        self.assertEqual(self.ran, [])
        self.assertIn('Site: lighthouse is due (would run).', said)

    def test_ai_jobs_still_opened_in_a_quiet_project_are_counted(self):
        at = '2025-12-07T12:00:00.000Z'
        jobs = [{'id': 'a', 'identifier': 'LH-5', 'projectId': 'p1', 'title': 'Website: fresh Lighthouse check', 'createdByAgentId': 'lead', 'createdAt': at},
                {'id': 'b', 'identifier': 'LH-6', 'projectId': 'p1', 'title': 'Website: fresh Lighthouse check · Check', 'createdByUserId': 'script:review-guard', 'createdAt': at},
                {'id': 'c', 'identifier': 'LH-7', 'projectId': 'p1', 'title': 'Owner asked', 'createdByUserId': 'local-board', 'createdAt': at}]
        _, state = self.tick({}, NOW, jobs=jobs)
        self.assertEqual(state['accumulating'], {'Site': ['LH-5']})
        self.assertTrue(any(f.startswith('Site is at care level watch but 1 job(s) were opened there by bots or scripts this week: LH-5') for f in state['faults']))


if __name__ == '__main__':
    unittest.main()
