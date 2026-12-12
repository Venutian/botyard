"""A crew script asks the engine for the jobs it needs, never for every job (11 Dec 2026: the whole list was 17 MB an
ask, asked for by forty scripts, several every minute). The helpers that make the smaller asks, and the check that
finds the next script that asks for everything."""
import importlib.util
import os
import sys
import tempfile
import unittest
import urllib.error

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
sys.path.insert(0, CREW)
import botyard_home  # noqa: E402


def load(name):
    spec = importlib.util.spec_from_file_location(name.replace('-', '_').replace('.py', ''), os.path.join(CREW, name))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


check = load('jobs-ask-check.py')
NOW = 1_800_000_000


def job(n, status='todo', priority='medium', at='2026-12-01T00:00:00Z', **more):
    return {'id': f'id{n}', 'identifier': f'NGE-{n}', 'status': status, 'priority': priority, 'updatedAt': at,
            'lastActivityAt': at, 'createdAt': at, **more}


class Engine:
    """Answers like the engine: the list by status and by settledSince, a job by id or code, 404 for none."""

    def __init__(self, jobs):
        self.jobs, self.asked = jobs, []

    def __call__(self, method, path, body=None):
        self.asked.append(path)
        if '/issues?' in path:
            query = dict(part.split('=', 1) for part in path.split('?', 1)[1].split('&'))
            rows = self.jobs
            if 'status' in query:
                rows = [j for j in rows if j['status'] in query['status'].split(',')]
            if 'settledSince' in query:
                rows = [j for j in rows if j['status'] in ('done', 'cancelled') and j['updatedAt'] >= query['settledSince'][:19]]
            if 'projectId' in query:
                rows = [j for j in rows if j.get('projectId') == query['projectId']]
            if 'assigneeAgentId' in query:
                rows = [j for j in rows if j.get('assigneeAgentId') == query['assigneeAgentId']]
            return list(rows)
        ref = path.split('/')[2]
        found = next((j for j in self.jobs if ref in (j['id'], j['identifier'], j.get('displayIdentifier'))), None)
        if found is None:
            raise urllib.error.HTTPError(path, 404, 'Issue not found', None, None)
        return found


class ThePath(unittest.TestCase):
    def test_every_filter_is_in_the_ask_and_the_page_is_never_cut(self):
        self.assertEqual(botyard_home.jobs_path('s', status=botyard_home.OPEN_STATES),
                         '/companies/s/issues?status=backlog,todo,in_progress,in_review,blocked&limit=100000')
        path = botyard_home.jobs_path('s', status='done', settled_since='2026-12-01T00:00:00Z', project='p', assignee='a')
        self.assertEqual(path, '/companies/s/issues?status=done&settledSince=2026-12-01T00:00:00Z&projectId=p&assigneeAgentId=a&limit=100000')

    def test_since_is_an_iso_time_so_long_ago(self):
        self.assertEqual(botyard_home.since(hours=1, now=NOW), '2027-01-15T07:00:00Z')
        self.assertEqual(botyard_home.since(days=1, now=NOW), '2027-01-14T08:00:00Z')


class TheAsks(unittest.TestCase):
    def setUp(self):
        self.engine = Engine([job(1), job(2, 'done', at='2027-01-15T07:30:00Z'), job(3, 'done', at='2026-11-01T00:00:00Z'),
                              job(4, 'blocked', 'high'), job(5, 'cancelled', at='2027-01-15T07:59:00Z')])

    def test_open_jobs_are_the_ones_not_ended(self):
        self.assertEqual([j['identifier'] for j in botyard_home.open_jobs(self.engine, 's')], ['NGE-1', 'NGE-4'])
        self.assertEqual(len(self.engine.asked), 1)

    def test_jobs_since_adds_what_ended_lately_and_asks_for_the_open_ones_first(self):
        # Open first: a job that ends between the two asks is then in both, never in neither.
        got = botyard_home.jobs_since(self.engine, hours=1, studio='s', now=NOW)
        self.assertEqual(sorted(j['identifier'] for j in got), ['NGE-1', 'NGE-2', 'NGE-4', 'NGE-5'])
        self.assertIn('status=', self.engine.asked[0])
        self.assertIn('settledSince=2027-01-15T07:00:00Z', self.engine.asked[1])

    def test_the_answers_come_back_in_the_engines_order(self):
        # Priority first, then the newest activity: as one list of every job would have been.
        got = botyard_home.jobs_since(self.engine, hours=1, studio='s', now=NOW)
        self.assertEqual([j['identifier'] for j in got], ['NGE-4', 'NGE-5', 'NGE-2', 'NGE-1'])

    def test_answers_that_repeat_each_other_keep_their_order_and_hold_each_job_once(self):
        same = [job(2), job(1, priority='high')]
        self.assertEqual([j['identifier'] for j in botyard_home.in_list_order(same, [dict(j) for j in same])], ['NGE-2', 'NGE-1'])

    def test_looking_back_to_the_oldest_open_job_that_is_held(self):
        engine = Engine([job(1, 'in_review', at='2026-11-20T00:00:00Z'), job(2, 'todo', at='2026-10-01T00:00:00Z'),
                         job(3, 'done', at='2026-11-25T00:00:00Z'), job(4, 'done', at='2026-11-10T00:00:00Z')])
        got = botyard_home.jobs_back_to(engine, days=3, held=lambda j: j['status'] == 'in_review', studio='s', now=NOW)
        # Its check was made after the job in review, so finished jobs are read back to when that job was made;
        # the older todo job is not held, so it does not stretch the ask.
        self.assertEqual(sorted(j['identifier'] for j in got), ['NGE-1', 'NGE-2', 'NGE-3'])
        self.assertIn('settledSince=2026-11-19T23:00:00Z', engine.asked[1])
        engine = Engine([job(2, 'todo', at='2026-10-01T00:00:00Z')])
        botyard_home.jobs_back_to(engine, days=3, held=lambda j: j['status'] == 'in_review', studio='s', now=NOW)
        self.assertIn('settledSince=2027-01-12T07:00:00Z', engine.asked[1])

    def test_one_projects_whole_past(self):
        engine = Engine([job(1, projectId='p'), job(2, 'done', projectId='p', at='2026-01-01T00:00:00Z'), job(3, projectId='q')])
        self.assertEqual(sorted(j['identifier'] for j in botyard_home.project_jobs(engine, ['p', None, 'p'], 's')), ['NGE-1', 'NGE-2'])
        self.assertEqual(len(engine.asked), 1)

    def test_a_job_by_its_code_and_none_when_there_is_none(self):
        self.assertEqual(botyard_home.job_by_code(self.engine, 'NGE-3')['id'], 'id3')
        self.assertIsNone(botyard_home.job_by_code(self.engine, 'NGE-99'))
        self.assertIsNone(botyard_home.job_by_code(self.engine, ''))
        # An answer that is no job (a stand-in engine's list or empty record) is none either.
        self.assertIsNone(botyard_home.job_by_code(lambda method, path: [job(1)], 'NGE-1'))
        self.assertIsNone(botyard_home.job_by_code(lambda method, path: {}, 'NGE-1'))

    def test_another_error_than_not_found_is_not_swallowed(self):
        def down(method, path):
            raise urllib.error.HTTPError(path, 500, 'broken', None, None)
        with self.assertRaises(urllib.error.HTTPError):
            botyard_home.job_by_code(down, 'NGE-1')

    def test_jobs_by_code_asks_once_for_a_finished_job_outside_the_list(self):
        listed = botyard_home.open_jobs(self.engine, 's')
        by_code = botyard_home.JobsByCode(listed, self.engine)
        before = len(self.engine.asked)
        self.assertIn('NGE-1', by_code)
        self.assertEqual(len(self.engine.asked), before)          # in the list: nothing asked
        self.assertIn('NGE-3', by_code)                           # ended long ago: asked for by its code
        self.assertEqual(by_code['NGE-3']['status'], 'done')
        self.assertEqual(by_code.get('NGE-3')['id'], 'id3')
        self.assertEqual(len(self.engine.asked), before + 1)      # once
        self.assertNotIn('NGE-99', by_code)
        self.assertIsNone(by_code.get('NGE-99'))
        self.assertEqual(len(self.engine.asked), before + 2)      # a job nobody has is asked for once too
        with self.assertRaises(KeyError):
            by_code['NGE-99']
        self.assertIsNone(by_code.get(None))

    def test_jobs_by_id_asks_on_get_and_keeps_in_for_what_the_list_holds(self):
        by_id = botyard_home.JobsById(botyard_home.open_jobs(self.engine, 's'), self.engine)
        self.assertNotIn('id3', by_id)                            # not listed: a script can still tell
        self.assertEqual(by_id.get('id3')['identifier'], 'NGE-3')
        self.assertIsNone(by_id.get('id99'))


class TheCheck(unittest.TestCase):
    def test_an_ask_for_every_job_is_found_in_each_shape(self):
        for text in ("call('GET', f'/companies/{c}/issues?limit=100000')",
                     "urlopen(f'{API}/companies/{c}/issues?limit=100000', timeout=30)",
                     "call('GET', f'/companies/{c}/issues?q=Weekly&limit=100000')",          # a search is no filter
                     "call('GET', f'/companies/{c}/issues?limit=1000000')",
                     "rg.call('GET', f'/companies/{c}/issues?limit={page}&offset={len(found)}')",   # page after page
                     "botyard_home.every_job(call, company)",
                     "call('GET', botyard_home.jobs_path(company))",
                     "call('GET', botyard_home.jobs_path(studio_of(x), q='Weekly'))"):
            self.assertTrue(check.unfiltered(text), text)

    def test_a_filtered_ask_is_not(self):
        for text in ("call('GET', f'/companies/{c}/issues?status=todo,in_progress&limit=100000')",
                     "call('GET', f'/companies/{c}/issues?settledSince={since}&limit=100000')",
                     "call('GET', f'/companies/{c}/issues?limit=100000&projectId={p}')",
                     "call('GET', f'/companies/{c}/issues?assigneeAgentId={a}&status=done')",
                     "call('GET', f'/companies/{c}/issues?q=Doctor&limit=1000')",             # a search of one page
                     "call('GET', f'/companies/{c}/issues?limit={n}')",                       # one page of a size
                     "botyard_home.open_jobs(call, company)",
                     "call('GET', botyard_home.jobs_path(company, status=FINAL, assignee=opus_id))",
                     "call('GET', botyard_home.jobs_path(c, settled_since=botyard_home.since(hours=3), project=p))"):
            self.assertEqual(check.unfiltered(text), [], text)

    def folder(self, scripts, allowed=None):
        folder = tempfile.mkdtemp()
        for name, text in scripts.items():
            with open(os.path.join(folder, name), 'w', encoding='utf8') as f:
                f.write(text)
        if allowed is not None:
            with open(os.path.join(folder, check.ALLOWED), 'w', encoding='utf8') as f:
                import json
                json.dump(allowed, f)
        return folder

    def test_a_script_that_asks_for_everything_is_a_fault_until_it_is_allowed_with_its_reason(self):
        whole = "jobs = call('GET', f'/companies/{c}/issues?limit=100000')\n"
        found = check.faults(self.folder({'new.py': 'import os\n' + whole, 'fine.py': 'jobs = botyard_home.open_jobs(call)\n'}))
        self.assertEqual(len(found), 1)
        self.assertIn('new.py asks for every job (line 2', found[0])
        self.assertEqual(check.main([self.folder({'new.py': whole})]), 1)
        why = 'Maps every branch name of any age to its job, so nothing smaller than the board will do.'
        self.assertEqual(check.faults(self.folder({'new.py': whole}, {'new.py': why})), [])
        self.assertIn('without saying why', check.faults(self.folder({'new.py': whole}, {'new.py': 'needs it'}))[0])

    def test_the_allow_list_stays_short_and_true(self):
        self.assertIn('no longer asks for every job', check.faults(self.folder({'old.py': 'x = 1\n'}, {'old.py': 'y' * 60}))[0])
        whole = "jobs = call('GET', f'/companies/{c}/issues?limit=100000')\n"
        many = {f's{n}.py': whole for n in range(check.MOST_ALLOWED + 1)}
        self.assertIn('more than', check.faults(self.folder(many, {name: 'y' * 60 for name in many}))[-1])

    def test_no_script_here_asks_for_every_job_without_its_reason(self):
        self.assertEqual(check.faults(CREW), [])


class OpenWork(unittest.TestCase):
    """open-work-check.py read every done job of every age; it needs the ones that can carry an open job's goal."""

    def test_done_jobs_are_read_back_to_the_oldest_open_job_and_a_subject_by_its_code(self):
        owc = load('open-work-check.py')
        engine = Engine([job(1, 'todo', at='2026-12-01T00:00:00Z', title='Crew: X'),
                         job(2, 'done', at='2026-12-05T00:00:00Z', title='Fix 1 of Crew: X'),
                         job(3, 'done', at='2026-06-01T00:00:00Z', title='Old work'),
                         job(4, 'blocked', at='2026-12-02T00:00:00Z', title='Decide: NGE-3 what next'),
                         job(5, 'blocked', at='2026-12-02T00:00:00Z', title='Decide: NGE-6 what next'),
                         job(6, 'cancelled', at='2026-06-01T00:00:00Z', title='Stopped work'),
                         job(7, 'cancelled', at='2026-12-06T00:00:00Z', title='Stopped lately')])
        got = owc.listed('s', call=engine, now=NOW)
        # NGE-2 ended after the oldest open job was made; NGE-3 is the done job NGE-4 is about, asked for by its code.
        # A cancelled job was never read (the old ask named the open states and done), so NGE-6 and NGE-7 are not.
        self.assertEqual(sorted(j['identifier'] for j in got), ['NGE-1', 'NGE-2', 'NGE-3', 'NGE-4', 'NGE-5'])
        self.assertTrue(all('status=' in path for path in engine.asked if '/issues?' in path))


if __name__ == '__main__':
    unittest.main()
