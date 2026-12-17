"""Antigravity's model list names the models agy really runs on, so set_model is accepted and used-up notes are kept for them."""
import importlib.util
import os
import sys
import unittest

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
sys.path.insert(0, CREW)

# Read from the failed run log of 17 Dec 2026: agy refused these six and ran the session on the one it offered.
REFUSED_BY_AGY = ['gemini-3.8-flash-high', 'claude-opus-4-6-thinking', 'claude-sonnet-4-6', 'gemini-3.8-flash-medium',
                  'gemini-3.8-flash-low', 'gpt-oss-120b-medium']
OFFERED_BY_AGY = ['gemini-4-hydrogen-high']


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(CREW, file))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class AgyModels(unittest.TestCase):
    def test_every_model_agy_runs_on_is_listed_in_both_lists(self):
        import crew_set
        fb = load('fb_models', 'fallback.py')
        for model in OFFERED_BY_AGY:
            self.assertIn(model, fb.ANTIGRAVITY)
            self.assertIn(model, crew_set.ANTIGRAVITY)
        for model in REFUSED_BY_AGY:
            self.assertNotIn(model, fb.ANTIGRAVITY)
        self.assertEqual(fb.ANTIGRAVITY, crew_set.ANTIGRAVITY)
        self.assertTrue(set(crew_set.GEMINI_MODELS.values()) <= set(crew_set.ANTIGRAVITY))

    def test_set_model_is_accepted_for_the_first_listed_model(self):
        import crew_set
        agy = load('agy_models', 'agy-acp.py')
        asked = []

        def fake_agy(method, params, answered):
            asked.append(params['modelId'])
            answered({'error': {}} if params['modelId'] in REFUSED_BY_AGY else {'result': {}})
        agy.ask_agy = fake_agy
        done = []
        agy.put_on_model('s1', list(crew_set.ANTIGRAVITY), done.append)
        self.assertEqual(done, [crew_set.ANTIGRAVITY[0]])
        self.assertEqual(asked, [crew_set.ANTIGRAVITY[0]])


if __name__ == '__main__':
    unittest.main()
