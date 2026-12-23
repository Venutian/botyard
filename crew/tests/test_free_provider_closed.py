"""A provider that refuses the yard's key, or has ended its free calls, rests with all its models for hours: before, each
refusal was read as "did not answer", rested ten minutes, and every run spent its few asks on the same certain no."""
import importlib.util
import os
import stat
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('free_runner_closed', os.path.join(HERE, '..', 'free-runner.py'))
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)

# As the providers wrote them, colour codes and all.
PAUSED = '\x1b[91m\x1b[1mError: \x1b[0mAPI key is paused or access disabled. Check its status: https://example.test/api-keys'
REFUSALS = {
    'paused': PAUSED,
    'missing': 'Error: Missing API key. Pass it as: Authorization: Bearer <key>',
    'signed out': 'Error: Your authentication token is invalid. Please sign in again.',
    'free ended': 'AI_APICallError: Free requests are off. Add credit (from $10) to keep going',
    # Said to real work only: the one-word ask is answered, so without this it was picked again every ten minutes.
    'balance low': "AI_APICallError: Your organization's balance is too low to run this request. Top up at https://example.test",
    'allowance spent': 'Error: The tokens included for this period are used up and there is no prepaid balance.',
}


class Bots:
    def free_list(self):
        return [('acme/one', 'a', 'strong'), ('acme/two', 'b', 'strong'), ('other/one', 'c', 'strong')]

    def free_aside(self):
        return {}


class Fallback:
    def __init__(self):
        self.calls = {}

    def set_free_aside(self, bots, model, why, until=None):
        self.calls[model] = (why, until)

    def limits(self):
        raise AttributeError

    def setup(self):
        return Bots()


class ProviderClosed(unittest.TestCase):
    def test_a_refused_key_rests_every_model_of_that_provider_for_hours_and_no_other(self):
        for name, text in REFUSALS.items():
            with self.subTest(name):
                fb = Fallback()
                runner.SAID['acme/one'] = text
                runner.set_aside(fb, Bots(), 'acme/one', runner.said('acme/one', 'out'))
                self.assertEqual(set(fb.calls), {'acme/one', 'acme/two'})
                for why, until in fb.calls.values():
                    self.assertIn('refuses the key or free use', why)
                    self.assertGreater(until, time.time() + 5 * 3600)

    def test_an_answer_that_never_came_still_rests_that_one_model_ten_minutes(self):
        fb = Fallback()
        runner.SAID['acme/one'] = ''
        runner.set_aside(fb, Bots(), 'acme/one', runner.said('acme/one', 'out'))
        self.assertEqual(set(fb.calls), {'acme/one'})
        self.assertLess(fb.calls['acme/one'][1], time.time() + 3600)

    def test_the_panel_and_the_run_name_a_refused_key(self):
        self.assertEqual(runner.free_checks.classify(PAUSED)['state'], 'unavailable')
        self.assertEqual(runner.classify(PAUSED), 'auth')
        self.assertEqual(runner.classify(REFUSALS['allowance spent']), 'quota')

    def test_the_providers_words_are_kept_when_the_tool_prints_its_own_error_after_them(self):
        with tempfile.TemporaryDirectory() as folder:
            tool = os.path.join(folder, 'tool')
            with open(tool, 'w') as f:
                f.write('#!/bin/sh\necho "Error: API key is paused or access disabled." >&2\n'
                        'echo "  \\"name\\": \\"UnknownError\\"," >&2\necho "  \\"message\\": \\"Unexpected server error.\\"" >&2\nexit 1\n')
            os.chmod(tool, os.stat(tool).st_mode | stat.S_IXUSR)
            self.assertEqual(runner.probe(tool, 'acme/one', 20), 'out')
            self.assertIn('paused', runner.said('acme/one', 'out') or '')


if __name__ == '__main__':
    unittest.main()
