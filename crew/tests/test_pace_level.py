"""token-guard.py writes the pace in force for the engine's budgets: read from the yard's pace tool (`show --json`),
old names read as the new ones, and '' with no tool, so a yard without one has no pace and nothing is lifted."""
import importlib.util
import json
import os
import subprocess
import tempfile
import unittest

HERE = os.path.dirname(os.path.realpath(__file__))
spec = importlib.util.spec_from_file_location('token_guard_pace', os.path.join(HERE, '..', 'token-guard.py'))
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


class PaceLevel(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.tool = os.path.join(self.dir, 'pace-tool')
        with open(self.tool, 'w') as f:
            f.write('#!/bin/sh\n')
        os.chmod(self.tool, 0o755)
        self.settings = os.path.join(self.dir, 'pc-load.json')

    def level(self, shown, tool=None):
        with open(self.settings, 'w') as f:
            json.dump({'tool': tool or self.tool}, f)
        ran = lambda cmd, **kw: subprocess.CompletedProcess(cmd, 0, stdout=json.dumps(shown))
        return guard.pace_level(self.settings, run=ran)

    def test_the_tools_now_is_the_pace(self):
        self.assertEqual(self.level({'day': 'run', 'night': 'sprint', 'now': 'sprint'}), 'sprint')
        self.assertEqual(self.level({'now': 'max'}), 'sprint', 'an old name reads as the new one')
        self.assertEqual(self.level({'now': 'Walk'}), 'walk')

    def test_no_tool_or_a_strange_answer_is_no_pace(self):
        self.assertEqual(guard.pace_level(os.path.join(self.dir, 'missing.json')), '')
        self.assertEqual(self.level({'now': 'warp'}), '')
        self.assertEqual(self.level({'now': 'run'}, tool='relative/tool'), '')


if __name__ == '__main__':
    unittest.main()
