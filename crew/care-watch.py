#!/usr/bin/env python3
"""Checks the finished projects by script, so they cost no AI. Every hour (timetable `care-watch`).

A project at care level watch (CARE: watch in its description, care.py) is done: nobody plans work for it. Its checks
(a command each, in watch-checks.json) run here when they are due, every few days (CARE: watch every 3 days; 7 when
not said). Nothing is opened while they pass. When one turns red:

  - one job is opened in the project for the lead, with the check's output, and only one at a time per project;
  - never a second for the same failing check: the job is for the red streak, and a job closed while the check is
    still red is a fault on the health report (the owner's to see), not a new job;
  - when the check passes again its job is closed by this script, saying so.

Projects at keep or frozen run no check. Each run also counts the jobs bots and scripts still opened in keep, watch and
frozen projects in the last week (the engine refuses new ones; work already in flight may finish), for health.py.

The checks file (default <config>/watch-checks.json; --checks FILE names another):

    {"projects": {"Website": [{"name": "links", "command": ["node", "~/tools/link-check.mjs", "https://example.org"],
                               "timeout": 300}]}}

A command is a list (no shell); `~` is the user's home; a check passes when it exits 0.

    care-watch.py          run the checks that are due, open or close jobs
    care-watch.py --dry    say what is due and what it would do; run nothing
    care-watch.py --now    run every watch check now, due or not
"""
import argparse
import json
import os
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, HERE)
import botyard_home  # noqa: E402
import care  # noqa: E402

STATE = 'care-watch.json'
SIGN = '\n\n<!-- botyard-script: care-watch -->'
TAIL_LINES = 40
TAIL_CHARS = 3000
DEFAULT_TIMEOUT = 600
WEEK = 7 * 86400
ENDED = ('done', 'cancelled')


def stamp(text):
    try:
        return time.mktime(time.strptime(str(text or '')[:19], '%Y-%m-%dT%H:%M:%S')) - time.timezone
    except ValueError:
        return 0.0


def read_json(path, default):
    try:
        with open(path, encoding='utf8') as f:
            data = json.load(f)
        return data if isinstance(data, type(default)) else default
    except (OSError, ValueError):
        return default


def checks_of(config, name):
    rows = (config.get('projects') or {}).get(name) or []
    return [c for c in rows if isinstance(c, dict) and c.get('name') and isinstance(c.get('command'), list) and c['command']]


def run_command(check):
    """(ok, output tail) for one check: its command run with no shell, within its timeout."""
    cmd = [os.path.expanduser(str(a)) for a in check['command']]
    try:
        done = subprocess.run(cmd, capture_output=True, text=True, timeout=int(check.get('timeout') or DEFAULT_TIMEOUT),
                              cwd=os.path.expanduser(check['cwd']) if check.get('cwd') else None)
        out, ok = (done.stdout or '') + (done.stderr or ''), done.returncode == 0
        if not ok:
            out += f'\n(exit {done.returncode})'
    except subprocess.TimeoutExpired:
        out, ok = f"(timed out after {check.get('timeout') or DEFAULT_TIMEOUT} s)", False
    except OSError as err:
        out, ok = f'(could not run: {err})', False
    return ok, '\n'.join(out.strip().splitlines()[-TAIL_LINES:])[-TAIL_CHARS:]


def brief(project, check, every, tail):
    return (f"{project} is done (CARE: watch): nobody plans work for it, and a script checks it every {every} days. "
            f"Its check **{check['name']}** has turned red.\n\n"
            f"Command: `{' '.join(str(a) for a in check['command'])}`\n\nIts output (the end):\n```\n{tail}\n```\n\n"
            "Make it pass again: brief the fix for a builder (it may be outside the project: the site host, a link, a "
            "tool), or, if the check is wrong, say so in your report. Only this check is the work; plan nothing else "
            "here. The script runs the check again on its next round and closes this job itself when it passes."
            + SIGN)


def accumulating(projects, jobs, now):
    """{project: [refs]} of the jobs bots and scripts opened in the last week in projects at keep, watch or frozen,
    besides the watch check's own and the steps of work already in flight there."""
    quiet = {p['id']: p['name'] for p in projects if care.level_of(p.get('description')) in care.QUIET and not p.get('archivedAt')}
    out = {}
    for j in jobs:
        name = quiet.get(j.get('projectId'))
        if not name or now - stamp(j.get('createdAt')) > WEEK or care.made_by_owner(j):
            continue
        if j.get('parentId') or str(j.get('createdByUserId') or '') == care.WATCHER or care.base_title(j.get('title')) != str(j.get('title') or '').strip():
            continue
        out.setdefault(name, []).append(j.get('identifier') or j.get('id'))
    return out


def tick(projects, jobs, config, state, now, run_check=run_command, open_job=None, close_job=None, force=False, dry=False):
    """One round. Returns (lines said, new state). `open_job(project, title, text)` gives the new job's id;
    `close_job(id, text)` closes one. Pure apart from those and `run_check`."""
    said = []
    by_id = {j.get('id'): j for j in jobs}
    seen = dict(state.get('projects') or {})
    out = {'at': now, 'projects': {}, 'faults': [], 'accumulating': accumulating(projects, jobs, now)}
    for p in sorted(projects, key=lambda x: x.get('name') or ''):
        level, every, _ = care.care_of(p.get('description'))
        if level != 'watch' or p.get('archivedAt'):
            continue
        name = p['name']
        mine = dict((seen.get(name) or {}).get('checks') or {})
        checks = checks_of(config, name)
        if not checks:
            out['faults'].append(f'{name} is at watch but has no check set (watch-checks.json): nothing checks it')
            said.append(f'{name}: at watch with no check set.')
            out['projects'][name] = {'checks': mine}
            continue
        for check in checks:
            was = dict(mine.get(check['name']) or {})
            if not force and now - float(was.get('at') or 0) < every * 86400:
                continue
            if dry:
                said.append(f"{name}: {check['name']} is due (would run).")
                continue
            ok, tail = run_check(check)
            was.update({'at': now, 'ok': ok, 'tail': tail})
            job = by_id.get(was.get('job')) if was.get('job') else None
            job_open = bool(job) and job.get('status') not in ENDED
            if ok:
                said.append(f"{name}: {check['name']} passes.")
                if was.get('job') and job_open and close_job:
                    close_job(was['job'], f"The check **{check['name']}** passes again (care-watch.py). Closed." + SIGN)
                    said.append(f"{name}: closed {job.get('identifier') or was['job']}, its check passes again.")
                was.update({'redSince': None, 'job': None, 'jobFor': None})
            else:
                was['redSince'] = was.get('redSince') or now
                said.append(f"{name}: {check['name']} FAILS.")
            mine[check['name']] = was
        # One job per project at a time, and one per red streak of a check.
        open_one = any(c.get('job') and (by_id.get(c['job']) or {}).get('status') not in ENDED for c in mine.values() if by_id.get(c.get('job')))
        for cname, c in mine.items():
            if c.get('ok') is not False or dry:
                continue
            if c.get('jobFor') == c.get('redSince'):
                job = by_id.get(c.get('job'))
                if job and job.get('status') in ENDED:
                    out['faults'].append(f"{name}: the check {cname} is still red after its job {job.get('identifier') or c['job']} was closed")
                continue
            if open_one or not open_job:
                continue
            check = next((x for x in checks if x['name'] == cname), {'name': cname, 'command': ['?']})
            made = open_job(p, f'Watch: {name}: {cname} fails', brief(name, check, every, c.get('tail') or ''))
            c.update({'job': made, 'jobFor': c.get('redSince')})
            open_one = True
            said.append(f'{name}: opened a job for {cname}.')
        out['projects'][name] = {'checks': mine}
    for name, refs in out['accumulating'].items():
        out['faults'].append(f"{name} is at care level {care.level_of(next((p.get('description') for p in projects if p.get('name') == name), ''))} "
                             f"but {len(refs)} job(s) were opened there by bots or scripts this week: {', '.join(refs[:5])}")
    return said, out


def faults(env=None):
    """For health.py: the last round's faults (a watch project with no check, a check still red after its job closed,
    a quiet project that still gets AI jobs)."""
    data = read_json(botyard_home.state(STATE, env), {})
    if not data or time.time() - float(data.get('at') or 0) > 2 * 86400:
        return []
    return list(data.get('faults') or [])


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--dry', action='store_true')
    ap.add_argument('--now', action='store_true')
    ap.add_argument('--checks', default='')
    args = ap.parse_args(argv)
    api, studio = botyard_home.api(), botyard_home.studio_id()
    if not studio:
        print('no studio yet')
        return 0
    headers = {'Content-Type': 'application/json', **botyard_home.script_headers('care-watch')}

    def call(method, path, body=None):
        req = urllib.request.Request(api + path, data=json.dumps(body).encode() if body is not None else None, headers=headers, method=method)
        with urllib.request.urlopen(req, timeout=60) as res:
            return json.loads(res.read() or b'null')

    projects = call('GET', f'/companies/{studio}/projects') or []
    path = botyard_home.state(STATE)
    # The open jobs and those of the last week (accumulating counts the jobs made in a week: each is open or ended
    # since), and the job each check opened, however long ago: tick looks it up by its id.
    jobs = botyard_home.jobs_since(call, days=WEEK // 86400 + 1, studio=studio)
    have = {j.get('id') for j in jobs}
    for job_id in dict.fromkeys(c.get('job') for mine in (read_json(path, {}).get('projects') or {}).values() if isinstance(mine, dict)
                                for c in (mine.get('checks') or {}).values() if isinstance(c, dict)):
        if job_id and job_id not in have:
            job = botyard_home.job_by_code(call, job_id)
            if job:
                jobs.append(job)
                have.add(job_id)
    lead = next((a for a in call('GET', f'/companies/{studio}/agents') or [] if a.get('role') == 'ceo' and a.get('status') != 'terminated'), None)
    config = read_json(os.path.expanduser(args.checks) if args.checks else os.path.join(botyard_home.config_dir(), 'watch-checks.json'), {})

    def open_job(project, title, text):
        body = {'title': title, 'status': 'todo', 'priority': 'high', 'projectId': project['id'], 'description': text,
                **({'assigneeAgentId': lead['id']} if lead else {})}
        return (call('POST', f'/companies/{studio}/issues', body) or {}).get('id')

    def close_job(job_id, text):
        call('POST', f'/issues/{job_id}/comments', {'body': text})
        call('PATCH', f'/issues/{job_id}', {'status': 'done'})

    said, state = tick(projects, jobs, config, read_json(path, {}), time.time(), open_job=open_job, close_job=close_job, force=args.now, dry=args.dry)
    print('\n'.join(said) if said else 'No watch check is due.')
    for line in state['faults']:
        print(f'fault: {line}')
    if not args.dry:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path + '.part', 'w', encoding='utf8') as f:
            json.dump(state, f, indent=1)
        os.replace(path + '.part', path)
    return 0


if __name__ == '__main__':
    sys.exit(main())
