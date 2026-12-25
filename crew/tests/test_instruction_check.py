"""instruction-check.py finds instructions and settings that have gone stale, one line each, and nothing in the crew the repository ships."""
import importlib.util
import io
import json
import os
import sqlite3
import tempfile
import time
import unittest
from contextlib import redirect_stdout

CREW = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(CREW, file))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


check = load('instruction_check', 'instruction-check.py')
NOW = 1797000000  # 12 Dec 2026
DAY = 86400
BOSS_ID = '11111111-1111-4111-8111-111111111111'
MAKER_ID = '22222222-2222-4222-8222-222222222222'
GONE_ID = '33333333-3333-4333-8333-333333333333'


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf8') as f:
        f.write(text)
    return path


class YardCase(unittest.TestCase):
    """A small yard in a temporary home: two bots from files, a store, and whatever a test adds."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = os.path.join(self.tmp.name, 'yard')
        self.crew = os.path.join(self.home, 'crew')
        self.bots = os.path.join(self.crew, 'bots')
        self.env = {'HOME': self.tmp.name, 'BOTYARD_HOME': self.home, 'BOTYARD_PROJECTS': os.path.join(self.tmp.name, 'projects')}
        self.project = os.path.join(self.tmp.name, 'projects', 'shop')
        os.makedirs(self.project)
        write(os.path.join(self.project, 'AGENTS.md'), 'Run npm test before you report.\n')
        self.crew_file = {'studio': 'Lighthouse Works', 'lead': 'boss', 'bots': ['boss', 'maker'], 'retired': ['Clerk (stuck)'],
                          'renamed': {'Old Maker': 'Maker', 'Boss': 'Boss The First'}}
        self.settings = {'boss': {'name': 'Boss', 'role': 'lead', 'ai': 'claude', 'model': 'claude-opus-5-5', 'minutes': 45, 'turns': 100, 'skills': ['botyard']},
                         'maker': {'name': 'Maker', 'role': 'builder', 'ai': 'free', 'minutes': 120, 'atOnce': 2, 'skills': ['botyard']}}
        self.templates = {'boss': 'You are {{name}} at {{studio}}.\n\nGive each job to the right bot.\n', 'maker': 'You are {{name}} at {{studio}}.\n\nBuild what the job asks for.\n'}
        self.agents = {}
        self.projects = [{'id': 'p-shop', 'name': 'Shop', 'description': 'A shop.\nGOAL: it sells.\nDONE WHEN: a stranger can pay.', 'folders': [self.project]}]
        self.extra_agents = []

    def text_of(self, slug):
        return self.templates[slug].replace('{{name}}', self.settings[slug]['name']).replace('{{studio}}', 'Lighthouse Works')

    def yard(self, texts=None, **given):
        """Writes the files and the store as they stand, and reads them back as the check does."""
        write(os.path.join(self.bots, 'crew.json'), json.dumps(self.crew_file))
        for slug in self.settings:
            write(os.path.join(self.bots, f'{slug}.json'), json.dumps(self.settings[slug]))
            write(os.path.join(self.bots, f'{slug}.md'), self.templates[slug])
        db = os.path.join(self.home, 'studio.db')
        if os.path.exists(db):
            os.remove(db)
        store = sqlite3.connect(db)
        store.executescript('CREATE TABLE company (issue_prefix TEXT); CREATE TABLE agents (id TEXT, name TEXT, status TEXT, adapter_type TEXT, raw TEXT);'
                            'CREATE TABLE projects (id TEXT, name TEXT, description TEXT, archived_at TEXT, raw TEXT);'
                            'CREATE TABLE project_workspaces (project_id TEXT, cwd TEXT, is_primary INTEGER);')
        store.execute("INSERT INTO company VALUES ('LW')")
        for slug, uid in (('boss', BOSS_ID), ('maker', MAKER_ID)):
            s = self.settings[slug]
            file = write(os.path.join(self.crew, f'{slug}.md'), (texts or {}).get(slug, self.text_of(slug)))
            config = {'cwd': self.project, 'model': s.get('model'), 'timeoutSec': s['minutes'] * 60, 'instructionsFilePath': file,
                      **({'maxTurnsPerRun': s['turns']} if s.get('turns') else {}), **self.agents.get(slug, {})}
            raw = {'id': uid, 'name': s['name'], 'adapterConfig': config, 'runtimeConfig': {'heartbeat': {'maxConcurrentRuns': s.get('atOnce', 1)}}, **self.agents.get(slug + '.raw', {})}
            store.execute('INSERT INTO agents VALUES (?,?,?,?,?)', (uid, s['name'], 'idle', 'claude_local' if s['ai'] == 'claude' else 'opencode_local', json.dumps(raw)))
        for row in self.extra_agents:
            store.execute('INSERT INTO agents VALUES (?,?,?,?,?)', row)
        for p in self.projects:
            store.execute('INSERT INTO projects VALUES (?,?,?,?,?)', (p['id'], p['name'], p['description'], p.get('archived'), json.dumps({'code': p.get('code', '')})))
            for i, folder in enumerate(p['folders']):
                store.execute('INSERT INTO project_workspaces VALUES (?,?,?)', (p['id'], folder, 1 if i == 0 else 0))
        store.commit()
        store.close()
        base = {'env': self.env, 'now': NOW, 'skills': {'botyard', 'qa'}, 'code_words': {'cwd', 'model', 'timeoutSec', 'instructionsFilePath', 'maxTurnsPerRun', 'id', 'name', 'adapterConfig',
                                                                                         'runtimeConfig', 'heartbeat', 'maxConcurrentRuns', 'ai'}, 'commands': {'git', 'botyard-wait'}}
        return check.Yard(**{**base, **given})

    def found(self, texts=None, **given):
        return [str(f) for f in check.run(self.yard(texts, **given))['faults']]

    def kinds(self, lines):
        return sorted({line.split(':', 1)[0] for line in lines})


class Clean(YardCase):
    def test_a_yard_with_nothing_wrong_says_nothing(self):
        self.assertEqual(self.found(), [])

    def test_the_crew_the_repository_ships_has_no_fault(self):
        # Read as in anybody's yard: the texts name folders under the home folder, and this computer's own path may be long
        # or hold a job number (a test home inside a job's folder), which is not the texts' fault.
        env = {**{k: v for k, v in os.environ.items() if not k.startswith('BOTYARD_')}, 'HOME': '/home/you'}
        found = check.run(check.Yard(env, starter=True, now=time.time(), commands={'botyard-detach', 'botyard-wait', 'git'}))
        self.assertEqual([str(f) for f in found['faults']], [])
        self.assertEqual(len(found['sizes']), 8)


class Text(YardCase):
    def test_a_path_a_script_a_command_and_a_skill_that_are_not_here(self):
        self.templates['maker'] += ('Read /usr/share/no-such-folder/rules.md first.\nThen python3 no-such-script.py --all.\nRun botyard-nowhere tmp/a.done when it is long.\n'
                                    'Use the `no-such-skill` skill for screens.\n')
        found = self.found()
        self.assertEqual(self.kinds(found), ['missing'])
        for words in ('/usr/share/no-such-folder/rules.md', 'the script no-such-script.py', 'the command botyard-nowhere', 'the skill no-such-skill'):
            self.assertTrue(any(words in line for line in found), words)
        self.assertTrue(all('/crew/maker.md:' in line for line in found), 'each line names the written-out file and its line')
        self.assertIn('maker.md:4:', found[0])
        self.assertIn('(from ', found[0], 'and the file the line came from')

    def test_what_is_here_and_what_the_bot_keeps_itself_is_no_fault(self):
        write(os.path.join(self.crew, 'find.py'), '')
        self.templates['maker'] += (f'Read {self.project}/AGENTS.md first.\nThen python3 find.py.\nRun botyard-wait tmp/a.done when it is long.\nUse the `qa` skill.\n'
                                    f'Keep your notes in {self.crew}/maker-notes.md.\nCall GET /api/issues/ID for the job. A long-lived run-of-the-mill word is no command.\n')
        self.assertEqual(self.found(), [])

    def test_a_retired_or_renamed_bot_and_an_archived_project_are_named(self):
        self.projects.append({'id': 'p-old', 'name': 'Old Shop Site', 'description': 'GOAL: x. DONE WHEN: y.', 'folders': [], 'archived': '2026-11-01'})
        self.templates['boss'] += 'Ask Clerk for the books. Old Maker builds it. Boss The First decides, and Boss says so. The Old Shop Site is gone.\n'
        found = self.found()
        self.assertEqual(self.kinds(found), ['name'])
        self.assertEqual(len(found), 3)
        self.assertTrue(any('names Clerk, which is retired' in line for line in found))
        self.assertTrue(any('names Old Maker, which is now Maker' in line for line in found))
        self.assertTrue(any('names Old Shop Site, which is an archived project' in line for line in found))

    def test_an_id_of_a_bot_that_is_gone_is_named(self):
        self.templates['boss'] += '{{crew-ids}}\n'
        ids = f'CREW IDS, for assigneeAgentId: Boss {BOSS_ID}, Clerk {GONE_ID}'
        found = self.found({'boss': self.text_of('boss').replace('{{crew-ids}}', ids)})
        self.assertTrue(any('list bots that are not in the yard: Clerk' in line for line in found), found)
        self.assertTrue(any('leave out bots that are in the yard: Maker' in line for line in found), found)

    def test_an_id_in_the_text_that_is_no_bot_is_named_and_a_folder_named_like_one_is_not(self):
        loose = self.found({'maker': self.text_of('maker') + f'Give the job to {GONE_ID}.\n'})
        self.assertTrue(any(f'holds the id {GONE_ID}' in line for line in loose), loose)
        in_a_path = self.found({'maker': self.text_of('maker') + f'Keep notes in {self.home}/{GONE_ID}/notes and read /srv/{GONE_ID} first.\n'})
        self.assertFalse(any('holds the id' in line for line in in_a_path), in_a_path)

    def test_a_number_or_a_model_that_is_not_what_the_settings_say(self):
        self.templates['boss'] = ('You are {{name}}, a session on Sonnet at {{studio}}.\n\nYour run ends after 150 turns. It has a time limit of 90 minutes.\n'
                                  'Hand the hard work to claude-nobody-9.\nUse claude-fable-9-9 for it.\n')
        self.templates['maker'] += 'Two of you run at once, and at most three jobs of yours run at once.\n'
        found = self.found()
        self.assertEqual(self.kinds(found), ['differs'])
        for words in ('says "sonnet" of this bot; its settings say claude-opus-5-5', 'says 150 turns; its settings say 100 (maxTurnsPerRun)',
                      'says 90 minutes; its settings say 45 (timeoutSec)', 'names the model claude-fable-9-9; no bot\'s settings use it',
                      'says three at once; its settings say 2 (maxConcurrentRuns)'):
            self.assertTrue(any(words in line for line in found), f'{words}\n' + '\n'.join(found))
        self.assertEqual(len(found), 5, found)

    def test_what_the_text_says_of_another_model_is_held_to_the_bots_on_it(self):
        self.templates['maker'] += 'An Opus run is 300 turns or one hour.\n'
        found = self.found()
        self.assertTrue(any('a Opus run is 300 turns; the settings of the bots on Opus say 100' in line for line in found), found)
        self.assertTrue(any('a Opus run is 60 minutes; the settings of the bots on Opus say 45' in line for line in found), found)

    def test_what_the_text_says_of_another_model_is_not_held_to_the_bots_own_limits(self):
        self.templates['boss'] += 'An Opus run is 100 turns or 45 minutes.\n'
        self.settings['boss']['turns'] = 80
        self.settings['boss']['model'] = 'claude-sonnet-5-5'
        self.extra_agents.append(('66666666-6666-4666-8666-666666666666', 'Thinker', 'idle', 'claude_local',
                                  json.dumps({'adapterConfig': {'model': 'claude-opus-5-5', 'maxTurnsPerRun': 100, 'timeoutSec': 2700}})))
        self.assertEqual([f for f in self.found() if f.startswith('differs')], [])

    def test_a_written_out_file_that_is_no_longer_what_its_files_give(self):
        found = self.found({'maker': self.text_of('maker').replace('Build what', 'Never build what')})
        self.assertEqual(self.kinds(found), ['differs'])
        self.assertIn('the written-out file says', found[0])
        self.assertIn('Seed the bots again', found[0])

    def test_a_limit_changed_in_the_engine_shows_in_a_variable_the_text_was_filled_with(self):
        self.templates['boss'] += 'Your run is stopped after {{minutes}} minutes.\n'
        text = self.text_of('boss').replace('{{minutes}}', '45')
        self.assertEqual(self.found({'boss': text}), [])
        self.agents['boss'] = {'timeoutSec': 30 * 60}
        found = self.found({'boss': text})
        self.assertTrue(any('says 45 minutes; its settings say 30 (timeoutSec)' in line for line in found), found)

    def test_a_generated_block_past_its_own_period_or_the_yards(self):
        day = lambda ago: time.strftime('%Y-%m-%d', time.gmtime(NOW - ago * DAY))
        self.templates['maker'] += (f'LESSONS (counted by script on {day(20)}, refreshed weekly)\n- Run the tests.\n\nROSTER (generated on {day(9)})\n- Boss.\n\n'
                                    f'COUNTS (counted by script on {day(3)}, refreshed weekly)\n- Three.\n\nMONTH (written by script on {day(20)}, refreshed monthly)\n')
        found = self.found()
        self.assertEqual(self.kinds(found), ['stale'])
        self.assertEqual(len(found), 2, found)
        self.assertTrue(any('is 20 days old; it says it is refreshed weekly' in line for line in found), found)
        self.assertTrue(any("is 9 days old; no period is stated, so the yard's 7 days hold" in line for line in found), found)

    def test_a_variable_nobody_filled_and_a_file_of_no_bot(self):
        self.templates['maker'] += 'Your notes are in {{nowhere}}.\n'
        write(os.path.join(self.crew, 'old-maker.md'), 'You are Old Maker at Lighthouse Works.\n')
        write(os.path.join(self.crew, 'report.md'), 'A report, not instructions.\n')
        found = self.found()
        self.assertEqual(self.kinds(found), ['orphan', 'unfilled'])
        self.assertTrue(any('{{nowhere}} was never filled in' in line and 'maker.md:4' in line for line in found), found)
        self.assertTrue(any('old-maker.md:1: an instruction file that belongs to no bot' in line for line in found), found)

    def test_one_rule_twice_and_two_rules_that_say_the_opposite(self):
        self.templates['maker'] += ('Commit everything you keep to your own branch before you report.\n\nRun the tests of the project before every report you write.\n\n'
                                    'Before you report, commit everything you keep to your own branch.\n\nNever run the tests of the project before every report you write.\n')
        found = self.found()
        self.assertEqual(self.kinds(found), ['contradicts', 'twice'])
        self.assertTrue(any(line.startswith('contradicts') and 'Never run the tests' in line for line in found), found)
        self.assertTrue(any(line.startswith('twice') and 'again in other words' in line for line in found), found)

    def test_dated_notes_and_job_numbers_are_one_line_a_bot(self):
        self.templates['maker'] += 'On 3 Nov 2026 a build broke main (LW-12, LW-40).\nSince 2026-11-20 every build is checked. UTF-8 and SHA-256 are no jobs.\n'
        found = self.found()
        self.assertEqual(len(found), 1)
        self.assertIn('history', found[0])
        self.assertIn('4 dated note(s) and job number(s) in the text (lines 4, 5)', found[0])


class Settings(YardCase):
    def test_size_and_skills_are_measured_and_a_fault_above_the_limit_in_the_settings(self):
        self.settings['maker']['skills'] = ['botyard', 'qa', 'gone-skill']
        yard = self.yard(own_limits={'maxBytes': 40, 'maxSkills': 2})
        out = check.run(yard)
        row = next(r for r in out['sizes'] if r['bot'] == 'Maker')
        self.assertEqual((row['bytes'], row['tokens'], row['skills']), (len(self.text_of('maker').encode()), round(len(self.text_of('maker').encode()) / 4), 3))
        found = [str(f) for f in out['faults']]
        self.assertTrue(any('Maker: 3 skills are listed to it on every run; the limit is 2 (maxSkills)' in line for line in found), found)
        self.assertTrue(any('bytes (about' in line and 'the limit is 40 (maxBytes)' in line for line in found), found)
        self.assertTrue(any('skills that are not on this computer: gone-skill' in line for line in found), found)

    def test_the_limits_are_read_from_the_yards_config_and_a_bot_can_have_its_own(self):
        write(os.path.join(self.home, 'config', 'instruction-check.json'), json.dumps({'maxBytes': 40, 'bots': {'Boss': {'maxBytes': 5000}}, 'ignore': ['Nobody: ']}))
        found = self.found()
        self.assertEqual(len(found), 1)
        self.assertIn('Maker:', found[0])

    def test_a_key_nothing_reads_is_named_once_for_the_bots_that_hold_it(self):
        for slug in ('boss', 'maker'):
            self.agents[slug] = {'instructionsBundleMode': 'managed'}
            self.agents[slug + '.raw'] = {'permissions': {'canCreateAgents': True}}
        found = self.found()
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0], "unread: the engine's settings: Boss, Maker: settings nothing in the engine or the crew reads: adapterConfig.instructionsBundleMode, permissions, permissions.canCreateAgents")

    def test_a_removed_bot_that_points_at_a_folder_that_is_gone(self):
        gone = os.path.join(self.tmp.name, 'gone')
        self.extra_agents.append((GONE_ID, 'Clerk (stuck)', 'terminated', 'claude_local', json.dumps({'adapterConfig': {'cwd': gone, 'instructionsFilePath': gone + '/clerk.md'}})))
        self.extra_agents.append(('44444444-4444-4444-8444-444444444444', 'Tidy', 'terminated', 'claude_local', json.dumps({'adapterConfig': {'cwd': self.project}})))
        found = self.found()
        self.assertEqual(len(found), 1)
        self.assertIn('Clerk (stuck) was removed, and its settings still point at what is gone', found[0])

    def test_a_bot_with_no_instruction_file_is_said(self):
        yard = self.yard()
        os.remove(os.path.join(self.crew, 'maker.md'))
        found = [str(f) for f in check.run(check.Yard(env=self.env, now=NOW, skills={'botyard'}, code_words=yard.code_words, commands=set()))['faults']]
        self.assertTrue(any('Maker: its instruction file is not there' in line for line in found), found)


class Projects(YardCase):
    def test_a_frozen_project_is_not_asked_when_it_is_finished(self):
        shop = os.path.join(self.tmp.name, 'projects', 'shop')
        self.projects += [{'id': 'p-ice', 'name': 'Ice', 'description': 'GOAL: released and set aside.\nCARE: frozen', 'folders': [shop]},
                          {'id': 'p-kept', 'name': 'Kept', 'description': 'GOAL: a finished site.\nCARE: keep', 'folders': [shop]}]
        found = [str(f) for f in check.run(self.yard())['faults']]
        self.assertEqual([line.split(': ', 2)[1:] for line in found], [['Kept', 'no DONE WHEN in its record, so nobody can say when it is finished']], found)

    def test_a_project_needs_a_folder_unless_it_is_frozen_or_says_it_has_none(self):
        done = 'GOAL: x.\nDONE WHEN: y.'
        self.projects += [{'id': 'p-ice', 'name': 'Ice', 'description': 'GOAL: x.\nCARE: frozen', 'folders': []},
                          {'id': 'p-desk', 'name': 'Desk', 'description': done + '\nfolder: None.', 'folders': []},
                          {'id': 'p-kept', 'name': 'Kept', 'description': done + '\nCARE: keep', 'folders': []},
                          {'id': 'p-seen', 'name': 'Seen', 'description': done + '\nCARE: watch', 'folders': []},
                          {'id': 'p-built', 'name': 'Built', 'description': done, 'folders': []},
                          {'id': 'p-lost', 'name': 'Lost', 'description': done + '\nFolder: none', 'folders': [os.path.join(self.tmp.name, 'nowhere')]}]
        found = [line.split(': ', 2)[1:] for line in self.found()]
        nowhere = 'no folder in its record, so a job in it has nowhere to work'
        self.assertEqual(sorted(found), [['Built', nowhere], ['Kept', nowhere], ['Lost', 'its folder ~/nowhere is missing'], ['Seen', nowhere]])

    def test_a_project_with_no_folder_no_goal_no_done_when_or_no_rules_file(self):
        bare = os.path.join(self.tmp.name, 'projects', 'bare')
        os.makedirs(bare)
        self.projects += [{'id': 'p-gone', 'name': 'Gone', 'description': 'GOAL: x.\nDONE WHEN: y.', 'folders': [os.path.join(self.tmp.name, 'nowhere')]},
                          {'id': 'p-bare', 'name': 'Bare', 'description': 'Just a description.', 'folders': [bare]},
                          {'id': 'p-arch', 'name': 'Archived', 'description': '', 'folders': [], 'archived': '2026-11-01'}]
        out = check.run(self.yard())
        found = [str(f) for f in out['faults']]
        self.assertEqual(self.kinds(found), ['project'])
        for words in ('Gone: its folder', 'Bare: no GOAL', 'Bare: no DONE WHEN', 'Bare: its repo has none of CLAUDE.md, AGENTS.md, GEMINI.md'):
            self.assertTrue(any(words in line for line in found), words)
        self.assertEqual(len(found), 4, 'an archived project is left alone')
        self.assertEqual(out['projects']['p-shop']['rules'], [{'name': 'AGENTS.md', 'bytes': 32, 'path': '~/projects/shop/AGENTS.md'}])
        self.assertEqual(len(out['projects']['p-bare']['found']), 3)

    def test_rules_files_that_differ_are_a_fault_unless_one_imports_the_other(self):
        write(os.path.join(self.project, 'CLAUDE.md'), 'Run make test before you report.\n')
        found = self.found()
        self.assertEqual(len(found), 1)
        self.assertIn('Shop: CLAUDE.md and AGENTS.md differ and neither imports the other', found[0])
        write(os.path.join(self.project, 'CLAUDE.md'), '@AGENTS.md\n\nOn Claude Code, use the qa skill.\n')
        self.assertEqual(self.found(), [])
        write(os.path.join(self.project, 'CLAUDE.md'), 'Run npm test before you report.\n')
        write(os.path.join(self.project, 'GEMINI.md'), 'Something else.\n')
        self.assertIn('GEMINI.md differ', self.found()[0])
        os.remove(os.path.join(self.project, 'GEMINI.md'))
        os.symlink('AGENTS.md', os.path.join(self.project, 'GEMINI.md'))
        self.assertEqual(self.found(), [])


class Lanes(YardCase):
    def test_from_the_files_a_lane_is_read_apart_from_its_bot(self):
        # The lane's copy is written apart from the bot's: what its text says of its own model is held to the lane's AI.
        self.settings['maker']['fallbacks'] = {'claude': {'model': 'claude-sonnet-5-5', 'for': 'checks'}}
        self.templates['maker'] = 'You are {{name}} at {{studio}}. You run on free models.\n\nBuild what the job asks for.\n'
        self.yard()
        found = check.run(check.Yard(env=self.env, bots_dir=self.bots, now=NOW, skills={'botyard'}, commands=set()))
        self.assertEqual([r['bot'] for r in found['sizes']], ['Boss', 'Maker', 'Maker on Claude'])
        self.assertEqual([str(f).split(': ', 2)[2] for f in found['faults'] if f.kind == 'differs'],
                         ['Maker on Claude: the text says "free models" of this bot; its settings say claude-sonnet-5-5 (claude_local)'])


class Lint(unittest.TestCase):
    def test_a_script_holds_its_own_lines_to_the_checks_rules(self):
        text = ('LESSONS (counted by script on 2026-11-30)\n'
                '- DO run the tests that cover apps/web in Shop before you hand over a change there.\n'
                '- DO run the tests that cover apps/api in Shop before you hand over a change there.\n'
                '- DO ask Clerk before a new round, as on LW-12.\n'
                '- DO keep each commit to the files the brief needs.\n')
        found = check.lint(text, old={'Clerk': 'is retired'}, prefixes={'LW'}, now=NOW, env={'BOTYARD_HOME': '/nowhere'})
        self.assertEqual([(f.kind, f.line) for f in found], [('stale', 1), ('twice', 3), ('history', 4), ('name', 4)])
        clean = 'LESSONS (counted weekly by script over the last 30 days)\n- DO keep each commit to the files the brief needs.\n'
        self.assertEqual(check.lint(clean, old={'Clerk': 'is retired'}, now=NOW, env={'BOTYARD_HOME': '/nowhere'}), [])


class Mend(YardCase):
    def test_what_a_script_can_mend_is_mended_and_only_the_rest_is_said(self):
        # A bot's copy behind its template, a lane's copy behind it, an orphan file, a key nothing reads, a removed bot's dead path.
        self.agents['boss.raw'] = {'lifecycleState': 'x'}
        gone = os.path.join(self.tmp.name, 'gone')
        lane = write(os.path.join(self.crew, 'maker-claude.md'), 'You are Maker at Lighthouse Works.\n\nAn old rule.\n')
        self.extra_agents.append(('55555555-5555-4555-8555-555555555555', 'Maker on Claude', 'idle', 'claude_local',
                                  json.dumps({'adapterConfig': {'instructionsFilePath': lane, 'model': 'claude-sonnet-5-5'}, 'metadata': {'lane': 'claude', 'laneOf': 'Maker'}})))
        self.extra_agents.append((GONE_ID, 'Clerk (stuck)', 'terminated', 'claude_local', json.dumps({'adapterConfig': {'cwd': gone}})))
        orphan = write(os.path.join(self.crew, 'ghost.md'), 'You are Ghost.\n')
        texts = {'maker': 'You are Maker at Lighthouse Works.\n\nAn old rule.\n'}
        yard = self.yard(texts, code_words=self.yard().code_words | {'metadata', 'lane', 'laneOf'})
        before = sorted({f.kind for f in check.run(yard)['faults']})
        self.assertEqual(before, ['differs', 'orphan', 'unread'])
        ran, called = [], []

        class Done:
            returncode, stdout, stderr = 0, 'Maker idle', ''
        done = check.mend(yard, self.env, run=lambda cmd, **kw: (ran.append(cmd), Done())[1], call=lambda *a: called.append(a) or {})
        self.assertEqual([cmd[-2:] for cmd in ran], [['--only', 'maker']], 'the bot itself is seeded again, through the seeder')
        with open(lane, encoding='utf8') as f:
            self.assertEqual(f.read(), 'You are Maker at Lighthouse Works.\n\nBuild what the job asks for.\n', 'the lane is written again from its template')
        self.assertFalse(os.path.exists(orphan))
        self.assertTrue(os.path.isfile(os.path.join(self.home, 'archive', 'crew', 'ghost.md')), 'moved to the archive, never deleted')
        self.assertIn(('POST', f'/agents/{BOSS_ID}/forget', {'keys': ['lifecycleState']}), called)
        self.assertIn(('POST', f'/agents/{GONE_ID}/forget', {'keys': ['adapterConfig.cwd']}), called)
        self.assertEqual(len(done), 5, done)

    def test_a_lane_taken_out_of_its_bots_file_and_paused_by_hand_is_set_aside(self):
        # No run reads its text: nothing in it is a fault, and the mend does not write it. Started again, it is read.
        old = 'You are Maker at Lighthouse Works. You run on free models.\n\nAn old rule.\n'
        lane = write(os.path.join(self.crew, 'maker-claude.md'), old)
        record = {'adapterConfig': {'instructionsFilePath': lane, 'model': 'claude-sonnet-5-5'}, 'metadata': {'lane': 'claude', 'laneOf': 'Maker'}, 'pauseReason': 'manual'}
        self.extra_agents.append(('55555555-5555-4555-8555-555555555555', 'Maker on Claude', 'paused', 'claude_local', json.dumps(record)))
        words = self.yard().code_words | {'metadata', 'lane', 'laneOf', 'pauseReason'}
        yard = self.yard(code_words=words)
        self.assertEqual([str(f) for f in check.run(yard)['faults']], [])
        self.assertEqual(check.mend(yard, self.env, run=lambda *a, **k: self.fail('ran'), call=lambda *a: self.fail('called')), [])
        with open(lane, encoding='utf8') as f:
            self.assertEqual(f.read(), old)
        self.extra_agents[-1] = ('55555555-5555-4555-8555-555555555555', 'Maker on Claude', 'idle', 'claude_local', json.dumps({**record, 'pauseReason': None}))
        self.assertIn('differs', {f.kind for f in check.run(self.yard(code_words=words))['faults']})

    def test_a_dry_mend_says_what_it_would_do_and_changes_nothing(self):
        orphan = write(os.path.join(self.crew, 'ghost.md'), 'You are Ghost.\n')
        yard = self.yard()
        self.assertEqual(check.mend(yard, self.env, dry=True, run=lambda *a, **k: self.fail('ran'), call=lambda *a: self.fail('called')),
                         ['would move ~/yard/crew/ghost.md to ~/yard/archive/crew/ghost.md (it belongs to no bot)'])
        self.assertTrue(os.path.exists(orphan))

    def test_from_the_files_alone_nothing_is_mended(self):
        self.yard()
        self.assertEqual(check.mend(check.Yard(env=self.env, bots_dir=self.bots, now=NOW, skills={'botyard'}, commands=set()), self.env), [])


class Running(YardCase):
    def run_main(self, *argv):
        out = io.StringIO()
        old = dict(os.environ)
        os.environ.update(self.env)
        try:
            with redirect_stdout(out):
                code = check.main(list(argv))
        finally:
            os.environ.clear()
            os.environ.update(old)
        return code, out.getvalue()

    def test_it_prints_one_line_a_fault_keeps_the_result_and_exits_1(self):
        self.templates['maker'] += 'Your notes are in {{nowhere}}.\n'
        self.yard()
        code, said = self.run_main('--db', os.path.join(self.home, 'studio.db'))
        self.assertEqual(code, 1)
        self.assertIn('unfilled: ', said)
        self.assertIn('size: Maker: ', said)
        self.assertTrue(said.strip().endswith('fault(s)'))
        with open(os.path.join(self.crew, 'instruction-check.json'), encoding='utf8') as f:
            kept = json.load(f)
        self.assertEqual(kept['worst'][0].split(':')[0], 'unfilled', 'the worst line first')
        self.assertEqual(kept['count'], len(kept['faults']))
        self.assertIn('p-shop', kept['projects'])

    def test_a_clean_yard_exits_0(self):
        self.yard()
        code, said = self.run_main('--db', os.path.join(self.home, 'studio.db'), '--no-save')
        self.assertEqual((code, said.strip().splitlines()[-1]), (0, 'instructions: ok'))
        self.assertFalse(os.path.exists(os.path.join(self.crew, 'instruction-check.json')))

    def test_a_store_that_cannot_be_read_is_never_ok_and_the_saved_result_stays(self):
        self.yard()
        saved = write(os.path.join(self.crew, 'instruction-check.json'), '{"count": 7}')
        absent = os.path.join(self.tmp.name, 'absent.db')
        broken = write(os.path.join(self.tmp.name, 'broken.db'), 'not a database\n' * 100)
        real = check.ask_lead, check.mend
        check.ask_lead = check.mend = lambda *a, **k: self.fail('asked or mended on a yard nobody read')
        self.addCleanup(lambda: (setattr(check, 'ask_lead', real[0]), setattr(check, 'mend', real[1])))
        for db in (absent, broken):
            code, said = self.run_main('--db', db, '--mend', '--job')
            self.assertEqual(code, 2, said)
            self.assertEqual(len(said.strip().splitlines()), 1, said)
            self.assertIn('instructions: not checked', said)
            self.assertNotIn('instructions: ok', said)
            code, said = self.run_main('--db', db, '--json')
            self.assertEqual(code, 2)
            self.assertEqual(sorted(json.loads(said)), ['at', 'error'])
            self.assertIn('could not be read', json.loads(said)['error'])
            self.assertEqual(check.faults(self.env, db), [json.loads(said)['error']], 'the health check is told too')
            with open(saved, encoding='utf8') as f:
                self.assertEqual(f.read(), '{"count": 7}')

    def test_a_store_that_is_read_and_empty_is_checked(self):
        self.settings, self.projects = {}, []
        db = os.path.join(self.home, 'studio.db')
        os.makedirs(self.home)
        store = sqlite3.connect(db)
        store.executescript('CREATE TABLE company (issue_prefix TEXT); CREATE TABLE agents (id TEXT, name TEXT, status TEXT, adapter_type TEXT, raw TEXT);'
                            'CREATE TABLE projects (id TEXT, name TEXT, description TEXT, archived_at TEXT, raw TEXT);'
                            'CREATE TABLE project_workspaces (project_id TEXT, cwd TEXT, is_primary INTEGER);')
        store.close()
        code, said = self.run_main('--db', db, '--no-save')
        self.assertEqual((code, said.strip()), (0, 'instructions: ok'))

    def test_the_lead_gets_one_job_with_every_line_at_most_once_a_week(self):
        sent = []
        jobs = {}

        class Answer:
            def __init__(self, body):
                self.body = json.dumps(body).encode()

            def read(self):
                return self.body

        def fake(req, timeout=0):
            url, method = req.full_url, req.get_method()
            if method == 'POST':
                body = json.loads(req.data)
                sent.append(body)
                jobs['j1'] = 'todo'
                return Answer({'id': 'j1', 'identifier': 'LW-1'})
            if '/issues/' in url:
                return Answer({'id': 'j1', 'identifier': 'LW-1', 'status': jobs['j1']})
            return Answer([{'id': BOSS_ID, 'role': 'ceo', 'status': 'idle'}, {'id': MAKER_ID, 'role': 'engineer', 'status': 'idle'}])
        real = check.urllib.request.urlopen
        check.urllib.request.urlopen = fake
        self.addCleanup(setattr, check.urllib.request, 'urlopen', real)
        write(os.path.join(self.crew, 'studio-id'), 'studio-1')
        out = {'count': 2, 'faults': [{'said': 'unfilled: a.md:3: Maker: {{x}} was never filled in'}, {'said': 'missing: a.md:9: Maker: names /nowhere'}]}
        self.assertEqual(check.ask_lead({'count': 0, 'faults': []}, self.env, now=NOW), 'nothing to ask the lead for')
        self.assertEqual(check.ask_lead(out, self.env, now=NOW), 'asked the lead (LW-1)')
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]['assigneeAgentId'], BOSS_ID)
        for line in out['faults']:
            self.assertIn(line['said'], sent[0]['description'], 'every line is in the one job')
        self.assertIn('still open', check.ask_lead(out, self.env, now=NOW + 8 * DAY), 'never a second job while the first is open')
        jobs['j1'] = 'done'
        self.assertEqual(check.ask_lead(out, self.env, now=NOW + 3 * DAY), 'the lead was asked less than a week ago')
        self.assertEqual(check.ask_lead(out, self.env, now=NOW + 8 * DAY), 'asked the lead (LW-1)')
        self.assertEqual(len(sent), 2)


if __name__ == '__main__':
    unittest.main()
