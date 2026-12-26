"""A free model is judged on its own answer. Without --title, OpenCode asks a small model of its own choice to name the
session, and probe() read that model's refusal as the asked model's: the whole provider rested six hours."""
import importlib.util
import os
import stat
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('free_runner_own_answer', os.path.join(HERE, '..', 'free-runner.py'))
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)

# Stands in for OpenCode: it makes the title call only when the run is given no title, and logs what that model said.
TITLE_REFUSED = '''#!/bin/sh
titled=
for a in "$@"; do case "$a" in --title|--title=*) titled=1 ;; esac; done
if [ -z "$titled" ]; then
  echo 'level=ERROR modelID=other/title-model small=true agent=title error="balance is too low"' >&2
  sleep 1
fi
echo pong
'''
OWN_REFUSED = '''#!/bin/sh
echo 'level=ERROR modelID=acme/one agent=build error="balance is too low"' >&2
exit 1
'''


class OwnAnswer(unittest.TestCase):
    def ask(self, script):
        with tempfile.TemporaryDirectory() as folder:
            tool = os.path.join(folder, 'opencode')
            with open(tool, 'w') as f:
                f.write(script)
            os.chmod(tool, os.stat(tool).st_mode | stat.S_IXUSR)
            return runner.probe(tool, 'acme/one', timeout=20)

    def test_a_refused_title_call_is_not_read_as_the_asked_models_refusal(self):
        self.assertEqual(self.ask(TITLE_REFUSED), 'ok')

    def test_the_asked_models_own_refusal_still_counts(self):
        self.assertEqual(self.ask(OWN_REFUSED), 'out')
        self.assertIn('balance is too low', runner.SAID['acme/one'])


if __name__ == '__main__':
    unittest.main()
