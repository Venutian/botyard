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
BUS = {'XDG_RUNTIME_DIR': '/run/user/1000'}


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
        cmd = detach.scope_command(['sleep', '1'], pid=7, cgroup_file=cg(f'0::/{RUN}\n'), env=BUS, which=lambda n: '/usr/bin/' + n, exists=lambda p: True)
        self.assertEqual(cmd[:3], ['systemd-run', '--user', '--scope'])
        self.assertIn('--unit=botyard-detached-7.scope', cmd)
        self.assertEqual(cmd[-2:], ['sleep', '1'])

    def test_detached_scope_has_memory_swap_and_task_limits(self):
        gb = 1024 ** 3
        cmd = detach.scope_command(['sleep', '1'], pid=7, cgroup_file=cg(f'0::/{RUN}\n'), env=BUS, which=lambda n: '/usr/bin/' + n,
                                   total_mem=32 * gb, exists=lambda p: True)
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

    def test_no_systemd_run_where_the_sandbox_shuts_the_bus(self):
        # 9 Dec 2026: inside a run's sandbox systemd-run failed "Failed to connect to bus" and the job never ran at all.
        w = lambda n: '/usr/bin/' + n
        self.assertIsNone(detach.scope_command(['x'], cgroup_file=cg(f'0::/{RUN}\n'), env=BUS, which=w, exists=lambda p: False))
        self.assertIsNone(detach.scope_command(['x'], cgroup_file=cg(f'0::/{RUN}\n'), env={}, which=w, exists=lambda p: True))
        self.assertIsNotNone(detach.scope_command(['x'], cgroup_file=cg(f'0::/{RUN}\n'), env=BUS, which=w,
                                                  exists=lambda p: p.endswith('systemd/private')))

    def test_run_scope_is_recognised_by_name_only(self):
        self.assertTrue(detach.in_run_scope(cg(f'0::/{RUN}/child\n')))
        self.assertFalse(detach.in_run_scope(cg('0::/app.slice/botyard-run-abc.service\n')))
        self.assertFalse(detach.in_run_scope('/nonexistent/cgroup'))


class Keeper(unittest.TestCase):
    """Inside a sandboxed run the job is handed to the run's keeper (studio/server/engine/detached.mjs)."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)

    def answer_with(self, kind, body):
        """A keeper that answers the first request it sees."""
        import json
        import threading

        def keeper():
            for _ in range(100):
                reqs = [f for f in os.listdir(self.dir) if f.endswith('.json')]
                if reqs:
                    self.request = json.load(open(os.path.join(self.dir, reqs[0])))
                    with open(os.path.join(self.dir, reqs[0][:-5] + '.' + kind), 'w') as f:
                        json.dump(body, f)
                    return
                time.sleep(0.02)
        t = threading.Thread(target=keeper)
        t.start()
        return t

    def test_the_folder_is_used_only_in_a_run_with_a_keeper_and_never_from_a_detached_job(self):
        self.assertEqual(detach.keeper_dir({'BOTYARD_DETACH_DIR': self.dir}), self.dir)
        self.assertEqual(detach.keeper_dir({'BOTYARD_DETACH_DIR': ''}), '')
        self.assertEqual(detach.keeper_dir({'BOTYARD_DETACH_DIR': self.dir + '/gone'}), '')
        self.assertEqual(detach.keeper_dir({'BOTYARD_DETACH_DIR': self.dir, 'BOTYARD_DETACHED': '1'}), '')

    def test_a_request_names_the_command_its_folder_and_where_its_output_goes(self):
        t = self.answer_with('started', {'unit': 'botyard-detached-r1-1.scope', 'pid': 9})
        ok, said = detach.ask_keeper(['bash', '-c', 'make; touch tmp/job.done'], self.dir, cwd='/w', out='/w/tmp/job.log', wait=5)
        t.join()
        self.assertTrue(ok)
        self.assertEqual(said['unit'], 'botyard-detached-r1-1.scope')
        self.assertEqual(self.request, {'argv': ['bash', '-c', 'make; touch tmp/job.done'], 'cwd': '/w', 'out': '/w/tmp/job.log'})

    def test_a_refusal_is_said_and_no_answer_is_a_refusal_too(self):
        t = self.answer_with('refused', {'why': 'this run has already started 6 detached jobs'})
        self.assertEqual(detach.ask_keeper(['x'], self.dir, cwd='/w', out='', wait=5), (False, {'why': 'this run has already started 6 detached jobs'}))
        t.join()
        ok, said = detach.ask_keeper(['x'], tempfile.mkdtemp(), cwd='/w', out='', wait=0.3)
        self.assertFalse(ok)
        self.assertIn('did not answer', said['why'])

    def test_output_goes_to_the_file_this_command_writes_to_never_a_device_or_a_pipe(self):
        self.assertEqual(detach.output_file(readlink=lambda p: '/w/tmp/job.log', isfile=lambda p: True), '/w/tmp/job.log')
        self.assertEqual(detach.output_file(readlink=lambda p: '/dev/null', isfile=lambda p: True), '')
        self.assertEqual(detach.output_file(readlink=lambda p: 'pipe:[123]', isfile=lambda p: False), '')

    def test_what_the_keeper_started_is_read_back(self):
        import json
        json.dump({'argv': ['a'], 'cwd': '/w'}, open(os.path.join(self.dir, '1-2.started'), 'w'))
        open(os.path.join(self.dir, '1-3.refused'), 'w').write('{}')
        self.assertEqual(detach.started_jobs(self.dir), [{'argv': ['a'], 'cwd': '/w'}])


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
