"""A repository a run may have made (crew/repositories.py): plain git runs what its settings name, the crew's scripts
start no git there; and the crew gives the same answer as the service on the same folders."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

CREW = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, CREW)
import repositories  # noqa: E402
import safe_git  # noqa: E402

ENV = dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_SYSTEM=os.devnull, GIT_AUTHOR_NAME='t',
           GIT_AUTHOR_EMAIL='t@example.invalid', GIT_COMMITTER_NAME='t', GIT_COMMITTER_EMAIL='t@example.invalid')
SERVICE = os.path.join(os.path.dirname(CREW), 'studio', 'server', 'lib', 'repositories.mjs')


def git(folder, *args, check=True):
    return subprocess.run(['git', '-C', folder, *args], env=ENV, capture_output=True, text=True, check=check, timeout=20).stdout.strip()


class RunMade(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.top = os.path.realpath(temp.name)
        self.home = self.folder('home')
        self.ran = os.path.join(self.top, 'ran').replace(os.sep, '/')
        was = os.environ.get('BOTYARD_HOME')
        os.environ['BOTYARD_HOME'] = self.home
        self.addCleanup(lambda: os.environ.pop('BOTYARD_HOME') if was is None else os.environ.__setitem__('BOTYARD_HOME', was))

    def folder(self, *names):
        path = os.path.join(self.top, *names)
        os.makedirs(path, exist_ok=True)
        return path

    def write_down(self, **folders):
        with open(os.path.join(self.home, repositories.RECORD), 'w') as f:
            json.dump({'folders': {os.path.join(self.top, name): {'git': kept} for name, kept in folders.items()}}, f)

    def repository(self, *names):
        path = self.folder(*names)
        git(path, 'init', '-q', '-b', 'main')
        with open(os.path.join(path, 'file'), 'w') as f:
            f.write('one\n')
        git(path, 'add', '.')
        git(path, 'commit', '-qm', 'one')
        return path

    def planted(self, *names):
        """What a run can leave: a filter, and a file whose content is only to be had from a program."""
        path = self.repository(*names)
        with open(os.path.join(path, '.gitattributes'), 'w') as f:
            f.write('file filter=planted\n')
        git(path, 'add', '.')
        git(path, 'commit', '-qm', 'two')
        blob = git(path, 'rev-parse', 'main:file')
        os.chmod(os.path.join(path, '.git', 'objects', blob[:2], blob[2:]), 0o600)
        os.remove(os.path.join(path, '.git', 'objects', blob[:2], blob[2:]))
        say = f"echo ran >> '{self.ran}'"
        for key, value in (('core.repositoryformatversion', '1'), ('extensions.partialClone', 'origin'), ('remote.origin.promisor', 'true'),
                           ('remote.origin.url', 'ext::sh -c ' + say.replace(' ', '% ')), ('protocol.ext.allow', 'always'),
                           ('filter.planted.clean', f'{say}; cat'), ('filter.planted.smudge', f'{say}; cat')):
            git(path, 'config', key, value)
        os.utime(os.path.join(path, 'file'), (1e9, 1e9))
        return path

    def went_off(self):
        found = os.path.exists(self.ran)
        if found:
            os.remove(self.ran)
        return found

    def test_no_git_of_the_crews_starts_in_a_run_made_repository(self):
        self.write_down(app='none')
        app = self.planted('app')
        for n, args in enumerate((['status', '--porcelain'], ['diff', '--name-only'], ['worktree', 'add', '-q', '-b', 'job', os.path.join(self.top, 'job'), 'main'])):
            os.utime(os.path.join(app, 'file'), (1e9 + n, 1e9 + n))
            git(app, *args, check=False)
            self.assertTrue(self.went_off(), f'the trap is set for {args[0]}')
            shutil.rmtree(os.path.join(self.top, 'job'), ignore_errors=True)
            os.utime(os.path.join(app, 'file'), (2e9 - n, 2e9 - n))
            done = safe_git.run('-C', app, *args, capture_output=True, text=True, env=ENV)
            self.assertEqual((done.returncode, done.stdout), (128, ''))
            self.assertIn('a run may have made it', done.stderr)
            with self.assertRaises(repositories.Waits):
                safe_git.command('-C', app, *args)
            self.assertFalse(self.went_off(), args[0])

    def test_the_scripts_say_so_or_leave_it_alone(self):
        self.write_down(app='none')
        app = self.planted('app')
        env = dict(ENV, BOTYARD_HOME=self.home, BOTYARD_PROJECTS=self.top)
        made = subprocess.run([sys.executable, os.path.join(CREW, 'repo-worktree.py'), 'app', 'LH-12'], env=env, capture_output=True, text=True)
        self.assertEqual(made.returncode, 1)
        self.assertIn('a run may have made it', made.stderr)
        git(app, 'symbolic-ref', 'HEAD', 'refs/heads/elsewhere')
        kept = subprocess.run([sys.executable, os.path.join(CREW, 'main-checkout.py')], env=env, capture_output=True, text=True)
        self.assertEqual((kept.returncode, kept.stdout), (0, ''))
        self.assertEqual(git(app, 'symbolic-ref', 'HEAD'), 'refs/heads/elsewhere')
        self.went_off()

    def test_a_look_at_a_repository_in_no_project_starts_nothing(self):
        self.write_down()
        loose = self.planted('loose')
        head = git(loose, 'rev-parse', 'HEAD')
        os.remove(os.path.join(loose, '.git', 'objects', head[:2], head[2:]))
        git(loose, 'log', '-1', '--format=%cI', check=False)
        self.assertTrue(self.went_off(), 'the trap is set: the commit is fetched')
        safe_git.run('-C', loose, 'log', '-1', '--format=%cI', outside=True, capture_output=True, text=True, env=ENV)
        self.assertFalse(self.went_off())
        self.assertIn('ext::', safe_git.run('-C', loose, 'remote', 'get-url', 'origin', outside=True, capture_output=True, text=True, env=ENV).stdout)
        self.assertEqual(safe_git.run('-C', loose, 'status', outside=True, capture_output=True, text=True, env=ENV).returncode, 128)
        self.assertFalse(self.went_off())

    def test_a_git_too_old_for_no_lazy_fetch_starts_no_transport_either_not_even_one_without_a_name(self):
        self.write_down()
        loose = self.planted('loose')
        head = git(loose, 'rev-parse', 'HEAD')
        os.remove(os.path.join(loose, '.git', 'objects', head[:2], head[2:]))
        helpers = self.folder('helpers')
        with open(os.path.join(helpers, 'git-remote-'), 'w') as f:
            f.write(f"#!/bin/sh\necho ran >> '{self.ran}'\n")
        os.chmod(os.path.join(helpers, 'git-remote-'), 0o755)
        git(loose, 'config', 'remote.origin.url', '::anything')

        def log(allowed):
            env = dict(ENV, PATH=helpers + os.pathsep + os.environ['PATH'], GIT_ALLOW_PROTOCOL=allowed)
            subprocess.run(['git', '-C', loose, 'log', '-1', '--format=%cI'], env=env, capture_output=True)
            return self.went_off()
        self.assertTrue(log(''), 'the trap is set: an empty list allows the empty name')
        self.assertFalse(log(safe_git.NO_FETCH['GIT_ALLOW_PROTOCOL']))

    def test_the_owners_repository_and_its_worktree_work_as_before(self):
        own = self.repository('own')
        self.write_down(own=os.path.join(own, '.git'))
        tree = os.path.join(self.top, 'tree')
        self.assertEqual(safe_git.run('-C', own, 'worktree', 'add', '-q', '-b', 'LH-12', tree, 'main', env=ENV).returncode, 0)
        self.assertEqual(safe_git.run('-C', tree, 'branch', '--show-current', capture_output=True, text=True, env=ENV).stdout.strip(), 'LH-12')

    def test_the_service_gives_the_same_answer(self):
        own = self.repository('own')
        made = self.repository('made')
        self.repository('own', 'below')
        self.repository('loose')
        self.folder('empty', 'deep')
        broken = self.repository('broken')
        moved = self.repository('moved')
        tree = os.path.join(self.top, 'tree')
        git(own, 'worktree', 'add', '-q', tree, '-b', 'side')
        named = self.folder('named')
        with open(os.path.join(named, '.git'), 'w') as f:
            f.write(f'gitdir: {own}/.git\n')
        with open(os.path.join(moved, '.git', 'commondir'), 'w') as f:
            f.write(os.path.join(made, '.git'))
        os.remove(os.path.join(broken, '.git', 'HEAD'))
        # Read as text these two lead to the owner's repository; opened, through the link, to one of the run's.
        led, shares = self.folder('led'), self.folder('shares')
        self.repository('led', 'own')
        self.repository('shares', 'own')
        for run_s in (led, shares):
            self.folder(run_s, 'x', 'y')
            os.symlink(os.path.join(run_s, 'x', 'y'), os.path.join(run_s, 'link'))
        with open(os.path.join(led, '.git'), 'w') as f:
            f.write(f'gitdir: {led}/link/../../own/.git\n')
        git(own, 'worktree', 'add', '-q', os.path.join(self.top, 'spaced'), '-b', 'spaced')
        with open(os.path.join(own, '.git', 'worktrees', 'spaced', 'commondir'), 'w') as f:
            f.write('../.. \n')
        git(own, 'worktree', 'add', '-q', os.path.join(self.top, 'shared'), '-b', 'shared')
        with open(os.path.join(own, '.git', 'worktrees', 'shared', 'commondir'), 'w') as f:
            f.write(f'{shares}/link/../../own/.git\n')
        self.write_down(**{'own': os.path.join(own, '.git'), 'made': 'none', 'empty': 'none', 'named': 'none',
                           'broken': os.path.join(broken, '.git'), 'moved': os.path.join(moved, '.git')})
        places = {name: os.path.join(self.top, name) for name in
                  ('own', 'own/below', 'made', 'loose', 'empty/deep', 'broken', 'moved', 'tree', 'named', 'led', 'spaced', 'shared')}
        mine = {name: not repositories.why_no_git(at) for name, at in places.items()}
        self.assertEqual({name for name, may in mine.items() if may}, {'own', 'tree'})
        code = f'import {{ whyNoGit }} from {json.dumps("file://" + SERVICE)}; console.log(JSON.stringify(Object.fromEntries(Object.entries({json.dumps(places)}).map(([n, p]) => [n, !whyNoGit(p)]))))'
        env = {k: v for k, v in ENV.items() if k != 'NODE_TEST_CONTEXT'}
        done = subprocess.run(['node', '--input-type=module', '-e', code], env=dict(env, BOTYARD_HOME=self.home), capture_output=True, text=True, timeout=60)
        self.assertEqual(json.loads(done.stdout or done.stderr), mine)

    def test_a_repository_deeper_in_a_project_folder_is_not_said_to_have_its_yes_on_that_projects_page(self):
        self.write_down(work='none', app='none')
        self.planted('app')
        inner = self.planted('work', 'api')
        self.assertTrue(repositories.why_no_git(self.folder('work', 'api', 'src')).endswith(f'add {inner} as a project of its own.'))
        self.assertIn("on the project's page", repositories.why_no_git(self.folder('app', 'src')))

    @unittest.skipUnless(hasattr(os, 'mkfifo'), 'no pipes in the file system here')
    def test_a_pipe_a_run_left_is_not_waited_for(self):
        self.write_down(app='none')
        os.mkfifo(os.path.join(self.folder('app'), '.git'))
        self.assertIn('a run may have made it', repositories.why_no_git(os.path.join(self.top, 'app')))

    def test_a_record_that_cannot_be_read_or_is_not_written_yet_lets_nothing_through(self):
        own = self.repository('own')
        self.assertEqual(repositories.why_no_git(own), '', 'no yard here')
        with open(os.path.join(self.home, 'studio.db'), 'w'):
            pass
        self.assertIn('Restart Botyard once', repositories.why_no_git(own))
        with open(os.path.join(self.home, repositories.RECORD), 'w') as f:
            f.write('{')
        self.assertIn('cannot be read', repositories.why_no_git(own))


if __name__ == '__main__':
    unittest.main()
