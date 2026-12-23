"""fallback.py wakes a free bot's job left in progress with no run, but not one that waits for its own
heavy job (botyard-wait): that one is being worked."""
import importlib.util
import json
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, os.path.join(HERE, '..'))
spec = importlib.util.spec_from_file_location('fallback_waiting', os.path.join(HERE, '..', 'fallback.py'))
fb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fb)


class Bots:
    def free_model(self, kind):
        return 'opencode/glow-free'


class StrandedAndWaiting(unittest.TestCase):
    def setUp(self):
        for name in ('call', 'setup', 'live_runs', 'rerun', 'WAITS', 'WOKEN'):
            self.addCleanup(setattr, fb, name, getattr(fb, name))
        folder = tempfile.mkdtemp()
        fb.WAITS, fb.WOKEN = os.path.join(folder, 'waits.json'), os.path.join(folder, 'woken.json')
        fb.setup = Bots
        fb.live_runs = lambda agent: []
        self.woken = []
        fb.rerun = lambda agent, payload: self.woken.append(payload['issueId'])
        jobs = [{'id': 'j1', 'identifier': 'LH-1', 'updatedAt': '1'}, {'id': 'j2', 'identifier': 'LH-2', 'updatedAt': '2'}]
        agent = {'id': 'builder', 'name': 'Builder', 'adapterType': 'opencode_local', 'status': 'idle'}
        fb.call = lambda method, path, body=None: [agent] if path.endswith('/agents') else jobs

    def test_the_waiting_job_is_passed_over_for_the_one_that_is_stranded(self):
        with open(fb.WAITS, 'w') as f:
            json.dump([{'issueId': 'j1'}], f)
        fb.pick_up_stranded()
        self.assertEqual(self.woken, ['j2'])

    def test_with_no_waits_file_the_oldest_stranded_job_is_woken(self):
        fb.pick_up_stranded()
        self.assertEqual(self.woken, ['j1'])


if __name__ == '__main__':
    unittest.main()
