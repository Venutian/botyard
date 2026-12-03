#!/usr/bin/env python3
"""The free builder's move is debounced (NGE-6023). A model set aside for its limit is tried again two
minutes later the first time (free-limits.py's STEPS), answers the one word it is asked and wins as best
model again, which moved him off a model that was answering and back to it two minutes later: 35 "moved
from" lines in one night, mostly pairs two minutes apart (19:30 to 19:32, 21:30 to 21:32), each one
re-running setup() and rewriting his settings through the engine. So he is never moved onto a model that is
set aside or whose provider is resting, and not back to one he left less than MOVE_BACK ago, unless the
model he is on has stopped answering."""
import contextlib
import importlib.util
import io
import json
import os
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, os.path.join(HERE, '..'))
spec = importlib.util.spec_from_file_location('fallback_moves', os.path.join(HERE, '..', 'fallback.py'))
fb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fb)

ROWS = [('opencode/deepseek-v4.1-flash-free', 'deepseek', 'strong'),
        ('opencode/glm-5.3-flash-free', 'glm', 'strong'),
        ('opencode/mimo-v2.6-flash-free', 'mimo', 'strong'),
        ('nvidia/nvidia/nemotron-3-ultra-550b-a55b', 'nemotron', 'strong')]
DEEPSEEK, GLM, MIMO, NEMOTRON = (row[0] for row in ROWS)


class Bots:
    """What keep_free_builder_going reads from setup-bots.py: the rows, what is set aside, and put()."""
    OPENCODE = 'opencode'
    BUILDER = 'Builder'
    LEAD = 'Lead'
    BOTS = [{'name': 'Builder'}]

    def __init__(self, want, aside=None):
        self.want = want
        self.aside = dict(aside or {})
        self.puts = []

    def free_list(self):
        return ROWS

    def free_aside(self):
        return self.aside

    def free_model(self, tier='strong', not_family=None):
        return self.want

    def put(self, bot, existing, boss, dry=False):
        self.puts.append((bot, existing, boss))


class Engine:
    """The engine's answers: the builder on `now`, with a live run when `runs`."""

    def __init__(self, now, runs=True):
        self.now, self.runs, self.sent = now, runs, []

    def __call__(self, method, path, body=None):
        self.sent.append((method, path, body))
        if path.endswith('/agents'):
            return [{'id': 'a-builder', 'name': 'Builder', 'adapterConfig': {'model': self.now}}]
        if 'heartbeat-runs' in path:
            return [{'id': 'r1', 'status': 'running'}] if self.runs else []
        return {}


class Moves(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.saved = (fb.setup, fb.call, fb.SWITCHES, fb.LEFT, fb.RESTING,
                      fb.free_works, fb.outage, fb.set_free_aside)
        fb.SWITCHES = os.path.join(self.dir, 'switches.log')
        fb.LEFT = os.path.join(self.dir, 'free-left.json')
        fb.RESTING = os.path.join(self.dir, 'free-rest.json')
        self.answers, self.aside_writes = set(), []
        fb.free_works = lambda bots, model: model in self.answers
        fb.outage = lambda bots, model: False
        fb.set_free_aside = self.note_aside

    def tearDown(self):
        (fb.setup, fb.call, fb.SWITCHES, fb.LEFT, fb.RESTING,
         fb.free_works, fb.outage, fb.set_free_aside) = self.saved

    def note_aside(self, bots, model, why, until=None):
        self.aside_writes.append((model, why))
        bots.aside[model] = {'until': int(time.time()) + 3600, 'error': why}

    def run_it(self, now, want, runs=True, left=None, answers=(), resting=(), aside=None):
        """Runs keep_free_builder_going with the builder on `now` and `want` as the best model, and says
        what it printed."""
        self.answers = set(answers)
        bots = Bots(want, aside)
        fb.setup = lambda: bots
        fb.call = Engine(now, runs)
        if left is not None:
            with open(fb.LEFT, 'w') as f:
                json.dump({left[0]: int(left[1])}, f)
        if resting:
            with open(fb.RESTING, 'w') as f:
                json.dump({provider: int(time.time()) + 600 for provider in resting}, f)
        said = io.StringIO()
        with contextlib.redirect_stdout(said):
            fb.keep_free_builder_going()
        return bots, said.getvalue()

    def switches(self):
        try:
            with open(fb.SWITCHES) as f:
                return [line for line in f.read().splitlines() if line.strip()]
        except OSError:
            return []

    def test_the_builder_is_not_moved_back_to_a_model_he_left_two_minutes_ago(self):
        # The hourly retry: the model he left answered one word again and is best, but he is on one that
        # answers, so nothing is rewritten and nothing is logged.
        bots, said = self.run_it(GLM, DEEPSEEK, left=(DEEPSEEK, time.time() - 120),
                                 answers={DEEPSEEK, GLM})
        self.assertEqual(bots.puts, [])
        self.assertEqual(self.switches(), [])
        self.assertIn('was left 2 minutes ago', said)

    def test_the_window_over_and_the_move_goes_through(self):
        before = int(time.time())
        bots, _ = self.run_it(GLM, DEEPSEEK, left=(DEEPSEEK, time.time() - 31 * 60),
                              answers={DEEPSEEK, GLM})
        self.assertEqual(len(bots.puts), 1)
        self.assertEqual(len(self.switches()), 1)
        self.assertIn(f'the free builder moved from {GLM} to {DEEPSEEK}', self.switches()[0])
        with open(fb.LEFT) as f:
            kept = json.load(f)
        self.assertEqual(list(kept), [GLM])
        self.assertGreaterEqual(kept[GLM], before)

    def test_a_model_whose_provider_rests_is_left_for_the_one_he_just_left(self):
        # His own provider resting after a 429 counts as stopped answering, so the move still goes ahead.
        bots, _ = self.run_it(GLM, NEMOTRON, left=(NEMOTRON, time.time() - 120),
                              answers={NEMOTRON, GLM}, resting=['opencode'])
        self.assertEqual(len(bots.puts), 1)
        self.assertEqual(len(self.switches()), 1)

    def test_a_model_that_stopped_answering_is_moved_away_from(self):
        bots, _ = self.run_it(GLM, MIMO, answers={MIMO})
        self.assertEqual(self.aside_writes, [(GLM, 'did not answer: its free limit, or the offer ended')])
        self.assertEqual(len(bots.puts), 1)
        self.assertEqual(len(self.switches()), 1)
        with open(fb.LEFT) as f:
            self.assertEqual(list(json.load(f)), [GLM])

    def test_a_model_that_just_left_is_taken_when_the_current_one_stopped_answering(self):
        bots, _ = self.run_it(GLM, DEEPSEEK, left=(DEEPSEEK, time.time() - 120), answers={DEEPSEEK})
        self.assertEqual(len(bots.puts), 1)
        self.assertEqual(len(self.switches()), 1)

    def test_a_model_that_is_set_aside_is_not_moved_to(self):
        bots, said = self.run_it(GLM, DEEPSEEK, answers={DEEPSEEK, GLM},
                                 aside={DEEPSEEK: {'until': int(time.time()) + 600}})
        self.assertEqual(bots.puts, [])
        self.assertEqual(self.switches(), [])
        self.assertIn('is resting until', said)

    def test_a_provider_resting_after_a_429_is_not_moved_to(self):
        bots, said = self.run_it(GLM, DEEPSEEK, answers={DEEPSEEK, GLM}, resting=['opencode'])
        self.assertEqual(bots.puts, [])
        self.assertEqual(self.switches(), [])
        self.assertIn('is resting after a 429', said)

    def test_a_provider_whose_rest_is_over_is_not_held_back(self):
        # free-rest.json keeps an entry only while its wait is still running, so a past time is not a
        # resting provider and does not hold the builder on a model he is meant to leave.
        with open(fb.RESTING, 'w') as f:
            json.dump({'opencode': int(time.time()) - 60}, f)
        bots, _ = self.run_it(GLM, DEEPSEEK, answers={DEEPSEEK, GLM})
        self.assertEqual(len(bots.puts), 1)
        self.assertEqual(len(self.switches()), 1)

    def test_an_idle_builder_is_not_moved_back_either(self):
        bots, _ = self.run_it(GLM, DEEPSEEK, runs=False, left=(DEEPSEEK, time.time() - 120),
                              answers={DEEPSEEK, GLM})
        self.assertEqual(bots.puts, [])
        self.assertEqual(self.switches(), [])

    def test_no_move_is_needed_when_the_best_model_is_the_one_he_is_on(self):
        bots, _ = self.run_it(GLM, GLM, answers={GLM}, left=(GLM, time.time() - 120))
        self.assertEqual(bots.puts, [])
        self.assertEqual(self.switches(), [])


if __name__ == '__main__':
    unittest.main()