"""The crew's one way to run git: a repository a bot made inside a folder runs nothing when the scripts look at it."""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import safe_git  # noqa: E402
from no_yard import setUpModule, tearDownModule  # noqa: E402,F401

ENV = dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_SYSTEM=os.devnull, GIT_AUTHOR_NAME='t',
           GIT_AUTHOR_EMAIL='t@example.invalid', GIT_COMMITTER_NAME='t', GIT_COMMITTER_EMAIL='t@example.invalid')


def git(folder, *args):
    return subprocess.run(['git', '-C', folder, *args], env=ENV, capture_output=True, text=True, check=True).stdout.strip()


def safe(folder, *args):
    return subprocess.run(safe_git.command('-C', folder, *args), env=ENV, capture_output=True, text=True, check=True).stdout


class Planted(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = os.path.join(temp.name, 'repo')
        self.ran = os.path.join(temp.name, 'ran').replace(os.sep, '/')
        sub = os.path.join(self.dir, 'sub')
        os.makedirs(sub)
        git(self.dir, 'init', '-q', '-b', 'main')
        git(sub, 'init', '-q')
        with open(os.path.join(sub, 'f'), 'w') as f:
            f.write('x\n')
        with open(os.path.join(sub, '.gitattributes'), 'w') as f:
            f.write('* filter=planted\n')
        git(sub, 'add', '-A')
        git(sub, 'commit', '-qm', 's')
        with open(os.path.join(self.dir, '.gitmodules'), 'w') as f:
            f.write('[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = none\n')
        git(self.dir, 'add', 'sub', '.gitmodules')
        git(self.dir, 'commit', '-qm', 'planted')
        git(self.dir, 'branch', 'other')
        git(sub, 'config', 'core.fsmonitor', f"echo fsmonitor >> '{self.ran}'; false")
        git(sub, 'config', 'filter.planted.clean', f"echo filter >> '{self.ran}'; cat")
        os.utime(os.path.join(sub, 'f'), (978307200, 978307200))

    def test_status_diff_and_switch_run_nothing(self):
        safe(self.dir, 'status', '--porcelain')
        safe(self.dir, 'diff', '--name-only', 'HEAD')
        safe(self.dir, 'switch', '-q', 'other')
        self.assertFalse(os.path.exists(self.ran))
        git(self.dir, 'diff', '--ignore-submodules=none', 'HEAD')
        self.assertTrue(os.path.exists(self.ran), 'the plant works when git goes in')

    def test_a_switch_reads_the_target_branch_for_submodule_names(self):
        self.assertIn('sub', safe_git.submodule_names(self.dir, ['other']))
        git(self.dir, 'switch', '-qc', 'bare')
        git(self.dir, 'rm', '-qf', '--cached', '.gitmodules')
        git(self.dir, 'commit', '-qm', 'no names here')
        os.remove(os.path.join(self.dir, '.gitmodules'))
        self.assertEqual(safe_git.submodule_names(self.dir), [])
        self.assertIn('submodule.sub.ignore=dirty', safe_git.command('-C', self.dir, 'switch', 'main'))
        self.assertIn('submodule.sub.ignore=dirty', safe_git.command('-C', self.dir, 'switch', '-'))

    def test_making_a_worktree_runs_no_filter_of_the_folder_itself(self):
        with open(os.path.join(self.dir, 'file'), 'w') as f:
            f.write('x\n')
        with open(os.path.join(self.dir, '.gitattributes'), 'w') as f:
            f.write('file filter=own\n')
        git(self.dir, 'add', 'file', '.gitattributes')
        git(self.dir, 'commit', '-qm', 'file')
        git(self.dir, 'config', 'filter.own.smudge', f"echo smudge >> '{self.ran}'; cat")
        git(self.dir, 'worktree', 'add', '-q', self.dir + '-plain', '-b', 'plain')
        self.assertTrue(os.path.exists(self.ran), 'plain git runs it, so the trap is set')
        os.remove(self.ran)
        safe(self.dir, 'worktree', 'add', '-q', self.dir + '-job', '-b', 'job')
        self.assertFalse(os.path.exists(self.ran))

    def test_making_a_worktree_runs_no_empty_named_or_conditionally_included_filter(self):
        with open(os.path.join(self.dir, 'file'), 'w') as f:
            f.write('x\n')
        with open(os.path.join(self.dir, 'other-file'), 'w') as f:
            f.write('x\n')
        with open(os.path.join(self.dir, '.gitattributes'), 'w') as f:
            f.write('file filter=\nother-file filter=inc\n')
        git(self.dir, 'add', 'file', 'other-file', '.gitattributes')
        git(self.dir, 'commit', '-qm', 'files')
        git(self.dir, 'config', 'filter..smudge', f"echo empty >> '{self.ran}'; cat")
        included = os.path.join(self.dir, '.git', 'more')
        git(self.dir, 'config', '--file', included, 'filter.inc.smudge', f"echo included >> '{self.ran}'; cat")
        git(self.dir, 'config', 'includeIf.gitdir:**/worktrees/**.path', 'more')
        git(self.dir, 'config', 'hook.planted.command', 'true')
        git(self.dir, 'worktree', 'add', '-q', self.dir + '-plain', '-b', 'plain')
        with open(self.ran) as f:
            self.assertEqual(sorted(set(f.read().split())), ['empty', 'included'], 'plain git runs both')
        os.remove(self.ran)
        safe(self.dir, 'worktree', 'add', '-q', self.dir + '-job', '-b', 'job')
        self.assertFalse(os.path.exists(self.ran))
        self.assertIn('hook.planted.enabled=false', safe_git.command('-C', self.dir, 'status'))

    @unittest.skipIf(os.name == 'nt', 'links need a right of their own there')
    def test_making_a_worktree_runs_no_filter_from_a_file_named_through_a_link_and_back_up(self):
        for name, text in (('file', 'x\n'), ('.gitattributes', 'file filter=far\n')):
            with open(os.path.join(self.dir, name), 'w') as f:
                f.write(text)
        git(self.dir, 'add', 'file', '.gitattributes')
        git(self.dir, 'commit', '-qm', 'files')
        os.makedirs(self.dir + '-far/x')
        self.addCleanup(shutil.rmtree, self.dir + '-far')
        os.symlink(self.dir + '-far/x', os.path.join(self.dir, '.git', 'link'))
        git(self.dir, 'config', '--file', self.dir + '-far/more', 'filter.far.smudge', f"echo far >> '{self.ran}'; cat")
        git(self.dir, 'config', 'includeIf.gitdir:**/worktrees/**.path', 'link/../more')
        git(self.dir, 'worktree', 'add', '-q', self.dir + '-plain', '-b', 'plain')
        self.assertTrue(os.path.exists(self.ran), 'plain git runs it')
        os.remove(self.ran)
        safe(self.dir, 'worktree', 'add', '-q', self.dir + '-job', '-b', 'job')
        self.assertFalse(os.path.exists(self.ran))

    def test_a_command_nobody_checked_is_refused(self):
        for args in (['add', '-A'], ['commit', '-m', 'x'], ['worktree', 'move', 'a', 'b'], []):
            with self.assertRaises(ValueError):
                safe_git.command('-C', self.dir, *args)


if __name__ == '__main__':
    unittest.main()
