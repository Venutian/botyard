#!/usr/bin/env python3
"""14 Dec 2026: Google's free tier stops a model for the day with "Quota exceeded for metric: ...free_tier_requests,
limit: 20, model: ...". free-runner's cap words did not match it ("free_tier" with an underscore, no "per day"), so the
model was set aside for a few minutes to hours by guess, asked again, and failed again. It is now read as a model's own
quota and set aside until the provider's reset. And a run with every free model out no longer asks the engine's own
model when that one is set aside too."""
import datetime
import importlib.util
import os
import unittest

HERE = os.path.dirname(os.path.realpath(__file__))


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, '..', file))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


runner = load('free_runner_quota', 'free-runner.py')
limits = load('free_limits_quota', 'free-limits.py')

# Verbatim from free-scout.log, 14 Dec 2026 04:35 (the scout cuts its line at 160 characters).
REAL = ('* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, '
        'limit: 20, model: gemini-3.8-flash, description: Generate co')
# Made up, in the shape Google's per-minute refusals take: a short retry hint.
RATE = REAL + ' ... Please retry in 33.4s.'


def utc(*when):
    return datetime.datetime(*when, tzinfo=datetime.timezone.utc).timestamp()


class Fallback:
    """Records what the runner sets aside and until when; its limits are the real ones."""

    def __init__(self):
        self.calls = []

    def set_free_aside(self, bots, model, why, until=None):
        self.calls.append((model, why, until))

    def limits(self):
        return limits

    def setup(self):
        return 'bots'


class Bots:
    def __init__(self, aside=()):
        self.aside = {m: {'until': 1} for m in aside}

    def free_aside(self):
        return self.aside

    def free_list(self):
        return []


class QuotaClass(unittest.TestCase):
    def test_the_real_google_text_was_missed_by_the_old_check_and_is_a_quota_now(self):
        self.assertFalse(runner.provider_wide(REAL, 'google/gemini-3.8-flash'))   # why it was set aside by guess
        self.assertTrue(runner.model_quota(REAL))

    def test_a_short_retry_hint_is_a_rate_not_a_days_quota(self):
        self.assertFalse(runner.model_quota(RATE))
        self.assertTrue(runner.model_quota(REAL + ' Please retry in 21600s.'))   # six hours: not a rate window

    def test_other_errors_are_not_a_quota(self):
        for text in ('Too Many Requests: {"status":429}', 'no answer in 60s', '', None, 'Free usage limit reached'):
            self.assertFalse(runner.model_quota(text), text)

    def test_said_carries_the_quota_text_so_the_reason_is_kept(self):
        runner.SAID['google/gemini-3.8-flash'] = REAL
        self.assertEqual(runner.said('google/gemini-3.8-flash', 'out'), REAL)
        runner.SAID['google/gemini-3.8-flash'] = 'no answer in 60s'
        self.assertIsNone(runner.said('google/gemini-3.8-flash', 'out'))


class Reset(unittest.TestCase):
    def test_google_turns_its_day_over_at_midnight_pacific_five_minutes_past(self):
        # 14 Dec 13:00 UTC is 05:00 PST; the next midnight PST is 15 Dec 08:00 UTC.
        self.assertEqual(limits.reset_at('google/gemini-3.8-flash', utc(2026, 12, 14, 13)), utc(2026, 12, 15, 8) + 300)
        # 14 Jul 13:00 UTC is 06:00 PDT; the next midnight PDT is 15 Jul 07:00 UTC.
        self.assertEqual(limits.reset_at('google/gemini-3.8-flash', utc(2026, 7, 14, 13)), utc(2026, 7, 15, 7) + 300)
        # 15 Dec 07:59 UTC is still 14 Dec 23:59 PST: the reset is a minute away, not a day.
        self.assertEqual(limits.reset_at('google/gemini-3.8-flash', utc(2026, 12, 15, 7, 59)), utc(2026, 12, 15, 8) + 300)

    def test_a_provider_with_no_published_day_has_no_reset(self):
        self.assertIsNone(limits.reset_at('acme/some-model', utc(2026, 12, 14, 13)))


class SetAside(unittest.TestCase):
    def aside(self, model, text):
        fb = Fallback()
        runner.set_aside(fb, Bots(), model, text)
        return fb.calls

    def test_a_quota_sets_that_model_aside_until_the_providers_reset(self):
        calls = self.aside('google/gemini-3.8-flash', REAL)
        self.assertEqual(len(calls), 1)                                  # this model, not every model of the provider
        model, why, until = calls[0]
        self.assertEqual(model, 'google/gemini-3.8-flash')
        self.assertIn('quota is used up', why)
        self.assertGreater(until, runner.time.time())
        self.assertLessEqual(until, runner.time.time() + 86400 + 300)

    def test_a_quota_at_a_provider_with_no_known_reset_keeps_its_reason_and_the_learned_wait(self):
        model, why, until = self.aside('acme/m', REAL)[0]
        self.assertIsNone(until)
        self.assertIn('Quota exceeded', why)

    def test_a_rate_is_set_aside_as_before(self):
        model, why, until = self.aside('google/gemini-3.8-flash', RATE)[0]
        self.assertIsNone(until)
        self.assertNotIn('quota is used up', why)


class EngineModel(unittest.TestCase):
    def test_a_model_that_is_set_aside_is_not_asked(self):
        self.assertIsNone(runner.engine_model(Bots(aside=['gonka/x']), 'gonka/x', []))

    def test_a_model_that_answers_may_be_asked_once(self):
        self.assertEqual(runner.engine_model(Bots(aside=['other/y']), 'gonka/x', []), 'gonka/x')
        self.assertIsNone(runner.engine_model(Bots(), 'gonka/x', ['gonka/x']))

    def test_no_engine_model_asks_nothing(self):
        self.assertIsNone(runner.engine_model(Bots(), None, []))


if __name__ == '__main__':
    unittest.main()
