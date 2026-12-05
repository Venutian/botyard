"""token-trim.py: RTK shortens only commands that read and change nothing, so no rewrite slips past a deny rule."""
import importlib.util
import io
import json
import os
import unittest

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
spec = importlib.util.spec_from_file_location('token_trim', os.path.join(CREW, 'token-trim.py'))
trim = importlib.util.module_from_spec(spec)
spec.loader.exec_module(trim)


class MayTrim(unittest.TestCase):
    def test_read_only_commands_and_chains_of_them(self):
        for c in ('git status', 'git log --oneline -5 | head', 'cd /x && git diff', 'cat a.py', 'grep -rn foo . 2>/dev/null',
                  'python3 -m pytest -q tests 2>&1 | tail -5', 'cargo test', 'find . -name "*.py"', 'ls -la; wc -l a'):
            self.assertTrue(trim.may_trim(c), c)

    def test_anything_that_writes_or_hides_a_command_is_left_as_written(self):
        for c in ('git push origin main', 'git status && git push', 'git branch -D x', 'git commit -m "x"', 'rm -rf x',
                  'git diff | git apply', 'git diff > p.patch', 'find . -delete', 'find . -exec rm {} ;', 'pytest $(ls)',
                  'cat `ls`', 'X=1 git status', 'git status &', 'cat < secret', 'npm publish', 'git diff --output=p',
                  'git log | xargs rm', 'cat <<EOF\nx\nEOF', ''):
            self.assertFalse(trim.may_trim(c), c)


def event(command):
    return json.dumps({'tool_name': 'Bash', 'tool_input': {'command': command}})


class Run:
    def __init__(self, answer):
        self.answer, self.called = answer, 0

    def __call__(self, args, **kw):
        self.called += 1
        return type('R', (), {'stdout': json.dumps({'hookSpecificOutput': {'updatedInput': {'command': self.answer}}})})()


class Main(unittest.TestCase):
    def answer(self, command, rewritten, tool='/bin/rtk'):
        out, run = io.StringIO(), Run(rewritten)
        trim.main(io.StringIO(event(command)), out, run, lambda: tool)
        return out.getvalue(), run.called

    def test_a_read_only_command_gets_rtks_answer(self):
        out, called = self.answer('git status', 'rtk git status')
        self.assertEqual(json.loads(out)['hookSpecificOutput']['updatedInput']['command'], 'rtk git status')

    def test_a_writing_command_never_reaches_rtk(self):
        self.assertEqual(self.answer('git push', 'rtk git push'), ('', 0))

    def test_an_answer_that_changes_the_command_line_is_dropped(self):
        self.assertEqual(self.answer('git status', 'rtk git status && rm -rf x')[0], '')
        self.assertEqual(self.answer('git status', 'git push')[0], '')

    def test_without_rtk_or_switched_off_nothing(self):
        self.assertEqual(self.answer('git status', 'rtk git status', tool=None), ('', 0))
        os.environ['BOTYARD_TOKEN_TRIM'] = 'off'
        try:
            self.assertEqual(self.answer('git status', 'rtk git status'), ('', 0))
        finally:
            del os.environ['BOTYARD_TOKEN_TRIM']


if __name__ == '__main__':
    unittest.main()
