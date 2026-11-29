#!/usr/bin/env python3
"""botyard-detach: start a command so it keeps running after the Botyard run that started it ends. No AI.

    setsid nohup botyard-detach CMD [ARGS...] > tmp/job.log 2>&1 &

Why: the engine starts each run's tool in a systemd scope (botyard-run-<run id>.scope, studio/server/engine/boundary.mjs) and,
when the tool ends, stops everything still in it, however it was detached (setsid, nohup, &). A probe or sim started that
way is gone with its waiters, its block files and its done file (an earlier run's probes all stopped at a queued
heavy-job wrapper's "waiting" line and nothing ran). This moves the command into a scope of its own under the user manager
(botyard-detached-<pid>.scope), outside the run's, then runs it. A script given here (a probe.sh that queues its own
heavy-job steps and touches a done file) is whole in that scope. A heavy-job wrapper can do the same for itself. Outside a run's scope, or without systemd-run, it just
runs the command.

    botyard-detach --check     prints "run scope" or "free" for this process: free means the end of the run leaves it alone
"""
import os
import re
import shutil
import sys

RUN_SCOPE = re.compile(r'/botyard-run-[^/]*\.scope(/|$)')
GB = 1024 ** 3
SWAP_MAX = 2 * GB  # the same defaults a run's own scope gets (studio/server/engine/boundary.mjs)
TASKS_MAX = 8192


def total_memory():
    try:
        return os.sysconf('SC_PAGE_SIZE') * os.sysconf('SC_PHYS_PAGES')
    except (ValueError, OSError):
        return 0


def memory_max(total=None):
    """Half the memory, at least 4 GB, in bytes: the default a run's scope gets, so a detached job cannot starve the machine."""
    total = total_memory() if total is None else total
    return max(4, total // GB // 2) * GB


def in_run_scope(cgroup_file='/proc/self/cgroup'):
    try:
        with open(cgroup_file) as f:
            return bool(RUN_SCOPE.search(f.read()))
    except OSError:
        return False


def scope_command(argv, pid=None, cgroup_file='/proc/self/cgroup', env=None, which=shutil.which, total_mem=None):
    """The command that runs argv in a scope of its own, or None when it is not needed (not in a run scope, already left it)
    or cannot be done (no systemd-run)."""
    env = os.environ if env is None else env
    if env.get('BOTYARD_DETACHED') or not in_run_scope(cgroup_file) or not which('systemd-run'):
        return None
    unit = f'botyard-detached-{pid or os.getpid()}.scope'
    return ['systemd-run', '--user', '--scope', '--quiet', '--collect', f'--unit={unit}', '--setenv=BOTYARD_DETACHED=1',
            '--description=A detached job that outlives the run that started it',
            '-p', f'MemoryMax={memory_max(total_mem)}', '-p', f'MemorySwapMax={SWAP_MAX}', '-p', f'TasksMax={TASKS_MAX}',
            '--', *argv]


def leave_run_scope(argv):
    """Replace this process with argv in a scope of its own. Returns only when that is not needed or not possible."""
    cmd = scope_command(argv)
    if cmd:
        try:
            os.execvp(cmd[0], cmd)
        except OSError:
            pass


def main(argv):
    if argv == ['--check']:
        print('run scope' if in_run_scope() else 'free')
        return 0
    if not argv or argv[0] in ('-h', '--help'):
        print(__doc__.strip())
        return 0 if argv else 2
    leave_run_scope([sys.executable, os.path.realpath(__file__), *argv])
    try:
        os.execvp(argv[0], argv)
    except OSError as e:
        print(f'botyard-detach: cannot run {argv[0]}: {e.strerror}', file=sys.stderr)
        return 127


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
