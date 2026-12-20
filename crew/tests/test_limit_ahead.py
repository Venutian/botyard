#!/usr/bin/env python3
"""A paid bot moves to its backup before its limit runs out, not after a run is refused (limit_ahead.py, fallback.py
move_ahead). What a run needs comes from that bot's own runs, so a bot with small runs keeps using the last part of a
window. Within 30 minutes of the reset it waits instead. A backup can have its own backup, and a move never loops.
Each move is one plain line on the bot's open jobs; a bot with no backup left waits, written on the bot for the engine.
No AI tool and no key: a stand-in engine and an empty home in a temp folder."""
import importlib.util
import json
import os
import sys
import tempfile
import unittest
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.realpath(__file__))
CREW = os.path.join(HERE, '..')
sys.path.insert(0, CREW)
import crew_set  # noqa: E402
import limit_ahead as la  # noqa: E402

NOW = 1795000000
HOUR = 3600


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(CREW, file))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def read(path):
    with open(path) as f:
        return json.load(f)


def iso(t):
    return datetime.fromtimestamp(t, tz=timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def run(cost, at, model='claude-sonnet-5-5'):
    return {'createdAt': iso(at), 'finishedAt': iso(at + 600), 'status': 'succeeded', 'usageJson': {'model': model, 'costUsd': cost}}


def week(used, resets, seen=NOW - 60):
    return [{'name': 'seven_day', 'used': used, 'resets': resets, 'minutes': 7 * 24 * 60, 'seen': seen}]


# Lead's runs cost 5 each, Reviewer's 1: 100 in the window in all, for 97 % of it, so a Lead run takes about 4.9 %
# of the week and a Reviewer run about 1 %. 3 % is left.
LEAD_RUNS = [run(5.0, NOW - 3 * 24 * HOUR + i * HOUR) for i in range(5)]
REVIEWER_RUNS = [run(1.0, NOW - 6 * 24 * HOUR + i * HOUR) for i in range(75)]
EVERY = LEAD_RUNS + REVIEWER_RUNS


class Plan(unittest.TestCase):
    def test_the_own_ai_is_kept_while_it_covers_the_run(self):
        got = la.plan(['claude', 'gemini'], {'claude': {'covers': True}, 'gemini': {'covers': True}}, NOW)
        self.assertEqual(got['ai'], 'claude')

    def test_a_low_ai_far_from_its_reset_moves_the_bot_to_its_backup(self):
        got = la.plan(['claude', 'gemini'], {'claude': {'covers': False, 'until': NOW + 3 * HOUR}, 'gemini': {'covers': True}}, NOW)
        self.assertEqual(got['ai'], 'gemini')

    def test_within_30_minutes_of_the_reset_the_bot_waits_instead_of_moving(self):
        got = la.plan(['claude', 'gemini'], {'claude': {'covers': False, 'until': NOW + 20 * 60}, 'gemini': {'covers': True}}, NOW)
        self.assertEqual((got.get('wait'), got.get('ai')), (NOW + 20 * 60, 'claude'))

    def test_a_backup_that_is_low_too_hands_on_to_its_own_backup(self):
        states = {'codex': {'covers': False, 'until': NOW + 5 * HOUR}, 'gemini': {'covers': False, 'until': NOW + 2 * HOUR},
                  'claude': {'covers': True}}
        self.assertEqual(la.plan(['codex', 'gemini', 'claude'], states, NOW)['ai'], 'claude')

    def test_nothing_with_room_is_out_until_the_first_reset(self):
        states = {'codex': {'covers': False, 'until': NOW + 5 * HOUR, 'why': 'Codex is out of its limit'},
                  'gemini': {'covers': False, 'until': NOW + 2 * HOUR}}
        got = la.plan(['codex', 'gemini'], states, NOW)
        self.assertEqual((got.get('out'), got.get('why')), (NOW + 2 * HOUR, 'Codex is out of its limit'))

    def test_a_chain_that_names_an_ai_twice_is_walked_once(self):
        states = {'claude': {'covers': False, 'until': NOW + 5 * HOUR}, 'gemini': {'covers': False, 'until': NOW + 4 * HOUR}}
        got = la.plan(['claude', 'gemini', 'claude', 'gemini'], states, NOW)
        self.assertEqual([ai for ai, _u, _w in got['short']], ['claude', 'gemini'])
        self.assertIn('out', got)

    def test_a_bot_already_past_a_low_ai_is_not_held_for_its_near_reset(self):
        states = {'claude': {'covers': False, 'until': NOW + 10 * 60}, 'gemini': {'covers': True}}
        self.assertEqual(la.plan(['claude', 'gemini'], states, NOW, on='gemini')['ai'], 'gemini')

    def test_a_bot_goes_back_up_only_after_the_ai_it_left_has_reset(self):
        self.assertEqual(la.settle(['claude', 'gemini'], 'gemini', 'claude', NOW + HOUR, NOW), 'gemini')
        self.assertEqual(la.settle(['claude', 'gemini'], 'gemini', 'claude', NOW - 1, NOW), 'claude')


class WhatARunNeeds(unittest.TestCase):
    def test_a_bot_with_big_runs_is_short_where_a_bot_with_small_runs_is_not(self):
        lead = la.ai_state('claude', week(0.97, NOW + 3 * HOUR), EVERY, LEAD_RUNS, NOW)
        reviewer = la.ai_state('claude', week(0.97, NOW + 3 * HOUR), EVERY, REVIEWER_RUNS, NOW)
        self.assertFalse(lead['covers'])
        self.assertEqual(lead['until'], NOW + 3 * HOUR)
        self.assertTrue(reviewer['covers'], 'the last 3 % is used by the bot whose runs fit in it')

    def test_the_last_part_of_a_window_is_not_stranded_by_a_flat_ten_percent(self):
        # 8 % left: a flat 10 % rule would move every bot; Lead's runs take about 4.9 %, so it stays.
        self.assertTrue(la.ai_state('claude', week(0.92, NOW + 3 * HOUR), EVERY, LEAD_RUNS, NOW)['covers'])

    def test_what_was_used_since_the_reading_counts_against_what_is_left(self):
        since = [run(5.0, NOW - 50 * 60) for _ in range(2)]   # two Lead runs ended after the reading, about 9.7 %
        state = la.ai_state('claude', week(0.80, NOW + 3 * HOUR, seen=NOW - HOUR), EVERY + since, LEAD_RUNS, NOW)
        self.assertTrue(state['covers'])
        state = la.ai_state('claude', week(0.90, NOW + 3 * HOUR, seen=NOW - HOUR), EVERY + since, LEAD_RUNS, NOW)
        self.assertFalse(state['covers'])

    def test_a_run_that_began_before_the_reading_is_not_counted_again(self):
        # The reading was taken as two big runs ended: they are in its 24 %. Their cost lands seconds after the reading,
        # which must not read as a whole week used (the bot would wait a week, and no run would refresh the reading).
        big = [{'createdAt': iso(NOW - 3 * 60), 'finishedAt': iso(NOW - 50), 'status': 'succeeded',
                'usageJson': {'model': 'claude-sonnet-5-5', 'costUsd': 400.0}} for _ in range(2)]
        reading = week(0.24, NOW + 3 * HOUR, seen=NOW - 60)
        self.assertTrue(la.ai_state('claude', reading, EVERY + big, LEAD_RUNS, NOW)['covers'])
        # The engine's own sums put that cost after the reading too: still not counted twice.
        def totals(start, end):
            return sum(la.weight('claude', r) for r in EVERY + big if start <= la.stamp(r['finishedAt']) + 30 <= end)
        self.assertTrue(la.ai_state('claude', reading, EVERY + big, LEAD_RUNS, NOW, totals=totals)['covers'])

    def test_a_window_that_has_reset_covers_again(self):
        self.assertTrue(la.ai_state('claude', week(0.99, NOW - 1), EVERY, LEAD_RUNS, NOW)['covers'])

    def test_no_reading_means_nothing_is_known_so_the_bot_stays(self):
        self.assertTrue(la.ai_state('claude', None, EVERY, LEAD_RUNS, NOW)['covers'])

    def test_antigravity_with_every_model_used_up_is_out_until_its_reset(self):
        got = la.ai_state('gemini', None, room=(False, NOW + HOUR), now=NOW)
        self.assertEqual((got['covers'], got['until']), (False, NOW + HOUR))

    def test_the_lines_a_person_reads_are_plain(self):
        line = la.moved_line('codex', 'gemini', NOW + 3 * HOUR, NOW)
        self.assertRegex(line, r'^Codex was low on its limit, so this job moved to Gemini until \d\d:\d\d\.$')
        self.assertEqual(la.back_line('codex'), 'Codex has room again, so this job is back on Codex.')
        self.assertRegex(la.out_line(NOW + HOUR, NOW), r'^Out of its limit\. Runs again at \d\d:\d\d\.$')
        for text in (line, la.back_line('codex'), la.out_line(NOW + HOUR, NOW), la.wait_line('claude', NOW + 600, NOW)):
            self.assertNotIn('\u2014', text)


def crew_folder(bots):
    """A made-up crew in a temp folder: {slug: settings}."""
    d = tempfile.mkdtemp()
    with open(f'{d}/crew.json', 'w') as f:
        json.dump({'studio': 'Lighthouse', 'lead': 'lead', 'bots': list(bots)}, f)
    for slug, spec in bots.items():
        with open(f'{d}/{slug}.json', 'w') as f:
            json.dump({'role': 'builder', 'look': {}, **spec}, f)
        with open(f'{d}/{slug}.md', 'w') as f:
            f.write(f"# {spec['name']}\n")
    return d


BOTS = {
    'lead': {'name': 'Lead', 'role': 'lead', 'ai': 'claude', 'model': 'claude-sonnet-5-5',
             'fallbacks': {'gemini': {'model': 'gemini-3.8-flash-high', 'for': 'backup'}, 'codex': {'for': 'backup'}}},
    'reviewer': {'name': 'Reviewer', 'role': 'reviewer', 'ai': 'claude', 'model': 'claude-sonnet-5-5',
                 'fallbacks': {'gemini': {'model': 'gemini-3.8-flash-high'}}},
    'builder': {'name': 'Builder', 'ai': 'codex', 'model': 'gpt-6.1-sol'},
}


class Chain(unittest.TestCase):
    def setUp(self):
        self.files = crew_set.CrewSet(repo_dir=crew_folder(BOTS), own='')

    def test_the_chain_is_the_own_ai_then_the_backups_in_the_files_order(self):
        self.assertEqual(self.files.chain('lead'), ['claude', 'gemini', 'codex'])

    def test_a_fallback_not_marked_backup_is_no_backup(self):
        self.assertEqual(self.files.chain('reviewer'), ['claude'])

    def test_a_codex_bot_with_no_backups_keeps_the_old_way(self):
        self.assertEqual(self.files.chain('builder'), ['codex', 'gemini', 'claude'])


class MoveAhead(unittest.TestCase):
    """fallback.move_ahead against a stand-in engine: it moves, notes the jobs, moves back, and holds a bot with no backup."""

    def setUp(self):
        self.home = tempfile.mkdtemp()
        self.env = {k: os.environ.get(k) for k in ('BOTYARD_HOME', 'HOME')}
        os.environ['BOTYARD_HOME'] = self.home
        self.fb = load('fallback_ahead', 'fallback.py')
        self.bots = load('setup_bots_ahead', 'setup-bots.py')
        self.files = crew_set.CrewSet(repo_dir=crew_folder(BOTS), own='')
        self.bots.use(self.files)
        self.bots.MOVES = self.fb.MOVES = f'{self.home}/limit-moves.json'
        self.bots.THINKER = f'{self.home}/thinker.json'
        self.fb.SWITCHES = f'{self.home}/fallback.log'
        self.fb.USED_UP = f'{self.home}/agy-used-up.json'
        self.bots.signed_in = lambda ai: True
        self.put = []
        self.bots.put = lambda bot, existing, boss, dry=False: self.put.append((bot['name'], bot['ai']))
        self.fb.setup = lambda: self.bots
        self.agents = [{'id': 'a-lead', 'name': 'Lead', 'adapterType': 'claude_local', 'status': 'idle', 'metadata': {}},
                       {'id': 'a-reviewer', 'name': 'Reviewer', 'adapterType': 'claude_local', 'status': 'idle', 'metadata': {}}]
        self.runs = {'a-lead': LEAD_RUNS, 'a-reviewer': REVIEWER_RUNS}
        self.jobs = {'a-lead': [{'id': 'j-lh-12', 'identifier': 'LH-12'}], 'a-reviewer': [{'id': 'j-lh-13', 'identifier': 'LH-13'}]}
        self.sent = []

    def tearDown(self):
        for k, v in self.env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def call(self, method, path, body=None):
        self.sent.append((method, path, body))
        if method == 'GET' and path.endswith('/agents'):
            return self.agents
        if '/costs/by-agent-model' in path:
            # The engine's sums: each bot's runs that ended in the span, Claude's at list price.
            span = [la.stamp(part.split('=')[1]) for part in path.split('?')[1].split('&')]
            return [{'agentId': agent, 'model': 'claude-sonnet-5-5',
                     'list': {'cents': 100 * sum(r['usageJson']['costUsd'] for r in runs if span[0] <= la.stamp(r['finishedAt']) <= span[1])}}
                    for agent, runs in self.runs.items()]
        if 'heartbeat-runs' in path:
            return self.runs[path.split('agentId=')[1].split('&')[0]]
        if '/issues?assigneeAgentId=' in path:
            return self.jobs[path.split('assigneeAgentId=')[1].split('&')[0]] if 'status=in_progress' in path else []
        return {}

    def comments(self):
        return [(p, b['body']) for m, p, b in self.sent if m == 'POST' and p.endswith('/comments')]

    def test_a_bot_low_on_its_limit_moves_to_its_backup_before_a_run_is_refused(self):
        self.fb.move_ahead(self.call, now=NOW, readings={'claude': week(0.97, NOW + 3 * HOUR)})
        self.assertEqual(self.put, [('Lead', 'gemini')])
        self.assertEqual(read(self.fb.MOVES)['Lead']['on'], 'gemini')
        [(path, body)] = self.comments()
        self.assertEqual(path, '/issues/j-lh-12/comments')
        self.assertRegex(body, r'^Claude was low on its limit, so this job moved to Gemini until \d\d:\d\d\.')
        self.assertNotIn('CHECK ENGINE', body)

    def test_a_bot_whose_runs_fit_in_what_is_left_stays_on_its_own_ai(self):
        self.fb.move_ahead(self.call, now=NOW, readings={'claude': week(0.97, NOW + 3 * HOUR)})
        self.assertNotIn(('Reviewer', 'gemini'), self.put)
        self.assertFalse([p for m, p, _b in self.sent if m == 'PATCH' and p == '/agents/a-reviewer'])

    def test_the_bot_moves_back_once_its_ai_has_reset_and_the_job_says_so(self):
        self.fb.move_ahead(self.call, now=NOW, readings={'claude': week(0.97, NOW + 3 * HOUR)})
        self.agents[0]['adapterType'] = 'gemini_local'
        self.sent.clear()
        self.fb.move_ahead(self.call, now=NOW + HOUR, readings={'claude': week(0.10, NOW + 3 * HOUR)})
        self.assertEqual(self.put, [('Lead', 'gemini')], 'not back before the reset, however the reading wobbles')
        self.fb.move_ahead(self.call, now=NOW + 3 * HOUR + 60, readings={'claude': week(0.97, NOW + 3 * HOUR)})
        self.assertEqual(self.put[-1], ('Lead', 'claude'))
        self.assertNotIn('Lead', read(self.fb.MOVES))
        self.assertEqual(self.comments()[-1][1].split('\n')[0], 'Claude has room again, so this job is back on Claude.')

    def test_a_backup_that_is_out_too_hands_on_to_the_next_and_never_back_to_the_first(self):
        with open(self.fb.USED_UP, 'w') as f:
            json.dump({m: NOW + 5 * HOUR for m in self.fb.ANTIGRAVITY}, f)
        self.fb.move_ahead(self.call, now=NOW, readings={'claude': week(0.97, NOW + 3 * HOUR)})
        self.assertEqual(self.put, [('Lead', 'codex')])
        self.assertRegex(self.comments()[0][1], r'^Claude was low on its limit, so this job moved to Codex')

    def test_within_30_minutes_of_the_reset_the_bot_waits_and_the_engine_is_told(self):
        self.fb.move_ahead(self.call, now=NOW, readings={'claude': week(0.97, NOW + 20 * 60)})
        self.assertEqual(self.put, [])
        [(path, body)] = [(p, b) for m, p, b in self.sent if m == 'PATCH']
        self.assertEqual(path, '/agents/a-lead')
        self.assertEqual((body['metadata']['limitWait']['kind'], body['metadata']['limitWait']['until']), ('wait', iso(NOW + 20 * 60)))

    def test_a_bot_with_no_backup_left_is_held_until_its_reset_and_freed_after(self):
        self.runs['a-reviewer'] = LEAD_RUNS   # big runs too: no room for them
        self.fb.move_ahead(self.call, now=NOW, readings={'claude': week(0.97, NOW + 3 * HOUR)})
        held = [b for m, p, b in self.sent if m == 'PATCH' and p == '/agents/a-reviewer']
        self.assertEqual(held[0]['metadata']['limitWait']['kind'], 'out')
        self.assertEqual(held[0]['metadata']['limitWait']['until'], iso(NOW + 3 * HOUR))
        self.agents[1]['metadata'] = held[0]['metadata']
        self.sent.clear()
        self.fb.move_ahead(self.call, now=NOW + 3 * HOUR + 60, readings={'claude': week(0.97, NOW + 3 * HOUR)})
        freed = [b for m, p, b in self.sent if m == 'PATCH' and p == '/agents/a-reviewer']
        self.assertEqual(freed, [{'metadata': {'limitWait': None}}])

    def test_a_dry_run_changes_nothing_and_says_what_it_would_move(self):
        lines = self.fb.move_ahead(self.call, now=NOW, dry=True, readings={'claude': week(0.97, NOW + 3 * HOUR)})
        self.assertTrue(any(line.startswith('Lead: Claude was low on its limit') for line in lines))
        self.assertEqual([m for m, _p, _b in self.sent if m != 'GET'], [])
        self.assertEqual(self.put, [])
        self.assertFalse(os.path.exists(self.fb.MOVES))


class CheckMoves(unittest.TestCase):
    def test_a_check_that_moves_says_so_in_a_plain_line(self):
        fb = load('fallback_check_line', 'fallback.py')
        line = fb.check_moved_line('free', {'ai': 'gemini', 'why': 'the free models are busy or resting', 'sameFamily': False})
        self.assertEqual(line, 'This check moved from the free models to Gemini because the free models are busy or resting.')
        self.assertNotIn('CHECK ENGINE', line)


if __name__ == '__main__':
    unittest.main()
