"""A refusal for the allowance, as agy words it, is noted for the model the run was on, so fallback.py closes the lane."""
import importlib.util
import json
import os
import tempfile
import time
import unittest

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
sys_path_ok = True


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(CREW, file))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


REFUSAL = '⚠ Individual quota reached. Please upgrade your subscription (resets in 4h12m)'


class UsedUp(unittest.TestCase):
    def setUp(self):
        import sys
        sys.path.insert(0, CREW)
        self.dir = tempfile.mkdtemp()
        self.agy = load('agy_acp', 'agy-acp.py')
        self.fb = load('fallback_mod', 'fallback.py')
        self.agy.USED_UP = self.fb.USED_UP = f'{self.dir}/used.json'
        self.sent = []
        self.agy.to_engine = self.sent.append
        self.agy.to_agy = lambda m: None
        self.old = (os.environ.get('GEMINI_MODEL'), os.environ.get('AGY_MODELS'))
        models = self.fb.ANTIGRAVITY
        os.environ['GEMINI_MODEL'], os.environ['AGY_MODELS'] = models[0], ','.join(models[1:])
        for d in (self.agy.prompts, self.agy.asked, self.agy.out_of_allowance, self.agy.current):
            d.clear()

    def tearDown(self):
        for key, v in zip(('GEMINI_MODEL', 'AGY_MODELS'), self.old):
            os.environ.pop(key, None) if v is None else os.environ.__setitem__(key, v)

    def refuse(self, session='s'):
        self.agy.prompts[session], self.agy.asked[session] = 7, {'sessionId': session}
        self.agy.out_of_allowance[session] = REFUSAL.lstrip('⚠').strip()
        self.agy.turn_over(session, {'jsonrpc': '2.0', 'id': 7, 'result': {'stopReason': 'end_turn'}})

    def test_a_refusal_on_a_model_the_engine_chose_is_still_noted(self):
        """The set_model step never ran (current is empty); the model is GEMINI_MODEL."""
        self.refuse()
        noted = json.load(open(self.agy.USED_UP))
        self.assertIn(self.fb.ANTIGRAVITY[0], noted)
        self.assertGreater(noted[self.fb.ANTIGRAVITY[0]], time.time() + 4 * 3600)

    def test_quota_on_every_model_with_unlisted_session_closes_lane_until_reset(self):
        """Real run: GEMINI_MODEL unset, all six set_model refused, agy runs on a model not in the list."""
        agy = self.agy
        del os.environ['GEMINI_MODEL']
        os.environ['AGY_MODELS'] = ','.join(self.fb.ANTIGRAVITY)
        agy.to_agy = lambda m: agy.waiting.pop(m['id'])({'id': m['id'], 'error': {'message': 'not offered'}}) \
            if m.get('method') == 'session/set_model' else None
        agy.out_of_allowance['s'] = 'Individual quota reached. Resets in 93h42m37s'
        agy.prompts['s'], agy.asked['s'] = 7, {'sessionId': 's'}
        agy.turn_over('s', {'jsonrpc': '2.0', 'id': 7, 'result': {'stopReason': 'end_turn'}})
        self.assertIn('quota reached on every model', self.sent[-1]['error']['message'])
        self.assertFalse(self.fb.antigravity_has_room())
        reset = time.time() + 93 * 3600 + 42 * 60
        self.assertTrue(all(abs(v - reset) < 60 for v in json.load(open(agy.USED_UP)).values()))
        real = time.time
        time.time = lambda: reset + 120
        try:
            self.assertTrue(self.fb.antigravity_has_room())
        finally:
            time.time = real


if __name__ == '__main__':
    unittest.main()
