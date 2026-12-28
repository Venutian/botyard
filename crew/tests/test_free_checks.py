#!/usr/bin/env python3
"""What the Models panel knows about every free model: the classifier, the safe-text cleaner, the check helper and
the free runner's list of what it asked (free_checks.py, free-runner.py). Made-up model names only."""
import importlib.util
import json
import os
import sys
import tempfile
import threading
import time
import unittest

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, os.path.join(HERE, '..'))
import free_checks as fc  # noqa: E402

spec = importlib.util.spec_from_file_location('free_runner_checks', os.path.join(HERE, '..', 'free-runner.py'))
fred = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fred)

NOW = 1_800_000_000
DAY = 86400


class Classifier(unittest.TestCase):
    def test_a_timeout_or_an_empty_reply_is_busy_for_ten_minutes_never_a_day(self):
        for text, how in (('', 'timeout'), ('', None), ('upstream timed out', None)):
            got = fc.classify(text, how, NOW)
            self.assertEqual(got, {'state': 'busy', 'retryAt': NOW + 600}, (text, how))

    def test_a_429_with_retry_after_is_rate_limited_until_that_time(self):
        got = fc.classify('HTTP 429 Too Many Requests. Retry-After: 90', None, NOW)
        self.assertEqual(got, {'state': 'rate_limited', 'retryAt': NOW + 90})
        self.assertEqual(fc.classify('quota hit, retry in 33s', None, NOW)['retryAt'], NOW + 33)

    def test_a_429_with_no_time_shows_none_unless_the_provider_publishes_a_reset(self):
        self.assertEqual(fc.classify('429 rate limit', None, NOW), {'state': 'rate_limited', 'retryAt': None})
        self.assertEqual(fc.classify('429 rate limit', None, NOW, reset=NOW + 500)['retryAt'], NOW + 500)

    def test_a_daily_quota_used_up_is_rate_limited_until_the_providers_day_turns(self):
        for text in ('Daily limit reached for free models', 'free-models-per-day exceeded', 'Quota used up'):
            got = fc.classify(text, None, NOW)
            self.assertEqual(got['state'], 'rate_limited', text)
            self.assertEqual(got['retryAt'], fc.next_utc_day(NOW), text)
        self.assertEqual(fc.classify('daily limit', None, NOW, reset=NOW + 7)['retryAt'], NOW + 7)

    def test_a_missing_model_or_no_access_is_unavailable(self):
        for text in ('Model not found: provider-a/model-one', 'HTTP 404', 'You do not have access to this model', 'no key for provider-b'):
            self.assertEqual(fc.classify(text, None, NOW)['state'], 'unavailable', text)

    def test_a_rate_limit_is_never_read_as_unavailable_for_digits_in_its_text(self):
        for text in ('Rate limit exceeded: free-models-per-min. X-RateLimit-Reset: 1765814037000', '429 Too Many Requests: rate limit, retry after 404 seconds',
                     'rate limit hit, request id req_14034abc'):
            self.assertEqual(fc.classify(text, None, 1765800000)['state'], 'rate_limited', text)
        self.assertEqual(fc.classify('HTTP 404 not here', None, NOW)['state'], 'unavailable')
        self.assertEqual(fc.classify('status: 403 forbidden', None, NOW)['state'], 'unavailable')

    def test_one_status_reader_serves_the_panel_and_the_run(self):
        cases = [('{"error":{"message":"Provider returned error","code":429}}', 'rate_limited', 'rate limit'), ('{"statusCode":404}', 'unavailable', 'model not found'),
                 ('Error: 401', 'unavailable', 'auth'), ('429: limit 403 requests per minute, try again', 'rate_limited', 'rate limit'),
                 ('ProviderModelNotFoundError', 'unavailable', 'model not found'), ('rate limit, 401 left today', 'rate_limited', 'rate limit')]
        for text, state, kind in cases:
            self.assertEqual(fc.classify(text, None, NOW)['state'], state, text)
            self.assertEqual(fred.classify(text), kind, text)

    def test_a_reset_header_gives_the_retry_time(self):
        now = 1765800000
        self.assertEqual(fc.classify('Rate limit exceeded. X-RateLimit-Reset: 1765800060000', None, now), {'state': 'rate_limited', 'retryAt': 1765800060})
        self.assertEqual(fc.classify('rate limit. x-ratelimit-reset: 1765800060', None, now)['retryAt'], 1765800060)
        self.assertEqual(fc.classify('rate limit. x-ratelimit-reset: 45', None, now)['retryAt'], now + 45)

    def test_a_model_not_asked_has_no_last_asked_time(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, 'free-checks.json')
            fc.check_all(['provider-a/model-one', 'provider-b/model-two:free'], lambda m: ('ok', '', None), has_key=lambda m: m.startswith('provider-a'), path=path)
            got = fc.read(path)['models']
            self.assertIsNone(got['provider-b/model-two:free']['checkedAt'])
            self.assertEqual(got['provider-b/model-two:free']['state'], 'not_checked')
            self.assertTrue(got['provider-a/model-one']['checkedAt'])

    def test_a_probe_that_could_not_start_is_check_failed(self):
        self.assertEqual(fc.classify('', 'nostart', NOW), {'state': 'check_failed', 'retryAt': NOW + 600})
        self.assertEqual(fc.classify('something odd happened', None, NOW)['state'], 'check_failed')

    def test_the_cleaner_removes_keys_and_addresses_and_cuts_at_200(self):
        got = fc.clean('bad key sk-test-123456 for a@b.example, Authorization: Bearer abcdef123456 token=zzz999')
        for secret in ('sk-test-123456', 'a@b.example', 'abcdef123456', 'zzz999'):
            self.assertNotIn(secret, got)
        self.assertEqual(len(fc.clean('x ' * 400)), 200)


class Fixture(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.file = os.path.join(self.dir.name, 'free-checks.json')
        self.saved = fc.FILE
        fc.FILE = self.file

    def tearDown(self):
        fc.FILE = self.saved
        self.dir.cleanup()


class CheckHelper(Fixture):
    MODELS = [f'provider-a/model-{n}' for n in ('one', 'two', 'three', 'four')] + ['provider-b/model-five:free']

    def test_every_model_gets_an_entry_and_a_skipped_one_is_not_checked_never_unavailable(self):
        said = {'provider-a/model-two': ('out', 'HTTP 429 rate limit', None), 'provider-a/model-three': ('out', '', 'timeout'),
                'provider-a/model-four': ('gone', 'Model not found', None)}
        probe = lambda m: said.get(m, ('ok', '', None))
        aside = {'provider-b/model-five:free': {'until': time.time() + 3600, 'error': "its provider's daily free cap"}}
        got = fc.check_all(self.MODELS, probe, aside=aside)
        file = fc.read(self.file)['models']
        self.assertEqual(set(file), set(self.MODELS))
        self.assertEqual([file[m]['state'] for m in self.MODELS[:4]], ['available', 'rate_limited', 'busy', 'unavailable'])
        skipped = file['provider-b/model-five:free']
        self.assertEqual(skipped['state'], 'not_checked')
        self.assertIn('daily cap', skipped['error'])
        self.assertEqual([m for m, _ in got['skipped']], ['provider-b/model-five:free'])

    def test_a_model_asked_a_minute_ago_is_left_alone_and_said_so(self):
        fc.record('provider-a/model-one', 'available', '', None, 'run', time.time() - 60)
        got = fc.check_all(['provider-a/model-one'], lambda m: self.fail('asked again'))
        self.assertIn('less than 10 minutes', got['skipped'][0][1])
        self.assertEqual(fc.read(self.file)['models']['provider-a/model-one']['state'], 'available')

    def test_no_more_than_three_at_once_and_a_shared_pool_counts_as_one(self):
        now, top, top_pool, lock = [0], [0], [0], threading.Lock()
        pool = [0]

        def probe(model):
            with lock:
                now[0] += 1
                top[0] = max(top[0], now[0])
                if model.startswith('nvidia/'):
                    pool[0] += 1
                    top_pool[0] = max(top_pool[0], pool[0])
            time.sleep(0.05)
            with lock:
                now[0] -= 1
                if model.startswith('nvidia/'):
                    pool[0] -= 1
            return 'ok', '', None
        models = [f'provider-a/model-{n}' for n in range(8)] + [f'nvidia/model-{n}' for n in range(4)]
        fc.check_all(models, probe)
        self.assertLessEqual(top[0], 3)
        self.assertEqual(top[0], 3)
        self.assertEqual(top_pool[0], 1)
        self.assertEqual(len(fc.read(self.file)['models']), 12)

    def test_a_second_start_while_one_runs_is_refused(self):
        inside, release = threading.Event(), threading.Event()

        def slow(model):
            inside.set()
            release.wait(5)
            return 'ok', '', None
        first = threading.Thread(target=lambda: fc.check_all(['provider-a/model-one'], slow))
        first.start()
        self.assertTrue(inside.wait(5))
        with self.assertRaises(fc.Busy):
            fc.check_all(['provider-a/model-two'], lambda m: ('ok', '', None))
        release.set()
        first.join()

    def test_a_probe_that_raises_is_check_failed_not_the_models_fault(self):
        def boom(model):
            raise RuntimeError('no network')
        fc.check_all(['provider-a/model-one'], boom)
        self.assertEqual(fc.read(self.file)['models']['provider-a/model-one']['state'], 'check_failed')


class FakeBots:
    OPENCODE = '/bin/true'

    def __init__(self, models):
        self.models = models

    def free_list(self):
        return [(m, m.split('/')[1], 'strong') for m in self.models]

    def free_aside(self):
        return {}

    def free_family(self, m):
        return m.split('/')[1]


class FakeLimits:
    def answered(self, m): pass
    def reset_at(self, m, now=None): return None


class FakeFallback:
    def __init__(self, bots):
        self.bots, self.aside = bots, []

    def setup(self): return self.bots
    def limits(self): return FakeLimits()
    def outage(self, bots, model): return False

    def set_free_aside(self, bots, model, why, until=None):
        self.aside.append((model, why, until))


class AskLoop(Fixture):
    def test_the_attempt_lists_every_model_asked_in_order_and_the_message_names_them(self):
        models = ['provider-a/model-a', 'provider-a/model-b', 'provider-a/model-c', 'provider-a/model-d']
        bots = FakeBots(models)
        said = {'provider-a/model-a': ('out', 'upstream timed out', 'timeout'), 'provider-a/model-b': ('out', 'HTTP 429 Retry-After: 30', None),
                'provider-a/model-c': ('gone', 'Model not found', None)}
        order = iter(models[:3])

        def ask(opencode, model):
            got, text, how = said[model]
            fred.SAID[model] = text
            if how:
                fred.HOW[model] = how
            return got
        fb = FakeFallback(bots)
        keep = (fred.pick, fred.claim, fred.engine_model)
        fred.pick, fred.claim, fred.engine_model = (lambda b, avoid_family=None: next(order, None)), (lambda m: None), (lambda *a: None)
        try:
            answered, chosen, asked, told, bots = fred.find_model(bots, fb, None, ask=ask)
        finally:
            fred.pick, fred.claim, fred.engine_model = keep
        self.assertFalse(answered)
        self.assertEqual(asked, models[:3])
        self.assertEqual([(m, s) for m, s, _ in told], [('provider-a/model-a', 'busy'), ('provider-a/model-b', 'rate_limited'), ('provider-a/model-c', 'unavailable')])
        skipped = fred.skipped_models(bots, asked)
        self.assertEqual(skipped[0][0], 'provider-a/model-d')
        fc.record_attempt('Builder', told, skipped, 'no free model answered')
        text = fred.no_free_model(asked, {m: fc.LABELS[s] for m, s, _ in told}, skipped)
        self.assertIn('asked, in order: provider-a/model-a busy now, provider-a/model-b rate limited, provider-a/model-c unavailable'.lower(), text.lower())
        self.assertIn('provider-a/model-d', text)
        self.assertIn('Not asked', text)
        attempt = fc.read(self.file)['attempts'][0]
        self.assertEqual([a['model'] for a in attempt['asked']], models[:3])
        self.assertEqual(attempt['skipped'][0]['model'], 'provider-a/model-d')
        # What the run saw is also each model's own entry.
        self.assertEqual(fc.read(self.file)['models']['provider-a/model-b']['state'], 'rate_limited')

    def test_a_timeout_sets_a_model_aside_for_ten_minutes_not_what_its_history_says(self):
        fb = FakeFallback(FakeBots(['provider-a/model-a']))
        fred.set_aside(fb, fb.bots, 'provider-a/model-a', None)
        model, why, until = fb.aside[0]
        self.assertLess(until - time.time(), 700)

    def test_the_attempt_lists_keep_the_last_twenty(self):
        for n in range(25):
            fc.record_attempt(f'Bot{n}', [], [], 'no free model answered')
        got = fc.read(self.file)['attempts']
        self.assertEqual((len(got), got[0]['bot'], got[-1]['bot']), (20, 'Bot5', 'Bot24'))


class SilentSetAside(Fixture):
    """A model set aside after a real ask with no reply says so in its own record, and keeps saying it."""
    MODEL = 'provider-a/model-a'

    def ask_next(self, said, how):
        def probe(opencode, model, *a):
            fred.SAID[model] = said
            fred.HOW.pop(model, None)
            if how:
                fred.HOW[model] = how
            return 'out'
        bots = FakeBots([self.MODEL])
        fb = FakeFallback(bots)
        keep = fred.probe, fred.pick, fred.claim
        fred.probe, fred.pick, fred.claim = probe, (lambda b, avoid_family=None: self.MODEL), (lambda m: None)
        try:
            fred.next_working(fb, bots, tries=1)
        finally:
            fred.probe, fred.pick, fred.claim = keep
        self.assertEqual([a[0] for a in fb.aside], [self.MODEL])
        return fc.read(self.file)['models'][self.MODEL]

    def test_an_ask_that_timed_out_reads_as_no_reply_over_an_old_not_checked_row(self):
        fc.record(self.MODEL, 'not_checked', 'not asked: its provider is at its daily cap until 12:09')
        got = self.ask_next('', 'timeout')
        self.assertEqual((got['state'], got['error']), ('busy', 'no reply'))
        self.assertTrue(got['checkedAt'])

    def test_an_empty_reply_is_no_reply_and_a_timeout_keeps_any_words_heard(self):
        self.assertEqual(self.ask_next(' ', None)['error'], 'no reply')
        self.assertEqual(self.ask_next('waiting on upstream', 'timeout')['error'], 'no reply: waiting on upstream')

    def test_a_timeout_the_provider_explained_as_a_rate_limit_is_not_called_silent(self):
        got = self.ask_next('HTTP 429 Too Many Requests', 'timeout')
        self.assertEqual((got['state'], got['error']), ('rate_limited', 'HTTP 429 Too Many Requests'))

    def test_unknown_words_are_kept_as_words(self):
        got = self.ask_next('the zebra is out', None)
        self.assertEqual((got['state'], got['error']), ('check_failed', 'the zebra is out'))

    def test_a_later_check_that_skips_the_model_keeps_the_record(self):
        before = self.ask_next('', 'timeout')
        aside = {self.MODEL: {'until': time.time() + 7200, 'error': "its provider's daily free cap"}}
        later = time.time() + 3600
        got = fc.check_all([self.MODEL], lambda m: self.fail('asked'), aside=aside, now=later)
        self.assertEqual([m for m, _ in got['skipped']], [self.MODEL])
        fc.check_all([self.MODEL], lambda m: self.fail('asked'), has_key=lambda m: False, now=later)
        self.assertEqual(fc.read(self.file)['models'][self.MODEL], before)

    def test_a_check_that_runs_out_of_time_keeps_the_record(self):
        before = self.ask_next('', 'timeout')
        clock = iter([time.time() + 3600])
        got = fc.check_all([self.MODEL], lambda m: self.fail('asked'), clock=lambda: next(clock, time.time() + 90000))
        self.assertEqual(got['skipped'], [(self.MODEL, 'the check ran out of time')])
        self.assertEqual(fc.read(self.file)['models'][self.MODEL], before)


class TheReportsCase(Fixture):
    """The yard in the report: 12 models, 9 set aside, 3 never asked. Before, the panel said "3 Not checked yet" and a
    run said "(1 asked)"; now Check now gives every model a state and a reason, and a run lists every model it asked."""
    MODELS = [f'provider-a/model-{n}' for n in range(12)]

    def test_check_now_fills_in_all_twelve_with_a_state_and_a_reason(self):
        aside = {m: {'until': time.time() + 3600, 'error': 'did not answer'} for m in self.MODELS[:9]}
        # Set aside for ordinary reasons (not a daily cap): they are asked again, so the check learns what each really is.
        fc.check_all(self.MODELS, lambda m: ('out', 'HTTP 429 Too Many Requests', None) if int(m.split('-')[-1]) % 2 else ('ok', '', None), aside=aside)
        got = fc.read(self.file)['models']
        self.assertEqual(len(got), 12)
        for model in self.MODELS:
            self.assertIn(got[model]['state'], ('available', 'rate_limited'))
            self.assertTrue(got[model]['checkedAt'])
        self.assertTrue(all(got[m]['error'] for m in self.MODELS if got[m]['state'] != 'available'))

    def test_a_run_with_every_model_failing_names_every_model_it_asked(self):
        models = self.MODELS[:5]
        asked = models
        states = {m: 'Busy now' for m in models}
        text = fred.no_free_model(asked, states, [(m, 'set aside until 14:00: x') for m in self.MODELS[5:]])
        for model in models:
            self.assertIn(f'{model} busy now', text)
        self.assertIn('(5 asked)', text)
        self.assertIn('and 1 more', text)


if __name__ == '__main__':
    unittest.main()
