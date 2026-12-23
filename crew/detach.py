#!/usr/bin/env python3
"""botyard-detach: start a command so it keeps running after the Botyard run that started it ends. No AI.

    botyard-detach bash -c 'CMD > tmp/job.log 2>&1; touch tmp/job.done'
    setsid nohup botyard-detach CMD [ARGS...] > tmp/job.log 2>&1 &      (the older form; the same thing)

Inside a run: the run is held in a sandbox with a process namespace of its own, and everything in it ends
with the run, however it was detached; the sandbox also shuts the session bus systemd-run needs. So the command is handed
to the run's keeper, outside the sandbox (studio/server/engine/detached.mjs): it writes a request into the run's detach
folder ($BOTYARD_DETACH_DIR), and the keeper starts the command in a sandbox built like the run's own, in a scope of its
own with the run's limits and a time cap (six hours of running; time waiting in a queue does not count, and
nothing lives past a day), and answers within seconds. The command's output goes where this one's went (a
file), or nowhere. The answer is printed: "started outside your run" or why it was refused (exit 1).

Without a keeper (an older engine, a run that is not sandboxed), the earlier way below is used. Why: the engine starts each run's tool in a systemd scope (botyard-run-<run id>.scope, studio/server/engine/boundary.mjs) and,
when the tool ends, stops everything still in it, however it was detached (setsid, nohup, &). A probe or sim started that
way is gone with its waiters, its block files and its done file (an earlier run's probes all stopped at a queued
heavy-job wrapper's "waiting" line and nothing ran). This moves the command into a scope of its own under the user manager
(botyard-detached-<pid>.scope), outside the run's, then runs it. A script given here (a probe.sh that queues its own
heavy-job steps and touches a done file) is whole in that scope. A heavy-job wrapper can do the same for itself. Outside a run's scope, or without systemd-run, it just
runs the command.

    botyard-detach --check     prints "run scope" or "free" for this process: free means the end of the run leaves it alone
"""
import json
import os
import re
import shlex
import shutil
import sys
import time

RUN_SCOPE = re.compile(r'/botyard-run-[^/]*\.scope(/|$)')
GB = 1024 ** 3
SWAP_MAX = 2 * GB  # the same defaults a run's own scope gets (studio/server/engine/boundary.mjs)
TASKS_MAX = 8192


SELF_KILL_MSG = ("the pattern matches this command's own text and would kill it; "
                 "put the commands in a script file and start that, "
                 "or use a pattern that does not appear in the command")

SHELL_OP = re.compile(r'^[;&|<>()]+$')
VAR_ASSIGN = re.compile(r'^[A-Za-z_][A-Za-z0-9_]*=')
# Words that start a command without holding it: a pkill after these is still a command.
COMMAND_KEYWORDS = {'if', 'then', 'else', 'elif', 'while', 'until', 'do', 'time', 'coproc', '!', '{', '}'}
PKILL_VALUE_LETTERS = set('qgGPstuUFrO')  # pkill short options that take a value (so their value is not the pattern)
PKILL_VALUE_LONG = {'--queue', '--older', '--signal', '--pgroup', '--group', '--parent', '--session',
                    '--terminal', '--euid', '--uid', '--pidfile', '--runstates', '--cgroup', '--ns', '--nslist'}


def shell_words(text):
    """The shell words of a bash -c text, quotes removed, with ; & | < > ( ) as their own tokens,
    or [] when the text does not parse (unbalanced quotes)."""
    try:
        lex = shlex.shlex(text, posix=True, punctuation_chars=True)
        lex.whitespace_split = True
        return list(lex)
    except ValueError:
        return []


def pkill_full_patterns(text):
    """Each -f / --full pattern the command text hands to pkill, read the way pkill reads it:
    a regular expression, unquoted. A pattern that is a shell substitution ($x, `x`, $(x)) is a
    runtime value with no fixed place in the command line, so it is left out."""
    out = []
    cmds, cur = [], []
    for w in shell_words(text):
        if SHELL_OP.match(w):
            cmds.append(cur)
            cur = []
        else:
            cur.append(w)
    cmds.append(cur)
    for cmd in cmds:
        i = 0
        while i < len(cmd) and (VAR_ASSIGN.match(cmd[i]) or cmd[i] in COMMAND_KEYWORDS):
            i += 1
        if i >= len(cmd) or cmd[i] != 'pkill':
            continue
        full = pattern = None
        j, args = 0, cmd[i + 1:]
        while j < len(args):
            a = args[j]
            if a.startswith('--'):
                if a in PKILL_VALUE_LONG:
                    j += 2
                    continue
                if a == '--full':
                    full = True
                j += 1
                continue
            if a.startswith('-') and len(a) > 1:
                body = a[1:]
                if body.isdigit():  # a -<signal number>
                    j += 1
                    continue
                if 'f' in body:
                    full = True
                j += 2 if any(c in PKILL_VALUE_LETTERS for c in body) else 1
                continue
            if SHELL_OP.match(a):
                j += 1
                continue
            pattern = a  # the first operand is pkill's pattern
            break
        if full and pattern is not None and not pattern.startswith(('$', '`')):
            out.append(pattern)
    return out


def would_kill_itself(argv):
    """A refusal message when argv is a `bash -c` / `sh -c` whose text hands pkill a -f/--full
    pattern that, as a regular expression, matches the text itself (so pkill kills the shell that
    carries it before the rest of the command runs); otherwise None. pgrep -f fed to kill is the
    same trap but is left to callers: seeing it in a command is not proof it is used to kill."""
    if len(argv) < 3 or os.path.basename(argv[0]) not in ('bash', 'sh') or argv[1] != '-c':
        return None
    text = argv[2]
    for pattern in pkill_full_patterns(text):
        try:
            if re.search(pattern, text):
                return SELF_KILL_MSG
        except re.error:
            pass
    return None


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


def scope_command(argv, pid=None, cgroup_file='/proc/self/cgroup', env=None, which=shutil.which, total_mem=None, exists=os.path.exists):
    """The command that runs argv in a scope of its own, or None when it is not needed (not in a run scope, already left it)
    or cannot be done (no systemd-run)."""
    env = os.environ if env is None else env
    if env.get('BOTYARD_DETACHED') or not in_run_scope(cgroup_file) or not which('systemd-run'):
        return None
    # systemd-run needs the user manager's bus: a sandbox that shuts it would make the command fail without running at all.
    runtime = env.get('XDG_RUNTIME_DIR') or ''
    if not runtime or not any(exists(os.path.join(runtime, p)) for p in ('bus', 'systemd/private')):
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


ANSWER_WAIT = 30


def keeper_dir(env=None):
    """The run's detach folder when its keeper starts detached jobs, else ''."""
    env = os.environ if env is None else env
    d = env.get('BOTYARD_DETACH_DIR') or ''
    return d if d and not env.get('BOTYARD_DETACHED') and os.path.isdir(d) else ''


def output_file(fd=1, readlink=os.readlink, isfile=os.path.isfile):
    """The file this process's output goes to, or '' (a terminal, a pipe, /dev/null): the detached job writes there too."""
    try:
        target = readlink(f'/proc/self/fd/{fd}')
    except OSError:
        return ''
    return target if target.startswith('/') and isfile(target) and not target.startswith('/dev/') else ''


def ask_keeper(argv, folder, cwd=None, out=None, wait=ANSWER_WAIT, sleep=time.sleep, now=time.time):
    """(True, the keeper's answer) once the job is started outside the run, (False, why) when it is not."""
    base = f'{int(now() * 1000)}-{os.getpid()}'
    req = {'argv': list(argv), 'cwd': os.path.abspath(cwd or os.getcwd()), 'out': output_file() if out is None else out}
    tmp = os.path.join(folder, base + '.json.tmp')
    with open(tmp, 'w') as f:
        json.dump(req, f)
    os.replace(tmp, os.path.join(folder, base + '.json'))
    end = now() + wait
    while now() < end:
        for kind, ok in (('started', True), ('refused', False)):
            path = os.path.join(folder, f'{base}.{kind}')
            if os.path.exists(path):
                try:
                    with open(path) as f:
                        return ok, json.load(f)
                except (OSError, ValueError):
                    pass
        sleep(0.2)
    return False, {'why': f'the run\'s keeper did not answer in {wait} seconds'}


def started_jobs(folder):
    """What the keeper started for this run: [{argv, cwd, out, unit, ...}]."""
    out = []
    try:
        names = sorted(os.listdir(folder))
    except OSError:
        return out
    for name in names:
        if name.endswith('.started'):
            try:
                with open(os.path.join(folder, name)) as f:
                    out.append(json.load(f))
            except (OSError, ValueError):
                pass
    return out


def main(argv):
    folder = keeper_dir()
    if argv == ['--check']:
        print('free' if folder or not in_run_scope() else 'run scope')
        return 0
    if not argv or argv[0] in ('-h', '--help'):
        print(__doc__.strip())
        return 0 if argv else 2
    msg = would_kill_itself(argv)
    if msg:
        print(f"botyard-detach: refused: {msg}", file=sys.stderr)
        return 1
    if folder:
        out = output_file()
        ok, said = ask_keeper(argv, folder, out=out)
        if not ok:
            print(f"botyard-detach: not started: {said.get('why')}", file=sys.stderr)
            return 1
        if not out:
            print(f"botyard-detach: started outside your run ({said.get('unit') or 'pid ' + str(said.get('pid'))}); "
                  f"it keeps running after your run ends, for at most {int(said.get('maxSec', 0)) // 3600} hours of running (waiting in a queue does not count).")
        return 0
    leave_run_scope([sys.executable, os.path.realpath(__file__), *argv])
    try:
        os.execvp(argv[0], argv)
    except OSError as e:
        print(f'botyard-detach: cannot run {argv[0]}: {e.strerror}', file=sys.stderr)
        return 127


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
