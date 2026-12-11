"""What is kept is measured, old run logs are compressed and then removed, the store is backed up, and nothing of an open job is
touched. retention.py works on a demo yard (a temporary home); nothing of this computer is read or changed."""
import gzip
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..'))
import retention  # noqa: E402

NOW = time.time()
BOT = 'bot-1'
RUNS = {  # run id -> (run status, job, days old)
    '00000000-0000-0000-0000-000000000001': ('succeeded', 'done-job', 2),
    '00000000-0000-0000-0000-000000000002': ('succeeded', 'done-job', 20),
    '00000000-0000-0000-0000-000000000003': ('failed', 'done-job', 100),
    '00000000-0000-0000-0000-000000000004': ('succeeded', 'open-job', 100),
    '00000000-0000-0000-0000-000000000005': ('running', 'done-job', 100),
    '00000000-0000-0000-0000-000000000006': ('succeeded', None, 20),
}
GONE = '00000000-0000-0000-0000-000000000099'   # a log whose run the store no longer has


class Yard(unittest.TestCase):
    def setUp(self):
        self.home = os.path.realpath(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.home, True)
        db = sqlite3.connect(os.path.join(self.home, 'studio.db'))
        db.executescript('CREATE TABLE jobs (id TEXT, status TEXT); CREATE TABLE runs (id TEXT, status TEXT, job_id TEXT, raw TEXT); CREATE TABLE agents (id TEXT, name TEXT);')
        db.executemany('INSERT INTO jobs VALUES (?, ?)', [('done-job', 'done'), ('open-job', 'in_review')])
        db.executemany('INSERT INTO runs VALUES (?, ?, ?, ?)', [(run, status, job, 'x' * 500) for run, (status, job, _) in RUNS.items()])
        db.execute('INSERT INTO agents VALUES (?, ?)', (BOT, 'Builder'))
        db.commit()
        db.close()
        for run, (_, _, days) in {**RUNS, GONE: ('', None, 100)}.items():
            self.log(run, days)
            folder = os.path.join(self.home, 'runs', run)
            os.makedirs(folder)
            self.aged(self.write(os.path.join(folder, 'prompt.txt'), 'do it'), days)
            self.aged(folder, days)
        self.aged(self.write(os.path.join(self.home, 'run-logs', 'timetable', 'janitor.log'), 'old'), 400)

    def write(self, path, text):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'w') as f:
            f.write(text)
        return path

    def aged(self, path, days):
        os.utime(path, (NOW - days * 86400, NOW - days * 86400))
        return path

    def log_file(self, run):
        return os.path.join(self.home, 'run-logs', 'studio', BOT, f'{run}.ndjson')

    def log(self, run, days):
        text = ''.join(json.dumps({'ts': '2026-01-01T00:00:00Z', 'stream': 'stdout', 'chunk': f'line {n} of {run}\n'}) + '\n' for n in range(200))
        return self.aged(self.write(self.log_file(run), text), days)

    def plan(self, **over):
        rules = retention.rules(self.home)
        for part, values in over.items():
            rules[part].update(values)
        return retention.plan(self.home, NOW, rules)

    def run_of(self, items):
        return sorted(int(x['run'][-2:]) for x in items)


class Measures(Yard):
    def test_the_plan_names_what_goes_and_spares_open_work(self):
        p = self.plan()
        self.assertEqual(self.run_of(p['compress']), [2, 6])           # 14 to 90 days, closed
        self.assertEqual(self.run_of(p['removeLogs']), [3, 99])        # over 90 days: a closed job, and a run nobody knows
        self.assertEqual(self.run_of(p['removeRunFolders']), [3, 99])
        self.assertEqual(sum(1 for x in p['logs'] if x['open']), 2)   # the open job's, and the run still going
        self.assertTrue(p['backupDue'])
        self.assertEqual(p['frees']['logs'], sum(x['size'] for x in p['removeLogs']))

    def test_the_report_changes_nothing_and_says_it_all(self):
        before = sorted(os.listdir(os.path.dirname(self.log_file('x'))))
        text = '\n'.join(retention.lines(self.plan()))
        self.assertEqual(sorted(os.listdir(os.path.dirname(self.log_file('x')))), before)
        self.assertFalse(os.path.exists(retention.backup_dir(self.home)))
        for said in ('Run logs: 7 files', 'Builder', 'over 90 days', 'Run folders: 7', 'never been backed up', 'compress 2 run logs', 'remove 2 run logs'):
            self.assertIn(said, text)

    def test_the_store_is_sized_by_table(self):
        store = self.plan()['store']
        self.assertTrue(store['readable'])
        if store['tables']:   # a SQLite built without dbstat leaves them out
            self.assertIn('runs', [t['name'] for t in store['tables']])

    def test_kept_work_is_listed_and_goes_only_when_asked(self):
        kept = os.path.join(self.home, 'crew', 'prune-kept', 'game', 'JOB-1-old')
        self.aged(self.write(os.path.join(kept, 'tracked.patch'), 'p' * 1000), 50)
        self.aged(kept, 50)
        self.assertEqual(len(self.plan()['kept']), 1)
        self.assertEqual(self.plan()['removeKept'], [])
        p = self.plan(keptWork={'removeAfterDays': 30})
        self.assertEqual(len(p['removeKept']), 1)
        retention.apply(p, say=lambda *_: None)
        self.assertFalse(os.path.exists(kept))

    def test_an_owner_rule_overrides_one_value_only(self):
        self.write(os.path.join(self.home, 'config', 'retention.json'), json.dumps({'runLogs': {'removeAfterDays': 30, 'nonsense': 1, 'compressAfterDays': -4}, 'other': 3}))
        rules = retention.rules(self.home)
        self.assertEqual(rules['runLogs'], {'compressAfterDays': 14, 'removeAfterDays': 30})
        self.assertEqual(rules['storeBackup']['keep'], 3)


class ThePass(Yard):
    def test_old_logs_are_compressed_whole_and_the_oldest_removed(self):
        with open(self.log_file('00000000-0000-0000-0000-000000000002')) as f:
            text = f.read()
        retention.apply(self.plan(), say=lambda *_: None)
        left = sorted(os.listdir(os.path.dirname(self.log_file('x'))))
        self.assertEqual([n[-9 if n.endswith('.ndjson') else -12:] for n in left],
                         ['01.ndjson', '02.ndjson.gz', '04.ndjson', '05.ndjson', '06.ndjson.gz'])
        packed = self.log_file('00000000-0000-0000-0000-000000000002') + '.gz'
        with gzip.open(packed, 'rt') as f:
            self.assertEqual(f.read(), text)
        self.assertAlmostEqual(os.path.getmtime(packed), NOW - 20 * 86400, delta=2)   # its age is still its age
        self.assertEqual(sorted(n[-2:] for n in os.listdir(os.path.join(self.home, 'runs'))), ['01', '02', '04', '05', '06'])
        self.assertTrue(os.path.exists(os.path.join(self.home, 'run-logs', 'timetable', 'janitor.log')))
        # A second pass finds nothing left to do to the logs.
        again = self.plan()
        self.assertEqual((again['compress'], again['removeLogs'], again['removeRunFolders']), ([], [], []))

    def test_a_compressed_log_is_removed_when_its_time_comes(self):
        retention.apply(self.plan(), say=lambda *_: None)
        self.aged(self.log_file('00000000-0000-0000-0000-000000000002') + '.gz', 95)
        self.assertEqual(self.run_of(self.plan()['removeLogs']), [2])

    def test_nothing_is_touched_when_the_store_cannot_be_read(self):
        with open(os.path.join(self.home, 'studio.db'), 'w') as f:
            f.write('not a database at all, ' * 200)
        p = self.plan()
        self.assertFalse(p['storeKnown'])
        retention.apply(p, say=lambda *_: None)
        self.assertEqual(len(os.listdir(os.path.dirname(self.log_file('x')))), 7)
        self.assertEqual(len(os.listdir(os.path.join(self.home, 'runs'))), 7)

    def test_the_store_backup_opens_and_only_the_newest_are_kept(self):
        made = []
        for n in range(4):
            p = retention.plan(self.home, NOW + n * 86400, retention.rules(self.home))
            self.assertTrue(p['backupDue'])
            retention.apply(p, say=lambda *_: None)
            newest = sorted(os.listdir(retention.backup_dir(self.home)))[-1]
            os.utime(os.path.join(retention.backup_dir(self.home), newest), (NOW + n * 86400, NOW + n * 86400))
            made.append(newest)
        self.assertEqual(sorted(os.listdir(retention.backup_dir(self.home))), made[1:])
        plain = os.path.join(self.home, 'restored.db')
        with gzip.open(os.path.join(retention.backup_dir(self.home), made[-1]), 'rb') as src, open(plain, 'wb') as dst:
            shutil.copyfileobj(src, dst)
        restored = sqlite3.connect(plain)
        self.addCleanup(restored.close)
        self.assertEqual(restored.execute('SELECT COUNT(*) FROM runs').fetchone()[0], len(RUNS))
        # A backup made a moment ago is not made again.
        self.assertFalse(retention.plan(self.home, NOW + 3 * 86400 + 60, retention.rules(self.home))['backupDue'])

    def test_a_copy_of_the_store_made_by_hand_is_listed_and_left(self):
        own = self.write(os.path.join(self.home, 'studio.db.before-something'), 'mine')
        p = self.plan()
        self.assertEqual([os.path.basename(c['path']) for c in p['store']['copies']], ['studio.db.before-something'])
        retention.apply(p, say=lambda *_: None)
        self.assertTrue(os.path.exists(own))

    def test_the_timetable_runs_the_pass_daily(self):
        with open(os.path.join(HERE, '..', 'timetable.json'), encoding='utf8') as f:
            job = next(j for j in json.load(f)['jobs'] if j['name'] == 'retention')
        self.assertEqual(job['command'][-2:], ['{scripts}/retention.py', '--apply'])
        self.assertTrue(job['on'] and job['at'] and job['catchUp'])


if __name__ == '__main__':
    unittest.main()
