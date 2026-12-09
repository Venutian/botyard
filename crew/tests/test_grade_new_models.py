"""A free model with no benchmark grade is asked about once; a graded one, or one recorded as having no published
score, is never asked about again."""
import importlib.util
import os
import unittest

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
spec = importlib.util.spec_from_file_location('grade_new', os.path.join(CREW, 'grade-new-models.py'))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)

TABLE = {'models': [{'match': ['glm-5.3-flash'], 'grade': '+Sonnet'}], 'no_published_score': ['LongCat 2.5']}


class GradeNew(unittest.TestCase):
    def test_only_models_with_no_grade_and_not_asked_yet_are_listed(self):
        models = ['hyperbolic/glm-5.3-flash', 'opencode/longcat-2.5-free', 'omniroute/brand-new-coder:free', 'opencode/asked-before-free']
        self.assertEqual(g.ungraded(models, TABLE, {'opencode/asked-before-free': 1}), ['omniroute/brand-new-coder:free'])

    def test_the_brief_names_each_model_and_the_file(self):
        text = g.brief(['x/new-model'])
        self.assertIn('- x/new-model', text)
        self.assertIn('model-grades.json', text)

    def test_a_broken_grade_table_is_reported_not_a_crash(self):
        import io, tempfile, contextlib
        with tempfile.TemporaryDirectory() as d:
            bad = os.path.join(d, 'model-grades.json')
            open(bad, 'w').write('{"models": [\n{"a": 1},\n  oops: 2\n}')
            old = g.GRADES
            g.GRADES = bad
            out = io.StringIO()
            try:
                with contextlib.redirect_stdout(out):
                    code = g.main(['--dry'])
            finally:
                g.GRADES = old
        self.assertEqual(code, 1)
        self.assertIn('cannot read the grade table', out.getvalue())
        self.assertIn('not valid JSON', out.getvalue())


    def test_the_committed_grade_table_is_valid_json_with_whole_rows(self):
        """The table is edited by hand by a bot (a trailing comma once stopped the hourly check for days); landing it bad fails here."""
        table = g.load_json(g.GRADES)
        self.assertTrue(table['models'])
        for row in table['models']:
            for key in ('name', 'match', 'grade'):
                self.assertIn(key, row, row)
            self.assertIsInstance(row['match'], list)

    def test_a_free_list_that_cannot_be_read_is_reported_not_a_crash(self):
        import io, contextlib

        class Broken:
            def free_list(self):
                raise ValueError('Expecting property name enclosed in double quotes: line 22 column 1 (char 1044)')
        old = g._bots
        g._bots = Broken
        out = io.StringIO()
        try:
            with contextlib.redirect_stdout(out):
                code = g.main(['--dry'])
        finally:
            g._bots = old
        self.assertEqual(code, 1)
        self.assertIn('cannot list the free models', out.getvalue())


if __name__ == '__main__':
    unittest.main()
