"""A job started detached from a run survives the end of the run's scope (NGE-4131). The scope is made and ended the way the
engine does it (boundary.mjs): systemd-run --user --scope --unit=botyard-run-X.scope, then systemctl --user stop."""
import importlib.util
import os
import shutil
import subprocess
import tempfile
import time
import unittest

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
spec = importlib.util.spec_from_file_location('detach', os.path.join(CREW, 'detach.py'))
detach = importlib.util.module_from_spec(spec)
spec.loader.exec_module(detach)

RUN = 'user.slice/user-1000.slice/user@1000.service/app.slice/botyard-run-abc.scope'


def user_scopes_work():
    if not shutil.which('systemd-run'):
        return False
    return subprocess.run(['systemd-run', '--user', '--scope', '--quiet', '--collect', '--', 'true'],
                          capture_output=True, timeout=10).returncode == 0


def cg(text):
    f = tempfile.NamedTemporaryFile('w', suffix='.cg', delete=False)
    f.write(text)
    f.close()
    return f.name


class Command(unittest.TestCase):
    def test_a_process_in_a_run_scope_is_moved_to_a_scope_of_its_own(self):
        cmd = detach.scope_command(['sleep', '1'], pid=7, cgroup_file=cg(f'0::/{RUN}\n'), env={}, which=lambda n: '/usr/bin/' + n)
        self.assertEqual(cmd[:3], ['systemd-run', '--user', '--scope'])
        self.assertIn('--unit=botyard-detached-7.scope', cmd)
        self.assertEqual(cmd[-2:], ['sleep', '1'])

    def test_detached_scope_has_memory_swap_and_task_limits(self):
        gb = 1024 ** 3
        cmd = detach.scope_command(['sleep', '1'], pid=7, cgroup_file=cg(f'0::/{RUN}\n'), env={}, which=lambda n: '/usr/bin/' + n,
                                   total_mem=32 * gb)
        props = [cmd[i + 1] for i, a in enumerate(cmd[:cmd.index('--')]) if a == '-p']
        self.assertEqual(props, [f'MemoryMax={16 * gb}', f'MemorySwapMax={2 * gb}', 'TasksMax=8192'])

    def test_memory_cap_is_half_the_memory_and_never_below_4_gb(self):
        gb = 1024 ** 3
        self.assertEqual(detach.memory_max(32 * gb), 16 * gb)
        self.assertEqual(detach.memory_max(4 * gb), 4 * gb)
        self.assertEqual(detach.memory_max(0), 4 * gb)
        self.assertGreater(detach.memory_max(), 0)

    def test_nothing_changes_outside_a_run_scope_or_once_moved_or_without_systemd(self):
        free = cg('0::/user.slice/user-1000.slice/session-2.scope\n')
        w = lambda n: '/usr/bin/' + n
        self.assertIsNone(detach.scope_command(['x'], cgroup_file=free, env={}, which=w))
        self.assertIsNone(detach.scope_command(['x'], cgroup_file=cg(f'0::/{RUN}\n'), env={'BOTYARD_DETACHED': '1'}, which=w))
        self.assertIsNone(detach.scope_command(['x'], cgroup_file=cg(f'0::/{RUN}\n'), env={}, which=lambda n: None))

    def test_run_scope_is_recognised_by_name_only(self):
        self.assertTrue(detach.in_run_scope(cg(f'0::/{RUN}/child\n')))
        self.assertFalse(detach.in_run_scope(cg('0::/app.slice/botyard-run-abc.service\n')))
        self.assertFalse(detach.in_run_scope('/nonexistent/cgroup'))


@unittest.skipUnless(user_scopes_work(), 'no systemd user scopes on this computer')
class EndOfRun(unittest.TestCase):
    def end_a_run_that_started(self, launcher):
        """Start a dummy job from inside a fake run scope, end the scope, and say what the job left behind."""
        d = tempfile.mkdtemp()
        unit = f'botyard-run-test-detach-{os.getpid()}-{int(time.time() * 1000)}.scope'
        job = f"sleep 3; echo ran > {d}/block; touch {d}/job.done"
        inner = f"setsid nohup {launcher} bash -c '{job}' > {d}/log 2>&1 & sleep 1"
        subprocess.run(['systemd-run', '--user', '--scope', '--quiet', '--collect', f'--unit={unit}', '--', 'bash', '-c', inner], timeout=30)
        subprocess.run(['systemctl', '--user', 'stop', unit], capture_output=True, timeout=30)   # the run ends
        for _ in range(60):
            if os.path.exists(f'{d}/job.done'):
                break
            time.sleep(0.25)
        self.addCleanup(shutil.rmtree, d, True)
        return os.path.exists(f'{d}/block'), os.path.exists(f'{d}/job.done')

    def test_a_plain_detached_job_dies_with_the_run(self):
        self.assertEqual(self.end_a_run_that_started(''), (False, False))

    def test_a_job_started_through_botyard_detach_survives_and_writes_its_files(self):
        self.assertEqual(self.end_a_run_that_started(f'python3 {CREW}/detach.py'), (True, True))


if __name__ == '__main__':
    unittest.main()
