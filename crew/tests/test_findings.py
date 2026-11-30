"""findings.py: a check's finding blocks only with its proof (a failing test, or the command and what it printed);
a FAIL with no proven item is read as notes; the direction rule per pairing; and the ledger that counts each
pairing's checks, blocks, fails read as notes, and blocks later overturned."""
import os
import sys
import tempfile
import unittest

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
sys.path.insert(0, CREW)
import findings  # noqa: E402

PROVEN_RUN = """BLOCKING
1. Saving a game with an empty name crashes.
   RUN: python3 -m game.save --name ""
   GOT: Traceback (most recent call last): ValueError: empty name

NOTES
1. The button could be larger.

VERDICT: FAIL"""

PROVEN_TEST = """## Blocking
1. tests/test_save.py::test_empty_name FAILED: AssertionError: expected a refusal, got a crash

VERDICT: FAIL"""

FENCED = """BLOCKING
- The page is blank on a phone:
```
$ node tools/shot.mjs --width 390
error: #app has no children
```
VERDICT: FAIL"""

UNPROVEN = """BLOCKING
1. I think the save code may not handle a full disk.
2. The naming looks off and could confuse a reader.

NOTES
- none

VERDICT: FAIL"""


class FindingsTest(unittest.TestCase):
    def test_a_fail_whose_items_carry_a_command_and_its_output_blocks(self):
        found = findings.read(PROVEN_RUN)
        self.assertEqual((found.verdict, found.effective), ('fail', 'fail'))
        self.assertEqual(len(found.blocking), 1)
        self.assertEqual(len(found.notes), 1)

    def test_a_failing_test_named_with_its_failure_is_proof(self):
        self.assertEqual(findings.effective(PROVEN_TEST), 'fail')

    def test_a_fenced_block_with_the_command_and_its_output_is_proof(self):
        self.assertEqual(findings.effective(FENCED), 'fail')

    def test_a_fail_with_no_proven_item_is_read_as_notes(self):
        found = findings.read(UNPROVEN)
        self.assertEqual(found.effective, 'notes')
        self.assertTrue(found.demoted)
        self.assertEqual(len(found.unproven), 2)
        self.assertIn('notes', found.why())

    def test_only_the_proven_items_block_when_some_carry_proof(self):
        text = PROVEN_RUN.replace('NOTES', '2. It feels slow.\n\nNOTES')
        found = findings.read(text)
        self.assertEqual(found.effective, 'fail')
        self.assertEqual((len(found.proven), len(found.unproven)), (1, 1))
        self.assertIn('did not', found.why())

    def test_a_fail_with_no_blocking_heading_is_judged_on_its_whole_text(self):
        self.assertEqual(findings.effective('It does not work for me.\nVERDICT: FAIL'), 'notes')
        self.assertEqual(findings.effective('Ran `npm test` -> 3 failed, test/save.test.mjs\nVERDICT: FAIL'), 'fail')

    def test_saying_the_tests_fail_without_the_runner_output_is_a_note(self):
        self.assertEqual(findings.effective('BLOCKING\n1. The tests fail and there is an Error: somewhere.\nVERDICT: FAIL'), 'notes')

    def test_a_pass_stays_a_pass_and_no_verdict_line_is_unfinished(self):
        self.assertEqual(findings.effective('BLOCKING\nnone\nVERDICT: PASS'), 'pass')
        self.assertIsNone(findings.effective('BLOCKING\n1. broken'))
        self.assertIsNone(findings.effective(''))

    def test_the_last_verdict_line_counts(self):
        self.assertEqual(findings.effective(PROVEN_RUN + '\n\nOn a second look it holds.\nVERDICT: PASS'), 'pass')

    def test_a_line_that_starts_with_note_is_not_a_heading(self):
        text = "BLOCKING\n1. The save fails.\nNote that I ran it:\n   RUN: python3 save.py\n   GOT: exit code 2\nVERDICT: FAIL"
        self.assertEqual(findings.effective(text), 'fail')

    def test_families(self):
        self.assertEqual(findings.family('claude_local', 'claude-sonnet-4'), 'claude')
        self.assertEqual(findings.family('codex_local', 'gpt-5'), 'codex')
        self.assertEqual(findings.family('opencode_local', 'openrouter/qwen-coder', lambda m: 'qwen'), 'free:qwen')
        self.assertEqual(findings.family('opencode_local', 'qwen/qwen3-coder'), 'free:qwen')
        self.assertEqual(findings.family('', 'claude-opus'), 'claude')

    def test_the_direction_rule(self):
        across = findings.direction('claude', 'free:qwen')
        self.assertEqual(across['pair'], 'claude>free:qwen')
        self.assertTrue(across['blocks_need_proof'])
        self.assertFalse(across['claude_check_before_merge'])
        self.assertIn('reproduced', across['says'])
        back = findings.direction('codex', 'claude')
        self.assertTrue(back['claude_check_before_merge'])
        self.assertFalse(findings.direction('claude', 'claude')['claude_check_before_merge'])

    def test_the_ledger_counts_each_event_once_per_pairing(self):
        with tempfile.TemporaryDirectory() as tmp:
            book = findings.Ledger(os.path.join(tmp, 'pairs.json'))
            pair = findings.direction('claude', 'free:qwen')['pair']
            book.verdict(pair, findings.read(PROVEN_RUN), 'c1')
            book.verdict(pair, findings.read(PROVEN_RUN), 'c1')
            book.verdict(pair, findings.read(UNPROVEN), 'c2')
            book.verdict(pair, findings.read('VERDICT: PASS'), 'c3')
            self.assertTrue(book.overturned(pair, 'c1'))
            self.assertFalse(book.overturned(pair, 'c1'))
            row = book.rows()[0]
            self.assertEqual({k: row[k] for k in findings.FIELDS}, {'checks': 3, 'passes': 2, 'blocks': 1, 'demoted': 1, 'overturned': 1})
            self.assertEqual(row['falseShare'], 1.0)

    def test_a_block_is_overturned_when_the_same_commit_passes_next(self):
        self.assertTrue(findings.false_block('abc1234def', 'abc1234', 'pass'))
        self.assertTrue(findings.false_block('abc1234', 'abc1234', 'notes'))
        self.assertFalse(findings.false_block('abc1234', 'fff0000', 'pass'))
        self.assertFalse(findings.false_block('abc1234', 'abc1234', 'fail'))

    def test_the_checker_ask_names_the_proof_and_forbids_changes(self):
        self.assertIn('Do not change the work', findings.ASK)
        self.assertIn('RUN:', findings.ASK)
        self.assertIn('VERDICT: PASS', findings.ASK)


if __name__ == '__main__':
    unittest.main()
