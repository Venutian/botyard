#!/usr/bin/env python3
"""STANDARDS.md 26 / IMP-185: the free builder moves only onto a model that answers. A model set aside comes
back once its wait is over, is the best free model again, and was moved onto only to fail the run it was
given: it was set aside again and the builder was moved straight back, 35 "moved from" lines in one day
(pairs two minutes apart). A builder on a working model now stays put; one whose model is set aside still
moves to the best model that answers."""
import importlib.util
import json
import os
import tempfile
import unittest

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
spec = importlib.util.spec_from_file_location('fallback_stays', os.path.join(CREW, 'fallback.py'))
fb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fb)

NOW = 'nvidia/stepfun-ai/step-5-preview'
BETTER = 'opencode/glm-5.3-flash-free'
PAST = 1700000000


class Bots:
    """What setup-bots.py gives the scripts, stubbed: one builder bot, one best free model, an aside map."""

    OPENCODE = 'opencode'
    BUILDER = 'the free builder'
    LEAD = 'Tony'
    BOTS = [{'name': BUILDER}]

    def __init__(self, best=BETTER, aside=None, free_out=None):
        self.best, self.aside = best, dict(aside or {})
        self.FREE_OUT = free_out or self.no_such_file()
        self.puts = []

    @staticmethod
    def no_such_file():
        return os.path.join(tempfile.gettempdir(), 'botyard-tests-no-such-free-out.json')

    def free_aside(self):
        return {m: w for m, w in self.aside.items() if w['until'] > 1700000600}

    def free_model(self, *args, **kwargs):
        return self.best

    def put(self, bot, existing, lead):
        self.puts.append((bot['name'], lead))


class KeepGoing(unittest.TestCase):
    def run_it(self, bots, answers, runs=False):
        """Runs keep_free_builder_going against the stubs. Returns what it put, logged and asked."""
        fb.setup = lambda: bots
        fb.outage = lambda bots, model: False
        fb.free_works = lambda bots, model: self.asked.append(model) or answers.get(model, False)
        self.asked = []
        fb.set_free_aside = lambda bots, model, why, until=None: bots.aside.update(
            {model: {'until': 1700000600 + 3600, 'error': why}})

        def engine(method, path, body=None):
            if path.endswith('/agents'):
                return [{'id': 'a1', 'name': bots.BUILDER, 'adapterConfig': {'model': NOW}}]
            if 'heartbeat-runs' in path:
                return [{'id': 'r1', 'status': 'running'}] if runs else []
            raise AssertionError(path)

        fb.call = engine
        with tempfile.TemporaryDirectory() as d:
            log = os.path.join(d, 'fallback.log')
            fb.SWITCHES = log
            with open(bots.FREE_OUT, 'w') as f:
                json.dump(self.resting, f)
            fb.keep_free_builder_going()
            lines = [l for l in open(log).read().splitlines() if l] if os.path.exists(log) else []
        return bots.puts, lines, self.asked

    def setUp(self):
        self.resting = {}

    def test_a_model_that_does_not_answer_is_not_moved_onto(self):
        bots = Bots()
        puts, lines, asked = self.run_it(bots, {NOW: True, BETTER: False})
        self.assertEqual(puts, [])
        self.assertEqual(lines, [])
        self.assertEqual(asked, [BETTER], 'the builder on a working model is not asked again')

    def test_a_model_that_answers_is_moved_onto(self):
        bots = Bots()
        puts, lines, _ = self.run_it(bots, {NOW: True, BETTER: True})
        self.assertEqual(puts, [(bots.BUILDER, None)])
        self.assertEqual(len(lines), 1)
        self.assertIn(f'moved from {NOW} to {BETTER}', lines[0])

    def test_a_builder_whose_model_is_set_aside_moves_to_the_best_one(self):
        bots = Bots(aside={NOW: {'until': 1700000600 + 3600, 'error': 'did not answer'}})
        puts, lines, _ = self.run_it(bots, {NOW: False, BETTER: True}, runs=True)
        self.assertEqual(puts, [(bots.BUILDER, None)])
        self.assertEqual(len(lines), 1)
        self.assertIn(f'moved from {NOW} to {BETTER}', lines[0])
        self.assertIn(NOW, bots.aside, 'his own failing model is still set aside')

    def test_a_model_resting_from_its_last_set_aside_is_not_moved_onto(self):
        self.resting = {BETTER: {'until': PAST, 'error': 'did not answer'}}
        bots = Bots()
        puts, lines, asked = self.run_it(bots, {NOW: True, BETTER: True})
        self.assertEqual(puts, [])
        self.assertEqual(lines, [])
        self.assertEqual(asked, [], 'a resting model is not even asked: it is known not to answer')

    def test_a_model_set_aside_again_is_not_moved_onto(self):
        bots = Bots(best=BETTER, aside={BETTER: {'until': 1700000600 + 3600, 'error': 'did not answer'}})
        puts, lines, asked = self.run_it(bots, {NOW: True, BETTER: True})
        self.assertEqual(puts, [])
        self.assertEqual(lines, [])
        self.assertEqual(asked, [])


if __name__ == '__main__':
    unittest.main()