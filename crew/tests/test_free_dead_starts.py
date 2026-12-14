#!/usr/bin/env python3
"""free-dead-starts.py counts free runs that began on a model with no success in the window. A pace hold is the pace's
own wait and never counts against a model; a model with even one success is not dead; old runs and other adapters are
left out. Each case below is a way the count could lie."""
import datetime
import importlib.util
import json
import os
import sqlite3
import tempfile
import unittest

HERE = os.path.dirname(os.path.realpath(__file__))
spec = importlib.util.spec_from_file_location('free_dead_starts', os.path.join(HERE, '..', 'free-dead-starts.py'))
fds = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fds)

NOW = datetime.datetime(2026, 12, 14, 12, 0, tzinfo=datetime.timezone.utc)
NONE = "No free model answers now: each one asked was busy or did not reply (1 asked). Free models come back"
HELD = 'Held by the free pace for 45 minutes (pacing the free allowance: 27 free starts today, 27 allowed)'


def store(rows):
    """A store with the two tables the script reads. rows: (adapter, days_ago, model, status, code, error)."""
    handle = tempfile.NamedTemporaryFile(suffix='.db', delete=False)
    handle.close()
    conn = sqlite3.connect(handle.name)
    conn.execute('create table agents (id text, adapter_type text)')
    conn.execute('create table runs (agent_id text, started_at text, status text, error_code text, error text, usage_json text)')
    conn.execute("insert into agents values ('free', 'opencode_local'), ('paid', 'claude_local')")
    for adapter, ago, model, status, code, error in rows:
        when = (NOW - datetime.timedelta(days=ago)).strftime('%Y-%m-%dT%H:%M:%S.000Z')
        conn.execute('insert into runs values (?, ?, ?, ?, ?, ?)',
                     ('free' if adapter == 'free' else 'paid', when, status, code, error, json.dumps({'model': model})))
    conn.commit()
    conn.close()
    return handle.name


def runs(model, n, status='failed', code='adapter_failed', error=NONE, ago=1, adapter='free'):
    return [(adapter, ago, model, status, code, error)] * n


class DeadStarts(unittest.TestCase):
    def measure(self, rows, **kw):
        path = store(rows)
        self.addCleanup(os.unlink, path)
        return fds.measure(db=path, days=7, now=NOW, **kw)

    def test_a_model_with_no_success_is_dead_and_its_runs_count(self):
        out = self.measure(runs('gonka/a', 4))
        self.assertEqual(out['dead'], ['gonka/a'])
        self.assertEqual(out['dead_runs'], 4)

    def test_one_success_makes_a_model_not_dead(self):
        out = self.measure(runs('nvidia/b', 5) + runs('nvidia/b', 1, status='succeeded', code=None, error=''))
        self.assertEqual(out['dead'], [])
        self.assertEqual(out['dead_runs'], 0)

    def test_pace_holds_are_not_the_models_fault(self):
        # 5 held + 2 failed = 2 real starts, below the 3 needed: not dead. 5 held + 3 failed = dead with 3, not 8.
        self.assertEqual(self.measure(runs('g/a', 5, code='pace_hold', error=HELD) + runs('g/a', 2))['dead'], [])
        out = self.measure(runs('g/a', 5, code='pace_hold', error=HELD) + runs('g/a', 3))
        self.assertEqual((out['dead'], out['dead_runs']), (['g/a'], 3))
        self.assertEqual(out['models']['g/a']['held'], 5)

    def test_old_runs_and_other_adapters_are_left_out(self):
        rows = runs('g/a', 4, ago=9) + runs('g/b', 4, adapter='paid')
        out = self.measure(rows)
        self.assertEqual((out['runs'], out['dead']), (0, []))

    def test_the_error_text_is_kept_folded(self):
        out = self.measure(runs('g/a', 2, error='No free model answers now (2 asked). x') + runs('g/a', 1, error='No free model answers now (3 asked). x'))
        self.assertEqual(out['models']['g/a']['errors'], [('No free model answers now (# asked). x', 3)])

    def test_render_names_the_model_and_the_count(self):
        text = fds.render(self.measure(runs('gonka/a', 4)))
        self.assertIn('4 began on 1 model(s) with no success', text)
        self.assertIn('gonka/a: 4 runs, 0 ok', text)


if __name__ == '__main__':
    unittest.main()
