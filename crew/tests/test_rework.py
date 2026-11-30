"""rework.py: per bot and per model, how much merged work reached main on the first try; a send-back on the job and a
fix job each count as a round trip, the work is credited to whoever built it first, and work not in main is not counted."""
import os
import sys
import time
import unittest

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
sys.path.insert(0, CREW)
import rework  # noqa: E402

NOW = time.time()
DAY = '2026-11-30T10:00:00Z'


def job(i, title, who='b1', status='done', at=DAY, project='p'):
    return {'id': i, 'title': title, 'assigneeAgentId': who, 'status': status, 'completedAt': at, 'createdAt': f'2026-11-30T0{i[-1]}:00:00Z', 'projectId': project}


class Rework(unittest.TestCase):
    def count(self, jobs, rounds=None, merged=None, models=None, since=0):
        return rework.tally(jobs, {'b1', 'b2'}, {'b1': 'Builder', 'b2': 'Senior Builder'},
                            lambda j: (rounds or {}).get(j['id'], 0), lambda j: (merged or {}).get(j['id'], True),
                            lambda j: (models or {}).get(j['id'], 'free-model'), since)

    def test_first_try_and_reworked_per_bot_and_model(self):
        jobs = [job('j1', 'Lamp: turns'), job('j2', 'Sea: waves'), job('j3', 'Sky: stars'),
                job('j4', 'Check LH-1: Lamp: turns', who='c1')]
        out = self.count(jobs, rounds={'j2': 2}, models={'j3': 'claude-sonnet'})
        self.assertEqual(out['bots']['Builder'], {'merged': 3, 'firstTry': 2, 'reworked': 1, 'roundTrips': 2, 'share': 0.67})
        self.assertEqual(out['models']['free-model']['reworked'], 1)
        self.assertEqual(out['models']['claude-sonnet']['firstTry'], 1)

    def test_a_fix_job_is_a_round_trip_credited_to_the_first_builder(self):
        jobs = [job('j1', 'Lamp: turns', status='done'), job('j2', 'Fix 1 of Lamp: turns', who='b2')]
        out = self.count(jobs, merged={'j1': False, 'j2': True})
        self.assertEqual(out['bots'], {'Builder': {'merged': 1, 'firstTry': 0, 'reworked': 1, 'roundTrips': 1, 'share': 0.0}})

    def test_a_tracks_newer_round_counts_too(self):
        out = self.count([job('j1', 'Lamp · Build'), job('j2', 'Lamp · Build (round 2)')])
        self.assertEqual(out['bots']['Builder']['reworked'], 1)

    def test_work_not_in_main_or_still_open_or_older_than_the_span_is_not_counted(self):
        jobs = [job('j1', 'Lamp: turns'), job('j2', 'Sea: waves', status='in_progress'), job('j3', 'Sky: stars', at='2026-01-01T00:00:00Z')]
        out = self.count(jobs, merged={'j1': False}, since=rework.stamp('2026-11-01T00:00:00Z'))
        self.assertEqual(out['bots'], {})

    def test_the_lines_are_plain(self):
        out = self.count([job('j1', 'Lamp: turns'), job('j2', 'Sea: waves')], rounds={'j2': 1})
        self.assertIn('bot Builder: 1 of 2 merged without rework, 1 after 1 round trip(s)', rework.lines(out))


if __name__ == '__main__':
    unittest.main()
