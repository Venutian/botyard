"""Each bot sees only its own skills of the PC's: a Claude bot through its own settings, an OpenCode bot
through its own config, and every skill on the PC is in the Library's index with who has it or why not."""
import importlib.util
import json
import os
import re
import subprocess
import tempfile
import unittest

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
spec = importlib.util.spec_from_file_location('skill_sets', os.path.join(CREW, 'skill_sets.py'))
sets = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sets)

SKILLS = [
    {'name': 'qa', 'kind': 'user', 'dir': '/s/qa', 'plugin': None},
    {'name': 'roblox-ui', 'kind': 'user', 'dir': '/s/roblox-ui', 'plugin': None},
    {'name': 'botyard', 'kind': 'user', 'dir': '/s/botyard', 'plugin': None},
    {'name': 'seo-audit', 'kind': 'plugin', 'dir': '/p/seo/skills/seo-audit', 'plugin': 'claude-seo@m'},
    {'name': 'frontend-design', 'kind': 'plugin', 'dir': '/p/fd/skills/frontend-design', 'plugin': 'frontend-design@o'},
]


class SkillSets(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old = sets.OUT, sets.INDEX
        sets.OUT, sets.INDEX = self.tmp.name, os.path.join(self.tmp.name, 'skills-index.json')

    def tearDown(self):
        sets.OUT, sets.INDEX = self.old
        self.tmp.cleanup()

    def test_a_claude_bot_keeps_the_crew_hooks_and_sees_only_its_set(self):
        env = sets.write_for('Builder', 'claude_local', SKILLS, want={'qa', 'botyard', 'frontend-design'})
        settings = json.load(open(env['BOTYARD_BOT_SETTINGS']['value']))
        self.assertIn('PreToolUse', settings['hooks'])
        self.assertEqual(settings['skillOverrides'], {'roblox-ui': 'off'})
        self.assertEqual(settings['enabledPlugins'], {'claude-seo@m': False, 'frontend-design@o': True})

    def test_a_lean_start_has_only_the_bots_own_skills_and_tools(self):
        skill = os.path.join(self.tmp.name, 'pc', 'qa')
        os.makedirs(skill)
        skills = [{**SKILLS[0], 'dir': skill}, *SKILLS[1:], {'name': 'house-rules', 'kind': 'project', 'dir': '/r/house-rules', 'plugin': None}]
        env = sets.write_for('Builder', 'claude_local', skills, want={'qa'})
        self.assertNotIn('BOTYARD_LEAN', env)   # made for every bot, switched on by its file
        top = env['BOTYARD_LEAN_DIR']['value']
        self.assertEqual(os.listdir(f'{top}/.claude/skills'), ['qa'])
        full, lean = json.load(open(env['BOTYARD_BOT_SETTINGS']['value'])), json.load(open(f'{top}/builder.claude.json'))
        self.assertEqual(lean['hooks'], full['hooks'])   # the same guards
        self.assertLessEqual(set((full.get('permissions') or {}).get('deny') or []), set(lean['permissions']['deny']))
        self.assertEqual(lean['attribution'], {'commit': '', 'pr': ''})   # the owner's own file said so; this start does not read it
        self.assertEqual(lean['enabledPlugins'], {})
        self.assertEqual(lean['skillOverrides']['house-rules'], 'off')
        self.assertNotIn('Workflow', env['BOTYARD_LEAN_TOOLS']['value'])
        self.assertIn('ToolSearch', env['BOTYARD_LEAN_TOOLS']['value'])   # or a connected service's tools are all sent at the start
        # On, with its own tools, and a skill taken off it is gone the next time.
        env = sets.write_for('Builder', 'claude_local', skills, want=set(), lean=True, tools=['Bash', 'Read'])
        self.assertEqual((env['BOTYARD_LEAN']['value'], env['BOTYARD_LEAN_TOOLS']['value']), ('1', 'Bash,Read,ToolSearch'))
        self.assertEqual(os.listdir(f'{top}/.claude/skills'), [])

    def test_the_launcher_starts_lean_only_when_it_is_on(self):
        env = sets.write_for('Builder', 'claude_local', SKILLS, want={'botyard'}, lean=True)
        home = os.path.join(self.tmp.name, 'home')
        os.makedirs(home)
        shown = os.path.join(self.tmp.name, 'claude')
        with open(shown, 'w') as f:
            f.write('#!/bin/sh\nfor a in "$@"; do echo "$a"; done; echo "MEMORY=$CLAUDE_CODE_DISABLE_AUTO_MEMORY"\n')
        os.chmod(shown, 0o755)
        base = {'PATH': os.environ['PATH'], 'HOME': home, 'BOTYARD_HOME': home, 'BOTYARD_CLAUDE': shown, 'BOTYARD_CONNECTORS': 'off',
                **{k: v['value'] for k, v in env.items()}}
        run = lambda more: subprocess.run(['sh', os.path.join(CREW, 'claude-bot.sh'), '--print'], env={**base, **more}, capture_output=True, text=True).stdout.split('\n')
        on, off = run({}), run({'BOTYARD_LEAN': '0'})
        top = env['BOTYARD_LEAN_DIR']['value']
        self.assertEqual(on[on.index('--setting-sources') + 1], 'project')
        self.assertEqual(on[on.index('--add-dir') + 1], top)
        self.assertEqual(on[on.index('--settings') + 1], f'{top}/builder.claude.json')
        self.assertIn('MEMORY=1', on)
        self.assertIn('--print', on)
        self.assertNotIn('--setting-sources', off)
        self.assertEqual(off[off.index('--settings') + 1], env['BOTYARD_BOT_SETTINGS']['value'])

    def test_with_rtk_installed_a_claude_bot_gets_the_trim_hook_after_its_guards(self):
        was = sets.trim_tool
        try:
            sets.trim_tool = lambda: '/usr/bin/rtk'
            hooks = json.load(open(sets.write_for('Builder', 'claude_local', SKILLS, want={'qa'})['BOTYARD_BOT_SETTINGS']['value']))['hooks']['PreToolUse']
            self.assertEqual(hooks[-1], sets.TRIM_HOOK)
            self.assertGreater(len(hooks), 1)
            sets.trim_tool = lambda: None
            hooks = json.load(open(sets.write_for('Builder', 'claude_local', SKILLS, want={'qa'})['BOTYARD_BOT_SETTINGS']['value']))['hooks']['PreToolUse']
            self.assertNotIn(sets.TRIM_HOOK, hooks)
        finally:
            sets.trim_tool = was

    def test_an_opencode_bot_is_denied_all_but_its_set_and_finds_its_plugin_skills(self):
        env = sets.write_for('Scout', 'opencode_local', SKILLS, want={'qa', 'seo-audit'})
        config = json.load(open(env['OPENCODE_CONFIG']['value']))
        self.assertEqual(config['permission']['skill']['*'], 'deny')
        self.assertEqual(config['permission']['skill']['seo-audit'], 'allow')
        self.assertNotIn('roblox-ui', config['permission']['skill'])
        self.assertEqual(config['skills']['paths'], ['/p/seo/skills'])

    def test_other_engines_and_bots_without_a_set_are_left_alone(self):
        self.assertEqual(sets.write_for('Builder', 'gemini_local', SKILLS, want={'qa'}), {})
        sets.sets = lambda: {}
        # A bot with no list sees every skill (nothing is switched off) and still gets the settings that keep what no bot may touch closed.
        env = sets.write_for('Clerk', 'claude_local', SKILLS)
        settings = json.load(open(env['BOTYARD_BOT_SETTINGS']['value']))
        self.assertNotIn('skillOverrides', settings)
        self.assertIn('PreToolUse', settings['hooks'])
        config = json.load(open(sets.write_for('Clerk', 'opencode_local', SKILLS)['OPENCODE_CONFIG']['value']))
        self.assertNotIn('skill', config['permission'])
        self.assertIn('external_directory', config['permission'])

    def test_the_index_says_who_has_each_skill_or_why_nobody_does(self):
        given = {'Builder': {'qa', 'botyard'}, 'Checker': {'botyard'}}
        sets.left_out = lambda: [(re.compile('^roblox-'), 'No project of ours is on this engine.')]
        rows = {r['name']: r for r in sets.write_index(SKILLS, given)}
        self.assertEqual(rows['botyard']['bots'], ['Builder', 'Checker'])
        self.assertTrue(rows['botyard']['everyBot'])
        self.assertEqual(rows['roblox-ui']['bots'], [])
        self.assertIn('engine', rows['roblox-ui']['leftOut'])
        self.assertEqual(rows['qa']['id'], sets.write_index(SKILLS, given)[0]['id'])
        self.assertTrue(os.path.exists(sets.INDEX))

    def test_every_name_in_a_set_is_a_skill_on_this_pc(self):
        # Fixed skills and sets, so the answer never depends on the PC's skill folders or the studio's live bot files.
        given = {'Builder': {'qa', 'botyard', 'frontend-design'}, 'Scout': {'seo-audit'}}
        self.assertEqual(sets.check(SKILLS, given), {})
        given['Scout'] = {'seo-audit', 'renamed-away'}
        self.assertEqual(sets.check(SKILLS, given), {'Scout': ['renamed-away']})


if __name__ == '__main__':
    unittest.main()
