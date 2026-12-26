"""botyard-wait: a session registers a heavy job, ends its run, and is woken in the same session once, when the done
file appears."""
import importlib.util
import json
import os
import shutil
import tempfile
import time
import sys
import unittest

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
sys.path.insert(0, CREW)


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(CREW, file))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


wait = load('botyard_wait', 'botyard-wait.py')
ENV = {'BOTYARD_JOB_ID': 'j1', 'BOTYARD_BOT_ID': 'a1'}


class Wake(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        wait.FILE = os.path.join(self.dir, 'waits.json')
        self.done = os.path.join(self.dir, 'job.done')
        self.status, self.runs, self.posts = 'in_progress', [{'id': 'r1', 'createdAt': '1', 'status': 'succeeded'}], []

        def api(method, path, body=None):
            if method == 'POST':
                self.posts.append((path, body))
                return {}
            if path.endswith('/runs'):
                return self.runs
            return {'identifier': 'LH-1', 'status': self.status}
        self.api = api

    def test_registration_is_written(self):
        w = wait.register(self.done, 'sim', env=ENV)
        self.assertEqual(json.load(open(wait.FILE)), [w])
        self.assertEqual((w['issueId'], w['agentId'], w['doneFile']), ('j1', 'a1', self.done))
        wait.register(self.done, 'again', env=ENV)
        self.assertEqual(len(wait.load()), 1)

    def test_no_wake_while_the_file_is_absent(self):
        wait.register(self.done, env=ENV)
        wait.wake_pass(api=self.api)
        self.assertEqual(self.posts, [])
        self.assertEqual(len(wait.load()), 1)

    def test_wakes_once_when_the_file_appears(self):
        wait.register(self.done, env=ENV)
        open(self.done, 'w').close()
        wait.wake_pass(api=self.api)
        wait.wake_pass(api=self.api)
        self.assertEqual(self.posts, [('/agents/a1/wakeup', {'source': 'automation', 'reason': 'heavy_job_done',
                                                            'payload': {'issueId': 'j1'}})])
        self.assertEqual(wait.load(), [])

    def test_several_done_files_wake_once_when_the_last_appears(self):
        second = os.path.join(self.dir, 'arm2.done')
        wait.register([self.done, second], 'two arms', env=ENV)
        open(self.done, 'w').close()
        wait.wake_pass(api=self.api)
        self.assertEqual(self.posts, [], 'one arm done is not a wake')
        open(second, 'w').close()
        wait.wake_pass(api=self.api)
        wait.wake_pass(api=self.api)
        self.assertEqual(len(self.posts), 1)
        self.assertEqual(wait.load(), [])

    def test_a_second_registration_for_the_same_job_joins_the_first(self):
        second = os.path.join(self.dir, 'arm2.done')
        wait.register(self.done, 'arm 1', env=ENV)
        w = wait.register(second, 'arm 2', env=ENV)
        self.assertEqual(w['doneFiles'], [self.done, second])
        self.assertEqual(len(wait.load()), 1)
        open(self.done, 'w').close()
        wait.wake_pass(api=self.api)
        self.assertEqual(self.posts, [])

    def test_a_session_that_already_ran_since_the_work_ended_is_not_woken_again(self):
        import contextlib, io
        wait.register(self.done, env=ENV)
        open(self.done, 'w').close()
        os.utime(self.done, (1_700_000_000, 1_700_000_000))
        self.runs = [{'runId': 'r2', 'createdAt': '2026-11-18T10:00:00Z', 'startedAt': '2026-11-18T10:00:00Z', 'status': 'succeeded'}]
        with contextlib.redirect_stdout(io.StringIO()) as out:
            wait.wake_pass(api=self.api)
        self.assertEqual(self.posts, [])
        self.assertEqual(wait.load(), [])
        self.assertIn('already ran', out.getvalue())

    def test_a_registration_from_before_lists_still_wakes(self):
        json.dump([{'issueId': 'j1', 'agentId': 'a1', 'doneFile': self.done, 'startedAt': time.time(), 'note': ''}], open(wait.FILE, 'w'))
        open(self.done, 'w').close()
        wait.wake_pass(api=self.api)
        self.assertEqual(len(self.posts), 1)

    def test_wake_after_a_cut_off_is_the_request_resume_phased_builds(self):
        self.runs = [{'runId': 'r9', 'createdAt': '1', 'status': 'timed_out'}]
        wait.register(self.done, env=ENV)
        open(self.done, 'w').close()
        wait.wake_pass(api=self.api)
        self.assertEqual(self.posts[0][1], {'source': 'automation', 'reason': 'retry_failed_run', 'failedRunId': 'r9',
                                              'payload': {'issueId': 'j1'}})

    def test_old_id_shape_still_works(self):
        self.runs = [{'id': 'r8', 'createdAt': '1', 'status': 'failed'}]
        wait.register(self.done, env=ENV)
        open(self.done, 'w').close()
        wait.wake_pass(api=self.api)
        self.assertEqual(self.posts[0][1]['failedRunId'], 'r8')

    def test_dry_run_prints_the_live_shape_request(self):
        import contextlib, io
        self.runs = [{'runId': 'R1', 'createdAt': '2026-11-12T10:00:00Z', 'status': 'timed_out'}]
        wait.register(self.done, env=ENV)
        open(self.done, 'w').close()
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            wait.wake_pass(dry=True, api=self.api)
        self.assertIn('{"source": "automation", "reason": "retry_failed_run", "failedRunId": "R1", "payload": {"issueId": "j1"}}', out.getvalue())
        print(out.getvalue().strip())

    def test_a_bad_registration_does_not_stop_a_good_one(self):
        import contextlib, io
        other = os.path.join(self.dir, 'other.done')
        wait.register(self.done, env=ENV)
        wait.register(other, env={'BOTYARD_JOB_ID': 'j2', 'BOTYARD_BOT_ID': 'a2'})
        open(self.done, 'w').close()
        open(other, 'w').close()

        def api(method, path, body=None):
            if path == '/issues/j1':
                raise KeyError('id')
            return self.api(method, path, body)
        with contextlib.redirect_stdout(io.StringIO()):
            kept = wait.wake_pass(api=api)
        self.assertEqual([p for p, _ in self.posts], ['/agents/a2/wakeup'])
        self.assertEqual([w['issueId'] for w in kept], ['j1'])
        self.assertEqual([w['issueId'] for w in wait.load()], ['j1'])

    def test_refused_wake_falls_back_and_says_fresh_session(self):
        import contextlib, io, urllib.error
        wait.register(self.done, env=ENV)
        open(self.done, 'w').close()

        def api(method, path, body=None):
            if method == 'POST' and body['reason'] == 'heavy_job_done':
                raise urllib.error.HTTPError(path, 422, 'no', {}, None)
            return self.api(method, path, body)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            wait.wake_pass(api=api)
        self.assertEqual(self.posts[0][1]['reason'], 'issue_assigned')
        self.assertIn('FRESH session (heavy_job_done was refused)', out.getvalue())
        self.assertEqual(wait.load(), [])

    def test_waits_while_the_run_is_still_ending(self):
        self.runs = [{'id': 'r1', 'createdAt': '1', 'status': 'running'}]
        wait.register(self.done, env=ENV)
        open(self.done, 'w').close()
        wait.wake_pass(api=self.api)
        self.assertEqual(self.posts, [])
        self.assertEqual(len(wait.load()), 1)

    def test_dry_run_prints_and_changes_nothing(self):
        wait.register(self.done, env=ENV)
        open(self.done, 'w').close()
        wait.wake_pass(dry=True, api=self.api)
        self.assertEqual(self.posts, [])
        self.assertEqual(len(wait.load()), 1)

    def test_closed_and_stale_registrations_are_dropped(self):
        wait.register(self.done, env=ENV)
        self.status = 'done'
        wait.wake_pass(api=self.api)
        self.assertEqual(wait.load(), [])
        self.status = 'in_progress'
        wait.register(self.done, env=ENV, now=time.time() - 25 * 3600)
        wait.wake_pass(api=self.api)
        self.assertEqual(wait.load(), [])
        self.assertEqual(self.posts, [])


class FollowUp(unittest.TestCase):
    """A woken wait is kept until a run picks the finished work up; a wake that made none is sent again."""

    T = 1_800_000_000.0

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        wait.FILE = os.path.join(self.dir, 'waits.json')
        self.done = os.path.join(self.dir, 'job.done')
        wait.register(self.done, env=ENV, now=self.T - 60)
        open(self.done, 'w').close()
        os.utime(self.done, (self.T, self.T))
        self.status, self.runs, self.posts, self.minute = 'in_progress', [self.run_at(-5, 'succeeded')], [], 0
        self.holder = 'a1'

    def run_at(self, minute, status, ident='r1'):
        at = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(self.T + minute * 60))
        return {'runId': ident, 'createdAt': at, 'startedAt': at, 'status': status}

    def api(self, method, path, body=None):
        if method == 'POST':
            self.posts.append((self.minute, path, body))
            return {'status': 'queued'}
        return self.runs if path.endswith('/runs') else {'identifier': 'LH-1', 'status': self.status,
                                                         'assigneeAgentId': self.holder}

    def until(self, minute):
        import contextlib, io
        with contextlib.redirect_stdout(io.StringIO()):
            while self.minute <= minute:
                wait.wake_pass(api=self.api, now=self.T + self.minute * 60)
                self.minute += 1

    def wakes(self):
        return [m for m, path, _ in self.posts if path.endswith('/wakeup')]

    def test_a_wake_that_makes_no_run_is_sent_again_ten_minutes_later(self):
        self.until(12)
        self.assertEqual(self.wakes(), [0, 10])

    def test_a_failed_run_is_woken_again_with_the_job_named_and_a_good_one_ends_it(self):
        self.until(0)
        self.runs.append(self.run_at(1, 'failed', 'r2'))  # no_free_model
        self.until(10)
        self.assertEqual(self.posts[-1][2], {'source': 'automation', 'reason': 'retry_failed_run', 'failedRunId': 'r2',
                                             'payload': {'issueId': 'j1'}})
        self.runs.append(self.run_at(11, 'succeeded', 'r3'))
        self.until(500)
        self.assertEqual(self.wakes(), [0, 10])

    def test_a_run_still_going_or_queued_is_left_alone(self):
        self.until(0)
        for status in ('queued', 'running'):
            self.runs = [self.run_at(1, status, 'r2')]
            self.until(self.minute + 100)
        self.assertEqual(self.wakes(), [0])
        self.runs = [self.run_at(1, 'failed', 'r2')]
        self.until(self.minute)
        self.assertEqual(len(self.wakes()), 2, 'still registered: it failed, so it is woken again')

    def test_a_closed_job_is_not_woken_again(self):
        self.until(0)
        self.status = 'done'
        self.until(100)
        self.assertEqual(self.wakes(), [0])

    def test_after_the_sixth_try_one_comment_says_so_and_it_stops(self):
        self.until(23 * 60)
        wakes = self.wakes()
        self.assertEqual(wakes, [0, 10, 30, 70, 130, 210, 310])
        self.assertLessEqual(len([m for m in wakes if m < 60]), 4)
        said = [(m, body) for m, path, body in self.posts if path == '/issues/j1/comments']
        self.assertEqual(len(said), 1)
        self.assertEqual((said[0][0], said[0][1]['wake']), (430, False))
        self.assertIn('woken 7 times', said[0][1]['body'])

    def test_a_job_handed_to_another_bot_does_not_wake_the_old_one_again(self):
        self.until(0)
        self.runs.append(self.run_at(1, 'failed', 'r2'))
        self.holder = 'a2'
        self.until(12)
        self.assertEqual(self.wakes(), [0])
        self.holder = 'a1'
        self.until(500)
        self.assertEqual(self.wakes(), [0], 'the wait was dropped, not only held back')

    def test_a_bot_that_waits_on_a_job_it_does_not_hold_is_still_woken_again(self):
        self.holder = 'a2'  # a checker's or reviewer's wait: registered by a1 on a2's job
        self.until(12)
        self.assertEqual(self.wakes(), [0, 10])

    def test_a_new_wait_from_the_woken_session_replaces_the_old_one(self):
        self.until(0)
        second = os.path.join(self.dir, 'second.done')
        w = wait.register(second, env=ENV, now=self.T + 60)
        self.assertEqual(w['doneFiles'], [second])
        self.until(100)
        self.assertEqual(self.wakes(), [0])

    def test_a_wait_registered_while_the_pass_runs_is_not_lost(self):
        other = os.path.join(self.dir, 'other.done')
        api = self.api

        def registering(method, path, body=None):
            if method == 'POST':
                wait.register(other, env={'BOTYARD_JOB_ID': 'j2', 'BOTYARD_BOT_ID': 'a2'}, now=self.T)
            return api(method, path, body)
        self.api = registering
        self.until(0)
        self.assertEqual([w['issueId'] for w in wait.load()], ['j2'])


def log(path, commands):
    """A run log: each (command, seconds it ran) as a tool call and its result."""
    t, lines = 1_800_000_000.0, []
    for n, (cmd, secs) in enumerate(commands):
        for kind, at, block in (('assistant', t, {'type': 'tool_use', 'id': f't{n}', 'name': 'Bash', 'input': {'command': cmd}}),
                                ('user', t + secs, {'type': 'tool_result', 'tool_use_id': f't{n}'})):
            chunk = json.dumps({'type': kind, 'message': {'content': [block]}})
            stamp_ = time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(at))
            lines.append(json.dumps({'ts': stamp_, 'stream': 'stdout', 'chunk': chunk}))
        t += secs + 1
    open(path, 'w').write('\n'.join(lines) + '\n')


class OnlyWhatOutlivesTheRun(unittest.TestCase):
    """A registered wait must not be for a job started with setsid inside its run, which ends with the run."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.folder = os.path.join(self.dir, 'detach')
        os.mkdir(self.folder)
        wait.FILE = os.path.join(self.dir, 'waits.json')
        self.env = dict(os.environ)
        os.environ.update({'BOTYARD_JOB_ID': 'j1', 'BOTYARD_BOT_ID': 'a1', 'BOTYARD_DETACH_DIR': self.folder})
        os.environ.pop('BOTYARD_DETACHED', None)
        self.addCleanup(lambda: (os.environ.clear(), os.environ.update(self.env)))

    def started(self, argv, cwd):
        json.dump({'argv': argv, 'cwd': cwd, 'unit': 'botyard-detached-r-1.scope'}, open(os.path.join(self.folder, f'{time.time()}.started'), 'w'))

    def test_a_done_file_a_detached_job_names_is_registered(self):
        self.started(['bash', '-c', 'pytest > tmp/suite.log 2>&1; touch tmp/suite.done'], '/w/tree')
        self.assertTrue(wait.covered('/w/tree/tmp/suite.done', wait_jobs(self.folder)))
        self.started(['sh', '-c', 'make; touch /w/other/x.done'], '/')
        self.assertTrue(wait.covered('/w/other/x.done', wait_jobs(self.folder)))
        self.assertTrue(wait.covered('/w/tree/tmp/sims.done', wait_jobs(self.folder)), 'a script in that folder may write it')
        self.assertFalse(wait.covered('/elsewhere/tmp/suite.done', wait_jobs(self.folder)), 'the same name in another folder is not it')

    def test_a_wait_on_a_job_that_ends_with_the_run_is_refused_and_says_how(self):
        import contextlib
        import io
        err = io.StringIO()
        with contextlib.redirect_stderr(err), self.assertRaises(SystemExit) as stop:
            wait.main([os.path.join(self.dir, 'tmp', 'suite.done')])
        self.assertEqual(stop.exception.code, 2)
        self.assertIn('botyard-detach', err.getvalue())
        self.assertFalse(os.path.exists(wait.FILE), 'nothing was registered')

    def test_not_mine_registers_a_file_something_else_writes(self):
        import contextlib
        import io
        with contextlib.redirect_stdout(io.StringIO()):
            wait.main([os.path.join(self.dir, 'x.done'), '--not-mine'])
        self.assertEqual(len(json.load(open(wait.FILE))), 1)

    def test_without_a_keeper_it_registers_as_before(self):
        import contextlib
        import io
        os.environ['BOTYARD_DETACH_DIR'] = ''
        with contextlib.redirect_stdout(io.StringIO()):
            wait.main([os.path.join(self.dir, 'x.done')])
        self.assertEqual(len(json.load(open(wait.FILE))), 1)

    def test_done_file_in_missing_folder_is_refused(self):
        import contextlib
        import io
        missing_folder = os.path.join(self.dir, 'apps', 'tool', 'tmp')
        done_file = os.path.join(missing_folder, 'job.done')
        self.started(['bash', '-c', f'make test > log 2>&1; touch {done_file}'], self.dir)
        for extra in ([], ['--not-mine']):
            err = io.StringIO()
            with contextlib.redirect_stderr(err), self.assertRaises(SystemExit) as stop:
                wait.main([done_file] + extra)
            self.assertEqual(stop.exception.code, 2)
            self.assertIn(f'Folder {missing_folder} does not exist', err.getvalue())
            self.assertIn('Create it first', err.getvalue())
            self.assertFalse(os.path.exists(wait.FILE), 'nothing was registered')

    def test_one_missing_folder_among_several_files_refuses_the_whole_wait(self):
        import contextlib
        import io
        os.makedirs(os.path.join(self.dir, 'ok'))
        good, bad = os.path.join(self.dir, 'ok', 'a.done'), os.path.join(self.dir, 'gone', 'b.done')
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as stop:
            wait.main([good, bad, '--not-mine'])
        self.assertEqual(stop.exception.code, 2)
        self.assertFalse(os.path.exists(wait.FILE), 'nothing was registered')

    def test_done_file_in_the_runs_private_tmp_is_refused_but_its_own_temp_folder_is_not(self):
        import contextlib
        import io
        # A run sees /tmp as a private folder of its own; only $TMPDIR is shared with the jobs the keeper starts and
        # with the pass that wakes the session. A job started from a script in that private /tmp never writes the
        # file where this wait looks. The folder is real in the run, so the missing-folder check lets it through.
        private = tempfile.mkdtemp(prefix='lh-private-', dir='/tmp')
        shared = tempfile.mkdtemp(prefix='lh-run-', dir='/tmp')
        self.addCleanup(lambda: [os.rmdir(d) for d in (private, shared)])
        os.environ['TMPDIR'] = shared
        bad, good = os.path.join(private, 'job.done'), os.path.join(shared, 'job.done')
        self.started(['bash', '-c', f'make test; touch {bad}; touch {good}'], self.dir)
        for extra in ([], ['--not-mine']):
            err = io.StringIO()
            with contextlib.redirect_stderr(err), self.assertRaises(SystemExit) as stop:
                wait.main([bad] + extra)
            self.assertEqual(stop.exception.code, 2)
            self.assertIn("this run's own /tmp", err.getvalue())
            self.assertFalse(os.path.exists(wait.FILE), 'nothing was registered')
        with contextlib.redirect_stdout(io.StringIO()):
            wait.main([good])
        self.assertEqual(json.load(open(wait.FILE))[0]['doneFiles'], [good])

    def test_done_file_in_existing_folder_registers(self):
        import contextlib
        import io
        existing_folder = os.path.join(self.dir, 'existing')
        os.makedirs(existing_folder)
        done_file = os.path.join(existing_folder, 'job.done')
        self.started(['bash', '-c', f'make test > log 2>&1; touch {done_file}'], self.dir)
        with contextlib.redirect_stdout(io.StringIO()):
            wait.main([done_file])
        self.assertEqual(json.load(open(wait.FILE))[0]['doneFiles'], [done_file])

    def test_relative_done_file_in_existing_folder_registers(self):
        import contextlib
        import io
        os.makedirs(os.path.join(self.dir, 'tmp'))
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(self.dir)
        with contextlib.redirect_stdout(io.StringIO()):
            wait.main(['tmp/job.done', '--not-mine'])
        self.assertEqual(len(json.load(open(wait.FILE))), 1)


class DeadWaits(unittest.TestCase):
    """A wait whose detached job has gone without writing its done file ends in one wake pass, whatever killed it."""

    def setUp(self):
        import subprocess
        self.dir = tempfile.mkdtemp()
        self.folder = os.path.join(self.dir, 'detach')
        os.mkdir(self.folder)
        wait.FILE = os.path.join(self.dir, 'waits.json')
        wait.DEAD_LOG = os.path.join(self.dir, 'dead-waits.jsonl')
        self.done = os.path.join(self.dir, 'tmp', 'job.done')
        os.mkdir(os.path.dirname(self.done))
        self.log = os.path.join(self.dir, 'tmp', 'job.log')
        self.env = dict(os.environ)
        os.environ.update({'BOTYARD_JOB_ID': 'j1', 'BOTYARD_BOT_ID': 'a1', 'BOTYARD_DETACH_DIR': self.folder})
        os.environ.pop('BOTYARD_DETACHED', None)
        self.addCleanup(lambda: (os.environ.clear(), os.environ.update(self.env)))
        # A real process that has ended: its pid is gone, the way a killed job's is.
        gone = subprocess.Popen(['true'])
        gone.wait()
        self.gone_pid = gone.pid
        self.status, self.runs, self.posts = 'in_progress', [{'id': 'r1', 'createdAt': '1', 'status': 'succeeded'}], []

        def api(method, path, body=None):
            if method == 'POST':
                self.posts.append((path, body))
                return {}
            if path.endswith('/runs'):
                return self.runs
            return {'identifier': 'LH-12', 'status': self.status}
        self.api = api

    def started(self, pid, unit='', base='1700000000000-1', exit_code=None):
        exit_file = os.path.join(self.folder, f'{base}.exit')
        if exit_code is not None:
            open(exit_file, 'w').write(f'{exit_code}\n')
        json.dump({'exitFile': exit_file, 'argv': ['bash', '-c', f'make test > {self.log} 2>&1; touch {self.done}'], 'cwd': self.dir, 'out': '',
                   'unit': unit, 'pid': pid, 'log': os.path.join(self.dir, 'detached-1.log')},
                  open(os.path.join(self.folder, f'{base}.started'), 'w'))

    def register(self, *extra):
        import contextlib
        import io
        with contextlib.redirect_stdout(io.StringIO()):
            wait.main([self.done, *extra])

    def wakes(self):
        return [body for path, body in self.posts if path == '/agents/a1/wakeup']

    def test_a_wait_whose_job_is_gone_without_its_done_file_is_woken_in_one_pass_and_dropped(self):
        self.started(self.gone_pid)
        self.register()
        wait.wake_pass(api=self.api)
        wakes = self.wakes()
        self.assertEqual(len(wakes), 1, 'woken in the first pass, not left for the watch')
        self.assertEqual(wakes[0]['reason'], 'heavy_job_done')
        why = wakes[0]['payload']['why']
        self.assertIn('ended without writing', why)
        self.assertIn(self.done, why)
        self.assertIn(os.path.join(self.dir, 'detached-1.log'), why, 'the detached job\'s log path is in the wake')
        self.assertEqual(wakes[0]['payload']['issueId'], 'j1')
        self.assertEqual(wait.load(), [], 'the wait is dropped')
        wait.wake_pass(api=self.api)
        self.assertEqual(len(self.wakes()), 1, 'woken once')

    def test_a_job_whose_scope_has_ended_counts_as_gone_even_when_its_pid_was_reused(self):
        import subprocess
        live = subprocess.Popen(['sleep', '30'])
        self.addCleanup(lambda: (live.kill(), live.wait()))
        asked = []

        def systemctl(cmd, **kw):
            asked.append(cmd)
            return subprocess.CompletedProcess(cmd, 3, stdout='inactive\n', stderr='')
        self.assertIs(wait.job_alive({'unit': 'botyard-detached-r-1.scope', 'pid': live.pid}, run=systemctl), False)
        self.assertEqual(asked[0][-1], 'botyard-detached-r-1.scope')
        active = lambda cmd, **kw: subprocess.CompletedProcess(cmd, 0, stdout='active\n', stderr='')
        self.assertIs(wait.job_alive({'unit': 'botyard-detached-r-1.scope', 'pid': self.gone_pid}, run=active), True)

        def no_bus(cmd, **kw):
            return subprocess.CompletedProcess(cmd, 1, stdout='', stderr='Failed to connect to bus')
        self.assertIs(wait.job_alive({'unit': 'botyard-detached-r-1.scope', 'pid': live.pid}, run=no_bus), True, 'no bus: the pid decides')
        self.assertIs(wait.job_alive({'unit': 'botyard-detached-r-1.scope', 'pid': self.gone_pid}, run=no_bus), False)
        self.assertIsNone(wait.job_alive({'unit': 'botyard-detached-r-1.scope'}, run=no_bus), 'nothing to go by: not known')

    def test_a_done_file_belongs_to_the_job_that_names_it_not_every_job_in_its_folder(self):
        def job(argv):
            return {'argv': argv, 'cwd': self.dir}
        sim, suite = job(['bash', '-c', 'run-sim; touch tmp/sim.done']), job(['bash', '-c', 'make; touch tmp/suite.done'])
        script = job(['./probe.sh'])
        self.assertEqual(wait.covering(os.path.join(self.dir, 'tmp', 'sim.done'), [sim, suite, script]), [sim])
        self.assertEqual(wait.covering(os.path.join(self.dir, 'tmp', 'probe.done'), [sim, suite, script]), [sim, suite, script],
                         'named by none: any job in its folder may write it')
        self.assertEqual(wait.covering('/elsewhere/tmp/sim.done', [sim, suite, script]), [])

    def test_a_wait_whose_job_still_runs_is_kept(self):
        import subprocess
        live = subprocess.Popen(['sleep', '30'])
        self.addCleanup(lambda: (live.kill(), live.wait()))
        self.started(live.pid)
        self.register()
        wait.wake_pass(api=self.api)
        self.assertEqual(self.wakes(), [])
        self.assertEqual(len(wait.load()), 1)

    def test_a_job_that_wrote_its_done_file_and_ended_wakes_the_ordinary_way(self):
        self.started(self.gone_pid)
        self.register()
        open(self.done, 'w').close()
        wait.wake_pass(api=self.api)
        self.assertEqual(self.wakes(), [{'source': 'automation', 'reason': 'heavy_job_done', 'payload': {'issueId': 'j1'}}])

    def test_a_dead_wait_is_not_woken_while_the_session_is_still_ending_its_run(self):
        self.started(self.gone_pid)
        self.register()
        self.runs = [{'id': 'r1', 'createdAt': '1', 'status': 'running'}]
        wait.wake_pass(api=self.api)
        self.assertEqual(self.wakes(), [])
        self.assertEqual(len(wait.load()), 1)
        self.runs = [{'id': 'r1', 'createdAt': '1', 'status': 'succeeded'}]
        wait.wake_pass(api=self.api)
        self.assertEqual(len(self.wakes()), 1)

    def test_a_not_mine_wait_is_left_to_the_slower_scan_even_when_a_gone_job_names_its_file(self):
        self.started(self.gone_pid)
        self.register('--not-mine')
        wait.wake_pass(api=self.api)
        self.assertEqual(self.wakes(), [], 'something other than this run writes it: no job here can say it never comes')
        self.assertEqual(len(wait.load()), 1)

    def test_a_wait_with_no_covering_job_is_left_to_the_slower_scan(self):
        os.environ['BOTYARD_DETACH_DIR'] = ''  # registered outside a keeper's run
        self.started(self.gone_pid)
        self.register()
        wait.wake_pass(api=self.api)
        self.assertEqual(self.wakes(), [])
        self.assertEqual(len(wait.load()), 1)

    def test_a_covering_job_that_gives_no_unit_or_pid_leaves_the_wait_alone(self):
        self.started(None)
        self.register()
        wait.wake_pass(api=self.api)
        self.assertEqual(self.wakes(), [])
        self.assertEqual(len(wait.load()), 1)

    def test_a_wait_from_before_covers_were_kept_is_left_alone(self):
        json.dump([{'issueId': 'j1', 'agentId': 'a1', 'doneFiles': [self.done], 'doneFile': self.done,
                    'startedAt': time.time(), 'note': ''}], open(wait.FILE, 'w'))
        wait.wake_pass(api=self.api, alive=lambda job: False)
        self.assertEqual(self.wakes(), [])
        self.assertEqual(len(wait.load()), 1)

    def test_a_job_that_ended_by_itself_gives_its_exit_code_and_each_death_is_counted(self):
        self.started(self.gone_pid, exit_code=2)
        self.register()
        wait.wake_pass(api=self.api)
        payload = self.wakes()[0]['payload']
        self.assertEqual(payload['exitCode'], 2)
        self.assertIn('ended by itself with exit code 2', payload['why'])
        said = [body for path, body in self.posts if path == '/issues/j1/comments']
        self.assertEqual(said, [{'body': payload['why'], 'wake': False}], 'said once on the job, without a second wake')
        lines = [json.loads(x) for x in open(wait.DEAD_LOG)]
        self.assertEqual([(x['job'], x['files'], x['exitCode']) for x in lines], [('LH-12', [self.done], 2)])

    def test_a_job_stopped_from_outside_says_it_wrote_no_exit_code(self):
        self.started(self.gone_pid)
        self.register()
        wait.wake_pass(api=self.api)
        payload = self.wakes()[0]['payload']
        self.assertIsNone(payload['exitCode'])
        self.assertIn('no exit code was left', payload['why'])
        self.assertEqual(len(open(wait.DEAD_LOG).readlines()), 1)

    def test_the_reason_is_said_once_when_the_wake_is_refused_and_tried_again(self):
        import urllib.error
        self.started(self.gone_pid)
        self.register()
        api = self.api

        def refusing(method, path, body=None):
            if path.endswith('/wakeup'):
                raise urllib.error.HTTPError(path, 409, 'busy', {}, None)
            return api(method, path, body)
        wait.wake_pass(api=refusing)
        wait.wake_pass(api=refusing)
        self.assertEqual(len([p for p, _ in self.posts if p.endswith('/comments')]), 1)
        self.assertEqual(len(wait.load()), 1, 'kept for the next pass')
        self.assertFalse(os.path.exists(wait.DEAD_LOG), 'not counted until it is ended')

    def test_a_file_registered_again_with_not_mine_loses_the_job_it_was_covered_by(self):
        self.started(self.gone_pid)
        self.register()
        self.register('--not-mine')
        wait.wake_pass(api=self.api)
        self.assertEqual(self.wakes(), [])


class GoneFolder(unittest.TestCase):
    """A done file whose folder was removed (a merged job's worktree) cannot come, even while its job is still queued."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        wait.FILE = os.path.join(self.dir, 'waits.json')
        wait.DEAD_LOG = os.path.join(self.dir, 'dead-waits.jsonl')
        self.tree = os.path.join(self.dir, 'tree', 'tmp')
        self.other = os.path.join(self.dir, 'other')
        os.makedirs(self.tree)
        os.makedirs(self.other)
        self.done = os.path.join(self.tree, 'chain.done')
        self.posts = []

        def api(method, path, body=None):
            if method == 'POST':
                self.posts.append((path, body))
                return {}
            if path.endswith('/runs'):
                return [{'id': 'r1', 'createdAt': '1', 'status': 'succeeded'}]
            return {'identifier': 'LH-12', 'status': 'in_progress'}
        self.api = api

    def register(self, files, live=True):
        # This test's own process stands for the queued job: it is certainly alive.
        covers = {f: [{'pid': os.getpid()}] for f in files} if live else None
        wait.register(files, env=ENV, covers=covers)

    def wakes(self):
        return [body for path, body in self.posts if path == '/agents/a1/wakeup']

    def test_a_live_job_keeps_the_wait_while_the_folder_is_there_and_it_ends_once_when_the_folder_goes(self):
        self.register([self.done])
        wait.wake_pass(api=self.api)
        self.assertEqual(self.wakes(), [], 'the folder is there and the job lives: the file may still come')
        self.assertEqual(len(wait.load()), 1)
        shutil.rmtree(os.path.dirname(self.tree))
        wait.wake_pass(api=self.api)
        wait.wake_pass(api=self.api)
        self.assertEqual(len(self.wakes()), 1)
        why = self.wakes()[0]['payload']['why']
        self.assertIn(f'The folder {self.tree} is gone', why)
        self.assertIn('check main for your commit', why)
        self.assertIn('Never start the job again blindly', why)
        self.assertNotIn('ended without writing', why, 'the job has not ended')
        self.assertNotIn('start the job again if', why)
        self.assertEqual(wait.load(), [])

    def test_a_wait_with_no_covering_job_ends_too_when_its_folder_is_gone(self):
        self.register([self.done], live=False)
        shutil.rmtree(self.tree)
        wait.wake_pass(api=self.api)
        self.assertEqual(len(self.wakes()), 1)
        self.assertEqual(wait.load(), [])

    def test_a_wait_for_two_files_with_one_folder_gone_ends_as_a_whole(self):
        second = os.path.join(self.other, 'sim.done')
        self.register([self.done, second])
        shutil.rmtree(self.tree)
        wait.wake_pass(api=self.api)
        self.assertEqual(len(self.wakes()), 1)
        self.assertIn(f'The wait was also for {second}', self.wakes()[0]['payload']['why'])
        self.assertEqual(wait.load(), [])

    @unittest.skipUnless(hasattr(os, 'geteuid') and os.geteuid() != 0, 'needs a folder this user cannot look into')
    def test_a_folder_that_cannot_be_looked_at_is_not_taken_for_gone(self):
        self.register([self.done])
        locked = os.path.dirname(self.tree)
        os.chmod(locked, 0)
        self.addCleanup(os.chmod, locked, 0o700)
        wait.wake_pass(api=self.api)
        self.assertEqual(self.wakes(), [])
        self.assertEqual(len(wait.load()), 1)


def wait_jobs(folder):
    import detach
    return detach.started_jobs(folder)


class WhereTheListIs(unittest.TestCase):
    def setUp(self):
        self.crew = os.path.join(os.path.realpath(tempfile.mkdtemp()), 'crew')
        self.addCleanup(shutil.rmtree, os.path.dirname(self.crew), True)
        os.makedirs(self.crew)
        self.old = os.path.join(self.crew, 'waits.json')
        self.addCleanup(setattr, wait, 'FILE', wait.FILE)
        wait.FILE = os.path.join(self.crew, 'bot-writes', 'waits.json')

    def test_the_list_is_in_the_folder_a_sandboxed_bot_may_write(self):
        env = {'BOTYARD_HOME': os.path.dirname(self.crew)}
        self.assertEqual(wait.botyard_home.state('waits.json', env), wait.FILE)

    def test_the_old_lists_entries_move_with_it_and_the_old_name_still_reads_them(self):
        with open(self.old, 'w') as f:
            json.dump([{'issueId': 'old', 'doneFiles': ['/x'], 'startedAt': 1}], f)
        wait.register(['/y'], env={'BOTYARD_JOB_ID': 'new', 'BOTYARD_BOT_ID': 'a1'})
        self.assertTrue(os.path.islink(self.old))
        with open(self.old) as f:
            self.assertEqual([w['issueId'] for w in json.load(f)], ['old', 'new'])

    def test_a_link_planted_where_the_list_is_saved_is_not_written_through(self):
        os.makedirs(os.path.dirname(wait.FILE))
        guard = os.path.join(self.crew, 'guards.py')
        with open(guard, 'w') as f:
            f.write('guard')
        os.symlink(guard, wait.FILE + '.tmp')
        wait.save([])
        with open(guard) as f:
            self.assertEqual(f.read(), 'guard')


if __name__ == '__main__':
    unittest.main()
