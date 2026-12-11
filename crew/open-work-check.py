#!/usr/bin/env python3
"""Open work that is not moving, found and settled. No AI.

On 24 Nov 2026 only 7 of 78 open jobs had a run going: 36 were older tries of a goal that had a newer job, and many
more sat "in progress" or "blocked" for days with nobody on them. A job says "in progress" only while work moves.

    python3 open-work-check.py            measure, settle what is safe, write crew/open-work.json, one line per action
    python3 open-work-check.py --dry      say what it would settle, change nothing
    python3 open-work-check.py --check    exit 1 when open work is still not moving after settling (for health.py)

What it settles, never touching a job with a run going on it, or one with open jobs under it (a request whose
steps are still at work), or one changed in the last `--idle` hours (12 by default):

    an older open try of a goal that has a newer job   closed (cancelled), with which job carries the goal now
    a job "in progress" with nothing done for a day     blocked, with why, so it is seen instead of looking busy

    a job about another job ("Unblock: LH-12: ...") once that job is done or cancelled   closed, with which
    a blocked job whose own branch holds nothing that is not in main                        done: its work is in main

What it only measures: jobs blocked for more than three days (each is someone's decision to make).
"""
import argparse
import datetime as dt
import json
import os
import re
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, HERE)
import botyard_home  # noqa: E402

OUT = 'open-work.json'
OPEN = ('todo', 'in_progress', 'blocked')
# What a job's title says beyond its goal: a fix round, a check, a track's step or round.
GOAL_NOISE = re.compile(r'^(?:fix \d+ of |check [a-z]+-\d+(?: \([^)]*\))?: |review [a-z]+-\d+: )|\s*·.*$|\s*\(round \d+\)$', re.I)
# A job about another job says so first: "Unblock: LH-12: ...", "Decide next step: LH-12: ...".
ABOUT = re.compile(r'^[A-Z][A-Za-z ]{2,30}: ([A-Z][A-Z0-9]*-\d+)\b')
STALL_HOURS = 24
BLOCKED_DAYS = 3


def goal_of(title):
    """The goal a job works on: "Fix 2 of Crew: X", "Crew: X · Build (round 3)" and "Crew: X" share one."""
    text = (title or '').strip()
    for _ in range(3):
        text = GOAL_NOISE.sub('', text).strip()
    return text.lower()


def when(job, *keys):
    for key in keys:
        text = job.get(key)
        if text:
            try:
                return dt.datetime.fromisoformat(str(text).replace('Z', '+00:00'))
            except ValueError:
                continue
    return None


def plan(jobs, live, now, idle_hours=12, requests=(), landed=(), unlanded=()):
    """What to do: [{'job', 'id', 'to', 'why'}] and what to say: {'stalled', 'blocked_long', 'duplicates'}.
    `live` holds the ids of jobs with a run going; `requests` the jobs of track requests still moving, which their
    track closes itself (a track runs on without its request's job, so a script never closes one). Pure, so it can be tested."""
    parents = {j.get('parentId') for j in jobs if j.get('status') in OPEN and j.get('parentId')} | set(requests)
    touched = lambda j: when(j, 'lastActivityAt', 'updatedAt', 'createdAt')
    resting = lambda j: j['id'] not in live and j['id'] not in parents and touched(j) and now - touched(j) >= dt.timedelta(hours=idle_hours)
    goals = {}
    for j in jobs:
        g = goal_of(j.get('title'))
        if g and j.get('status') in OPEN + ('done',):
            goals.setdefault(g, []).append(j)
    actions, closed = [], set()
    for g, family in goals.items():
        family.sort(key=lambda j: when(j, 'createdAt') or now)
        for older in family[:-1]:
            if older.get('status') not in OPEN or not resting(older):
                continue
            newer = [j for j in family if (when(j, 'createdAt') or now) > (when(older, 'createdAt') or now) and j['id'] != older['id']]
            if not newer:
                continue
            carrier = newer[-1]
            actions.append({'job': older.get('identifier'), 'id': older['id'], 'to': 'cancelled',
                            'why': f"Closed: an older try of this goal. {carrier.get('identifier')} ({carrier.get('status')}) carries it now."})
            closed.add(older['id'])
    by_code = {j.get('identifier'): j for j in jobs}
    for j in jobs:
        if j['id'] in closed or j.get('status') not in OPEN or not resting(j):
            continue
        about = ABOUT.match(j.get('title') or '')
        subject = by_code.get(about.group(1)) if about else None
        # A job whose own branch still holds work not in main is never closed for what it is about.
        if subject and subject['id'] != j['id'] and subject.get('status') in ('done', 'cancelled') and j.get('identifier') not in unlanded:
            actions.append({'job': j.get('identifier'), 'id': j['id'], 'to': 'cancelled',
                            'why': f"Closed: it is about {subject.get('identifier')}, which is {subject.get('status')} now."})
            closed.add(j['id'])
        elif j.get('status') == 'blocked' and j.get('identifier') in landed:
            actions.append({'job': j.get('identifier'), 'id': j['id'], 'to': 'done',
                            'why': 'Done: its branch holds nothing that is not in main, so its work is in main.'})
            closed.add(j['id'])
    for j in jobs:
        if j['id'] in closed or j.get('status') != 'in_progress' or not resting(j):
            continue
        idle = now - touched(j)
        if idle >= dt.timedelta(hours=STALL_HOURS):
            actions.append({'job': j.get('identifier'), 'id': j['id'], 'to': 'blocked',
                            'why': f"Blocked: nothing was done on it for {int(idle.total_seconds() // 3600)} hours and no run is on it. "
                                   "Whoever owns it picks it up again or closes it."})
    left_open = [j for j in jobs if j.get('status') in OPEN and j['id'] not in closed]
    say = {
        'stalled': sorted(j.get('identifier') for j in left_open if j.get('status') == 'in_progress' and resting(j)
                          and now - touched(j) >= dt.timedelta(hours=STALL_HOURS)),
        'blocked_long': sorted(j.get('identifier') for j in left_open if j.get('status') == 'blocked' and touched(j)
                               and now - touched(j) >= dt.timedelta(days=BLOCKED_DAYS)),
        'duplicates': sorted(g for g, family in goals.items() if sum(1 for j in family if j.get('status') in OPEN and j['id'] not in closed) > 1),
    }
    return actions, say


def in_main(jobs, studio):
    """(codes of blocked jobs whose own branch holds nothing that is not in main, codes of open jobs whose own branch
    still holds work that is not in main), over every project repo."""
    import importlib.util
    spec = importlib.util.spec_from_file_location('not_in_main', os.path.join(HERE, 'not-in-main.py'))
    nim = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(nim)
    wanted = {j.get('identifier') for j in jobs if j.get('status') in OPEN}
    blocked = {j.get('identifier') for j in jobs if j.get('status') == 'blocked'}
    out, held = set(), set()
    for repo in nim.project_repos(call('GET', f'/companies/{studio}/projects')):
        base = nim.main_of(repo)
        if not base:
            continue
        for branch in nim.git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split():
            match = nim.JOB_BRANCH.match(branch)
            if not match or match.group(1) not in wanted:
                continue
            if [x for x in nim.git(repo, 'cherry', base, branch).splitlines() if x.startswith('+')]:
                held.add(match.group(1))
            elif match.group(1) in blocked:
                out.add(match.group(1))
    return out - held, held


def call(method, path, body=None):
    req = urllib.request.Request(botyard_home.api() + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=60) as res:
        raw = res.read()
    return json.loads(raw) if raw else {}


def listed(studio, call=None, now=None):
    """The jobs a pass reads: the open ones, the done ones that can carry an open one's goal (a newer try was made
    after it, so it ended after it was made: done jobs are read back to when the oldest open job was made), and the
    done job an open one is about, asked for by its code."""
    call = call or globals()['call']
    now = time.time() if now is None else now
    rows = lambda got: got if isinstance(got, list) else (got or {}).get('issues', [])
    jobs = rows(call('GET', botyard_home.jobs_path(studio, status=OPEN)))
    made = [when(j, 'createdAt') for j in jobs]
    oldest = min([m.timestamp() for m in made if m] + [now])
    jobs += rows(call('GET', botyard_home.jobs_path(studio, status='done', settled_since=botyard_home.since(hours=(now - oldest) / 3600 + 1, now=now))))
    have = {j.get('identifier') for j in jobs}
    for j in list(jobs):
        about = ABOUT.match(j.get('title') or '') if j.get('status') in OPEN else None
        if about and about.group(1) not in have:
            subject = botyard_home.job_by_code(call, about.group(1))
            if subject and subject.get('status') == 'done':   # as before: a cancelled job was never in what is read
                jobs.append(subject)
            have.add(about.group(1))
    return jobs


def main(argv=None):
    parser = argparse.ArgumentParser(description='Open work that is not moving, found and settled.')
    parser.add_argument('--dry', action='store_true')
    parser.add_argument('--check', action='store_true')
    parser.add_argument('--idle', type=float, default=12, help='hours a job must be untouched before it is settled')
    args = parser.parse_args(argv)
    studio = botyard_home.studio_id()
    if not studio:
        print('Botyard is not running: nothing measured')
        return 0
    jobs = listed(studio)
    live = {r.get('issueId') for r in call('GET', f'/companies/{studio}/live-runs') if r.get('issueId')}
    moving = set()
    for status in ('working', 'not-in-main'):
        try:
            moving |= {r.get('jobId') for r in call('GET', f'/companies/{studio}/requests?status={status}&limit=500') if r.get('jobId')}
        except Exception:  # noqa: BLE001 - an engine with no tracks has no requests
            pass
    now = dt.datetime.now(dt.timezone.utc)
    landed, unlanded = in_main(jobs, studio)
    actions, say = plan(jobs, live, now, args.idle, moving, landed, unlanded)
    done = []
    for a in actions:
        if args.dry:
            print(f"would set {a['job']} {a['to']}: {a['why']}")
            continue
        try:
            call('POST', f"/issues/{a['id']}/comments", {'body': a['why']})
            call('PATCH', f"/issues/{a['id']}", {'status': a['to']})
            done.append(a)
            print(f"{a['job']} {a['to']}: {a['why']}")
        except Exception as err:  # noqa: BLE001 - one refused job never stops the rest
            print(f"{a['job']}: could not be set {a['to']}: {err}")
    out = {'at': now.isoformat(), 'settled': done, **say}
    if not args.dry:
        path = botyard_home.state(OUT)
        with open(path + '.tmp', 'w', encoding='utf8') as f:
            json.dump(out, f, indent=1)
        os.replace(path + '.tmp', path)
    print(f"open work: {len(done) if not args.dry else len(actions)} settled; {len(say['stalled'])} stalled, "
          f"{len(say['blocked_long'])} blocked over {BLOCKED_DAYS} days, {len(say['duplicates'])} goals with more than one open job")
    return 1 if args.check and (say['stalled'] or say['duplicates']) else 0


def faults():
    """For health.py: open work still not moving after the last settling (measured again when older than a day)."""
    try:
        with open(botyard_home.state(OUT), encoding='utf8') as f:
            data = json.load(f)
    except (OSError, ValueError):
        return []
    out = [f'{n} jobs are in progress with nothing done for a day: {", ".join(data["stalled"][:6])}' for n in [len(data.get('stalled') or [])] if n]
    out += [f'{n} goals have more than one open job: {", ".join(data["duplicates"][:4])}' for n in [len(data.get('duplicates') or [])] if n]
    return out


if __name__ == '__main__':
    sys.exit(main())
