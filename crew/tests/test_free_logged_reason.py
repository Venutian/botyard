#!/usr/bin/env python3
"""A failed ask keeps the reason the tool logged. The tool ends such a failure with a block that says only
"Unexpected server error. Check server logs for details.": the provider's words are on the log line above it, with
the same ref, and are printed only when the logs are asked for. A record holding the closing words reads as a fault
nobody can name. Made-up model names only."""
import importlib.util
import os
import stat
import sys
import tempfile
import types
import unittest
from unittest import mock

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
sys.path.insert(0, CREW)


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(CREW, file))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


fb = load('fallback_logged', 'fallback.py')
runner = load('free_runner_logged', 'free-runner.py')
scout = load('free_scout_logged', 'free-scout.py')
fc = fb.free_checks
from records_apart import setUpModule, tearDownModule  # noqa: E402,F401

MODEL = 'acme/one'
CLOSING = 'Unexpected server error. Check server logs for details.'
BLOCK = f'''Error: {{
  "name": "UnknownError",
  "data": {{
    "message": "{CLOSING}",
    "ref": "err_0a1b"
  }}
}}
'''


def log_line(error, ref='err_0a1b', level='ERROR', cause='at ask (tool.js:1)'):
    return f'timestamp=2030-01-01T00:00:00Z level={level} run=r1 message=failed ref={ref} error="{error}" cause="{cause}"\n'


REASON = 'AI_APICallError: Insufficient balance on this account'
CHATTER = 'timestamp=2030-01-01T00:00:00Z level=INFO run=r1 message="limit check" error="no limit set"\n'


# The other way the tool ends a failed ask: two log lines, then the provider's words plainly, with no block and no ref.
TWO_LINES = ('timestamp=2030-01-01T00:00:00Z level=ERROR run=r1 message="stream error" providerID=acme modelID=one '
             'error.error="AI_APICallError: bad request from provider"\n'
             'timestamp=2030-01-01T00:00:01Z level=ERROR run=r1 message=process error="bad request from provider" stack="at x"\n')
PLAIN = '\x1b[91m\x1b[1mError: \x1b[0mbad request from provider\n'


class StandIn(unittest.TestCase):
    """A tool that prints its log line only when asked to print logs, as the real one does, then the closing block."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = folder.name
        for target, name in ((fc, 'FILE'), (fb, 'FREE_OK')):
            patch = mock.patch.object(target, name, os.path.join(self.folder, name))
            patch.start()
            self.addCleanup(patch.stop)

    def tool(self, logs='', rest=BLOCK, out='', then='exit 1'):
        for name, text in (('logs', logs), ('rest', rest), ('out', out)):
            with open(os.path.join(self.folder, name), 'w') as f:
                f.write(text)
        path = os.path.join(self.folder, 'tool')
        with open(path, 'w') as f:
            f.write(f'#!/bin/sh\ncase "$*" in *--print-logs*) cat "{self.folder}/logs" >&2;; esac\n'
                    f'cat "{self.folder}/rest" >&2\ncat "{self.folder}/out"\n{then}\n')
        os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR)
        return path

    def asked(self, **tool):
        """free_works against the stand-in: its answer and the record it wrote."""
        got = fb.free_works(types.SimpleNamespace(OPENCODE=self.tool(**tool)), MODEL)
        return got, fc.read()['models'].get(MODEL)


@unittest.skipIf(os.name == 'nt', 'the stand-in is a shell script')
class Asks(StandIn):
    def test_the_fallbacks_ask_records_the_logged_reason_and_its_state(self):
        for error, state in ((REASON, 'rate_limited'), ('AI_APICallError: rate limit reached', 'rate_limited'),
                             ('ProviderModelNotFoundError: Model not found: acme/one', 'unavailable')):
            with self.subTest(error):
                works, entry = self.asked(logs=CHATTER + log_line(error))
                self.assertFalse(works)
                self.assertEqual((entry['error'], entry['state']), (error, state))

    def test_the_runners_ask_keeps_the_logged_reason_under_many_log_lines(self):
        for before, cause in ((CHATTER, 'at ask (tool.js:1)'), (CHATTER * 250, 'at ask (tool.js:1) ' * 100)):
            error = 'ProviderModelNotFoundError: Model not found: acme/one'
            got = runner.probe(self.tool(logs=before + log_line(error, cause=cause)), MODEL, 20)
            self.assertEqual(got, 'gone')
            self.assertEqual(runner.FAILED[MODEL]['said'], error)
            self.assertEqual(runner.FAILED[MODEL]['kind'], 'model not found')
            self.assertEqual(fc.record_failure(MODEL, runner.SAID[MODEL])['error'], error)

    def test_the_log_lines_own_fields_never_widen_one_models_quota_to_its_provider(self):
        line = log_line('AI_APICallError: your quota is used').replace('run=r1', 'run=r1 providerID=acme')
        runner.probe(self.tool(logs=line), MODEL, 20)
        self.assertEqual(runner.SAID[MODEL], 'AI_APICallError: your quota is used')
        self.assertFalse(runner.provider_wide(runner.SAID[MODEL], MODEL))

    def test_the_scouts_ask_reports_the_logged_reason(self):
        bots = types.SimpleNamespace(OPENCODE=self.tool(logs=CHATTER + log_line(REASON)))
        with mock.patch.object(scout, 'at', lambda folder: dict(os.environ)):
            self.assertEqual(scout.answers(bots, MODEL), ('paid', REASON))

    def test_a_scout_ask_out_of_time_says_so_with_what_was_logged(self):
        def late(cmd, **_):
            raise scout.subprocess.TimeoutExpired(cmd, 90, stderr=log_line(REASON).encode())

        with mock.patch.object(scout, 'at', lambda folder: {}), mock.patch.object(scout.subprocess, 'run', late):
            self.assertEqual(scout.answers(types.SimpleNamespace(OPENCODE='tool'), MODEL), (False, f'no answer in 90 seconds: {REASON}'))

    def test_plain_words_after_two_log_lines_are_kept_as_words_by_every_ask(self):
        for plain in ('Error: bad request from provider\n', PLAIN):
            with self.subTest(plain):
                tool = dict(logs=TWO_LINES, rest=plain)
                self.assertEqual(runner.probe(self.tool(**tool), MODEL, 20), 'out')
                said = runner.FAILED[MODEL]['said']
                self.assertIn('bad request from provider', said)
                self.assertNotIn('timestamp=', said)
                _, entry = self.asked(**tool)
                with mock.patch.object(scout, 'at', lambda folder: dict(os.environ)):
                    _, why = scout.answers(types.SimpleNamespace(OPENCODE=self.tool(**tool)), MODEL)
                for words in (entry['error'], why, fc.record_failure(MODEL, runner.SAID[MODEL])['error']):
                    self.assertIn('bad request from provider', words)
                    self.assertNotIn('timestamp=', words)

    def test_an_unrelated_log_error_never_replaces_the_probes_plain_words(self):
        other = log_line('a plugin did not load', ref='err_ffff')
        for words, answer in (('Model not found: acme/one', 'gone'), ('Payment required for this account', 'out')):
            plain = f'Error: {words}\n'
            # Before the plain words, after them, and so many after that the plain line is far from the end.
            for logs, rest in ((other, plain), ('', plain + other), ('', plain + other * 250), (other * 250, plain)):
                with self.subTest(words, before=len(logs), after=len(rest)):
                    self.assertEqual(runner.probe(self.tool(logs=logs, rest=rest), MODEL, 20), answer)
                    self.assertIn(words, runner.FAILED[MODEL]['said'])
                    self.assertNotIn('plugin', runner.FAILED[MODEL]['said'])
                    entry = fc.record_failure(MODEL, runner.SAID[MODEL])
                    alone = fc.record_failure(MODEL, plain)
                    self.assertEqual((entry['state'], entry['error']), (alone['state'], plain.strip()))

    def test_the_closing_block_alone_keeps_its_own_words(self):
        works, entry = self.asked(logs=CHATTER)
        self.assertFalse(works)
        self.assertEqual(entry['state'], 'check_failed')
        self.assertIn(CLOSING, entry['error'])
        self.assertEqual(runner.probe(self.tool(logs=CHATTER), MODEL, 20), 'out')
        self.assertEqual(runner.FAILED[MODEL]['said'], CLOSING)

    def test_a_log_line_with_pong_in_it_is_no_answer(self):
        works, entry = self.asked(logs=log_line('the reply pong never came'))
        self.assertFalse(works)
        self.assertEqual(entry['error'], 'the reply pong never came')


class Reason(unittest.TestCase):
    def test_the_logged_reason_wins_over_the_closing_block(self):
        self.assertEqual(fc.reason_of(log_line(REASON) + BLOCK), REASON)

    def test_the_line_with_the_blocks_ref_wins_over_another_error(self):
        text = log_line(REASON) + log_line('a plugin did not load', ref='err_ffff') + BLOCK
        self.assertEqual(fc.reason_of(text), REASON)

    def test_the_tools_plain_words_are_not_replaced_by_an_earlier_log_error(self):
        text = log_line('a plugin did not load', ref='err_ffff') + 'Error: Missing API key\n'
        self.assertEqual(fc.reason_of(text), 'Error: Missing API key')

    def test_a_log_error_after_the_plain_words_does_not_replace_them(self):
        text = 'Error: Missing API key\n' + log_line('a plugin did not load', ref='err_ffff')
        out = types.SimpleNamespace(stdout='', stderr=text)
        self.assertEqual(fc.reason_of(text), 'Error: Missing API key')
        self.assertEqual(scout.why_not(out), 'Missing API key')
        self.assertEqual(runner.shape(MODEL, text.splitlines(True))['said'], 'Error: Missing API key')

    def test_the_tools_colours_are_not_recorded(self):
        self.assertEqual(fc.reason_of(PLAIN), 'Error: bad request from provider')

    def test_a_log_line_after_the_plain_words_is_read_for_its_words_not_shown_raw(self):
        text = 'Error: bad request from provider\n' + TWO_LINES
        out = types.SimpleNamespace(stdout='', stderr=text)
        for words in (fc.reason_of(text), scout.why_not(out), runner.shape(MODEL, text.splitlines(True))['said']):
            self.assertEqual(words, 'bad request from provider')

    def test_an_info_line_is_never_the_reason(self):
        self.assertNotIn('no limit set', fc.reason_of(BLOCK + CHATTER))

    def test_a_key_in_the_logged_line_stays_hidden(self):
        key = 'sk-' + 'abcdefgh12345678'  # made up, and in two pieces so no scan takes it for a real one
        self.assertEqual(fc.reason_of(log_line(f'refused key {key}') + BLOCK), 'refused key [removed]')

    def test_a_timeout_with_nothing_logged_still_reads_no_reply(self):
        with tempfile.TemporaryDirectory() as folder:
            entry = fc.record_failure(MODEL, '', 'timeout', path=os.path.join(folder, 'checks'))
        self.assertEqual((entry['state'], entry['error']), ('busy', 'no reply'))


if __name__ == '__main__':
    unittest.main()
