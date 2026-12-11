"""findings.py: a check's finding blocks only with its proof (a failing test, or the command and what it printed);
a FAIL with no proven item is read as notes; the direction rule per pairing; and the ledger that counts each
pairing's checks, blocks, fails read as notes, and blocks later overturned."""
import json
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



class MadeUpFails(unittest.TestCase):
    """59 invented FAIL verdicts in the shapes a crew writes on its checks, rulings and scored reviews: the lengths, the
    sections, and the kinds of proof (a failing test, a command and its output, an exit code, a count, a search, a
    screenshot, a fault in how the work stands) are spread as in a live yard, with made-up products and codes. Each is
    a block: none is read as notes, as a check or as the step that wrote it. Opinions with no proof still are."""

    @classmethod
    def setUpClass(cls):
        with open(os.path.join(CREW, 'tests', 'fixtures', 'fail-verdicts.json'), encoding='utf8') as f:
            cls.docs = json.load(f)

    @staticmethod
    def as_verdict(body):
        return body if findings.VERDICT.search(body) else body + '\nVERDICT: FAIL'

    def test_no_made_up_fail_is_read_as_notes(self):
        self.assertEqual(len(self.docs), 59)
        self.assertEqual({d['kind'] for d in self.docs}, {'check', 'ruling', 'score'})
        for d in self.docs:
            text = self.as_verdict(d['body'])
            self.assertEqual(findings.read(text, d['kind']).effective, 'fail', d['title'])
            self.assertEqual(findings.read(text).effective, 'fail', f"as a check: {d['title']}")

    def test_a_ruling_or_a_scored_review_is_never_read_as_notes(self):
        for kind in ('ruling', 'score', 'review'):
            found = findings.read('Below the bar on feel.\nVERDICT: FAIL', kind)
            self.assertEqual(found.effective, 'fail', kind)
            self.assertIn('never read as notes', found.keep)
        self.assertEqual(findings.kind_of('Lamp · Ruling (round 2)'), 'ruling')
        self.assertEqual(findings.kind_of('Lamp · Scored review'), 'score')
        self.assertEqual(findings.kind_of('Score LH-3: lamp'), 'score')
        self.assertEqual(findings.kind_of('Review LH-3: lamp'), 'review')
        self.assertEqual(findings.kind_of('Check LH-3: lamp'), 'check')

    def test_a_fault_in_how_the_work_stands_blocks_without_a_reproduction(self):
        for said in ('The branch has no commits ahead of main, so there is nothing to land.',
                     'The build was cancelled, nothing built.',
                     'It conflicts with main and cannot land.',
                     'The round ran on the wrong base: cut from main without round 1\'s work.',
                     'The commit is not rebased on main.',
                     'The zip file is missing from the build.'):
            self.assertEqual(findings.effective(f'{said}\nVERDICT: FAIL'), 'fail', said)

    def test_a_tool_that_exited_with_a_code_a_search_or_a_measure_is_proof(self):
        for said in ("The build's ui-check exits 1 on the touch target check.",
                     'grep of docs/ at this commit finds no such section.',
                     'The build holds only 229 of 807 voice takes.',
                     'I measured 3 matches on each live page.',
                     'The hero is blurry on the screenshot at 375 px.'):
            self.assertEqual(findings.effective(f'BLOCKING\n1. {said}\nVERDICT: FAIL'), 'fail', said)

    def test_opinions_with_no_proof_are_still_notes(self):
        for said in ('I think the save code may not handle a full disk.',
                     'The naming looks off and could confuse a reader.',
                     'This feels slow to me and should be faster.',
                     'The layout could be cleaner.'):
            self.assertEqual(findings.effective(f'BLOCKING\n1. {said}\nVERDICT: FAIL'), 'notes', said)


if __name__ == '__main__':
    unittest.main()
