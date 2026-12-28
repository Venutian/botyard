#!/usr/bin/env python3
"""OpenCode names a new session with a call to another model unless it is given a title. That call spends free
allowance (two requests when it is refused), so every command the crew's own checks build carries a title."""
import importlib.util
import os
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


fb = load('fallback_asks', 'fallback.py')
scout = load('free_scout_asks', 'free-scout.py')
BOTS = types.SimpleNamespace(OPENCODE='opencode')
from records_apart import setUpModule, tearDownModule  # noqa: E402,F401


class OneWordAsks(unittest.TestCase):
    def commands(self, module, ask, said):
        asked = []

        def run(cmd, **_):
            asked.append(cmd)
            return types.SimpleNamespace(stdout=said, stderr='', returncode=0)

        with mock.patch.object(module.subprocess, 'run', run):
            ask()
        return asked

    def assert_titled(self, command, message):
        self.assertIn('--title', command)
        self.assertFalse(command[command.index('--title') + 1].startswith('-'), command)
        self.assertEqual(command[command.index('-m') + 1], 'x/m')
        self.assertEqual(command[-1], message)

    def test_the_fallbacks_free_check(self):
        with mock.patch.object(fb, 'FREE_OK', os.path.join(CREW, 'no-such-file')):
            asked = self.commands(fb, lambda: fb.free_works(BOTS, 'x/m'), 'nothing')
        self.assertEqual(len(asked), 1)
        self.assert_titled(asked[0], 'Reply with exactly: pong')

    def test_an_ask_that_timed_out_or_said_something_else_is_written_down(self):
        def silent(cmd, **_):
            raise fb.subprocess.TimeoutExpired(cmd, 30)

        def odd(cmd, **_):
            return types.SimpleNamespace(stdout='the zebra is out', stderr='> build banner', returncode=0)

        with tempfile.TemporaryDirectory() as d, mock.patch.object(fb.free_checks, 'FILE', os.path.join(d, 'free-checks.json')), \
                mock.patch.object(fb, 'FREE_OK', os.path.join(d, 'free-ok.json')):
            for run, want in ((silent, ('busy', 'no reply')), (odd, ('check_failed', 'the zebra is out'))):
                with mock.patch.object(fb.subprocess, 'run', run):
                    self.assertFalse(fb.free_works(BOTS, 'x/m'))
                got = fb.free_checks.read()['models']['x/m']
                self.assertEqual((got['state'], got['error']), want)

    def test_the_scouts_first_word_and_its_coding_test(self):
        asked = self.commands(scout, lambda: scout.test(BOTS, 'x/m'), 'pong')
        self.assertEqual(len(asked), 2)
        self.assert_titled(asked[0], 'Reply with exactly: pong')
        self.assert_titled(asked[1], scout.TASK)


if __name__ == '__main__':
    unittest.main()
