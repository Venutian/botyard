"""A free run that ends without one tool call did none of its work: the model is set aside and the task starts again
once on another model in a new session (runs of one scout on one model that only ask for access)."""
import importlib.util
import json
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('free_runner_notools', os.path.join(HERE, '..', 'free-runner.py'))
fred = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fred)

TASK = 'Read the job, do the work in the files, and close the job with job-update.sh. ' * 5


def tool(name='bash', status='completed', command='ls'):
    return {'type': 'tool_use', 'part': {'tool': name, 'state': {'status': status, 'input': {'command': command}}}}


class NoTools(unittest.TestCase):
    def test_a_finished_run_with_no_tool_call_on_a_task_did_nothing(self):
        self.assertTrue(fred.no_tools(0, 0, TASK))

    def test_a_chat_that_answers_in_words_did_not_skip_any_work(self):
        self.assertFalse(fred.no_tools(0, 0, TASK, chat=True))
        self.assertTrue(fred.no_tools(0, 0, TASK, chat=False))

    def test_tool_calls_a_failed_exit_or_a_short_prompt_are_not_that(self):
        self.assertFalse(fred.no_tools(0, 1, TASK))
        self.assertFalse(fred.no_tools(1, 0, TASK))
        self.assertFalse(fred.no_tools(0, 0, 'Reply with exactly: pong'))
        self.assertFalse(fred.no_tools(0, 0, None))

    def test_loops_counts_every_finished_tool_call(self):
        loops = fred.Loops()
        loops.feed({'type': 'step_start', 'part': {'snapshot': 'a'}})
        loops.feed({'type': 'text', 'part': {'text': 'Please grant me read access.'}})
        self.assertEqual(loops.tools, 0)
        loops.feed(tool(command='ls'))
        loops.feed(tool(command='cat a', status='error'))
        loops.feed(tool(command='sleep 1', status='running'))
        self.assertEqual(loops.tools, 2)

    def test_the_new_start_carries_no_session(self):
        args = ['run', '--format', 'json', '--session', 'ses_old', '--model', 'a/b']
        self.assertEqual(fred.without_session(args), ['run', '--format', 'json', '--model', 'a/b'])
        self.assertEqual(fred.without_session(['run', '-s', 'ses_old', '--session=ses_x', '-m', 'm']), ['run', '-m', 'm'])
        moved = fred.with_model(fred.without_session(args), 'c/d', None)
        self.assertNotIn('--session', moved)
        self.assertEqual(moved[moved.index('--model') + 1], 'c/d')



class TheRun(unittest.TestCase):
    """free-runner's main() against a fake OpenCode whose starts make the given number of tool calls."""

    def run_main(self, tools, chat=False, job=None, silent=False):
        """`job`: the statuses the engine gives the run's own job on each read (None: the run has no job)."""
        reads = list(job or [])
        with tempfile.TemporaryDirectory() as d:
            fake, counter = os.path.join(d, 'opencode'), os.path.join(d, 'count')
            with open(fake, 'w') as f:
                f.write(f'''#!{sys.executable}
import json, os, sys
n = int(open({counter!r}).read() or 0) if os.path.exists({counter!r}) else 0
open({counter!r}, "w").write(str(n + 1))
open({counter!r} + ".args", "a").write(json.dumps(sys.argv[1:]) + "\\n")
open({counter!r} + ".prompts", "a").write(json.dumps(sys.stdin.read()) + "\\n")
print(json.dumps({{"type": "step_start", "sessionID": "ses_old", "part": {{"snapshot": "s"}}}}))
for i in range({tools!r}[min(n, len({tools!r}) - 1)]):
    print(json.dumps({{"type": "tool_use", "part": {{"tool": "bash", "state": {{"status": "completed", "input": {{"command": "ls " + str(i)}}}}}}}}))
print(json.dumps({{"type": "text", "sessionID": "ses_old", "part": {{"text": "Please grant me read access."}}}}))
sys.exit({int(silent)})
''')
            os.chmod(fake, 0o755)
            task = os.path.join(d, 'task')
            with open(task, 'w') as f:
                f.write(TASK)

            class Bots:
                OPENCODE = fake
                FREE_LISTED = 'listed'
                def free_list(self): return [('x/m', 'f', 'strong'), ('y/m', 'g', 'strong')]
                def free_aside(self): return {}
                def free_family(self, m): return m[0]
                def read_json(self, *a): return {'at': 9e12}

            class Fallback:
                aside = []
                def setup(self): return Bots()
                def outage(self, *a): return False
                def limits(self):
                    class L:
                        def answered(self, m): pass
                    return L()
                def set_free_aside(self, bots, model, why, until=None): self.aside.append((model, why, until))

            fb = Fallback()
            keep_file, fred.free_checks.FILE = fred.free_checks.FILE, os.path.join(d, 'free-checks.json')
            saved = (fred.load, fred.pause, fred.probe, fred.BUSY, fred.note, fred.next_working, fred.pick, sys.argv, sys.stdin, fred.read_job)
            self.reads = 0

            def read_job(ident):
                self.reads += 1
                return {'id': ident, 'status': reads.pop(0) if len(reads) > 1 else reads[0]}
            fred.read_job = read_job
            fred.load = lambda *a: fb
            fred.pause = lambda s: None
            fred.probe = lambda *a: 'ok'
            if silent:
                asks = iter(['ok'])  # answers the first word, then never again

                def probe(opencode, model, *a):
                    got = next(asks, 'out')
                    fred.SAID[model] = ''
                    fred.HOW.pop(model, None)
                    if got == 'out':
                        fred.HOW[model] = 'timeout'
                    return got
                fred.probe = probe
            fred.pick = lambda *a, **k: 'x/m'
            fred.BUSY = os.path.join(d, 'busy.json')
            fred.note = lambda line: None
            fred.next_working = lambda fallback, bots, avoid_family=None, tries=4: ('y/m', bots)
            if silent:
                others = iter(['y/m'])  # one other model to go on with, then none
                fred.next_working = lambda fallback, bots, avoid_family=None, tries=4: (next(others, None), bots)
            sys.argv = ['free-runner.py', 'run', '--session', 'ses_old', '-m', 'x/m']
            sys.stdin = open(task)
            keys = ('BOTYARD_FREE_PACE', 'BOTYARD_FREE_TIER', 'BOTYARD_CHECKER', 'BOTYARD_CHAT', 'BOTYARD_JOB_ID')
            env = {k: os.environ.pop(k, None) for k in keys}
            if job:
                os.environ['BOTYARD_JOB_ID'] = 'job-lh-12'
            if chat:
                os.environ['BOTYARD_CHAT'] = '1'
            try:
                with open(os.path.join(d, 'stdout'), 'w+') as sink, open(os.devnull, 'w') as quiet:
                    out, err, sys.stdout, sys.stderr = sys.stdout, sys.stderr, sink, quiet
                    try:
                        code = fred.main()
                    finally:
                        sys.stdout, sys.stderr = out, err
                    sink.seek(0)
                    self.printed = [json.loads(line) for line in sink if line.startswith('{')]
            finally:
                sys.stdin.close()
                fred.load, fred.pause, fred.probe, fred.BUSY, fred.note, fred.next_working, fred.pick, sys.argv, sys.stdin, fred.read_job = saved
                os.environ.pop('BOTYARD_CHAT', None)
                os.environ.pop('BOTYARD_JOB_ID', None)
                for k, v in env.items():
                    if v is not None:
                        os.environ[k] = v
            self.records = fred.free_checks.read()['models']
            fred.free_checks.FILE = keep_file
            with open(counter + '.args') as f:
                calls = [json.loads(line) for line in f]
            with open(counter + '.prompts') as f:
                prompts = [json.loads(line) for line in f]
            return code, calls, prompts, fb.aside

    def test_no_tool_call_sets_the_model_aside_and_starts_again_in_a_new_session(self):
        code, calls, prompts, aside = self.run_main([0, 3])
        self.assertEqual(code, 0)
        self.assertEqual(len(calls), 2)
        self.assertIn('--session', calls[0])
        self.assertNotIn('--session', calls[1])
        self.assertEqual(calls[1][calls[1].index('-m') + 1], 'y/m')
        self.assertTrue(prompts[1].startswith(TASK))
        self.assertEqual([a[0] for a in aside], ['x/m'])
        self.assertIn('no tool calls', aside[0][1])
        self.assertIn('no tool calls', self.records['x/m']['error'])

    def test_a_model_silent_in_the_middle_of_a_run_is_recorded_as_no_reply(self):
        code, calls, prompts, aside = self.run_main([3], silent=True)
        self.assertEqual(code, 1)
        self.assertEqual([a[0] for a in aside], ['y/m'])
        self.assertEqual((self.records['y/m']['state'], self.records['y/m']['error']), ('busy', 'no reply'))

    def test_a_chat_answered_in_words_ends_done_with_one_start_and_no_model_set_aside(self):
        code, calls, prompts, aside = self.run_main([0, 3], chat=True)
        self.assertEqual(code, 0)
        self.assertEqual(len(calls), 1)
        self.assertEqual(aside, [])

    def test_each_start_names_its_model_on_the_run_output_first(self):
        self.run_main([0, 3])
        named = [e['model'] for e in self.printed if e.get('type') == 'model']
        self.assertEqual(named, ['x/m', 'y/m'])
        self.assertEqual(self.printed[0]['type'], 'model')

    def test_twice_without_a_tool_call_fails_the_run(self):
        code, calls, _, aside = self.run_main([0, 0])
        self.assertEqual(code, 1)
        self.assertEqual(len(calls), 2)
        self.assertEqual([a[0] for a in aside], ['x/m', 'y/m'])

    def test_a_run_with_tool_calls_ends_as_before(self):
        code, calls, _, aside = self.run_main([2])
        self.assertEqual(code, 0)
        self.assertEqual(len(calls), 1)
        self.assertEqual(aside, [])


    def test_a_run_that_stops_with_its_job_open_is_told_once_to_close_it(self):
        # The model said it was done and stopped; the job still read in progress, so the same session is told once.
        code, calls, prompts, _ = self.run_main([2], job=['in_progress', 'done'])
        self.assertEqual(code, 0)
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[1][calls[1].index('--session') + 1], 'ses_old')
        self.assertEqual(prompts[1], fred.LEFT_OPEN)

    def test_a_job_still_open_after_the_reminder_ends_the_run_with_no_second_one(self):
        code, calls, _, _ = self.run_main([2], job=['in_progress'])
        self.assertEqual(code, 0)
        self.assertEqual(len(calls), 2)

    def test_a_job_closed_by_the_run_or_in_review_ends_it_at_once(self):
        for status in ('done', 'in_review', 'blocked', 'cancelled'):
            code, calls, _, _ = self.run_main([2], job=[status])
            self.assertEqual((code, len(calls)), (0, 1), status)

    def test_a_chat_is_never_told_to_close_a_job(self):
        _, calls, _, _ = self.run_main([2], chat=True, job=['in_progress'])
        self.assertEqual(len(calls), 1)


class LeftOpen(unittest.TestCase):
    def setUp(self):
        self.saved = os.environ.pop('BOTYARD_JOB_ID', None)
        os.environ['BOTYARD_JOB_ID'] = 'job-lh-12'

    def tearDown(self):
        os.environ.pop('BOTYARD_JOB_ID', None)
        if self.saved is not None:
            os.environ['BOTYARD_JOB_ID'] = self.saved

    def test_only_a_clean_end_after_work_with_the_job_open_counts(self):
        read = lambda job: {'id': job, 'status': 'todo'}
        self.assertTrue(fred.left_open(0, 3, False, read=read))
        self.assertFalse(fred.left_open(1, 3, False, read=read))
        self.assertFalse(fred.left_open(0, 0, False, read=read))
        self.assertFalse(fred.left_open(0, 3, True, read=read))

    def test_a_job_waiting_on_its_heavy_run_or_unreadable_is_not_left_open(self):
        self.assertFalse(fred.left_open(0, 3, False, waiting={'job-lh-12'}, read=lambda j: {'status': 'in_progress'}))
        self.assertFalse(fred.left_open(0, 3, False, read=lambda j: None))


if __name__ == '__main__':
    unittest.main()
