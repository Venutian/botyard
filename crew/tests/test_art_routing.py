#!/usr/bin/env python3
"""Codex is kept for the art bot: an owner's studio is audited, previewed and fixed by setup-bots.py --art-routing, a seed or a
fallback change cannot give Codex back to an ordinary bot, and the art bot says honestly that it cannot generate a 3D mesh."""
import importlib.util
import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, os.path.join(HERE, '..'))
sys.path.insert(0, HERE)
import art_routing  # noqa: E402
import crew_set  # noqa: E402
from test_bots_as_files import Studio, read_json  # noqa: E402

spec = importlib.util.spec_from_file_location('fallback_art', os.path.join(HERE, '..', 'fallback.py'))
fb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fb)

PROJECT = 'Hidden Project'


class Owner(Studio):
    """A studio of the owner's own: four ordinary bots that all have Codex today."""

    def own(self, name, content):
        path = f'{self.crew}/bots/{name}'
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'w') as f:
            f.write(content if isinstance(content, str) else json.dumps(content))

    def setUp(self):
        super().setUp()
        self.own('crew.json', {'studio': 'Home', 'lead': 'boss', 'bots': ['boss', 'checker', 'maker', 'scout']})
        common = {'reportsTo': 'boss', 'mayNot': ['push']}
        self.own('boss.json', {'name': 'Boss', 'role': 'lead', 'ai': 'codex', 'model': 'gpt-6.1-sol',
                               'fallbacks': {'gemini': {}, 'claude': {'model': 'claude-sonnet-5-5'}}, 'mayNot': ['push', 'commit']})
        self.own('checker.json', {'name': 'Checker', 'role': 'checker', 'ai': 'free', **common, 'freeOnly': [PROJECT],
                                  'fallbacks': {'codex': {'for': 'checks'}, 'gemini': {'for': 'checks'}, 'claude': {'for': 'checks'}}})
        self.own('maker.json', {'name': 'Maker', 'role': 'builder', 'ai': 'free', **common,
                                'fallbacks': {'codex': {'for': 'builds'}, 'claude': {'for': 'backup'}}})
        self.own('scout.json', {'name': 'Scout', 'role': 'researcher', 'ai': 'codex', 'model': 'gpt-6-luna', **common})
        for slug in ('boss', 'checker', 'maker', 'scout'):
            self.own(f'{slug}.md', 'You are {{name}}.\n\n{{shared: footer}}\n')
        self.load()

    def apply(self):
        change = art_routing.plan(self.files, (PROJECT,))
        if change['crew'] is not None:
            self.own('crew.json', change['crew'])
        for slug, over in change['bots'].items():
            self.own(f'{slug}.json', over)
        for slug, text in change['texts'].items():
            self.own(f'{slug}.md', text)
        self.load()
        return change


class Audit(Owner):
    def test_codex_on_ordinary_roles_is_found_and_the_missing_art_bot_too(self):
        text = '\n'.join(art_routing.findings(self.files, (PROJECT,)))
        for name in ('Boss', 'Checker', 'Maker', 'Scout'):
            self.assertIn(f'{name}: Codex is assigned', text)
        self.assertIn('no art bot', text)
        self.assertIn('codexPolicy', text)

    def test_the_audit_changes_nothing(self):
        before = {n: open(f'{self.crew}/bots/{n}').read() for n in os.listdir(f'{self.crew}/bots')}
        art_routing.findings(self.files, (PROJECT,))
        art_routing.plan(self.files, (PROJECT,))
        self.assertEqual(before, {n: open(f'{self.crew}/bots/{n}').read() for n in os.listdir(f'{self.crew}/bots')})


class Apply(Owner):
    def test_after_apply_the_crew_is_clean_and_codex_is_the_art_bots_alone(self):
        self.apply()
        self.assertEqual(art_routing.findings(self.files, (PROJECT,)), [])
        on_codex = [self.files.spec(s)['name'] for s in self.files.slugs()
                    if 'codex' in [self.files.spec(s)['ai'], *self.files.spec(s)['fallbacks']]]
        self.assertEqual(on_codex, ['Codex Artist'])

    def test_the_lead_keeps_claude_and_gemini_routing(self):
        self.apply()
        boss = self.files.spec('boss')
        self.assertEqual(boss['ai'], 'gemini', 'its first non-Codex fallback')
        self.assertEqual(list(boss['fallbacks']), ['claude'])
        self.assertEqual(self.files.spec('boss')['fallbacks']['claude']['model'], 'claude-sonnet-5-5')
        self.assertEqual(self.files.spec('scout')['ai'], 'claude')

    def test_checks_fall_back_free_then_gemini_then_claude_and_a_hidden_project_is_free_only(self):
        self.apply()
        self.assertEqual(self.files.check_order('checker'), ['free', 'gemini', 'claude'])
        never = fb.checker_never(self.files.spec('checker'), PROJECT)
        self.assertEqual(set(never), {'codex', 'gemini', 'claude'})
        self.assertEqual(fb.checker_never(self.files.spec('checker'), 'Other'), ())

    def test_the_free_builder_has_no_codex_lane_or_backup(self):
        self.apply()
        self.assertNotIn('codex', self.files.build_lanes('maker') + self.files.backups('maker') + self.files.lanes('maker'))
        self.assertEqual(self.files.build_lanes('maker'), [])
        self.assertEqual(self.files.backups('maker'), ['claude'])

    def test_a_codex_lane_agent_is_listed_to_pause(self):
        self.assertEqual(art_routing.plan(self.files)['lanes'], ['Checker on Codex', 'Maker on Codex'])

    def test_applying_twice_changes_nothing_more(self):
        self.apply()
        again = art_routing.plan(self.files, (PROJECT,))
        self.assertEqual((again['crew'], again['bots'], again['texts'], again['lanes'], again['notes']), (None, {}, {}, [], []))


class ReseedingAndFallback(Owner):
    def setUp(self):
        super().setUp()
        self.apply()
        self.m.signed_in = lambda ai: True

    def test_an_engine_copy_still_on_codex_is_not_written_back_into_the_owners_file(self):
        self.m.main()
        boss_before = read_json(f'{self.crew}/bots/boss.json')
        agent = self.engine.agents['id-boss']
        agent.update({'adapterType': 'codex_local', 'adapterConfig': {**agent['adapterConfig'], 'model': 'gpt-6.1-sol'}})
        self.m.main()
        self.assertEqual(read_json(f'{self.crew}/bots/boss.json'), boss_before)
        self.assertNotEqual(self.engine.agents['id-boss']['adapterType'], 'codex_local')

    def test_the_art_bot_is_seeded_on_codex_and_nobody_else_is(self):
        self.m.main()
        types = {a['name']: a['adapterType'] for a in self.engine.agents.values() if a['name'] in self.files.crew['bots'] or True}
        self.assertEqual({n for n, t in types.items() if t == 'codex_local'}, {'Codex Artist'})

    def test_a_file_that_gives_codex_back_is_not_followed(self):
        over = self.files.overlay('checker')
        over['fallbacks']['codex'] = {'for': 'checks'}
        self.own('checker.json', over)
        self.own('maker.json', {**self.files.overlay('maker'), 'fallbacks': {'codex': {'for': 'builds'}}})
        self.load()
        self.assertEqual(self.files.check_order('checker'), ['free', 'gemini', 'claude'])
        self.assertEqual(self.files.build_lanes('maker'), [])
        self.m.main()
        self.assertNotIn('Checker on Codex', {a['name'] for a in self.engine.agents.values()})

    def test_an_ordinary_bot_set_to_codex_is_refused_not_seeded(self):
        self.own('boss.json', {**self.files.overlay('boss'), 'ai': 'codex'})
        self.load()
        with self.assertRaises(crew_set.CodexReserved):
            self.files.build('boss')
        self.m.main()
        self.assertNotIn('Boss', {a['name'] for a in self.engine.agents.values()})

    def test_a_change_of_where_thinkers_think_leaves_the_art_bot_where_it_is(self):
        self.m.main()
        art = self.engine.agents['id-codex-artist']
        self.m.move_thinkers('gemini', back=1)
        self.assertEqual(art['adapterType'], 'codex_local')
        self.assertEqual(self.m.ai_now('art-codex'), 'codex')

    def test_the_art_bot_cannot_be_moved_to_another_ai(self):
        with self.assertRaises(crew_set.CodexReserved):
            self.files.build('art-codex', 'gemini')
        with self.assertRaises(crew_set.CodexReserved):
            self.files.build('art-codex', 'claude')
        self.own('art-codex.json', {**self.files.overlay('art-codex'), 'fallbacks': {'claude': {}}})
        self.load()
        self.assertEqual(self.files.spec('art-codex')['fallbacks'], {})


class ArtBot(Owner):
    def test_the_art_bot_is_codex_backed_art_only_with_no_fallback(self):
        self.apply()
        art = self.files.spec(art_routing.ART_SLUG)
        self.assertEqual((art['ai'], art['role'], art['artOnly'], art['fallbacks']), ('codex', 'artist', True, {}))
        self.assertEqual(crew_set.ROLES['artist'], 'engineer')
        self.assertEqual(read_json(os.path.join(art_routing.TEMPLATE, 'art-codex.json')), art_routing.template('json'))

    def test_only_proven_work_is_advertised_and_a_generated_mesh_is_reported_missing(self):
        art = art_routing.template('json')
        cap = art_routing.capabilities(art)
        self.assertEqual(cap['can'], ['raster-image', 'vector-svg', '3d-code'])
        self.assertIn('mesh-3d', cap['cannot'])
        self.assertIn('no native mesh generation', cap['cannot']['mesh-3d'])
        for kind in ('raster-image', 'vector-svg', '3d-code'):
            self.assertEqual(art_routing.accepts(art, kind), (True, ''))
        ok, why = art_routing.accepts(art, 'mesh-3d')
        self.assertFalse(ok)
        self.assertIn('only by code', why)
        self.assertFalse(art_routing.accepts(art, 'video')[0])

    def test_a_claim_of_mesh_capability_is_a_fault(self):
        self.apply()
        self.own('art-codex.json', {**self.files.overlay('art-codex'), 'capabilities': ['raster-image', 'mesh-3d']})
        self.load()
        self.assertIn('advertises mesh-3d', '\n'.join(art_routing.findings(self.files)))
        self.assertEqual(art_routing.capabilities(self.files.spec('art-codex'))['can'], ['raster-image'])

    def test_the_brief_never_names_the_art_bot_as_a_general_worker(self):
        text = art_routing.template('md')
        self.assertIn('no mesh generator', text)
        self.assertIn('nothing else', text)

    def test_a_paused_codex_lane_in_the_engine_is_no_fault(self):
        agents = [{'name': 'Maker on Codex', 'adapterType': 'codex_local', 'status': 'paused'},
                  {'name': 'Checker on Codex', 'adapterType': 'codex_local', 'status': 'idle'},
                  {'name': 'Codex Artist', 'adapterType': 'codex_local', 'status': 'idle'},
                  {'name': 'Boss', 'adapterType': 'claude_local', 'status': 'running'}]
        self.assertEqual(art_routing.live_findings(agents, {'Codex Artist'}), ['live engine: Checker on Codex runs on Codex'])
        self.assertEqual(art_routing.live_findings(agents[:1] + agents[2:], {'Codex Artist'}), [])

    def test_the_art_bot_off_codex_is_a_fault(self):
        self.apply()
        self.own('art-codex.json', {**self.files.overlay('art-codex'), 'ai': 'claude'})
        self.load()
        self.assertIn('not Codex', '\n'.join(art_routing.findings(self.files)))


class Command(Owner):
    """setup-bots.py --art-routing: audit and dry write nothing and send nothing but reads."""

    def snapshot(self):
        return {os.path.join(d, f): open(os.path.join(d, f)).read() for d, _, fs in os.walk(self.crew) for f in fs}

    def run_mode(self, mode):
        import io
        from contextlib import redirect_stdout
        out = io.StringIO()
        with redirect_stdout(out):
            code = self.m.art_routing_command(mode, (PROJECT,))
        return code, out.getvalue()

    def test_audit_reports_faults_and_exits_one_without_writing(self):
        before = self.snapshot()
        code, out = self.run_mode('audit')
        self.assertEqual(code, 1)
        self.assertIn('FAULT Boss: Codex is assigned', out)
        self.assertEqual(before, self.snapshot())
        self.assertEqual([m for m, *_ in self.engine.sent if m != 'GET'], [])

    def test_dry_shows_the_changes_and_mutates_nothing(self):
        before = self.snapshot()
        code, out = self.run_mode('dry')
        self.assertEqual(code, 0)
        self.assertIn('would: crew.json: codexPolicy = art-only', out)
        self.assertIn('would pause Codex lane Checker on Codex', out)
        self.assertIn('nothing written, nothing sent', out)
        self.assertEqual(before, self.snapshot())
        self.assertEqual([m for m, *_ in self.engine.sent if m != 'GET'], [])
        self.assertEqual(self.engine.agents, {})

    def test_apply_changes_nothing_when_the_seed_record_cannot_be_written(self):
        # A folder where the new record is filled before it takes the old one's place: writing it fails.
        os.makedirs(self.m.seeded_file() + '.tmp')
        before = self.snapshot()
        with self.assertRaises(self.m.RecordUnwritable):
            self.run_mode('apply')
        self.assertEqual(before, self.snapshot())
        self.assertEqual([m for m, *_ in self.engine.sent if m != 'GET'], [])

    def test_apply_makes_the_crew_clean_and_a_later_audit_exits_zero(self):
        self.m.signed_in = lambda ai: True
        code, out = self.run_mode('apply')
        self.assertEqual(code, 0, out)
        self.m.use(crew_set.CrewSet(places=self.places, own=f'{self.crew}/bots'))
        code, out = self.run_mode('audit')
        self.assertEqual(code, 0, out)
        self.assertIn('Codex routing: right', out)
        self.assertIn('cannot: mesh-3d', out)



class LooksWork(unittest.TestCase):
    def test_the_lead_sends_looks_to_the_art_bot_or_the_strongest_builder_and_never_to_a_free_model(self):
        # Art made on a free or light model, and judged by a checker that cannot see it, is what a yard must not ship.
        text = open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'bots', 'lead.md'), encoding='utf8').read()
        line = next(l for l in text.splitlines() if l.startswith('- Work that changes how something looks'))
        self.assertIn('the art bot', line)
        self.assertIn('{{bot: senior-builder}}', line)
        self.assertIn('never to a free or light model', line)
        self.assertIn('{{bot: reviewer}} from a render or screenshot', line)
        self.assertIn('never by the bot that made it', line)

if __name__ == '__main__':
    unittest.main()
