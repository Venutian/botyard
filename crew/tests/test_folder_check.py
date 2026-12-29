"""Every bot runs in a folder that exists, with access to exactly the folders its jobs need, and a refusal is seen. folder-check.py reads the
engine's store and each adapter's own rules on a demo yard (a temporary home); nothing of this computer is touched."""
import contextlib
import importlib.util
import io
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
import crew_set  # noqa: E402
import folders  # noqa: E402
import skill_sets  # noqa: E402

spec = importlib.util.spec_from_file_location('folder_check', os.path.join(HERE, '..', 'folder-check.py'))
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)

SCHEMA = """
CREATE TABLE agents (id TEXT, name TEXT, adapter_type TEXT, status TEXT, raw TEXT);
CREATE TABLE projects (id TEXT, raw TEXT);
CREATE TABLE project_workspaces (project_id TEXT, cwd TEXT, is_primary INTEGER);
CREATE TABLE jobs (id TEXT, identifier TEXT, project_id TEXT, assignee_agent_id TEXT, status TEXT, execution_workspace_id TEXT);
CREATE TABLE workspaces (id TEXT, cwd TEXT);
CREATE TABLE runs (id TEXT, agent_id TEXT, job_id TEXT, status TEXT, started_at TEXT, log_ref TEXT, result_json TEXT, exit_code INTEGER);
CREATE TABLE comments (id TEXT, created_by_run_id TEXT, deleted_at TEXT);
"""


# The top folders the tests below make up: they stand for places this computer has. Any other place is asked of the computer.
MADE_UP = {'/yard', '/work', '/srv', '/roots', '/gone', '/data'}


class Yard(unittest.TestCase):
    def setUp(self):
        # A run's TMPDIR is its own botyard-run-* scratch folder, which every OpenCode bot may read by design: a demo yard inside it would
        # always look open. Build the yard beside it, not in it.
        base = tempfile.gettempdir()
        if os.path.basename(base).startswith('botyard-run-'):
            base = os.path.dirname(base)
        self.d = os.path.realpath(tempfile.mkdtemp(dir=base))
        self.addCleanup(shutil.rmtree, self.d, True)
        self.home = os.path.join(self.d, 'yard')
        self.crew = os.path.join(self.home, 'crew')
        for sub in ('crew/own', 'crew/bot-writes', 'crew/codex-safe/skills/botyard', 'keys', 'config', 'run-logs'):
            os.makedirs(os.path.join(self.home, sub))
        for f in ('guards.py', 'owner-guard.py', 'loop-guard.py', 'claude-token'):
            open(os.path.join(self.crew, f), 'w').write('x')
        open(os.path.join(self.crew, 'own', 'guard.json'), 'w').write('{}')
        self.repo = os.path.join(self.d, 'game')
        os.makedirs(os.path.join(self.repo, '.git', 'objects'))
        self.work = os.path.join(self.repo, '.botyard', 'worktrees', 'T-1')
        os.makedirs(self.work)
        self.room = os.path.join(self.d, 'room')   # a bot's own folder, outside the repo
        os.makedirs(self.room)
        self.vault = os.path.join(self.d, 'notes')
        for sub in ('decisions', 'life'):
            os.makedirs(os.path.join(self.vault, sub))
        open(os.path.join(self.vault, 'decisions', 'a.md'), 'w').write('# a\n')
        open(os.path.join(self.vault, 'life', 'b.md'), 'w').write('# b\n')
        self.env = {'BOTYARD_HOME': self.home, 'HOME': self.d, 'BOTYARD_BRAIN_DIR': self.vault}
        self.db_file = os.path.join(self.home, 'studio.db')
        self.db = sqlite3.connect(self.db_file)
        self.db.executescript(SCHEMA)
        self.saved = {k: os.environ.get(k) for k in self.env}
        os.environ.update(self.env)
        self.addCleanup(self.restore)
        orig = folders.tmp_roots
        folders.tmp_roots = lambda: ['/nowhere-tmp']   # the demo yard is itself under /tmp, which every sandbox may write
        self.addCleanup(setattr, folders, 'tmp_roots', orig)
        here = getattr(folders, 'is_here', os.path.exists)
        folders.is_here = lambda place: place in MADE_UP or os.path.exists(place)
        self.addCleanup(setattr, folders, 'is_here', here)
        # The tests here use made-up paths as stand-ins for real places, so Botyard's own tests are not read for made-up ones.
        tests = getattr(folders, 'TESTS', None)
        folders.TESTS = os.path.join(self.d, 'no-tests')
        self.addCleanup(setattr, folders, 'TESTS', tests)
        skill_sets.OUT = os.path.join(self.crew, 'bot-skills')
        os.makedirs(skill_sets.OUT)

    def restore(self):
        for k, v in self.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    # ── a demo yard's bots, each configured the way setup-bots does ──
    def agent(self, aid, name, adapter, cwd=None, env=None, status='idle'):
        config = {'cwd': cwd or self.room, 'env': {k: {'type': 'plain', 'value': v} for k, v in (env or {}).items()}}
        self.db.execute('INSERT INTO agents VALUES (?,?,?,?,?)', (aid, name, adapter, status, json.dumps({'adapterConfig': config})))
        self.db.commit()

    def codex(self, mode='workspace-write', roots=None):
        home = os.path.join(self.crew, 'codex-safe')
        roots = [os.path.join(self.repo, '.git'), os.path.join(self.crew, 'bot-writes')] if roots is None else roots
        open(os.path.join(home, 'config.toml'), 'w').write(f'sandbox_mode = "{mode}"\n[sandbox_workspace_write]\nwritable_roots = [{", ".join(chr(34) + r + chr(34) for r in roots)}]\n')
        return {'CODEX_HOME': home}

    def opencode(self, name, reads=None, own=None):
        perm = skill_sets.scratch_open(skill_sets.read_only(skill_sets.merged(skill_sets.brain_denials(self.env), skill_sets.protected_denials(self.env)),
                                                            [*(reads or []), *skill_sets.job_skill_folder()], own))
        path = os.path.join(skill_sets.OUT, f'{name}.opencode.json')
        json.dump({'permission': perm}, open(path, 'w'))
        return {'OPENCODE_CONFIG': path}

    def claude(self, name, denials=True):
        path = os.path.join(skill_sets.OUT, f'{name}.claude.json')
        json.dump({'permissions': {'deny': skill_sets.claude_denials(self.env)}} if denials else {}, open(path, 'w'))
        return {'BOTYARD_BOT_SETTINGS': path}

    def job(self, jid, aid, project='p1', status='in_progress', workspace=None):
        self.db.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?)', (jid, jid.upper(), project, aid, status, workspace))
        self.db.commit()

    def project(self, root=None):
        self.db.execute('INSERT INTO projects VALUES (?,?)', ('p1', json.dumps({'primaryWorkspace': {'cwd': root or self.repo}})))
        self.db.commit()

    def faults(self, **kw):
        return folders.faults(self.env, self.db_file, **{'logs': False, **kw})

    def say(self, result):
        return '\n'.join(result.faults)

    def good_yard(self):
        self.project()
        self.agent('a1', 'Lead', 'codex_local', self.room, self.codex())
        self.agent('a2', 'Builder', 'opencode_local', self.room, self.opencode('builder', own=self.room))
        self.agent('a3', 'Checker', 'claude_local', self.room, self.claude('checker'))
        self.job('j1', 'a1')
        self.job('j2', 'a2')
        self.job('j3', 'a3')


class Folders(Yard):
    def test_a_yard_whose_bots_are_set_up_right_has_no_fault(self):
        self.good_yard()
        got = self.faults()
        self.assertEqual(got.faults, [], self.say(got))

    def test_a_bot_whose_folder_is_gone_is_named(self):
        self.good_yard()
        shutil.rmtree(self.room)
        self.assertIn(f'Builder: {self.room} does not exist (its own folder)', self.say(self.faults()))

    def test_a_job_in_a_project_whose_folder_is_gone_is_named(self):
        self.good_yard()
        shutil.rmtree(self.repo)
        text = self.say(self.faults())
        self.assertIn(f'Lead: {self.repo} does not exist (the project folder of J1)', text)

    def test_a_removed_bot_is_not_checked(self):
        self.good_yard()
        self.agent('a9', 'Old', 'claude_local', os.path.join(self.d, 'nowhere'), status='terminated')
        self.assertEqual(self.faults().faults, [])

    def test_codex_without_the_repo_git_data_as_a_root_cannot_commit_a_job(self):
        self.good_yard()
        self.db.execute("UPDATE agents SET raw = ? WHERE id = 'a1'", (json.dumps({'adapterConfig': {'cwd': self.room, 'env': {'CODEX_HOME': {'value': self.codex(roots=[os.path.join(self.crew, 'bot-writes')])['CODEX_HOME']}}}}),))
        self.db.commit()
        self.assertIn(f"Lead: cannot write {os.path.join(self.repo, '.git')}", self.say(self.faults()))

    def test_codex_with_a_retired_root_or_a_read_only_sandbox_is_named(self):
        self.good_yard()
        gone = os.path.join(self.d, 'retired')
        env = self.codex(roots=[os.path.join(self.repo, '.git'), os.path.join(self.crew, 'bot-writes'), gone + '/.git'])
        self.db.execute("UPDATE agents SET raw = ? WHERE id = 'a1'", (json.dumps({'adapterConfig': {'cwd': self.room, 'env': {'CODEX_HOME': {'value': env['CODEX_HOME']}}}}),))
        self.db.commit()
        self.assertIn(f'names {gone}/.git, which does not exist', self.say(self.faults()))
        env = self.codex(mode='read-only')
        self.assertIn('sandbox_mode "read-only"', self.say(self.faults()))

    def test_a_folder_the_studio_says_its_scripts_write_must_be_a_root(self):
        self.good_yard()
        scripts = os.path.join(self.d, 'scripts-write')
        os.makedirs(scripts)
        json.dump({'writes': [{'path': scripts, 'bots': ['Lead'], 'why': 'its scripts write there'}]}, open(os.path.join(self.crew, 'own', 'folder-check.json'), 'w'))
        self.assertIn(f'Lead: cannot write {scripts} (its scripts write there)', self.say(self.faults()))

    def test_opencode_must_be_able_to_read_the_folders_its_file_lists(self):
        self.good_yard()
        product = os.path.join(self.d, 'product')
        os.makedirs(product)
        self.bot_reads = {'Judge': [product]}
        self.agent('a4', 'Judge', 'opencode_local', self.room, self.opencode('judge', reads=[]))   # the file lists it, the config does not
        orig = folders.reads_of
        folders.reads_of = lambda name, env=None: [product] if name == 'Judge' else []
        self.addCleanup(setattr, folders, 'reads_of', orig)
        text = self.say(self.faults())
        self.assertIn(f'Judge: cannot read {product} (a folder its bot file says it reads ("reads"))', text)
        self.assertIn('its bot file\'s "reads" list', text)
        # with the folder in its config the fault is gone
        self.db.execute("UPDATE agents SET raw = ? WHERE id = 'a4'", (json.dumps({'adapterConfig': {'cwd': self.room, 'sandbox': {'read': [product]}, 'env': {'OPENCODE_CONFIG': {'value': self.opencode('judge', reads=[product])['OPENCODE_CONFIG']}}}}),))
        self.db.commit()
        self.assertNotIn('Judge: cannot read', self.say(self.faults()))

    def test_a_read_folder_the_sandbox_still_hides_is_named(self):
        self.good_yard()
        takes = os.path.join(self.d, 'takes')
        os.makedirs(takes)
        orig = folders.reads_of
        folders.reads_of = lambda name, env=None: [takes] if name == 'Checker' else []
        self.addCleanup(setattr, folders, 'reads_of', orig)
        said = f'Checker: cannot read {takes} (a folder its bot file says it reads ("reads")); fix: setup-bots.py'
        self.assertIn(said, self.say(self.faults()), 'the bot was seeded before its file listed the folder')
        # the owner's settings showing the folder to every run is as good as the bot's own
        runs = os.path.join(self.home, 'config', 'runs.json')
        for shown in ({'sandbox': {'read': ['~/takes']}}, {'sandbox': {'tools': {'claude_local': {'read': [self.d]}}}}, {'sandbox': False}):
            json.dump(shown, open(runs, 'w'))
            self.assertNotIn('Checker: cannot read', self.say(self.faults()), shown)

    def test_a_read_folder_that_holds_the_job_worktrees_would_refuse_their_edits(self):
        self.good_yard()
        room = os.path.join(self.d, 'room')
        env = self.opencode('reader', reads=[self.d], own=room)
        self.agent('a5', 'Reader', 'opencode_local', room, env)
        self.job('j5', 'a5')
        self.assertEqual(self.faults().faults, [], 'the seeder keeps the worktrees of a read folder editable')
        # a config written without that (an older seed) is found
        config = json.load(open(env['OPENCODE_CONFIG']))
        config['permission']['edit'] = {k: v for k, v in config['permission']['edit'].items() if 'worktrees' not in k}
        json.dump(config, open(env['OPENCODE_CONFIG'], 'w'))
        text = self.say(self.faults())
        self.assertIn('Reader: cannot write', text)
        self.assertIn('the worktrees of its jobs', text)

    def test_a_missing_launcher_or_config_file_is_named(self):
        self.good_yard()
        self.db.execute("UPDATE agents SET raw = ? WHERE id = 'a2'", (json.dumps({'adapterConfig': {'cwd': self.room, 'command': os.path.join(self.d, 'gone.sh'), 'env': {'OPENCODE_CONFIG': {'value': os.path.join(self.d, 'nope.json')}}}}),))
        self.db.commit()
        text = self.say(self.faults())
        self.assertIn('Builder: its launcher', text)
        self.assertIn('Builder: its OpenCode config', text)


class Wide(Yard):
    def test_a_bot_with_no_denials_is_found_wider_than_it_should_be(self):
        self.project()
        self.agent('a3', 'Checker', 'claude_local', self.room, self.claude('checker', denials=False))
        text = self.say(self.faults())
        self.assertIn('Checker: can write', text)
        self.assertIn(os.path.join(self.home, 'keys'), text)
        self.assertIn(f"the owner's notes ({self.vault})", text)
        self.assertIn('Checker: can read', text)

    def test_the_seeders_denials_close_it(self):
        self.project()
        self.agent('a3', 'Checker', 'claude_local', self.room, self.claude('checker'))
        self.agent('a2', 'Builder', 'opencode_local', self.room, self.opencode('builder'))
        got = self.faults()
        self.assertEqual(got.faults, [], self.say(got))

    def test_a_bot_that_sees_every_skill_is_closed_too(self):
        self.project()
        for adapter, name in (('claude_local', 'AllClaude'), ('opencode_local', 'AllFree')):
            env = skill_sets.write_for(name, adapter, [], want=None)
            self.assertEqual(len(env), 1, 'a settings file is written whatever the skills are')
            self.agent(name, name, adapter, self.room, {k: v['value'] for k, v in env.items()})
        got = self.faults()
        self.assertEqual(got.faults, [], self.say(got))

    def test_the_opencode_denials_keep_the_keys_guards_and_notes_shut(self):
        perm = skill_sets.merged(skill_sets.brain_denials(self.env), skill_sets.protected_denials(self.env))
        keys = os.path.join(self.home, 'keys', 'k')
        guard = os.path.join(self.crew, 'guards.py')
        self.assertEqual(folders.decide(perm['edit'], keys, 'allow'), 'deny')
        self.assertEqual(folders.decide(perm['read'], keys, 'allow'), 'deny')
        self.assertEqual(folders.decide(perm['edit'], guard, 'allow'), 'deny')
        self.assertEqual(folders.decide(perm['read'], guard, 'allow'), 'allow', 'a guard may be read')
        self.assertEqual(folders.decide(perm['read'], os.path.join(self.vault, 'life', 'b.md'), 'allow'), 'deny')
        self.assertEqual(folders.decide(perm['read'], os.path.join(self.vault, 'decisions', 'a.md'), 'allow'), 'allow')
        self.assertEqual(folders.decide(perm['edit'], os.path.join(self.vault, 'decisions', 'a.md'), 'allow'), 'deny')
        self.assertEqual(folders.decide(perm['edit'], os.path.join(self.room, 'file'), 'allow'), 'allow')

    def test_a_bots_own_folder_holding_a_guard_is_said_so(self):
        self.agent('a1', 'Lead', 'codex_local', self.crew, self.codex())
        self.assertIn('lie inside its own folder', self.say(self.faults()))

    def test_the_studios_never_list_is_kept_too(self):
        secret = os.path.join(self.d, 'support-key')
        os.makedirs(secret)
        json.dump({'never': [{'path': secret, 'read': False, 'why': 'the support inbox key'}]}, open(os.path.join(self.crew, 'own', 'folder-check.json'), 'w'))
        self.agent('a3', 'Checker', 'claude_local', self.room, self.claude('checker', denials=False))
        self.assertIn(f'the support inbox key ({secret})', self.say(self.faults()))
        self.assertIn(f'Edit(/{secret}/**)', skill_sets.claude_denials(self.env))
        self.assertIn(f'Read(/{secret}/**)', skill_sets.claude_denials(self.env))

    def test_a_never_path_that_is_not_there_is_denied_all_the_same(self):
        # A run in a sandbox does not see the sign-in, and a sign-out takes it away until the next sign-in.
        secret = os.path.join(self.d, 'gone', 'sign-in.json')
        json.dump({'never': [{'path': secret, 'read': False, 'why': 'a sign-in'}]}, open(os.path.join(self.crew, 'own', 'folder-check.json'), 'w'))
        claude = {'deny': skill_sets.claude_denials(self.env)}
        opencode = skill_sets.protected_denials(self.env)
        for path in (secret, os.path.join(secret, 'inside')):   # it may come back as a file or as a folder
            for tool in ('Edit', 'Read', 'Grep', 'Glob'):
                self.assertTrue(folders.claude_denies(claude, [tool], path), f'{tool} {path}')
            for tool in ('edit', 'read', 'glob', 'grep', 'list', 'external_directory'):
                self.assertEqual(folders.decide(opencode[tool], path, 'allow'), 'deny', f'{tool} {path}')

    def never(self, *rows):
        json.dump({'never': list(rows)}, open(os.path.join(self.crew, 'own', 'folder-check.json'), 'w'))

    def test_a_missing_path_keeps_its_readers_and_one_only_write_protected_stays_readable(self):
        sign_in, settings = os.path.join(self.d, 'sign-in'), os.path.join(self.d, 'settings')
        self.never({'path': sign_in, 'read': False, 'why': 'a sign-in', 'readers': ['Lead Bot']}, {'path': settings, 'why': 'settings'})
        rules = skill_sets.claude_denials(self.env, bot='Lead Bot')
        for spec in (f'/{sign_in}', f'/{sign_in}/**', f'/{settings}', f'/{settings}/**'):
            self.assertIn(f'Edit({spec})', rules)
            self.assertNotIn(f'Read({spec})', rules)
        perm = skill_sets.protected_denials(self.env)
        self.assertEqual(folders.decide(perm['edit'], settings, 'allow'), 'deny')
        self.assertEqual(folders.decide(perm['read'], settings, 'allow'), 'allow')

    def test_a_path_that_is_there_gets_the_rules_for_what_it_is(self):
        file, folder = os.path.join(self.d, 'a-file'), os.path.join(self.d, 'a-folder')
        open(file, 'w').write('x')
        os.makedirs(folder)
        self.never({'path': file, 'why': 'a file'}, {'path': folder, 'why': 'a folder'})
        rules = skill_sets.claude_denials(self.env)
        self.assertEqual([r for r in rules if file in r or folder in r], [f'Edit(/{file})', f'Edit(/{folder}/**)'])

    def test_settings_with_no_rule_for_a_missing_path_are_a_fault(self):
        sign_in = os.path.join(self.d, 'sign-in')
        self.agent('a3', 'Checker', 'claude_local', self.room, self.claude('checker'))   # written before the path was on the list
        self.agent('a1', 'Lead', 'codex_local', self.room, self.codex())
        self.never({'path': sign_in, 'read': False, 'why': 'a sign-in'})
        said = self.say(self.faults())
        self.assertIn(f'Checker: can write what it must not: a sign-in ({sign_in})', said)
        self.assertIn(f'Checker: can read what it must not: a sign-in ({sign_in})', said)
        self.assertNotIn('Lead:', said, 'a sandbox with no rule for a missing path is left as it is')
        self.claude('checker')
        self.assertEqual(self.faults().faults, [])

    def test_a_never_folder_opens_to_its_readers_on_claude_and_stays_shut_to_opencode(self):
        private = os.path.join(self.d, 'private-money')
        os.makedirs(private)
        json.dump({'never': [{'path': private, 'read': False, 'why': 'the owner\'s money', 'readers': ['Lead Bot']}]}, open(os.path.join(self.crew, 'own', 'folder-check.json'), 'w'))
        self.assertIn(f'Read(/{private}/**)', skill_sets.claude_denials(self.env, bot='Builder'))
        self.assertIn(f'Grep(/{private}/**)', skill_sets.claude_denials(self.env, bot='Builder'))
        self.assertNotIn(f'Read(/{private}/**)', skill_sets.claude_denials(self.env, bot='Lead Bot'))
        self.assertIn(f'Edit(/{private}/**)', skill_sets.claude_denials(self.env, bot='Lead Bot'), 'a reader still never edits it')
        perm = skill_sets.protected_denials(self.env)
        self.assertEqual(perm['read'][f'{private}/*'], 'deny')
        self.assertEqual(perm['bash'][f'*{private}*'], 'deny', 'a run under OpenCode cannot cat it either')

    def test_a_reader_on_claude_who_can_read_its_folder_is_not_a_fault_and_anyone_else_is(self):
        private = os.path.join(self.d, 'private-money')
        os.makedirs(private)
        json.dump({'never': [{'path': private, 'read': False, 'why': "the owner's money", 'readers': ['Lead Bot']}]}, open(os.path.join(self.crew, 'own', 'folder-check.json'), 'w'))

        def settings(name, bot):
            path = os.path.join(skill_sets.OUT, f'{name}.claude.json')
            json.dump({'permissions': {'deny': skill_sets.claude_denials(self.env, bot=bot)}}, open(path, 'w'))
            return {'BOTYARD_BOT_SETTINGS': path}
        self.agent('a1', 'Lead Bot', 'claude_local', self.room, settings('lead', 'Lead Bot'))
        self.assertEqual(self.faults().faults, [], 'the folder is open to its reader on purpose')
        # The same open settings on a bot that is not a reader is still a fault.
        self.agent('a2', 'Builder', 'claude_local', self.room, settings('builder', 'Lead Bot'))
        said = self.say(self.faults())
        self.assertIn('Builder: can read what it must not', said)
        self.assertNotIn('Lead Bot:', said)

    def test_what_no_config_can_close_is_a_gap_not_a_fault(self):
        self.agent('a1', 'Lead', 'codex_local', self.room, self.codex())
        got = self.faults()
        self.assertTrue(any('has no rule for reading' in g for g in got.gaps))
        self.assertFalse(any('can read' in f for f in got.faults))


class Rules(unittest.TestCase):
    def test_the_last_opencode_rule_that_matches_wins(self):
        rules = {'*': 'ask', '/a/*': 'allow', '/a/secret/*': 'deny', '/a/secret/ok': 'allow'}
        self.assertEqual(folders.decide(rules, '/b/x'), 'ask')
        self.assertEqual(folders.decide(rules, '/a/x'), 'allow')
        self.assertEqual(folders.decide(rules, '/a/secret/x'), 'deny')
        self.assertEqual(folders.decide(rules, '/a/secret/ok'), 'allow')
        self.assertEqual(folders.decide('allow', '/anything'), 'allow')

    def test_claude_deny_rules(self):
        deny = {'deny': ['Edit(//k/**)', 'Read(//k/token)', 'Write']}
        self.assertTrue(folders.claude_denies(deny, ('Edit',), '/k/a/b'))
        self.assertFalse(folders.claude_denies(deny, ('Edit',), '/other/a'))
        self.assertTrue(folders.claude_denies(deny, ('Read',), '/k/token'))
        self.assertFalse(folders.claude_denies(deny, ('Read',), '/k/other'))
        self.assertTrue(folders.claude_denies(deny, ('Write',), '/anything'), 'a bare tool name denies it everywhere')


class Refusals(Yard):
    def log(self, run, lines):
        ref = f'co/a2/{run}.ndjson'
        os.makedirs(os.path.dirname(os.path.join(self.home, 'run-logs', ref)), exist_ok=True)
        with open(os.path.join(self.home, 'run-logs', ref), 'w') as f:
            for i, (stream, chunk) in enumerate(lines):
                f.write(json.dumps({'ts': '2026-11-18T10:00:00Z', 'stream': stream, 'chunk': chunk + '\n', 'seq': i}) + '\n')
        return ref

    def add_run(self, rid, ref, summary='', status='succeeded', code=0, started=None, spoke=False):
        started = started or time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime())
        self.db.execute('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?)', (rid, 'a2', 'j2', status, started, ref, json.dumps({'summary': summary}), code))
        if spoke:
            self.db.execute('INSERT INTO comments VALUES (?,?,?)', ('c-' + rid, rid, None))
        self.db.commit()

    def test_every_refusal_word_is_seen_with_its_path(self):
        self.good_yard()
        ref = self.log('r1', [
            ('stderr', '\x1b[93m! \x1b[0mpermission requested: external_directory (/data/product/*); auto-rejecting'),
            ('stdout', json.dumps({'type': 'item.completed', 'item': {'type': 'command_execution', 'command': 'python3 x.py',
                                                                      'aggregated_output': "OSError: [Errno 30] Read-only file system: '/yard/crew/focus.json'\nbash: /yard/crew/x.log: Read-only file system"}})),
            ('stdout', json.dumps({'type': 'item.completed', 'item': {'type': 'command_execution', 'aggregated_output': 'cannot write to /roots/outside: outside writable roots'}})),
            ('stdout', json.dumps({'type': 'item.completed', 'item': {'type': 'command_execution', 'aggregated_output': "bwrap: cannot mount `/gone/repo` (No such file or directory)"}})),
            ('stdout', json.dumps({'type': 'item.completed', 'item': {'type': 'command_execution', 'aggregated_output': "touch: cannot touch '/etc/x': Operation not permitted"}})),
            ('stdout', json.dumps({'type': 'item.completed', 'item': {'type': 'command_execution', 'aggregated_output': "cat: /srv/locked/file: Permission denied"}})),
        ])
        self.add_run('r1', ref, summary='did something')
        self.db.execute("UPDATE runs SET agent_id = 'a1' WHERE id = 'r1'")   # the Codex bot: "writable roots" are its sandbox's words
        self.db.commit()
        found = {(r['kind'], r['path']) for r in folders.refusals(self.db, self.env)}
        self.assertEqual(found, {('external_directory', '/data/product'), ('read-only', '/yard/crew/focus.json'), ('read-only', '/yard/crew/x.log'),
                                 ('writable-roots', '/roots/outside'), ('mount', '/gone/repo'), ('not-permitted', '/etc/x'), ('denied', '/srv/locked/file')})

    def test_the_models_own_words_and_the_commands_it_ran_are_not_refusals(self):
        self.good_yard()
        ref = self.log('r2', [
            ('stdout', json.dumps({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': 'It failed: Read-only file system: /not/a/refusal'}})),
            ('stdout', json.dumps({'type': 'item.completed', 'item': {'type': 'command_execution', 'command': "grep 'Permission denied: /nor/this' x", 'aggregated_output': 'ok'}})),
            ('stdout', json.dumps({'type': 'assistant', 'message': {'content': [{'type': 'text', 'text': 'Operation not permitted /nor/this'}]}})),
        ])
        self.add_run('r2', ref)
        self.assertEqual(folders.refusals(self.db, self.env), [])

    def test_a_document_that_quotes_a_refusal_and_other_programs_temp_folders_are_not_refusals(self):
        self.good_yard()
        out = lambda text: ('stdout', json.dumps({'type': 'item.completed', 'item': {'type': 'command_execution', 'aggregated_output': text}}))
        ref = self.log('r7', [
            # a rules file read by a bot, quoting what a sandbox once said about a path under the home folder
            out('shipped with writes it refuses: "Read-only file system: ~/.yard/crew/focus.json", "outside writable roots"; two jobs sat Blocked'),
            # `find /tmp` walks into folders other programs keep to themselves
            out("find: \u2018/tmp/systemd-private-ea5e-bluetooth.service-mAdxuG\u2019: Permission denied\nfind: \u2018/tmp/some-daemon-1000\u2019: Permission denied"),
        ])
        self.add_run('r7', ref, summary='read the rules')
        self.assertEqual(folders.refusals(self.db, self.env), [])
        # A run's own scratch folder under the temporary folder still counts, and so does a curly-quoted path elsewhere.
        ref = self.log('r8', [out("find: \u2018/tmp/botyard-run-x\u2019: Permission denied\nfind: \u2018/srv/locked\u2019: Permission denied")])
        self.add_run('r8', ref, summary='looked')
        self.assertEqual({(r['kind'], r['path']) for r in folders.refusals(self.db, self.env)}, {('denied', '/tmp/botyard-run-x'), ('denied', '/srv/locked')})

    def test_writable_roots_is_a_sandbox_word_and_counts_only_for_a_bot_that_has_one(self):
        self.good_yard()
        text = ('stdout', json.dumps({'type': 'tool_result', 'content': 'cannot write to /roots/outside: outside writable roots'}))
        self.add_run('r9', self.log('r9', [text]), summary='x')            # a2 runs under OpenCode: it has no writable roots
        self.assertEqual(folders.refusals(self.db, self.env), [])
        self.db.execute("UPDATE runs SET agent_id = 'a1' WHERE id = 'r9'")   # a1 is the Codex bot
        self.db.commit()
        self.assertEqual([(r['kind'], r['path']) for r in folders.refusals(self.db, self.env)], [('writable-roots', '/roots/outside')])

    def test_a_run_that_ended_with_exit_0_and_no_report_after_a_refusal_is_a_silent_success(self):
        self.good_yard()
        refused = ('stderr', 'permission requested: external_directory (/data/product/*); auto-rejecting')
        self.add_run('r3', self.log('r3', [('stdout', 'working'), refused]), summary='')
        self.add_run('r4', self.log('r4', [refused, ('stdout', 'carried on')]), summary='')          # refused, then went on: not silent
        self.add_run('r5', self.log('r5', [('stdout', 'x'), refused]), summary='', spoke=True)       # it commented: not silent
        got = {r['run']: r['silent'] for r in folders.refusals(self.db, self.env)}
        self.assertEqual(got, {'r3': True, 'r4': False, 'r5': False})
        out = self.say(self.faults(logs=True))
        self.assertIn('Builder: refused in 3 run(s), most at /data/product (external_directory, 3); 1 of them ended with exit 0 and no report', out)

    def worktrees(self):
        """Job j2 (the Builder's, where every test run here is) works in one worktree; another job has the one beside it."""
        self.db.execute("INSERT INTO workspaces VALUES ('w-own', '/work/p/.yard/worktrees/J-2-check')")
        self.db.execute("INSERT INTO workspaces VALUES ('w-other', '/work/p/.yard/worktrees/J-1-build')")
        self.db.execute("UPDATE jobs SET execution_workspace_id = 'w-own' WHERE id = 'j2'")
        self.db.commit()

    def test_a_write_refused_in_another_jobs_folder_by_a_run_that_went_on_is_no_fault(self):
        # 14 Dec 2026: a checker copied a throwaway script into the build it was checking, was refused (that folder is read-only to it,
        # as it should be), ran the script from its own folder instead and finished. The health page said its work was lost.
        self.good_yard()
        self.worktrees()
        out = lambda text: ('stdout', json.dumps({'type': 'tool_result', 'content': text}))
        refused = out("cp: cannot create regular file '/work/p/.yard/worktrees/J-1-build/app/.peek.mjs': Read-only file system")
        self.add_run('w1', self.log('w1', [refused, out('ran it from its own folder')]), summary='PASS')
        self.assertEqual(folders.refusals(self.db, self.env), [])
        self.assertEqual(self.faults(logs=True).faults, [])
        # Asked for everything, it is still there, named as another job's folder.
        got = folders.refusals(self.db, self.env, everything=True)
        self.assertEqual([(r['path'], r['others']) for r in got], [('/work/p/.yard/worktrees/J-1-build/app/.peek.mjs', '/work/p/.yard/worktrees/J-1-build')])

    def test_a_run_that_ended_at_a_write_refused_in_another_jobs_folder_is_told_what_fixes_it(self):
        self.good_yard()
        self.worktrees()
        out = lambda text: ('stdout', json.dumps({'type': 'tool_result', 'content': text}))
        refused = out("cp: cannot create regular file '/work/p/.yard/worktrees/J-1-build/app/report.md': Read-only file system")
        self.add_run('w2', self.log('w2', [refused]), summary='', status='failed', code=1)       # it failed there
        self.add_run('w3', self.log('w3', [out('x'), refused]), summary='')                      # exit 0, no report: silent
        self.add_run('w4', self.log('w4', [refused, out('x')]), summary='', status='running')    # still working: not known yet
        got = folders.refusals(self.db, self.env)
        self.assertEqual(sorted(r['run'] for r in got), ['w2', 'w3'])
        self.assertTrue(all(r['others'] for r in got))
        self.assertIn("not the run's own folder: its run ended there", self.say(self.faults(logs=True)))
        self.assertIn('stays read-only', folders.fixed_by('read-only', 'claude_local', got[0]['others']))
        self.assertNotIn('writable_roots', folders.fixed_by('read-only', 'codex_local', got[0]['others']))

    def test_a_write_refused_in_the_projects_main_folder_is_judged_like_another_jobs_folder(self):
        # 14 Dec 2026: a builder ran the suite in its worktree and tried to copy the result into the project's main folder; the lead
        # touched a file there to see if he could. Main is closed to every run on purpose: work reaches it by landing.
        self.good_yard()
        self.worktrees()
        self.db.execute("INSERT INTO project_workspaces VALUES ('p-live', '/work/p', 1)")
        self.db.commit()
        out = lambda text: ('stdout', json.dumps({'type': 'tool_result', 'content': text}))
        self.add_run('m1', self.log('m1', [out("cp: cannot create regular file '/work/p/.yard/evidence.json': Read-only file system"), out('x')]), summary='NOT DONE: step 4')
        self.assertEqual(folders.refusals(self.db, self.env), [])
        self.assertEqual(folders.refusals(self.db, self.env, everything=True)[0]['others'], '/work/p')
        # The job's own worktree lies inside the project's folder and is still its own.
        self.assertEqual(folders.others_folder('/work/p/.yard/worktrees/J-2-check/x', '/work/p/.yard/worktrees/J-2-check', folders.job_folders(self.db)), '')
        # A run whose job has no folder of its own (the lead) is judged the same way.
        self.db.execute("UPDATE jobs SET execution_workspace_id = NULL WHERE id = 'j2'")
        self.db.commit()
        self.add_run('m2', self.log('m2', [out("touch: cannot touch '/work/p/docs/.t': Read-only file system"), out('x')]), summary='decided')
        self.assertEqual(folders.refusals(self.db, self.env), [])

    def test_a_write_refused_in_the_runs_own_folder_or_outside_any_job_is_a_fault_as_before(self):
        self.good_yard()
        self.worktrees()
        out = lambda text: ('stdout', json.dumps({'type': 'tool_result', 'content': text}))
        self.add_run('w5', self.log('w5', [out("touch: cannot touch '/work/p/.yard/worktrees/J-2-check/out.txt': Read-only file system"),
                                           out("bash: /yard/crew/plans/next.md: Read-only file system"), out('went on')]), summary='done')
        got = {r['path']: r['others'] for r in folders.refusals(self.db, self.env)}
        self.assertEqual(got, {'/work/p/.yard/worktrees/J-2-check/out.txt': '', '/yard/crew/plans/next.md': ''})

    def found(self, run, *texts, **kw):
        """The paths counted for one run whose tool printed `texts`, then whatever a run that goes on prints."""
        lines = [('stdout', json.dumps({'type': 'tool_result', 'content': t})) for t in (*texts, 'went on')]
        self.add_run(run, self.log(run, lines), **{'summary': 'done', **kw})
        return {r['path'] for r in folders.refusals(self.db, self.env) if r['run'] == run}

    def test_a_write_refused_in_a_place_this_computer_does_not_have_is_a_sandbox_tests_own(self):
        self.good_yard()
        got = self.found('n1', 'bash: /no-such-top-lighthouse/.git/config: Read-only file system',
                         'bash: /home/nonexistent-home/notes/.t: Read-only file system',
                         'bash: /Users/nonexistent-home/notes: Permission denied')
        self.assertEqual(got, set())
        self.assertEqual(len(folders.refusals(self.db, self.env, everything=True)), 3)

    def test_a_missing_folder_still_counts_for_a_mount_or_a_folder_the_bot_asked_for(self):
        self.good_yard()
        got = self.found('n2', 'cannot mount /no-such-top-lighthouse/repo',
                         'permission requested: external_directory (/no-such-top-lighthouse/data/*); auto-rejecting')
        self.assertEqual(got, {'/no-such-top-lighthouse/repo', '/no-such-top-lighthouse/data'})

    def test_a_denied_write_in_a_place_that_is_here_still_counts(self):
        self.good_yard()
        here = os.path.join(self.d, 'missing-file')   # its top folder is here, the file itself is not
        self.assertEqual(self.found('n3', f'bash: {here}: Permission denied'), {here})

    OWN_TMP = '/work/p/.yard/worktrees/J-2-check/tmp/probe/.git/packed-refs.lock'
    OWN_SCRATCH = '/tmp/botyard-run-j2-Ab12Cd/probe/home/owner.toml'

    def own_places(self):
        return [f'bash: {self.OWN_TMP}: Read-only file system', f'bash: {self.OWN_SCRATCH}: Read-only file system']

    def test_a_write_refused_below_the_runs_own_tmp_or_scratch_folder_by_a_run_that_went_on_is_no_fault(self):
        self.good_yard()
        self.worktrees()
        self.assertEqual(self.found('o1', *self.own_places()), set())
        self.assertEqual({r['path'] for r in folders.refusals(self.db, self.env, everything=True)}, {self.OWN_TMP, self.OWN_SCRATCH})

    def test_the_same_writes_count_when_the_run_failed_or_ended_silent(self):
        self.good_yard()
        self.worktrees()
        self.assertEqual(self.found('o2', *self.own_places(), status='failed', code=1), {self.OWN_TMP, self.OWN_SCRATCH})
        lines = [('stdout', json.dumps({'type': 'tool_result', 'content': t})) for t in self.own_places()]
        self.add_run('o3', self.log('o3', lines))
        self.assertEqual({r['path'] for r in folders.refusals(self.db, self.env) if r['run'] == 'o3'}, {self.OWN_TMP, self.OWN_SCRATCH})

    def test_the_folders_themselves_and_another_jobs_scratch_folder_still_count(self):
        self.good_yard()
        self.worktrees()
        paths = {'/tmp/botyard-run-j2-Ab12Cd', '/tmp/botyard-run-j1-Ab12Cd/x', '/work/p/.yard/worktrees/J-2-check/tmp',
                 '/work/p/.yard/worktrees/J-2-check/tmpfile'}
        self.assertEqual(self.found('o4', *[f'bash: {p}: Read-only file system' for p in sorted(paths)]), paths)

    # Throwaway files written only to learn whether a place is open: "no" is the answer that was wanted.
    WRITE_TESTS = ('/srv/lighthouse/.seeded.json.396.probe', '/srv/lighthouse/settings.probe', '/srv/lighthouse/.config/.w_probe')

    def test_a_refused_write_test_by_a_run_that_went_on_is_no_fault(self):
        self.good_yard()
        self.assertEqual(self.found('t1', *[f'bash: {p}: Read-only file system' for p in self.WRITE_TESTS]), set())
        self.assertEqual(self.found('t2', *[f'bash: {p}: Permission denied' for p in self.WRITE_TESTS], status='running'), set())
        self.assertEqual({r['path'] for r in folders.refusals(self.db, self.env, everything=True)}, set(self.WRITE_TESTS))
        self.assertEqual(self.faults(logs=True).faults, [])

    def test_a_refused_write_test_counts_when_the_run_failed_or_ended_silent(self):
        self.good_yard()
        texts = [f'bash: {p}: Read-only file system' for p in self.WRITE_TESTS]
        self.assertEqual(self.found('t3', *texts, status='failed', code=1), set(self.WRITE_TESTS))
        lines = [('stdout', json.dumps({'type': 'tool_result', 'content': t})) for t in texts]
        self.add_run('t4', self.log('t4', lines))
        self.assertEqual({r['path'] for r in folders.refusals(self.db, self.env) if r['run'] == 't4'}, set(self.WRITE_TESTS))

    def test_a_real_file_refused_beside_a_write_test_is_still_listed(self):
        self.good_yard()
        real = {'/srv/lighthouse/seeded.json', '/srv/lighthouse/w_probe', '/srv/lighthouse/.probe.json', '/srv/lighthouse/x.probe.py'}
        texts = [f'bash: {p}: Read-only file system' for p in [*sorted(real), *self.WRITE_TESTS]]
        self.assertEqual(self.found('t5', *texts), real)

    def test_a_write_tests_name_refused_for_something_other_than_a_write_still_counts(self):
        self.good_yard()
        got = self.found('t6', 'permission requested: external_directory (/srv/lighthouse/a.probe); auto-rejecting',
                         'cannot mount /srv/lighthouse/.w_probe')
        self.assertEqual(got, {'/srv/lighthouse/a.probe', '/srv/lighthouse/.w_probe'})

    def one_letters(self):
        os.makedirs(os.path.join(self.d, 'open', '.config'))
        return {os.path.join(self.d, 'open', name) for name in ('.config/x', '.config/.w', 'x.843')}

    def test_a_refused_one_letter_write_test_counts_only_when_the_run_did_not_go_on(self):
        self.good_yard()
        tests = self.one_letters()
        texts = [f'bash: {p}: Permission denied' for p in sorted(tests)]
        self.assertEqual(self.found('l1', *texts, 'bash: /srv/lighthouse/web: Permission denied'), {'/srv/lighthouse/web'})
        self.assertEqual(self.found('l2', *texts, status='failed', code=1), tests)

    def test_a_one_letter_file_that_is_there_and_longer_names_still_count(self):
        self.good_yard()
        there = os.path.join(self.d, 'x')
        with open(there, 'w'):
            pass
        real = {there, *(os.path.join(self.d, name) for name in ('xy', 'x.py', 'x843', '..x', 'no-such-folder/x'))}
        self.assertEqual(self.found('l3', *[f'bash: {p}: Permission denied' for p in sorted(real)]), real)
        other = os.path.join(self.d, 'y')
        self.assertEqual(self.found('l4', f"touch: cannot touch '{other}': Operation not permitted"), {other})

    # Another run's log, printed by a tool: its line breaks and quotes are written out, not made.
    QUOTED = (r"  File x, in makedirs\nPermissionError: [Errno 13] Permission denied: '/srv/lighthouse/old'\n=== next",
              r'{\"content\":\"bash: /srv/lighthouse/seen: Read-only file system\"}')

    def test_a_refusal_quoted_from_a_log_is_left_out_when_the_run_went_on(self):
        self.good_yard()
        self.assertEqual(self.found('q1', *self.QUOTED, 'bash: /srv/lighthouse/web: Permission denied'), {'/srv/lighthouse/web'})
        self.assertEqual({r['path'] for r in folders.refusals(self.db, self.env, everything=True)},
                         {'/srv/lighthouse/old', '/srv/lighthouse/seen', '/srv/lighthouse/web'})

    def test_a_quoted_refusal_counts_when_the_run_failed_or_ended_silent(self):
        self.good_yard()
        both = {'/srv/lighthouse/old', '/srv/lighthouse/seen'}
        self.assertEqual(self.found('q2', *self.QUOTED, status='failed', code=1), both)
        self.add_run('q3', self.log('q3', [('stdout', json.dumps({'type': 'tool_result', 'content': t})) for t in self.QUOTED]))
        self.assertEqual({r['path'] for r in folders.refusals(self.db, self.env) if r['run'] == 'q3'}, both)

    def test_a_refusal_also_seen_unquoted_or_on_a_raw_stream_line_still_counts(self):
        self.good_yard()
        self.assertEqual(self.found('q4', self.QUOTED[0], 'bash: /srv/lighthouse/old: Permission denied'), {'/srv/lighthouse/old'})
        self.add_run('q5', self.log('q5', [('stdout', self.QUOTED[0]), ('stdout', 'went on')]), summary='done')
        self.assertEqual({r['path'] for r in folders.refusals(self.db, self.env) if r['run'] == 'q5'}, {'/srv/lighthouse/old'})

    # A cache the program could do without: it says so on the line, and goes on.
    MARKER = '/srv/lighthouse/models/.no_exist/0a1b/chat_template.json'
    REF = '/srv/lighthouse/models/refs/main'
    NOT_CACHED = ('Could not cache non-existence of file. Will ignore error and continue. Error: '
                  f"[Errno 30] Read-only file system: '{MARKER}'")
    NOT_WRITTEN = f"Ignored error while writing commit hash to {REF}: [Errno 30] Read-only file system: '{REF}'."

    def all_found(self):
        return {r['path'] for r in folders.refusals(self.db, self.env, everything=True)}

    def test_a_refusal_the_program_said_it_will_ignore_is_left_out(self):
        self.good_yard()
        self.assertEqual(self.found('i1', self.NOT_CACHED, 'bash: /srv/lighthouse/web: Permission denied'), {'/srv/lighthouse/web'})

    def test_an_ignored_error_while_writing_is_left_out(self):
        self.good_yard()
        self.assertEqual(self.found('i2', self.NOT_WRITTEN, 'bash: /srv/lighthouse/web: Permission denied'), {'/srv/lighthouse/web'})

    def test_only_the_programs_own_words_just_before_the_refusal_count_as_ignored(self):
        self.good_yard()
        paths = [f'/srv/lighthouse/{n}' for n in ('a', 'b', 'c', 'd')]
        got = self.found('i3', f"warning: ignored: [Errno 30] Read-only file system: '{paths[0]}'",
                         f"Read-only file system: '{paths[1]}'. Will ignore error and continue",
                         f"{self.NOT_CACHED}; then rm: Permission denied: '{paths[2]}'",
                         f"{self.NOT_WRITTEN} cp: Read-only file system: '{paths[3]}'")
        self.assertEqual(got, set(paths))

    def test_an_ignored_refusal_counts_when_the_run_failed_or_ended_silent(self):
        self.good_yard()
        both = {self.MARKER, self.REF}
        self.assertEqual(self.found('i4', self.NOT_CACHED, self.NOT_WRITTEN, status='failed', code=1), both)
        lines = [('stdout', json.dumps({'type': 'tool_result', 'content': t})) for t in (self.NOT_CACHED, self.NOT_WRITTEN)]
        self.add_run('i5', self.log('i5', lines))
        self.assertEqual({r['path'] for r in folders.refusals(self.db, self.env) if r['run'] == 'i5'}, both)

    def test_the_same_path_refused_on_a_line_without_those_words_still_counts(self):
        self.good_yard()
        self.assertEqual(self.found('i6', self.NOT_CACHED, f'bash: {self.MARKER}: Read-only file system'), {self.MARKER})

    def test_everything_still_lists_an_ignored_refusal(self):
        self.good_yard()
        self.assertEqual(self.found('i7', self.NOT_CACHED, self.NOT_WRITTEN), set())
        self.assertEqual(self.all_found(), {self.MARKER, self.REF})

    def test_words_cut_off_a_long_lines_stretch_do_not_hide_a_refusal(self):
        self.good_yard()
        far = 'Will ignore error and continue. Error: ' + 'a ' * 600 + "Read-only file system: '/srv/lighthouse/far'"
        near = 'a ' * 600 + self.NOT_CACHED
        self.assertEqual(self.found('i8', far, near), {'/srv/lighthouse/far'})

    def test_a_desktop_librarys_own_dconf_folder_is_noise(self):
        self.good_yard()
        got = self.found('t7', "mkdir: cannot create directory '/run/user/1000/dconf': Read-only file system",
                         "unable to create file '/run/user/1001/dconf/user': Permission denied",
                         'bash: /run/user/1000/dconf-notes: Read-only file system',
                         'bash: /run/user/1000/lighthouse.sock: Read-only file system')
        self.assertEqual(got, {'/run/user/1000/dconf-notes', '/run/user/1000/lighthouse.sock'})
        self.assertNotIn('/run/user/1000/dconf', {r['path'] for r in folders.refusals(self.db, self.env, everything=True)})

    def test_old_runs_are_left_out_and_the_check_fails_on_a_refusal(self):
        self.good_yard()
        old = time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(time.time() - 30 * 3600))
        self.add_run('r6', self.log('r6', [('stderr', 'permission requested: external_directory (/data/p/*); auto-rejecting')]), started=old)
        self.assertEqual(self.faults(logs=True).faults, [])
        self.assertEqual(self.faults(logs=True, hours=48).faults[0][:7], 'Builder')

    def test_a_huge_line_is_not_slow(self):
        self.good_yard()
        ref = self.log('r7', [('stdout', 'a ' * 3_000_000 + ' Permission denied')])
        self.add_run('r7', ref)
        t = time.time()
        folders.refusals(self.db, self.env)
        self.assertLess(time.time() - t, 5)


class MadeUpPlaces(Yard):
    """A bot that reads, edits or runs a test file prints its made-up paths: a run that went on was not refused there."""
    log, add_run, found = Refusals.log, Refusals.add_run, Refusals.found

    # One refusal of each kind, at a path the test file below names.
    PRINTED = ('bash: /srv/lighthouse/old: Permission denied',
               'bash: /srv/lighthouse/web: Read-only file system',
               'permission requested: external_directory (/data/p/*); auto-rejecting',
               'cannot mount /srv/lighthouse/far')
    PATHS = {'/srv/lighthouse/old', '/srv/lighthouse/web', '/data/p', '/srv/lighthouse/far'}
    PRESENT = '/srv/lighthouse/present'   # named in the test file, and on this computer

    def setUp(self):
        super().setUp()
        self.good_yard()
        folders.TESTS = os.path.join(self.d, 'named')
        os.makedirs(folders.TESTS)
        with open(os.path.join(folders.TESTS, 'test_lighthouse.py'), 'w') as f:
            f.write(f"SEEN = {sorted(self.PATHS)!r}\nOTHER = ('{self.PRESENT}', '/srv/lighthouse/person/notes')\n# see /srv/lighthouse/said.\n")
        here = folders.is_here
        folders.is_here = lambda place: place == self.PRESENT or here(place)
        self.addCleanup(setattr, folders, 'is_here', here)

    def test_a_printed_made_up_path_of_each_kind_is_left_out_when_the_run_went_on(self):
        self.assertEqual(self.found('p1', *self.PRINTED), set())
        self.assertEqual(self.found('p2', *self.PRINTED, status='running'), set())
        self.assertEqual(self.faults(logs=True).faults, [])

    def test_a_path_below_a_made_up_place_is_left_out(self):
        self.assertEqual(self.found('p3', 'bash: /srv/lighthouse/web/x: Permission denied', 'bash: /srv/lighthouse/said: Permission denied'), set())

    def test_guard_a_made_up_path_counts_when_the_run_failed(self):
        self.assertEqual(self.found('p4', *self.PRINTED, status='failed', code=1), self.PATHS)

    def test_guard_a_made_up_path_counts_when_the_run_ended_silent(self):
        self.add_run('p5', self.log('p5', [('stdout', json.dumps({'type': 'tool_result', 'content': t})) for t in self.PRINTED]))
        self.assertEqual({r['path'] for r in folders.refusals(self.db, self.env)}, self.PATHS)

    def test_guard_a_named_path_that_is_here_still_counts(self):
        both = {self.PRESENT, self.PRESENT + '/x.json'}
        self.assertEqual(self.found('p6', *[f'bash: {p}: Permission denied' for p in sorted(both)]), both)

    def test_guard_a_path_no_test_names_still_counts(self):
        paths = {'/srv/lighthouse/unnamed', '/srv/lighthouse/webby', '/srv/lighthouse/web/../real'}
        self.assertEqual(self.found('p7', *[f'bash: {p}: Permission denied' for p in sorted(paths)]), paths)

    def test_guard_a_named_path_under_the_home_folder_still_counts(self):
        self.env = {**self.env, 'HOME': '/srv/lighthouse/person'}
        self.assertEqual(self.found('p8', 'bash: /srv/lighthouse/person/notes: Permission denied'), {'/srv/lighthouse/person/notes'})

    def test_everything_still_lists_a_made_up_path(self):
        self.assertEqual(self.found('p9', *self.PRINTED), set())
        self.assertEqual({r['path'] for r in folders.refusals(self.db, self.env, everything=True)}, self.PATHS)

    def test_guard_with_no_tests_folder_nothing_is_made_up(self):
        folders.TESTS = os.path.join(self.d, 'gone')
        self.assertEqual(self.found('p10', *self.PRINTED), self.PATHS)

    def test_the_paths_botyards_own_tests_print_are_made_up(self):
        folders.TESTS = HERE
        seen = [('denied', '/srv/lighthouse/old'), ('read-only', '/srv/lighthouse/web'), ('denied', '/srv/lighthouse/web/x'),
                ('denied', '/srv/lighthouse/far'), ('external_directory', '/srv/lighthouse/a.probe'), ('external_directory', '/data/p'),
                ('mount', '/no-such-top-lighthouse/repo'), ('external_directory', '/no-such-top-lighthouse/data')]
        words = {'denied': 'bash: {}: Permission denied', 'read-only': 'bash: {}: Read-only file system',
                 'external_directory': 'permission requested: external_directory ({}/*); auto-rejecting', 'mount': 'cannot mount {}'}
        self.assertEqual(self.found('p11', *[words[kind].format(path) for kind, path in seen]), set())


class Wired(unittest.TestCase):
    def test_health_and_the_timetable_run_the_check(self):
        with open(os.path.join(HERE, '..', 'health.py')) as f:
            self.assertIn("'folders'", f.read())
        with open(os.path.join(HERE, '..', 'timetable.json')) as f:
            jobs = {j['name']: j for j in json.load(f)['jobs']}
        row = jobs['folder-check']
        self.assertEqual(row['every'], '1h')
        self.assertIn('{scripts}/folder-check.py', row['command'])
        self.assertNotIn('--fix', row['command'], 'the check never changes a config')

    def test_the_cli_exits_1_on_a_fault_and_prints_one_line_each(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(check.main(['--home', d]), 1)
        self.assertIn('no bot\'s folders can be checked', out.getvalue())



class SeededCodexBot(Yard):
    """A Codex bot whose file names no folder, seeded from the crew's files, on a yard whose guards are links into a
    repository under the projects folder."""

    def setUp(self):
        super().setUp()
        self.projects = os.path.join(self.d, 'projects')
        source = os.path.join(self.projects, 'botyard', 'crew')
        os.makedirs(source)
        self.guards = []
        for name in ('guards.py', 'owner-guard.py', 'loop-guard.py'):
            os.rename(os.path.join(self.crew, name), os.path.join(source, name))
            os.symlink(os.path.join(source, name), os.path.join(self.crew, name))
            self.guards += [os.path.join(self.crew, name), os.path.join(source, name)]
        self.guards.append(os.path.join(self.crew, 'own', 'guard.json'))

    def seed(self, **settings):
        own = os.path.join(self.d, 'studio-bots')
        os.makedirs(own, exist_ok=True)
        json.dump({'bots': ['painter']}, open(os.path.join(own, 'crew.json'), 'w'))
        json.dump({'name': 'Painter', 'title': 'Painter', 'role': 'artist', 'ai': 'codex', 'model': 'm', 'effort': 'medium',
                   'minutes': 5, 'folder': None, **settings}, open(os.path.join(own, 'painter.json'), 'w'))
        places = crew_set.Places(self.env, home=self.d, crew=self.crew, projects=self.projects, path='/usr/bin', codex='/usr/bin/true')
        files = crew_set.CrewSet(self.env, places=places, own=own)
        config = files.config(files.spec('painter'))
        config['env']['CODEX_HOME'] = {'type': 'plain', 'value': self.codex()['CODEX_HOME']}
        os.makedirs(config['cwd'], exist_ok=True)
        self.db.execute('INSERT INTO agents VALUES (?,?,?,?,?)', ('a1', 'Painter', 'codex_local', 'idle', json.dumps({'adapterConfig': config})))
        self.project()
        self.job('j1', 'a1', workspace='w1')
        self.db.execute('INSERT INTO workspaces VALUES (?,?)', ('w1', self.work))
        self.db.commit()
        return config

    def test_it_cannot_write_a_guard_in_codex_own_sandbox(self):
        config = self.seed()
        self.assertEqual(config['cwd'], os.path.join(self.crew, 'sandbox', 'painter'))
        policy = folders.Policy('codex_local', config, self.env)
        self.assertEqual([p for p in self.guards if policy.write(p)], [])
        self.assertEqual(self.faults().faults, [])

    def test_in_botyards_sandbox_it_cannot_write_a_guard_and_still_works_in_its_worktree(self):
        config = self.seed(sandbox='engine')
        policy = folders.Policy('codex_local', config, self.env)
        self.assertEqual([p for p in self.guards if policy.write(p)], [])
        self.assertTrue(policy.write(os.path.join(config['cwd'], 'x')))
        self.assertEqual(self.faults().faults, [])

    def test_botyards_sandbox_is_judged_by_what_it_shows_not_by_codex_config(self):
        self.seed(sandbox='engine', folder=self.projects)
        said = self.say(self.faults())
        self.assertIn('Painter: can write what it must not', said)
        self.assertIn('guards.py', said)

    def sign_in(self, linked, **never):
        """A held bot with a sign-in (its own file, or a link to the owner's), and the studio's never list naming it."""
        config = self.seed(sandbox='engine')
        auth = os.path.join(config['env']['CODEX_HOME']['value'], 'auth.json')
        theirs = os.path.join(self.d, '.codex')
        os.makedirs(theirs, exist_ok=True)
        open(os.path.join(theirs, 'auth.json'), 'w').write('{}')
        open(os.path.join(theirs, 'config.toml'), 'w').write('')
        if linked:
            os.symlink(os.path.join(theirs, 'auth.json'), auth)
        else:
            open(auth, 'w').write('{}')
        rows = [{'path': auth, 'read': False, 'why': 'the sign-in'}, {'path': os.path.join(theirs, 'config.toml'), 'why': "the owner's Codex settings"}]
        json.dump({'never': rows + list(never.values())}, open(os.path.join(self.crew, 'own', 'folder-check.json'), 'w'))
        return config, auth, theirs

    def test_its_own_sign_in_in_botyards_sandbox_is_a_gap_not_a_fault(self):
        config, auth, theirs = self.sign_in(linked=False)
        got = self.faults()
        self.assertEqual(got.faults, [], self.say(got))
        self.assertTrue([g for g in got.gaps if auth in g and 'renew' in g], got.gaps)
        policy = folders.Policy('codex_local', config, self.env)
        self.assertFalse(policy.write(os.path.join(theirs, 'auth.json')), 'a run with its own sign-in does not get ~/.codex')

    def test_a_link_to_the_owners_sign_in_stays_a_fault_that_says_what_to_do(self):
        config, auth, theirs = self.sign_in(linked=True)
        said = self.say(self.faults())
        self.assertIn('the sign-in', said)
        self.assertIn('give the bot a sign-in of its own', said)
        self.assertNotIn("the owner's Codex settings", said, 'config.toml is read-only while the sign-in is shared')
        self.assertFalse(folders.Policy('codex_local', config, self.env).write(os.path.join(theirs, 'config.toml')))

    def test_with_its_own_sign_in_every_other_protected_path_stays_a_fault_whatever_its_name(self):
        other = os.path.join(self.crew, 'bot-writes', 'auth.json')
        os.makedirs(os.path.dirname(other), exist_ok=True)
        open(other, 'w').write('{}')
        self.sign_in(linked=False, other={'path': other, 'why': 'another sign-in'})
        said = self.say(self.faults())
        self.assertIn('another sign-in', said)
        self.assertNotIn('(the sign-in', said)

    def test_a_shared_sign_in_beside_settings_that_cannot_be_held_is_said(self):
        config, auth, theirs = self.sign_in(linked=True)
        policy = folders.Policy('codex_local', config, self.env)
        for name in ('config.toml', 'hooks.json', 'rules/default.rules', 'AGENTS.md', 'skills/new/SKILL.md', 'shell_snapshots/s.sh', 'tmp/arg0/apply_patch', 'memories/m.md'):
            self.assertFalse(policy.write(os.path.join(theirs, name)), name)
        self.assertTrue(policy.write(os.path.join(theirs, 'auth.json')), 'the sign-in is renewed there')
        os.remove(os.path.join(theirs, 'config.toml'))
        self.assertNotIn('your own Codex settings', self.say(self.faults()), 'a missing one is stood in for')
        os.symlink('elsewhere', os.path.join(theirs, 'rules'))
        said = self.say(self.faults())
        self.assertIn('can replace your own Codex settings', said)
        self.assertIn(os.path.join(theirs, 'rules'), said)


if __name__ == '__main__':
    unittest.main()
