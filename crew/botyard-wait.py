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
doneFiles, doneFile (the first, for older readers), startedAt, note}. It is woken at most once, and dropped when its
job is closed or a day old, or when the session has already run since the last done file appeared (something else
woke it: a second wake would only re-read the whole session to find nothing new).
A deliberate end is an ordinary finished run with the job left in_progress: the engine counts only failed
or timed-out runs against a job's retries, so nothing is retried or blocked, and the session writes the
state of the wait in one comment so the wake finds it.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import botyard_home  # noqa: E402
import detach  # noqa: E402

HOME = os.path.expanduser('~')
API = os.environ.get('BOTYARD_API') or botyard_home.api()
FILE = botyard_home.state('waits.json')
MAX_AGE = 24 * 3600
CLOSED = ('done', 'cancelled')


def load():
    try:
        return json.load(open(FILE))
    except (OSError, ValueError):
        return []


def save(waits):
    tmp = FILE + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(waits, f, indent=1)
    os.replace(tmp, FILE)


def files_of(wait):
    """The done files a wait is for: doneFiles, or the one doneFile of a registration made before lists."""
    return list(wait.get('doneFiles') or ([wait['doneFile']] if wait.get('doneFile') else []))


def register(done_files, note='', env=None, now=None):
    """One wait per job: these done files join any the job's session registered before."""
    env = env or os.environ
    if isinstance(done_files, str):
        done_files = [done_files]
    issue, agent = botyard_home.run_var('JOB_ID', env=env), botyard_home.run_var('BOT_ID', env=env)
    if not issue or not agent:
        raise SystemExit(f"botyard-wait: run it inside a job ({botyard_home.var_name('JOB_ID')} and {botyard_home.var_name('BOT_ID')} are not set)")
    waits = load()
    before = [w for w in waits if w['issueId'] == issue]
    files = []
    for f in [x for w in before for x in files_of(w)] + [os.path.abspath(d) for d in done_files]:
        if f not in files:
            files.append(f)
    notes = [w.get('note') for w in before if w.get('note')] + ([note] if note else [])
    waits = [w for w in waits if w['issueId'] != issue]
    waits.append({'issueId': issue, 'agentId': agent, 'doneFiles': files, 'doneFile': files[0],
                  'startedAt': min([w['startedAt'] for w in before] + [now or time.time()]), 'note': ' | '.join(notes)})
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
        return {'source': 'automation', 'reason': 'retry_failed_run', 'failedRunId': run_id(last_run)}
    return {'source': 'automation', 'reason': 'heavy_job_done', 'payload': {'issueId': wait['issueId']}}


def wake_pass(dry=False, now=None, api=None, exists=os.path.exists, mtime=os.path.getmtime):
    """Wakes each registered session whose done files all exist, once, and drops stale or closed ones."""
    api = api or call
    now = now or time.time()
    keep = []
    for wait in load():
        if now - wait['startedAt'] > MAX_AGE:
            continue
        try:
            job = api('GET', f"/issues/{wait['issueId']}")
            if job.get('status') in CLOSED:
                continue
            files = files_of(wait)
            if not files or not all(exists(f) for f in files):
                keep.append(wait)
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
            try:
                api('POST', f"/agents/{wait['agentId']}/wakeup", body)
            except urllib.error.HTTPError as err:
                if err.code not in (400, 422) or body['reason'] != 'heavy_job_done':
                    raise
                api('POST', f"/agents/{wait['agentId']}/wakeup",
                    {'source': 'automation', 'reason': 'issue_assigned', 'payload': {'issueId': wait['issueId']}})
                print('woke', job.get('identifier', wait['issueId']), 'on a FRESH session (heavy_job_done was refused)')
                continue
            print('woke', job.get('identifier', wait['issueId']), 'on', ', '.join(files))
        except (urllib.error.URLError, OSError) as err:
            print('could not check a wait:', err)
            keep.append(wait)
        except Exception as err:  # one bad registration must not stop the others or the save
            print('could not handle wait', wait.get('issueId'), 'kept for the next pass:', repr(err))
            keep.append(wait)
    if not dry:
        save(keep)
    return keep


def covered(done_file, jobs):
    """True when one of the run's detached jobs can write this done file: it names its full path, or it works in a folder
    that holds the file (a script may touch its own done file). A run's own folder is never '/'."""
    done = os.path.abspath(done_file)
    for job in jobs:
        text = ' '.join(str(a) for a in job.get('argv') or [])
        cwd = os.path.abspath(job.get('cwd') or '/')
        if done in text or (cwd != '/' and done.startswith(cwd.rstrip('/') + '/')):
            return True
    return False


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
    if folder and '--not-mine' not in argv:
        jobs = detach.started_jobs(folder)
        missing = [a for a in args if not covered(a, jobs)]
        if missing:
            print(NOT_DETACHED.format(files=', '.join(missing)), file=sys.stderr)
            raise SystemExit(2)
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
    w = register(args, note)
    shown = w['doneFiles'][0] if len(w['doneFiles']) == 1 else f"all of {', '.join(w['doneFiles'])}"
    print(f"registered: this session is woken once, when {shown} exist{'s' if len(w['doneFiles']) == 1 else ''}. Now write your state in one comment and end your run; do not wait.")


if __name__ == '__main__':
    main(sys.argv[1:])
