#!/usr/bin/env python3
"""STANDARDS.md 26 / IMP-185: the free builder moves only onto a model that answers. A model set aside comes
back once its wait is over, is the best free model again, and was moved onto only to fail the run it was
given: it was set aside again and the builder was moved straight back, 35 "moved from" lines in one day
(pairs two minutes apart). A builder on a working model now stays put; one whose model is set aside still
moves to the best model that answers.

Free-out.json means resting the way this codebase reads it everywhere else (setup-bots.py:90,
models.mjs:250): an entry counts only while its until is still in the future, and try_resting drops the
entry once the model answers again. So a model whose wait is over and which answers is moved onto, and a
model still resting, or one that does not answer, is not."""
import importlib.util
import json
import os
import tempfile
import time
import unittest

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
spec = importlib.util.spec_from_file_location('fallback_stays', os.path.join(CREW, 'fallback.py'))
fb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fb)

NOW = 'nvidia/stepfun-ai/step-5-preview'
BETTER = 'opencode/glm-5.3-flash-free'
AT = 1700000600
RESTING = AT + 3600
OVER = AT - 3600


class Bots:
    """What setup-bots.py gives the scripts, stubbed: one builder bot, one best free model, an aside map."""

    OPENCODE = 'opencode'
    BUILDER = 'the free builder'
    LEAD = 'the lead bot'
    BOTS = [{'name': BUILDER}]

    def __init__(self, best=BETTER, aside=None):
        self.best, self.aside = best, dict(aside or {})
        self.FREE_OUT = ''
        self.puts = []

    def free_aside(self):
        return {m: w for m, w in self.aside.items() if w['until'] > AT}

    def free_list(self):
        return [(NOW, 'stepfun', 'strong'), (BETTER, 'glm', 'strong')]

    def free_model(self, *args, **kwargs):
        return self.best

    def put(self, bot, existing, lead):
        self.puts.append((bot['name'], lead))


class Learn:
    """free-limits.py, stubbed: what each model's learned state is, and what was recorded."""

    def __init__(self, states=None):
        self.states, self.stopped_models = dict(states or {}), []

    def read(self):
        return {'models': {m: {'state': s} for m, s in self.states.items()}}

    def stopped(self, model, why='', fixed_until=None):
        self.states[model] = 'out'
        self.stopped_models.append(model)

    def answered(self, model):
        self.states[model] = 'up'


class KeepGoing(unittest.TestCase):
    """keep_free_builder_going() against stubbed bots, the engine's call(), free_works() and the outage probe."""

    def run_it(self, bots, answers, runs=False):
        with tempfile.TemporaryDirectory() as d:
            bots.FREE_OUT = os.path.join(d, 'free-out.json')
            with open(bots.FREE_OUT, 'w') as f:
                json.dump(self.aside_file, f)
            log = os.path.join(d, 'fallback.log')
            fb.setup = lambda: bots
            fb.outage = lambda bots, model: False
            fb.free_works = lambda bots, model: self.asked.append(model) or answers.get(model, False)
            fb.set_free_aside = lambda bots, model, why, until=None: bots.aside.update(
                {model: {'until': RESTING, 'error': why}})
            self.asked = []
            fb.call = self.engine(bots, runs)
            fb.SWITCHES = log
            fb.keep_free_builder_going()
            lines = [l for l in open(log).read().splitlines() if l] if os.path.exists(log) else []
            aside_file = json.load(open(bots.FREE_OUT))
        return bots.puts, lines, self.asked, aside_file

    @staticmethod
    def engine(bots, runs):
        def engine(method, path, body=None):
            if path.endswith('/agents'):
                return [{'id': 'a1', 'name': bots.BUILDER, 'adapterConfig': {'model': NOW}}]
            if 'heartbeat-runs' in path:
                return [{'id': 'r1', 'status': 'running'}] if runs else []
            raise AssertionError(path)
        return engine

    def setUp(self):
        self.aside_file = {}

    def test_a_model_that_does_not_answer_is_not_moved_onto(self):
        bots = Bots()
        puts, lines, asked, _ = self.run_it(bots, {NOW: True, BETTER: False})
        self.assertEqual(puts, [])
        self.assertEqual(lines, [])
        self.assertEqual(asked, [BETTER], 'the builder on a working model is not asked again')

    def test_a_model_that_answers_is_moved_onto(self):
        bots = Bots()
        puts, lines, _, _ = self.run_it(bots, {NOW: True, BETTER: True})
        self.assertEqual(puts, [(bots.BUILDER, None)])
        self.assertEqual(len(lines), 1)
        self.assertIn(f'moved from {NOW} to {BETTER}', lines[0])

    def test_a_builder_whose_model_is_set_aside_moves_to_the_best_one(self):
        bots = Bots(aside={NOW: {'until': RESTING, 'error': 'did not answer'}})
        puts, lines, _, _ = self.run_it(bots, {NOW: False, BETTER: True}, runs=True)
        self.assertEqual(puts, [(bots.BUILDER, None)])
        self.assertEqual(len(lines), 1)
        self.assertIn(f'moved from {NOW} to {BETTER}', lines[0])
        self.assertIn(NOW, bots.aside, 'his own failing model is still set aside')

    def test_a_model_whose_wait_is_over_and_which_answers_is_moved_onto(self):
        """The bar's second line, and the ban the first round had: an expired entry is not a resting model."""
        self.aside_file = {BETTER: {'until': OVER, 'error': 'did not answer'}}
        bots = Bots()
        puts, lines, _, _ = self.run_it(bots, {NOW: True, BETTER: True})
        self.assertEqual(puts, [(bots.BUILDER, None)])
        self.assertEqual(len(lines), 1)
        self.assertIn(f'moved from {NOW} to {BETTER}', lines[0])

    def test_a_model_still_resting_is_not_moved_onto(self):
        bots = Bots(aside={BETTER: {'until': RESTING, 'error': 'did not answer'}})
        puts, lines, asked, _ = self.run_it(bots, {NOW: True, BETTER: True})
        self.assertEqual(puts, [])
        self.assertEqual(lines, [])
        self.assertEqual(asked, [])

    def test_a_model_set_aside_again_is_not_moved_onto(self):
        bots = Bots(aside={BETTER: {'until': RESTING, 'error': 'daily free cap'}})
        puts, lines, _, _ = self.run_it(bots, {NOW: True, BETTER: True})
        self.assertEqual(puts, [])
        self.assertEqual(lines, [])


class TryResting(unittest.TestCase):
    """try_resting() drops the set-aside entry of a model that answers again, so it is movable again."""

    OVER = int(time.time()) - 3600
    RESTING = int(time.time()) + 3600

    def run_it(self, aside_file, states, answers):
        bots = Bots()
        learn = Learn(states)
        with tempfile.TemporaryDirectory() as d:
            bots.FREE_OUT = os.path.join(d, 'free-out.json')
            with open(bots.FREE_OUT, 'w') as f:
                json.dump(aside_file, f)
            fb.setup = lambda: bots
            fb.limits = lambda: learn
            # free_works() records the answer in the ledger, as the real one does.
            fb.free_works = lambda bots, model: (learn.answered(model) or True) if answers.get(model) else False
            fb.outage = lambda bots, model: False
            fb.set_free_aside = lambda bots, model, why, until=None: bots.aside.update(
                {model: {'until': self.RESTING, 'error': why}})
            fb.try_resting()
            left = json.load(open(bots.FREE_OUT))
        return left, learn

    def test_a_model_that_answers_again_is_no_longer_set_aside(self):
        left, learn = self.run_it({BETTER: {'until': self.OVER, 'error': 'did not answer'}},
                                  {BETTER: 'out'}, {BETTER: True})
        self.assertEqual(left, {})
        self.assertEqual(learn.states[BETTER], 'up')

    def test_a_model_whose_wait_is_not_over_keeps_its_entry(self):
        left, learn = self.run_it({BETTER: {'until': self.RESTING, 'error': 'did not answer'}},
                                  {BETTER: 'out'}, {BETTER: True})
        self.assertEqual(list(left), [BETTER])
        self.assertGreater(left[BETTER]['until'], time.time() - 60)
        self.assertEqual(learn.states.get(BETTER), 'out', 'a resting model is not asked')


if __name__ == '__main__':
    unittest.main()
