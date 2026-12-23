"""pipeline.py moves the crew's work along with no AI: a finished build goes to its check, a verdict is
acted on, a stuck job is woken, a ruling reaches the lead. Each thing happens once, and bots are found
by role. The engine here is a stand-in that keeps jobs, comments and what was asked of it."""
import importlib.util
import json
import os
import sys
import tempfile
import time
import unittest

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
sys.path.insert(0, CREW)
spec = importlib.util.spec_from_file_location('pipeline', os.path.join(CREW, 'pipeline.py'))
pipeline = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pipeline)

BOTS = [('lead', 'Lead', 'opencode_local'), ('builder', 'Builder', 'opencode_local'), ('checker', 'Checker', 'opencode_local'),
        ('senior', 'Senior Builder', 'claude_local'), ('reviewer', 'Reviewer', 'claude_local'), ('ruler', 'Ruler', 'claude_local')]


class Roles:
    """What setup-bots.py says about the crew."""
    LEAD = 'Lead'
    ROLES = {'builder': ['Senior Builder', 'Builder'], 'checker': ['Checker'], 'reviewer': ['Reviewer'], 'ruler': ['Ruler']}

    def names_with_role(self, *roles):
        return [name for role in roles for name in self.ROLES.get(role, [])]


class Engine:
    def __init__(self):
        self.agents = {i: {'id': i, 'name': n, 'adapterType': a, 'status': 'idle'} for i, n, a in BOTS}
        self.jobs, self.comments, self.wakes, self.runs, self.n = {}, {}, [], [], 0

    def job(self, title, who, status='todo', **more):
        self.n += 1
        job = {'id': f'j{self.n}', 'identifier': f'LH-{self.n}', 'title': title, 'assigneeAgentId': who, 'status': status,
               'description': 'OUTCOME: it works.', 'updatedAt': time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime()), **more}
        self.jobs[job['id']] = job
        return job

    def report(self, job, text, status='done'):
        thread = self.comments.setdefault(job['id'], [])
        thread.append({'body': text, 'authorAgentId': job['assigneeAgentId'], 'createdAt': f'9{len(thread):04}'})
        job['status'] = status

    def said_to_lead(self):
        return [c['body'] for comments in self.comments.values() for c in comments
                if 'botyard-script: pipeline' in c['body'] and 'botyard-send-back' not in c['body']]

    def call(self, method, path, body=None):
        if method == 'GET' and path.endswith('/agents'):
            return list(self.agents.values())
        if method == 'GET' and '/issues?' in path:
            return list(self.jobs.values())
        if method == 'GET' and path.endswith('/comments'):
            return self.comments.get(path.split('/')[2], [])
        if method == 'GET' and 'heartbeat-runs' in path:
            return self.runs
        if method == 'POST' and path.endswith('/issues'):
            return self.job(body['title'], body.get('assigneeAgentId'), **{k: v for k, v in body.items() if k not in ('title', 'assigneeAgentId', 'status')})
        if method == 'POST' and '/chats/' in path:
            return self.jobs.setdefault('chat', {'id': 'chat', 'identifier': 'LH-0', 'title': 'Chat with Lead', 'status': 'in_progress',
                                                 'assigneeAgentId': 'lead', 'executionRunId': 'r0'})
        if method == 'POST' and path.endswith('/comments'):
            thread = self.comments.setdefault(path.split('/')[2], [])
            if not any(c.get('clientRequestId') == body.get('clientRequestId') for c in thread):
                thread.append({**body, 'createdAt': 'x'})
            return {}
        if method == 'PATCH' and path.startswith('/issues/'):
            job = self.jobs[path.split('/')[2]]
            if body.get('comment'):
                self.comments.setdefault(job['id'], []).append({'body': body['comment'], 'createdAt': f'9{len(self.comments.get(job["id"], [])):04}'})
            job.update({k: v for k, v in body.items() if k != 'comment'})
            return job
        if method == 'POST' and path.endswith('/wakeup'):
            self.wakes.append((path.split('/')[2], body['payload']['issueId']))
            return {}
        raise AssertionError(f'unexpected call {method} {path}')


PROVEN_FAIL = 'BLOCKING\n1. it prints yesterday.\n   RUN: python3 hello.py\n   GOT: 1999-12-31\nVERDICT: FAIL'
BUILT = 'hello.py prints the date.\n\nOUTCOME: MET\nCHANGE: SMALL\nCOMMIT: 0123456789abcdef0123456789abcdef01234567 LH-2-hello'


class Pipeline(unittest.TestCase):
    def setUp(self):
        self.engine = Engine()
        self.dir = tempfile.mkdtemp()
        pipeline.call = self.engine.call
        pipeline.STATE = os.path.join(self.dir, 'pipeline.json')
        pipeline.PAIRS = os.path.join(self.dir, 'check-pairs.json')
        pipeline.waits.FILE = os.path.join(self.dir, 'waits.json')
        pipeline.DRY = False
        pipeline.botyard_home.studio_id = lambda env=None: 'studio-1'
        self.addCleanup(setattr, pipeline, 'DRY', False)
        self.plan = self.engine.job('Lighthouse: say hello', 'lead', status='blocked')
        self.build = self.engine.job('Lighthouse: a hello script', 'builder', parentId=self.plan['id'], projectId='p1')
        self.go()       # a first pass on a studio with nothing finished

    def go(self):
        pipeline.one_pass(Roles())

    def titled(self, start):
        return [j for j in self.engine.jobs.values() if j['title'].startswith(start)]

    def test_a_free_build_goes_to_the_checker_once_and_a_pass_reaches_the_lead_on_its_own_job(self):
        # The build's run is still closing when its job is done: what it started on is what is known.
        self.engine.runs = [{'id': 'r1', 'issueId': self.build['id'], 'status': 'running', 'contextSnapshot': {'model': 'opencode/glow-free'}}]
        self.engine.report(self.build, BUILT)
        self.go()
        self.go()
        (check,) = self.titled('Check ')
        self.assertEqual((check['title'], check['assigneeAgentId'], check['parentId'], check['projectId']),
                         ('Check LH-2: Lighthouse: a hello script', 'checker', self.build['id'], 'p1'))
        self.assertIn('0123456789abcdef', check['description'])
        self.assertIn('OUTCOME: it works.', check['description'], 'the checker gets the brief')
        self.assertIn('<!-- built-on: opencode/glow-free -->', check['description'], 'so the check avoids the build\'s model family')
        self.engine.report(check, 'BLOCKING: none.\nNOTES: name the file better.\nVERDICT: PASS')
        self.go()
        self.go()
        (told,) = self.engine.said_to_lead()
        self.assertIn('LH-2 (Lighthouse: a hello script) passed its check', told)
        self.assertIn('name the file better', told, 'notes go to the lead for the next brief')
        self.assertEqual(len(self.engine.comments[self.plan['id']]), 1, 'on the job the build belongs to, which wakes the lead')
        self.assertEqual(self.titled('Fix '), [])

    def test_a_build_by_another_ai_goes_to_the_reviewer_or_to_the_checker_while_the_reviewer_is_off(self):
        senior = self.engine.job('Lighthouse: the hard part', 'senior')
        self.engine.report(senior, BUILT)
        self.go()
        self.assertEqual(self.titled('Check LH-3')[0]['assigneeAgentId'], 'reviewer')
        self.engine.agents['reviewer']['status'] = 'paused'
        again = self.engine.job('Lighthouse: another hard part', 'senior')
        self.engine.report(again, BUILT)
        self.go()
        self.assertEqual(self.titled(f"Check {again['identifier']}")[0]['assigneeAgentId'], 'checker')

    def test_a_proven_fail_goes_back_to_the_same_job_twice_then_to_the_lead_with_the_reason(self):
        self.engine.report(self.build, BUILT)
        self.go()
        for n in (1, 2):
            check = self.titled('Check ')[-1]
            self.assertEqual(check['title'], f"Check LH-2{' (round ' + str(n) + ')' if n > 1 else ''}: Lighthouse: a hello script")
            self.engine.report(check, PROVEN_FAIL)
            self.go()
            self.go()
            self.assertEqual(self.titled('Fix '), [], 'no new job is opened for a fix')
            self.assertEqual((self.build['status'], self.build['assigneeAgentId']), ('todo', 'builder'), 'the same job goes back to its builder')
            sent = self.engine.comments[self.build['id']][-1]['body']
            self.assertIn(f'round {n} of 2', sent)
            self.assertIn('it prints yesterday', sent)
            self.assertIn('0123456789abcdef', sent, "it carries on from the build's commit")
            self.assertEqual(self.engine.said_to_lead(), [])
            self.engine.report(self.build, BUILT)
            self.go()
        self.assertEqual(len(self.titled('Check ')), 3, 'each round is checked again')
        self.engine.report(self.titled('Check ')[-1], PROVEN_FAIL)
        self.go()
        self.go()
        self.assertEqual(self.build['status'], 'done', 'not sent back a third time')
        (told,) = self.engine.said_to_lead()
        self.assertIn('failed its check after 2 round trips', told)
        self.assertIn('it prints yesterday', told, "the lead gets the checker's reason")
        self.assertIn('Do not send it back to Builder', told)

    def test_a_fail_with_no_proof_is_read_as_notes_and_goes_on_like_a_pass(self):
        self.engine.report(self.build, BUILT)
        self.go()
        self.engine.report(self.titled('Check ')[0], 'BLOCKING\n1. I suspect it prints yesterday.\nVERDICT: FAIL')
        self.go()
        self.assertEqual(self.build['status'], 'done')
        (told,) = self.engine.said_to_lead()
        self.assertIn('passed its check', told)
        self.assertIn('none of its 1 blocking item(s) carried a failing test or a reproduction', told)
        pairs = pipeline.findings.Ledger(pipeline.PAIRS).rows()
        self.assertEqual([(r['pair'], r['checks'], r['demoted'], r['blocks']) for r in pairs], [('free>free', 1, 1, 0)])

    def test_a_block_the_next_check_passes_with_no_change_is_counted_as_overturned(self):
        self.engine.report(self.build, BUILT)
        self.go()
        self.engine.report(self.titled('Check ')[0], PROVEN_FAIL)
        self.go()
        self.engine.report(self.build, 'NO CHANGE NEEDED: 1, it prints today.\n\n' + BUILT)
        self.go()
        self.engine.report(self.titled('Check ')[-1], 'BLOCKING\nnone\nVERDICT: PASS')
        self.go()
        (row,) = pipeline.findings.Ledger(pipeline.PAIRS).rows()
        self.assertEqual((row['checks'], row['blocks'], row['passes'], row['overturned']), (2, 1, 1, 1))

    def test_a_build_that_kept_nothing_or_said_nothing_gets_no_check_and_the_lead_is_told(self):
        self.engine.report(self.build, 'Measured it: 40 ms.\n\nOUTCOME: REPORT ONLY\nCHANGE: NONE\nCOMMIT: none')
        silent = self.engine.job('Lighthouse: tidy', 'builder')
        self.engine.report(silent, 'All done!')
        self.go()
        self.go()
        self.assertEqual(self.titled('Check '), [])
        told = sorted(self.engine.said_to_lead())
        self.assertEqual(len(told), 2)
        self.assertIn('nothing kept in the project', told[0])
        self.assertIn('without its closing lines', told[1])
        self.assertIn(told[1], [c['body'] for c in self.engine.comments['chat']], 'a job with no parent is told in the lead\'s chat')

    def test_nobody_on_to_check_is_said_not_hidden(self):
        self.engine.agents['checker']['status'] = 'paused'
        self.engine.agents['reviewer']['status'] = 'paused'
        self.engine.report(self.build, BUILT)
        self.go()
        self.assertEqual(self.titled('Check '), [])
        self.assertIn('nobody checked it', self.engine.said_to_lead()[0])

    def test_a_job_in_progress_with_no_run_is_woken_three_times_an_hour_apart_then_the_lead_is_told(self):
        old = time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(time.time() - 3 * 3600))
        self.build.update(status='in_progress', updatedAt=old)
        self.go()
        self.go()
        self.assertEqual(self.engine.wakes, [('builder', self.build['id'])], 'once an hour at most')
        for _ in range(4):
            state = pipeline.read_state()
            state['woken'][self.build['id']]['at'] -= 2 * 3600
            with open(pipeline.STATE, 'w') as f:
                import json
                json.dump(state, f)
            self.go()
        self.assertEqual(len(self.engine.wakes), 3)
        (told,) = self.engine.said_to_lead()
        self.assertIn('waking it 3 times did not move it', told)
        # A job with a run, a job of a paused bot and a fresh job are left alone.
        self.engine.wakes.clear()
        self.engine.job('Lighthouse: running', 'builder', status='in_progress', updatedAt=old, executionRunId='r1')
        self.engine.agents['senior']['status'] = 'paused'
        self.engine.job('Lighthouse: waits for Claude', 'senior', status='in_progress', updatedAt=old)
        self.engine.job('Lighthouse: just started', 'checker', status='in_progress')
        self.go()
        self.assertEqual(self.engine.wakes, [])

    def later(self, hours=2):
        state = pipeline.read_state()
        for woken in state['woken'].values():
            woken['at'] -= hours * 3600
        with open(pipeline.STATE, 'w') as f:
            json.dump(state, f)
        self.go()

    def quiet_build(self):
        old = time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(time.time() - 3 * 3600))
        self.build.update(status='in_progress', updatedAt=old)

    def waits_file(self, text):
        with open(pipeline.waits.FILE, 'w') as f:
            f.write(text)

    def test_a_job_that_waits_for_its_heavy_job_is_not_woken_or_told_until_the_wait_is_gone(self):
        self.quiet_build()
        self.waits_file(json.dumps([{'issueId': self.build['id'], 'agentId': 'builder', 'doneFiles': ['/tmp/x.done']}]))
        self.go()
        for _ in range(4):
            self.later()
        self.assertEqual((self.engine.wakes, self.engine.said_to_lead()), ([], []))
        self.waits_file('[]')
        self.go()
        self.assertEqual(self.engine.wakes, [('builder', self.build['id'])])

    def test_a_wait_ends_the_count_of_wakes_that_did_not_move_the_job(self):
        self.quiet_build()
        self.go()
        self.later()
        self.later()
        self.assertEqual(len(self.engine.wakes), 3)
        self.waits_file(json.dumps([{'issueId': self.build['id']}]))
        self.later()
        self.waits_file('[]')
        self.later()
        self.assertEqual((len(self.engine.wakes), self.engine.said_to_lead()), (4, []))

    def test_a_waits_file_that_cannot_be_read_holds_nothing_back(self):
        self.quiet_build()
        for text in ('[{"issueId": ', '7', '["x"]'):
            self.engine.wakes.clear()
            self.waits_file(text)
            if os.path.exists(pipeline.STATE):
                state = pipeline.read_state()
                state['woken'] = {}
                with open(pipeline.STATE, 'w') as f:
                    json.dump(state, f)
            self.go()
            self.assertEqual(self.engine.wakes, [('builder', self.build['id'])], text)

    def test_a_ruling_reaches_the_lead_with_its_line(self):
        ruling = self.engine.job('Ruling: keep the old date format?', 'ruler')
        self.engine.report(ruling, 'RULING: keep it.\nWHY: users parse it.\nCOSTS: nothing.\nNEXT: a test for the format, for Builder.')
        self.go()
        self.go()
        (told,) = self.engine.said_to_lead()
        self.assertIn('is ruled: keep it.', told)

    def test_work_finished_long_before_the_first_pass_is_left_alone_and_a_dry_pass_changes_nothing(self):
        os.remove(pipeline.STATE)
        old = self.engine.job('Lighthouse: last month', 'builder', updatedAt='2020-01-01T00:00:00.000Z')
        self.engine.report(old, BUILT)
        self.go()
        self.assertEqual(self.titled('Check '), [])
        self.engine.report(self.build, BUILT)
        pipeline.DRY = True
        before = dict(self.engine.jobs), open(pipeline.STATE).read()
        self.go()
        self.assertEqual((dict(self.engine.jobs), open(pipeline.STATE).read()), before)
        pipeline.DRY = False
        self.go()
        self.assertEqual(len(self.titled('Check ')), 1)


if __name__ == '__main__':
    unittest.main()
