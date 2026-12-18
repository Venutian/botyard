"""The token guard holds the Claude bots paused past the weekly ceiling even when the newest run logs carry no reading.

The break this catches: while the bots were paused, the newest logs held no Claude week line, the reading came back empty,
the guard counted it as 0% and resumed every paused bot; a batch of sessions started past the ceiling and the next reading
paused them again, with the yard idle in between."""
import importlib.util
import json
import os
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('token_guard_keeps', os.path.join(HERE, '..', 'token-guard.py'))
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


class Yard:
    """A stand-in for the engine: two Claude bots, one already paused by the guard."""

    def __init__(self):
        self.calls = []

    def __call__(self, method, path, body=None):
        self.calls.append((method, path))
        if path.endswith('/agents'):
            return [{'id': 'b1', 'name': 'Builder', 'adapterType': 'claude_local', 'status': 'paused'},
                    {'id': 'l1', 'name': 'Lead', 'adapterType': 'claude_local', 'status': 'idle'}]
        if '/heartbeat-runs' in path:
            return []
        return {}


class KeepsReading(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.saved = {k: getattr(guard, k) for k in ('SETTINGS', 'STATE', 'PACE', 'FABLE_WEEK', 'FOLDER', 'call',
                                                    'claude_reading', 'lead_and_rulers')}
        guard.SETTINGS = os.path.join(self.dir, 'guard.json')
        guard.STATE = os.path.join(self.dir, 'guard-state.json')
        guard.PACE = os.path.join(self.dir, 'pace.json')
        guard.FABLE_WEEK = os.path.join(self.dir, 'fable-week.json')
        guard.FOLDER = self.dir
        guard.lead_and_rulers = lambda: {'Lead'}
        self.yard = Yard()
        guard.call = self.yard
        self.resets = time.time() + 17 * 3600
        with open(guard.STATE, 'w') as f:
            json.dump({'tripped': True, 'paused': ['b1'], 'claudeWeek': 0.91}, f)
        with open(guard.PACE, 'w') as f:
            json.dump({'cap': 4, 'week': 0.91, 'resets': self.resets, 'at': time.time() - 600, 'samples': []}, f)

    def tearDown(self):
        for k, v in self.saved.items():
            setattr(guard, k, v)

    def resumed(self):
        return [p for m, p in self.yard.calls if p.endswith('/resume')]

    def test_no_reading_keeps_the_paused_bots_paused(self):
        guard.claude_reading = lambda: {}
        guard.main()
        self.assertEqual(self.resumed(), [], 'an empty reading must not count as 0% of the week')
        with open(guard.STATE) as f:
            self.assertEqual(json.load(f)['paused'], ['b1'])

    def test_a_real_reading_below_the_ceiling_still_resumes(self):
        guard.claude_reading = lambda: {'week': 0.42, 'resets': self.resets}
        guard.main()
        self.assertEqual(self.resumed(), ['/agents/b1/resume'])

    def test_the_kept_reading_ends_when_its_week_resets(self):
        self.assertEqual(guard.week_in_force({}, {'week': 0.91, 'resets': 1000}, now=2000), 0.0)
        self.assertEqual(guard.week_in_force({}, {'week': 0.91, 'resets': 3000}, now=2000), 0.91)
        self.assertEqual(guard.week_in_force({'week': 0.5}, {'week': 0.91, 'resets': 3000}, now=2000), 0.5)
        self.assertEqual(guard.week_in_force(None, {}, now=2000), 0.0)


if __name__ == '__main__':
    unittest.main()
