#!/usr/bin/env python3
"""A build session that has started a heavy job registers it here, ends its run, and is woken in the SAME
session when the job's done file appears. No AI while it waits.

    botyard-wait.py DONEFILE [DONEFILE ...] [--note TEXT]
                                           register (run it right after starting the job, detached). Several
                                           done files are one wait: the session is woken once, when the LAST
                                           one appears. A second registration for the same job joins the
                                           wait already there, so one job's session is never woken per arm.
    botyard-wait.py --wake                    the pass that wakes sessions; Botyard's timetable runs it every
                                           minute and health.py runs it too. --dry prints the requests.

Inside a run whose keeper starts detached jobs ($BOTYARD_DETACH_DIR, crew/detach.py), a done file that no job started
with botyard-detach names is refused (exit 2): a job started with setsid, nohup or & stays in the run and ends with
it, so its done file never comes (waits registered for jobs that died that way never finish).
--not-mine registers it anyway, for a file something other than this run writes.

Sessions use it as `botyard-wait` (install.sh links it onto ~/.local/bin). A registration is {issueId, agentId,
doneFiles, doneFile (the first, for older readers), startedAt, note}. It leaves waits.json when it is woken, so
there it always means "still waiting", and is kept in waits-woken.json until a run picks the work up: a wake the
engine only queued or skipped, or whose run failed, is sent again after longer and longer (AGAIN_AFTER), and after
the last one a comment on the job says so. A wait is dropped when a run that started after its done files ended
without failing (a second wake would only re-read the whole session to find nothing new), when its job is closed,
handed to another bot or registers a new wait, or when it is a day old.
A deliberate end is an ordinary finished run with the job left in_progress: the engine counts only failed
or timed-out runs against a job's retries, so nothing is retried or blocked, and the session writes the
state of the wait in one comment so the wake finds it.
"""
import copy
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import botyard_home  # noqa: E402
import detach  # noqa: E402

HOME = os.path.expanduser('~')
API = os.environ.get('BOTYARD_API') or botyard_home.api()
FILE = botyard_home.state('waits.json')
DEAD_LOG = botyard_home.state('dead-waits.jsonl')  # one line per wait ended because its job had gone: the deaths stay countable
MAX_AGE = 24 * 3600
CLOSED = ('done', 'cancelled')
# Minutes after a wake before the next, while no run has picked the work up; after the last wait it is given up.
AGAIN_AFTER = (10, 20, 40, 60, 80, 100, 120)
FAILED = ('failed', 'timed_out')


def load(path=None):
    try:
        with open(path or FILE) as f:
            return json.load(f)
    except (OSError, ValueError):
        return []


def woken_path():
    """The waits already woken, kept apart so that what counts the waits in waits.json never counts these."""
    return os.path.join(os.path.dirname(FILE), 'waits-woken.json')


def save(waits, path=None):
    os.makedirs(os.path.dirname(FILE), exist_ok=True)
    # A new file under a name nothing can have planted: a bot may write this folder, and the wake pass is not held.
    handle, tmp = tempfile.mkstemp(dir=os.path.dirname(FILE), suffix='.tmp')
    with os.fdopen(handle, 'w') as f:
        json.dump(waits, f, indent=1)
    os.chmod(tmp, 0o644)
    os.replace(tmp, path or FILE)


def settle():
    """The list used to be waits.json in the crew's folder itself. Its entries are moved to where it is now, once, and a
    link is left at the old name for what still opens that. A run that cannot write the crew's folder leaves this to the
    wake pass."""
    folder = os.path.dirname(FILE)
    if os.path.basename(folder) != botyard_home.BOT_WRITES:
        return
    old = os.path.join(os.path.dirname(folder), os.path.basename(FILE))
    if os.path.islink(old):
        return
    link = f'{old}.{os.getpid()}.link'
    try:
        os.symlink(FILE, link)
        try:
            now = load()
            there = {w.get('issueId') for w in now}
            left = [w for w in load(old) if w.get('issueId') not in there]
            if left or not os.path.exists(FILE):
                save(now + left)
            os.replace(link, old)
        finally:
            if os.path.lexists(link):
                os.unlink(link)
    except OSError:
        pass


def files_of(wait):
    """The done files a wait is for: doneFiles, or the one doneFile of a registration made before lists."""
    return list(wait.get('doneFiles') or ([wait['doneFile']] if wait.get('doneFile') else []))


def register(done_files, note='', env=None, now=None, covers=None, uncover=False):
    """One wait per job: these done files join any the job's session registered before. `covers` holds, per done file,
    the detached jobs that can write it ({unit, pid, log, exitFile}): the wake pass ends the wait when they have all gone
    and the file is still missing. `uncover`: these files are written by something else (--not-mine), so no job of
    an earlier registration is taken to be the one that writes them."""
    env = env or os.environ
    if isinstance(done_files, str):
        done_files = [done_files]
    issue, agent = botyard_home.run_var('JOB_ID', env=env), botyard_home.run_var('BOT_ID', env=env)
    if not issue or not agent:
        raise SystemExit(f"botyard-wait: run it inside a job ({botyard_home.var_name('JOB_ID')} and {botyard_home.var_name('BOT_ID')} are not set)")
    settle()
    waits = load()
    before = [w for w in waits if w['issueId'] == issue]
    files = []
    for f in [x for w in before for x in files_of(w)] + [os.path.abspath(d) for d in done_files]:
        if f not in files:
            files.append(f)
    notes = [w.get('note') for w in before if w.get('note')] + ([note] if note else [])
    joined = {}
    mine_no_more = {os.path.abspath(d) for d in done_files} if uncover else set()
    for w in before + [{'covers': {os.path.abspath(f): jobs for f, jobs in (covers or {}).items()}}]:
        for f, jobs in (w.get('covers') or {}).items():
            joined.setdefault(f, [])
            joined[f] += [j for j in jobs if j not in joined[f]]
    joined = {f: jobs for f, jobs in joined.items() if f not in mine_no_more and jobs}
    waits = [w for w in waits if w['issueId'] != issue]
    waits.append({'issueId': issue, 'agentId': agent, 'doneFiles': files, 'doneFile': files[0],
                  'startedAt': min([w['startedAt'] for w in before] + [now or time.time()]), 'note': ' | '.join(notes)})
    if joined:
        waits[-1]['covers'] = joined
    save(waits)
    return waits[-1]


def _when(value):
    """An engine time (ISO) as seconds, or None."""
    from datetime import datetime
    try:
        return datetime.fromisoformat(str(value).replace('Z', '+00:00')).timestamp()
    except (TypeError, ValueError):
        return None


def call(method, path, body=None):
    headers = {'Content-Type': 'application/json'}
    if botyard_home.run_var('API_KEY'):  # a session has a key; the timer runs as the local board
        headers['Authorization'] = 'Bearer ' + botyard_home.run_var('API_KEY')
    req = urllib.request.Request(API + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers=headers)
    with urllib.request.urlopen(req, timeout=60) as res:
        raw = res.read()
    return json.loads(raw) if raw else {}


def run_id(r):
    """The engine's run records carry runId (live server); older shapes carry id."""
    return r.get('runId') or r.get('id')


def wake_request(wait, last_run):
    """The wake for a finished job. A heavy_job_done wake keeps the session; the issue_assigned fallback
    starts a fresh one (the engine resets the task session for that reason). After a failed or timed-out run it is the exact retry resume_phased
    sends; after an ordinary finished run it is a wake on the job under its own reason."""
    if last_run and last_run['status'] in ('failed', 'timed_out'):
        # The engine reads the job from the request only: without it the wake is skipped ("A wake needs a job").
        return {'source': 'automation', 'reason': 'retry_failed_run', 'failedRunId': run_id(last_run),
                'payload': {'issueId': wait['issueId']}}
    return {'source': 'automation', 'reason': 'heavy_job_done', 'payload': {'issueId': wait['issueId']}}


LIVE_STATES = ('active', 'activating', 'deactivating', 'reloading', 'refreshing')


def job_alive(job, run=subprocess.run):
    """True while a detached job runs, False once it has gone, None when nothing says (no unit or pid, no answer).
    Its scope decides where systemd answers (a reused pid cannot fool it); else its pid."""
    unit = job.get('unit')
    if unit:
        try:
            got = run(['systemctl', '--user', 'is-active', unit], capture_output=True, text=True, timeout=15)
            state = (got.stdout or '').strip().splitlines()[-1:] or ['']
            if state[0] in LIVE_STATES:
                return True
            if state[0] in ('inactive', 'failed'):  # an ended scope made with --collect is unknown, which reads inactive
                return False
        except (OSError, subprocess.SubprocessError):
            pass
    try:
        pid = int(job.get('pid') or 0)
    except (TypeError, ValueError):
        pid = 0
    if pid <= 1:
        return None
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except OSError:
        return True  # there, but not ours to signal
    return True


def folder_gone(done_file):
    """True when the folder a done file goes in does not exist. A folder that only cannot be looked at is not gone."""
    try:
        os.stat(os.path.dirname(done_file) or '.')
    except (FileNotFoundError, NotADirectoryError):
        return True
    except OSError:
        return False
    return False


def dead_files(wait, exists=os.path.exists, alive=job_alive):
    """The done files of a wait that can never come: its folder is gone (whatever the job is doing, covering job or not),
    or each detached job that could write it has gone and it is not there. The jobs are asked before
    the file is looked at again, so a job that touched it as it ended is not taken for dead."""
    out = []
    for f in files_of(wait):
        if folder_gone(f):
            out.append(f)
            continue
        jobs = (wait.get('covers') or {}).get(f) or []
        if not jobs or exists(f):
            continue
        if any(alive(j) is not False for j in jobs):
            continue
        if not exists(f):
            out.append(f)
    return out


def exit_code_of(job):
    """The exit code the keeper's wrapper wrote beside the request when the job ended by itself, or None."""
    try:
        with open(job.get('exitFile') or '') as fh:
            return int(fh.read().strip())
    except (OSError, ValueError):
        return None


def dead_reason(wait, dead):
    """What the session is told: which file never came, how its job ended (or that its folder is gone), and where its log
    is. (text, exit code, log)."""
    parts, code, log, gone = [], None, '', False
    for f in dead:
        if folder_gone(f):
            gone = True
            parts.append(f"The folder {os.path.dirname(f)} is gone, so {f} cannot come. Most often its worktree was removed "
                         f"because the work was merged (a temporary folder that was cleared looks the same). A job queued or "
                         f"started for it may still be running; the wait did not stop it.")
            continue
        for job in (wait.get('covers') or {}).get(f) or []:
            c = exit_code_of(job)
            where = job.get('out') or job.get('log') or ''
            if not log:  # the payload names the first job's log and exit code; the text names each
                log, code = where, c
            how = (f'it ended by itself with exit code {c}' if c is not None
                   else 'no exit code was left, so it was most likely stopped from outside (the 6 hour cap, a kill, a crash or the computer going down), '
                   'or its run\'s temp folder was cleared before this pass')
            parts.append(f"The detached job ({job.get('unit') or 'pid ' + str(job.get('pid'))}) that was to write {f} "
                         f"ended without writing it: {how}. Its log: {where or 'none was kept'}.")
    others = [f for f in files_of(wait) if f not in dead]
    if others:
        parts.append(f"The wait was also for {', '.join(others)}; it is dropped as a whole, so wait again for any job still running.")
    if gone:
        parts.append('The wait is dropped. Before you do anything else, check main for your commit: work that is merged '
                     'needs no second run. Never start the job again blindly.')
    else:
        parts.append('The wait is dropped. Read the log, fix what stopped it, and start the job again if it is still needed.')
    return ' '.join(parts), code, log


def send(api, wait, body):
    """Posts the wake; True when the engine refused heavy_job_done and it went as issue_assigned (a fresh session)."""
    try:
        api('POST', f"/agents/{wait['agentId']}/wakeup", body)
    except urllib.error.HTTPError as err:
        if err.code not in (400, 422) or body['reason'] != 'heavy_job_done':
            raise
        api('POST', f"/agents/{wait['agentId']}/wakeup",
            {'source': 'automation', 'reason': 'issue_assigned', 'payload': body['payload']})
        return True
    return False


def follow(wait, api, now, dry=False):
    """A wait already woken: None once it is finished with, else what to keep of it."""
    job = api('GET', f"/issues/{wait['issueId']}")
    # Handed on since the first wake: it is the new holder's work. (The holder is not the bot that registered:
    # a checker may wait on a job it does not hold.)
    if job.get('status') in CLOSED or job.get('assigneeAgentId') != wait.get('holder'):
        return None
    runs = sorted(api('GET', f"/issues/{wait['issueId']}/runs"), key=lambda r: r['createdAt'])
    if runs and runs[-1]['status'] in ('queued', 'running'):
        return wait
    if any(r['status'] not in FAILED and (_when(r.get('startedAt') or r.get('createdAt')) or 0) > wait['doneAt'] for r in runs):
        return None
    tries = wait['tries']
    if now - wait['wokenAt'] < AGAIN_AFTER[min(tries, len(AGAIN_AFTER)) - 1] * 60:
        return wait
    name = job.get('identifier', wait['issueId'])
    if dry:
        print('would give up on' if tries >= len(AGAIN_AFTER) else 'would wake again', name)
        return wait
    if tries >= len(AGAIN_AFTER):
        api('POST', f"/issues/{wait['issueId']}/comments", {'wake': False, 'body':
            f"The work this job waited for is over ({', '.join(files_of(wait))}), but the bot was woken {tries} times "
            f"and no run got through. It is not woken again. Wake the job by hand when its bot can run."})
        print('gave up on', name, 'after', tries, 'wakes')
        return None
    send(api, wait, wake_request(wait, runs[-1] if runs else None))
    print('woke', name, 'again, try', tries + 1)
    return {**wait, 'wokenAt': now, 'tries': tries + 1}


def end_dead(wait, dead, job, runs, api, dry=False):
    """Wakes the session of a wait that can never finish, with the reason, and says so on the job without waking it twice."""
    why, code, log = dead_reason(wait, dead)
    body = wake_request(wait, runs[-1] if runs else None)
    body['payload'] = {**body.get('payload', {}), 'issueId': wait['issueId'], 'why': why, 'exitCode': code, 'log': log}
    name = job.get('identifier', wait['issueId'])
    if dry:
        print('would end the dead wait of', name, json.dumps(body))
        return False
    if not wait.get('said'):  # said once, even if the wake fails and is tried again on the next pass
        try:
            api('POST', f"/issues/{wait['issueId']}/comments", {'body': why, 'wake': False})
            wait['said'] = True
        except (urllib.error.URLError, OSError) as err:
            print('could not say why on', name, ':', err)
    send(api, wait, body)
    count_death(wait, name, dead, code, log)
    print('ended the dead wait of', name, ':', why)
    return True


def count_death(wait, name, dead, code, log, now=None):
    """One line in DEAD_LOG for a wait ended because its job had gone, so the deaths can be counted after."""
    now = now or time.time()
    line = {'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(now)), 'job': name, 'issueId': wait['issueId'],
            'agentId': wait['agentId'], 'files': dead, 'exitCode': code, 'log': log,
            'waitedSec': int(now - wait.get('startedAt', now))}
    try:
        with open(DEAD_LOG, 'a') as fh:
            fh.write(json.dumps(line) + '\n')
    except OSError as err:
        print('could not count the dead wait of', name, ':', err)


def wake_pass(dry=False, now=None, api=None, exists=os.path.exists, mtime=os.path.getmtime, alive=job_alive):
    """Wakes each registered session whose done files all exist; ends a wait whose detached jobs have gone without
    writing a done file, or whose done file's folder has gone; wakes again the ones whose wake came to nothing; and
    drops stale or closed ones."""
    api = api or call
    now = now or time.time()
    if not dry:
        settle()
    seen = load()
    waiting = {w.get('issueId') for w in seen}
    keep, woken = [], []
    for wait in load(woken_path()):
        try:
            if now - wait['startedAt'] > MAX_AGE or wait['issueId'] in waiting:  # too old, or it waits for something new
                continue
            left = follow(wait, api, now, dry)
        except Exception as err:  # one bad registration must not stop the others or the save
            print('could not follow up a wake', wait.get('issueId'), 'kept for the next pass:', repr(err))
            left = wait
        if left:
            woken.append(left)
    for wait in copy.deepcopy(seen):
        if now - wait['startedAt'] > MAX_AGE:
            continue
        try:
            job = api('GET', f"/issues/{wait['issueId']}")
            if job.get('status') in CLOSED:
                continue
            files = files_of(wait)
            if not files or not all(exists(f) for f in files):
                dead = dead_files(wait, exists, alive) if files else []
                if not dead:
                    keep.append(wait)
                    continue
                runs = sorted(api('GET', f"/issues/{wait['issueId']}/runs"), key=lambda r: r['createdAt'])
                if (runs and runs[-1]['status'] in ('queued', 'running')) or not end_dead(wait, dead, job, runs, api, dry):
                    keep.append(wait)  # the session is still ending its run (or a dry pass): the next pass ends it
                else:
                    woken.append({**wait, 'wokenAt': now, 'tries': 1, 'doneAt': now, 'holder': job.get('assigneeAgentId')})
                continue
            runs = sorted(api('GET', f"/issues/{wait['issueId']}/runs"), key=lambda r: r['createdAt'])
            if runs and runs[-1]['status'] in ('queued', 'running'):
                keep.append(wait)  # the session is still ending its run; wake it on the next pass
                continue
            try:
                last_done = max(mtime(f) for f in files)
            except OSError:
                last_done = None
            started = _when(runs[-1].get('startedAt') or runs[-1].get('createdAt')) if runs else None
            if last_done and started and started > last_done and runs[-1]['status'] not in ('failed', 'timed_out'):
                print('dropped', job.get('identifier', wait['issueId']), ': its session already ran after the work was done')
                continue
            body = wake_request(wait, runs[-1] if runs else None)
            if dry:
                print('would wake', wait['agentId'], json.dumps(body))
                keep.append(wait)
                continue
            fresh = send(api, wait, body)
            woken.append({**wait, 'wokenAt': now, 'tries': 1, 'doneAt': last_done or now, 'holder': job.get('assigneeAgentId')})
            name = job.get('identifier', wait['issueId'])
            if fresh:
                print('woke', name, 'on a FRESH session (heavy_job_done was refused)')
            else:
                print('woke', name, 'on', ', '.join(files))
        except (urllib.error.URLError, OSError) as err:
            print('could not check a wait:', err)
            keep.append(wait)
        except Exception as err:  # one bad registration must not stop the others or the save
            print('could not handle wait', wait.get('issueId'), 'kept for the next pass:', repr(err))
            keep.append(wait)
    if not dry:
        save(woken, woken_path())
        new = [w for w in load() if w not in seen]  # registered while this pass ran: never written over
        keep = [w for w in keep if w['issueId'] not in {n['issueId'] for n in new}] + new
        save(keep)
    return keep


def covering(done_file, jobs):
    """The run's detached jobs that can write this done file: those whose command names it (by its full path, or as a
    path from the job's folder); when none does, each that works in a folder holding the file (a script may touch its
    own done file). A run's own folder is never '/'."""
    done = os.path.abspath(done_file)
    named, near = [], []
    for job in jobs:
        text = ' '.join(str(a) for a in job.get('argv') or [])
        cwd = os.path.abspath(job.get('cwd') or '/')
        inside = cwd != '/' and done.startswith(cwd.rstrip('/') + '/')
        if done in text or (inside and os.path.relpath(done, cwd) in text):
            named.append(job)
        elif inside:
            near.append(job)
    return named or near


def covered(done_file, jobs):
    """True when one of the run's detached jobs can write this done file."""
    return bool(covering(done_file, jobs))


def kept(job):
    """What a wait keeps of a covering job, to tell later whether it has gone and how it ended."""
    return {k: job.get(k) for k in ('unit', 'pid', 'out', 'log', 'exitFile') if job.get(k) not in (None, '')}


NOT_DETACHED = ('botyard-wait: refused. Nothing you started with botyard-detach writes {files}. A job started with '
                'setsid, nohup or & stays inside your run and ends with it, so this file would never come and your job '
                'would sit until a scan finds the wait dead. Start the job with botyard-detach, which runs it outside '
                'your run (botyard-detach bash -c \'CMD > tmp/job.log 2>&1; touch tmp/job.done\'), then run botyard-wait '
                'again. For a file something other than your run writes, add --not-mine.')


def private_tmp(done_file, env=None):
    """True inside a sandboxed run (a keeper folder) for a done file under /tmp that is not under the run's own temp
    folder ($TMPDIR, the one /tmp folder the run shares with its detached jobs and the host): the rest of /tmp is
    private to the run, so a detached job writes its own copy and the wake pass never sees it."""
    env = os.environ if env is None else env
    if not detach.keeper_dir(env) or not env.get('TMPDIR'):
        return False
    path = os.path.realpath(done_file)
    shared = os.path.realpath(env['TMPDIR'])
    return path.startswith('/tmp/') and not (path + '/').startswith(shared + '/')


def main(argv):
    if '--wake' in argv:
        wake_pass(dry='--dry' in argv)
        return
    args = [a for a in argv if not a.startswith('--')]
    note = argv[argv.index('--note') + 1] if '--note' in argv else ''
    args = [a for a in args if a != note]
    if not args:
        raise SystemExit(__doc__)
    import detach
    folder = detach.keeper_dir()
    covers = {}
    if folder and '--not-mine' not in argv:
        jobs = detach.started_jobs(folder)
        missing = [a for a in args if not covered(a, jobs)]
        if missing:
            print(NOT_DETACHED.format(files=', '.join(missing)), file=sys.stderr)
            raise SystemExit(2)
        # Only jobs that say how to tell they have gone: a wait whose jobs cannot be checked stays with the slower scan.
        covers = {os.path.abspath(a): [kept(j) for j in covering(a, jobs) if j.get('unit') or j.get('pid')] for a in args}
        covers = {f: jobs for f, jobs in covers.items() if jobs}
    for f in args:
        if private_tmp(f):
            print(f"botyard-wait: refused. {f} is in this run's own /tmp, which is a private folder: the job botyard-detach starts "
                  f"and the pass that wakes you cannot see it, so the file would never come. Put it in your job's tmp/ folder or "
                  f"under $TMPDIR ({os.environ.get('TMPDIR', '')}), start the command again with that path.", file=sys.stderr)
            raise SystemExit(2)
        folder = os.path.dirname(os.path.abspath(f))
        if not os.path.isdir(folder):
            print(f"botyard-wait: refused. Folder {folder} does not exist, so {f} can never be written there "
                  f"(touch makes no folders). Create it first (mkdir -p {folder}), then start the command again.", file=sys.stderr)
            raise SystemExit(2)
    w = register(args, note, covers=covers, uncover='--not-mine' in argv)
    shown = w['doneFiles'][0] if len(w['doneFiles']) == 1 else f"all of {', '.join(w['doneFiles'])}"
    print(f"registered: this session is woken once, when {shown} exist{'s' if len(w['doneFiles']) == 1 else ''}. Now write your state in one comment and end your run; do not wait.")


if __name__ == '__main__':
    main(sys.argv[1:])
