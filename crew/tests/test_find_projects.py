"""find-projects.py: which repos in the project folders and on the GitHub account become projects. A fake `gh` on PATH
stands in for GitHub and the engine is a stand-in too. Nothing real is called, and the sign-in is never in any output."""
import importlib.util
import io
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timezone
from no_yard import setUpModule, tearDownModule  # noqa: E402,F401

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
sys.path.insert(0, CREW)
spec = importlib.util.spec_from_file_location('fp', os.path.join(CREW, 'find-projects.py'))
fp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fp)

SECRET = 'ghp_SECRETTOKEN123'
NOW = datetime(2026, 12, 1, tzinfo=timezone.utc)
RECENT, OLD = '2026-10-01T00:00:00Z', '2022-01-01T00:00:00Z'


def repo(name, **more):
    return {'name': name, 'full_name': f'me/{name}', 'description': 'a thing', 'private': False, 'fork': False, 'archived': False,
            'pushed_at': RECENT, 'size': 10, 'default_branch': 'main', 'html_url': f'https://github.com/me/{name}', 'owner': 'me', **more}


LIST = [repo('shop'), repo('forked', fork=True), repo('dead', archived=True), repo('HTML-CSS'), repo('oop_cpp'), repo('math-tutorial'),
        repo('hello-world'), repo('me.github.io'), repo('mine', private=True), repo('empty', description=''),
        repo('oldapp', pushed_at=OLD), repo('blocked'), repo('Shop-Two'), repo('plant-care-reminders-for-busy-people')]
RULES = {**json.load(open(os.path.join(CREW, 'find-project-rules.json'))), 'deny': [{'name': 'blocked', 'reason': 'owner said no'}]}


def judged(r, files=()):
    return fp.verdict(r, RULES, now=NOW, files=lambda _r: list(files))


class GitHubRule(unittest.TestCase):
    def test_keeps_real_projects_drops_the_rest(self):
        keep = {r['name'] for r in LIST if judged(r)[0]}
        self.assertEqual(keep, {'shop', 'mine', 'Shop-Two', 'plant-care-reminders-for-busy-people'})

    def test_every_drop_has_a_reason(self):
        why = {r['name']: judged(r)[1] for r in LIST if not judged(r)[0]}
        self.assertEqual(why['forked'], 'a fork')
        self.assertIn('archived', why['dead'])
        self.assertIn('coursework', why['HTML-CSS'])
        self.assertIn('coursework', why['oop_cpp'])
        self.assertIn('tutorial', why['math-tutorial'])
        self.assertIn('sample', why['hello-world'])
        self.assertIn('pages', why['me.github.io'])
        self.assertEqual(why['blocked'], 'owner said no')
        self.assertIn('README', why['empty'])
        self.assertEqual(why['oldapp'], 'no commits in 6 months')

    def test_a_recent_local_commit_keeps_an_old_push_alive(self):
        self.assertTrue(fp.verdict(repo('oldapp', pushed_at=OLD), RULES, now=NOW, last='2026-11-20T10:00:00+01:00')[0])

    def test_a_manifest_without_readme_is_kept_and_told_to_add_one(self):
        self.assertEqual(judged(repo('g', description=''), ['project.godot']), (True, 'no README: add one'))
        self.assertFalse(judged(repo('g', description=''), ['notes.txt'])[0])


class Names(unittest.TestCase):
    def test_short_names_follow_the_engines_rule(self):
        self.assertEqual(fp.short_name('plant-care-reminders-for-busy-people'), 'Plant Care')
        self.assertEqual(fp.short_name('tide_tables'), 'Tide Tables')
        self.assertEqual(fp.short_name('MyApp'), 'MyApp')
        self.assertEqual(fp.short_name('supercalifragilistic'), 'Supercalifragi')
        self.assertEqual(fp.short_name('shop.git'), 'Shop')

    def test_the_rule_is_read_from_the_engines_file(self):
        rule = fp.name_rule()
        engine = json.load(open(fp.NAME_RULE))
        self.assertEqual((rule['most'], rule['words']), (engine['most'], engine['words']))


def make_repo(root, name, remote=None, readme=True, date='2026-11-20T12:00:00'):
    path = os.path.join(root, name)
    os.makedirs(path)
    run = lambda *a, env=None: subprocess.run(['git', '-C', path, *a], check=True, capture_output=True, env=env)
    run('init', '-q', '-b', 'main')
    if readme:
        open(os.path.join(path, 'README.md'), 'w').write('# x\n')
    else:
        open(os.path.join(path, 'notes.txt'), 'w').write('x\n')
    env = {**os.environ, 'GIT_AUTHOR_DATE': date, 'GIT_COMMITTER_DATE': date, 'GIT_AUTHOR_NAME': 't', 'GIT_AUTHOR_EMAIL': 't@t',
           'GIT_COMMITTER_NAME': 't', 'GIT_COMMITTER_EMAIL': 't@t'}
    run('add', '.')
    run('commit', '-q', '-m', 'x', env=env)
    if remote:
        run('remote', 'add', 'origin', remote)
    return path


class Local(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.shop = make_repo(self.root, 'shop', 'git@github.com:me/shop.git')
        self.tool = make_repo(self.root, 'tool')
        make_repo(self.root, 'old-thing', date='2024-01-01T00:00:00')
        make_repo(self.root, 'backups')
        make_repo(self.root, 'tool-wt2')
        make_repo(self.root, 'notes', readme=False)
        make_repo(self.root, 'theirs', 'https://github.com/someone/lib.git')
        make_repo(self.root, '.dotty')
        os.makedirs(os.path.join(self.root, 'plain'))
        self.rules = {**RULES, 'owner': 'me'}

    def plan(self, projects, state=None, listed=None):
        local = fp.local_repos([self.root])
        return fp.plan(self.rules, LIST if listed is None else listed, projects, state or {}, local, 'github.com/me/mine', now=NOW,
                       files=lambda _r: [])

    def test_local_folders_are_judged_with_a_reason_each(self):
        out = self.plan([])
        new = {i['repo']: i for i in out['add']}
        self.assertEqual(new['shop']['folder'], os.path.realpath(self.shop), 'the GitHub repo is matched to its clone by remote')
        self.assertEqual(new['tool']['folder'], os.path.realpath(self.tool))
        self.assertIn('no remote', new['tool']['reason'])
        self.assertIsNone(new['mine']['folder'])
        self.assertIn('no local copy: clone https://github.com/me/mine', new['mine']['note'])
        why = {i['repo']: i['reason'] for i in out['drop']}
        self.assertEqual(why['old-thing'], 'no commits in 6 months')
        self.assertEqual(why['backups'], 'a backup')
        self.assertIn('working copy', why['tool-wt2'])
        self.assertIn('README or manifest', why['notes'])
        self.assertIn("another account's repo", why['theirs'])
        self.assertEqual(why['.dotty'], 'a hidden folder')
        self.assertEqual(why['plain'], 'not a git repo')
        self.assertEqual(len([i for i in out['add'] if i['repo'] == 'shop']), 1, 'one candidate for a repo and its clone')

    def test_new_projects_get_short_names(self):
        names = {i['repo']: i['name'] for i in self.plan([])['add']}
        self.assertEqual(names['plant-care-reminders-for-busy-people'], 'Plant Care')
        self.assertTrue(all(len(n) <= 14 and len(n.split()) <= 2 for n in names.values()))

    def test_matched_by_folder_or_remote_never_by_name_and_linked(self):
        by_folder = {'id': 'p1', 'name': 'Harbour', 'workspaces': [{'id': 'w1', 'cwd': self.shop}]}
        by_remote = {'id': 'p2', 'name': 'Studio', 'workspaces': [{'id': 'w2', 'cwd': '/nowhere', 'repoUrl': 'https://github.com/me/mine.git'}]}
        same_name = {'id': 'p3', 'name': 'Tool', 'workspaces': [{'id': 'w3', 'cwd': '/elsewhere'}]}
        out = self.plan([by_folder, by_remote, same_name])
        have = {i['repo']: i['project'] for i in out['have']}
        self.assertEqual(have['shop'], 'Harbour')
        self.assertEqual(have['mine'], 'Studio')
        self.assertNotIn('tool', have, 'a project with the same name is not the same repo')
        self.assertIn('another project', [i['reason'] for i in out['drop'] if i['repo'] == 'tool'][0])
        self.assertEqual(out['link'], [{'project': 'Harbour', 'projectId': 'p1', 'workspaceId': 'w1', 'repoUrl': 'https://github.com/me/shop'}])
        self.assertEqual(out['suggest'][0]['alias'], 'Botyard')

    def test_archived_dismissed_and_ignored_are_not_offered_again(self):
        arch = {'id': 'p2', 'name': 'Shop', 'archivedAt': 'x', 'workspaces': [{'cwd': self.shop}]}
        self.assertIn('you archived its project', [i['reason'] for i in self.plan([arch])['drop'] if i['repo'] == 'shop'])
        out = self.plan([], {'made': ['shop'], 'ignored': {'local:' + os.path.realpath(self.tool): 'you said no on the card'}})
        why = {i['repo']: i['reason'] for i in out['drop']}
        self.assertIn('archived or deleted', why['shop'])
        self.assertEqual(why['tool'], 'you said no on the card')


class Run(unittest.TestCase):
    """Whole runs with a fake gh on PATH and a fake engine."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        bindir = os.path.join(self.tmp, 'bin')
        os.makedirs(bindir)
        lines = '\n'.join(json.dumps(r) for r in LIST)
        gh = os.path.join(bindir, 'gh')
        open(gh, 'w').write(f"#!/bin/sh\ncase \"$*\" in *user/repos*) cat <<'X'\n{lines}\nX\n;; *contents*) echo package.json;; esac\n"
                            f"echo {SECRET} >&2\n")
        os.chmod(gh, os.stat(gh).st_mode | stat.S_IEXEC)
        self.path = os.environ['PATH']
        os.environ['PATH'] = bindir + os.pathsep + self.path
        self.calls, self.cards = [], {}

        def call(m, p, b=None):
            self.calls.append((m, p, b))
            if m == 'GET' and p.endswith('/interactions'):
                return [{'id': 'card-1', 'status': self.cards.get('card-1', 'pending')}]
            if m == 'POST' and p.endswith('/interactions'):
                return {'id': 'card-1'}
            if m == 'POST' and p.endswith('/issues'):
                return {'id': 'job-1'}
            return [] if m == 'GET' else {'id': 'x'}
        self.real = (fp.call, fp.tell_lead, fp.STATE, fp.OLD_STATE, fp.LOG, fp.origin_of, fp.local_repos)
        fp.call = call
        self.told = []
        fp.tell_lead = lambda company, names: self.told.append(names)
        fp.STATE, fp.OLD_STATE, fp.LOG = (os.path.join(self.tmp, n) for n in ('s.json', 'old.json', 'l.log'))
        fp.origin_of, fp.local_repos = lambda f: '', lambda roots: []

    def tearDown(self):
        os.environ['PATH'] = self.path
        fp.call, fp.tell_lead, fp.STATE, fp.OLD_STATE, fp.LOG, fp.origin_of, fp.local_repos = self.real

    def posts(self, end):
        return [c for c in self.calls if c[0] == 'POST' and c[1].endswith(end)]

    def test_dry_run_changes_nothing(self):
        out = fp.run('dry', rules=RULES, company='c')
        self.assertEqual([c for c in self.calls if c[0] != 'GET'], [])
        self.assertFalse(os.path.exists(fp.STATE))
        self.assertTrue(out['add'])

    def test_add_all_or_one_and_tell_the_lead_once(self):
        out = fp.run('add', ('github.com/me/shop',), rules=RULES, company='c')
        made = self.posts('/projects')
        self.assertEqual([b['name'] for _, _, b in made], ['Shop'])
        self.assertEqual(made[0][2]['status'], 'backlog')
        self.assertEqual(made[0][2]['description'], 'GOAL: a thing')
        self.assertEqual(made[0][2]['executionWorkspacePolicy']['workspaceStrategy'], {'type': 'git_worktree', 'baseRef': 'main'})
        self.assertEqual(self.told, [['Shop']])
        self.assertEqual(out['added'], ['Shop'])
        again = fp.run('add', rules=RULES, company='c', projects=[])
        self.assertNotIn('shop', [i['repo'] for i in again['add']], 'made once, never offered again')

    def test_ignore_keeps_one_out_for_good(self):
        fp.run('ignore', ('github.com/me/mine',), rules=RULES, company='c')
        out = fp.run('dry', rules=RULES, company='c')
        self.assertNotIn('mine', [i['repo'] for i in out['add']])
        self.assertIn('not a project', [i['reason'] for i in out['drop'] if i['repo'] == 'mine'][0])

    def test_the_daily_run_asks_on_one_card_and_a_yes_adds_them(self):
        fp.run('card', rules=RULES, company='c')
        self.assertEqual(len(self.posts('/issues')), 1)
        card = self.posts('/interactions')[0][2]
        self.assertEqual(card['kind'], 'request_confirmation')
        self.assertRegex(card['title'], r'^Found \d+ new projects: add\?$')
        self.assertEqual(self.posts('/projects'), [], 'nothing is added before the answer')
        fp.run('card', rules=RULES, company='c')
        self.assertEqual(len(self.posts('/interactions')), 1, 'the same ones are not asked twice')
        self.assertEqual(fp.run('settle', rules=RULES, company='c')['summary'], 'nothing to settle', 'still waiting')
        self.cards['card-1'] = 'accepted'
        self.assertEqual(fp.run('settle', ('another-card',), rules=RULES, company='c')['summary'], 'nothing to settle')
        out = fp.run('settle', ('card-1',), rules=RULES, company='c')
        self.assertIn('added', out['summary'])
        self.assertIn('Plant Care', [b['name'] for _, _, b in self.posts('/projects')])
        self.assertTrue([c for c in self.calls if c[0] == 'PATCH' and c[2] == {'status': 'done'}], 'the card job is closed')
        self.assertNotIn('card', json.load(open(fp.STATE)))

    def test_a_no_keeps_them_out_and_auto_add_skips_the_card(self):
        fp.run('card', rules=RULES, company='c')
        self.cards['card-1'] = 'rejected'
        fp.run('settle', rules=RULES, company='c')
        self.assertEqual(self.posts('/projects'), [])
        self.assertEqual(fp.run('dry', rules=RULES, company='c')['add'], [])
        os.remove(fp.STATE)
        self.calls.clear()
        fp.run('card', rules={**RULES, 'autoAdd': True}, company='c')
        self.assertEqual(self.posts('/interactions'), [])
        self.assertTrue(self.posts('/projects'))

    def test_credentials_never_in_output_or_state(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            fp.show(fp.run('add', rules=RULES, company='c'))
        blob = buf.getvalue() + open(fp.STATE).read() + open(fp.LOG).read()
        self.assertNotIn(SECRET, blob)
        self.assertNotIn('token', blob.lower())


class RateLimit(unittest.TestCase):
    """A 429 defers the run: exit 0, one honest line, never a crash."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.real = (fp.run, fp.LOG)
        fp.LOG = os.path.join(self.tmp, 'l.log')

    def tearDown(self):
        fp.run, fp.LOG = self.real

    def main_with(self, boom):
        def run(*a, **k):
            raise boom
        fp.run = run
        out = io.StringIO()
        with redirect_stdout(out):
            code = fp.main(['--card'])
        return code, out.getvalue(), (open(fp.LOG).read() if os.path.exists(fp.LOG) else '')

    def engine_429(self, headers):
        import email.message
        import urllib.error
        import urllib.request
        h = email.message.Message()
        for k, v in headers.items():
            h[k] = v
        err = urllib.error.HTTPError('http://x/y', 429, 'Too Many Requests', h, None)
        real = urllib.request.urlopen
        urllib.request.urlopen = lambda *a, **k: (_ for _ in ()).throw(err)
        try:
            with self.assertRaises(fp.TooManyRequests) as c:
                fp.call('GET', '/x')
        finally:
            urllib.request.urlopen = real
        return c.exception

    def test_engine_429_with_retry_after_defers(self):
        e = self.engine_429({'Retry-After': '120'})
        self.assertEqual(e.wait, '120')
        code, out, log = self.main_with(e)
        self.assertEqual(code, 0)
        self.assertIn('deferred', out)
        self.assertIn('retry after 120', log)

    def test_engine_429_without_retry_after_defers(self):
        e = self.engine_429({})
        self.assertEqual(e.wait, '')
        code, _out, log = self.main_with(e)
        self.assertEqual(code, 0)
        self.assertIn('deferred', log)
        self.assertNotIn('retry after', log)

    def test_gh_rate_limit_defers_and_other_failures_stay_quiet(self):
        real = subprocess.run
        def fake(stderr):
            return lambda *a, **k: subprocess.CompletedProcess(a, 1, '', stderr)
        try:
            subprocess.run = fake('gh: API rate limit exceeded (HTTP 403)')
            with self.assertRaises(fp.TooManyRequests):
                fp.gh('api', 'x')
            subprocess.run = fake('HTTP 429: Too Many Requests')
            with self.assertRaises(fp.TooManyRequests):
                fp.gh('api', 'x')
            subprocess.run = fake('not found')
            self.assertEqual(fp.gh('api', 'x'), '')
        finally:
            subprocess.run = real

    def test_real_errors_still_fail(self):
        code, _out, _log = self.main_with(ValueError('bad'))
        self.assertEqual(code, 1)


class OwnerFile(unittest.TestCase):
    def test_owner_file_merges_over_defaults_and_init_never_overwrites(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, 'find-projects.json')
            self.assertTrue(fp.init_owner_file(['a'], ['b'], 'because', path))
            self.assertFalse(fp.init_owner_file(['zzz'], [], 'x', path))
            rules = fp.load_rules(owner=path)
            self.assertEqual([x['name'] for x in rules['deny']], ['a'])
            self.assertEqual([x['name'] for x in rules['allow']], ['b'])
            self.assertEqual(fp.verdict(repo('a'), rules, now=NOW, files=lambda _r: []), (False, 'because'))
            self.assertTrue(fp.verdict(repo('b', description='', pushed_at=OLD), rules, now=NOW, files=lambda _r: [])[0])
            self.assertIn('skipFolders', rules)
            json.dump({'ignoreFolders': ['x'], 'owner': 'me', 'staleMonths': 3}, open(path, 'w'))
            rules = fp.load_rules(owner=path)
            self.assertEqual((rules['ignoreFolders'], rules['owner'], rules['staleMonths']), (['x'], 'me', 3))
            self.assertEqual(fp.load_rules(owner=os.path.join(d, 'missing.json'))['deny'], [])


if __name__ == '__main__':
    unittest.main()
