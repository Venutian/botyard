#!/usr/bin/env python3
"""A Codex run refused for its limit is booked by the engine as provider_quota (limit-refusal.mjs). fallback.py's
refused() looks for that code, which nothing produced before, so its move to the backup never fired. These prove it
sees an engine-booked refusal, leaves an ordinary failure and an old refusal alone, and that its retry names the job
(a wake without a job is skipped by the engine)."""
import importlib.util
import os
import sys
import time
import unittest

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, os.path.join(HERE, '..'))
spec = importlib.util.spec_from_file_location('fallback_refused', os.path.join(HERE, '..', 'fallback.py'))
fb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fb)

CODEX_LIMIT = ("You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit "
               "https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 9:13 PM.")


def stamp(at):
    return time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(at))


class Engine:
    """The engine's API as fallback.py asks it: each bot's newest run, and the wakes asked for."""

    def __init__(self, runs):
        self.runs, self.asked = runs, []

    def __call__(self, method, path, body=None):
        if method == 'POST':
            self.asked.append((path, body))
            return {}
        agent = path.split('agentId=')[1].split('&')[0]
        return self.runs.get(agent, [])


class RefusedTest(unittest.TestCase):
    def setUp(self):
        self.saved = fb.call
        self.now = time.time()

    def tearDown(self):
        fb.call = self.saved

    def run_of(self, code, error, ago=60):
        return {'id': f'run-{code}', 'issueId': 'job-lh-12', 'status': 'failed', 'errorCode': code, 'error': error,
                'createdAt': stamp(self.now - ago)}

    def test_an_engine_booked_codex_refusal_is_seen(self):
        fb.call = Engine({'lead': [self.run_of('provider_quota', CODEX_LIMIT)]})
        agents = [{'id': 'lead', 'name': 'Lead', 'adapterType': 'codex_local'}]
        self.assertEqual(list(fb.refused(agents, self.now - 3600, 'codex_local')), ['Lead'])

    def test_an_ordinary_failure_or_an_old_refusal_is_not(self):
        agents = [{'id': 'lead', 'name': 'Lead', 'adapterType': 'codex_local'}]
        fb.call = Engine({'lead': [self.run_of('adapter_failed', 'Something broke')]})
        self.assertEqual(fb.refused(agents, self.now - 3600, 'codex_local'), {})
        fb.call = Engine({'lead': [self.run_of('provider_quota', CODEX_LIMIT, ago=7200)]})
        self.assertEqual(fb.refused(agents, self.now - 3600, 'codex_local'), {})

    def test_a_gemini_refusal_is_seen_by_its_code_or_its_words(self):
        agents = [{'id': 'builder', 'name': 'Builder', 'adapterType': 'gemini_local'}]
        fb.call = Engine({'builder': [self.run_of('provider_quota', 'RESOURCE_EXHAUSTED')]})
        self.assertEqual(list(fb.refused(agents, self.now - 3600, 'gemini_local')), ['Builder'])
        fb.call = Engine({'builder': [self.run_of('adapter_failed', 'Quota reached for every model')]})
        self.assertEqual(list(fb.refused(agents, self.now - 3600, 'gemini_local')), ['Builder'])

    def test_the_retry_names_the_job(self):
        engine = Engine({})
        fb.call = engine
        run = self.run_of('provider_quota', CODEX_LIMIT)
        fb.retry({'Lead': ({'id': 'lead'}, run)})
        self.assertEqual(engine.asked, [('/agents/lead/wakeup', {'failedRunId': run['id'], 'reason': 'retry_failed_run', 'issueId': 'job-lh-12'})])


if __name__ == '__main__':
    unittest.main()
