#!/usr/bin/env python3
"""Merged without rework: per bot and per model, how much of the work that reached main got there on the first try.
No AI.

A piece of work is a build and everything that redid it: the same job sent back after a failed check, failed tests or
a merge that conflicted (send_back.py marks each time on the job), and the older way of a new job "Fix 1 of <title>".
It counts once, for the bot and the model that built it first, when its commit is in its project's main branch:

    first try   it reached main and was never sent back and never needed a fix job
    reworked    it reached main after one or more round trips

What it writes, for the crew map and the crew's weekly numbers (<crew folder>/rework.json):

    {"days": 7, "at": ..., "bots": {"Builder": {"merged": 4, "firstTry": 3, "reworked": 1, "roundTrips": 2, "share": 0.75}},
     "models": {"claude-sonnet-4-5": {...}}}

    python3 rework.py            count the last 7 days and write the file
    python3 rework.py --days 30  over another span
    python3 rework.py --print    say the numbers, write nothing
"""
import argparse
import datetime as dt
import importlib.util
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, HERE)
import botyard_home  # noqa: E402
import safe_git  # noqa: E402
import send_back  # noqa: E402

OUT = 'rework.json'
FIX = re.compile(r'^Fix (\d+) of ', re.I)
# What a title says beyond its goal: a fix round, a track's round, a check's prefix.
ROUND = re.compile(r'\s*\(round \d+\)\s*$', re.I)
COMMIT = re.compile(r'^\W*COMMIT:\W*([0-9a-f]{7,40})', re.I | re.M)
CHECK = re.compile(r'^(?:Check|Review|Ruling|Score|Audit)\b', re.I)


def call(method, path, body=None):
    req = urllib.request.Request(botyard_home.api() + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=60) as res:
        raw = res.read()
    return json.loads(raw) if raw else {}


def goal(title):
    """The goal a job works on, with its fix-round and round words taken off."""
    return ROUND.sub('', FIX.sub('', (title or '').strip())).strip().lower()


def stamp(text):
    try:
        return dt.datetime.fromisoformat(str(text).replace('Z', '+00:00')).timestamp()
    except ValueError:
        return 0.0


def chains(jobs, builders):
    """The builds grouped into pieces of work: {goal: [jobs, oldest first]}, only those a builder made."""
    out = {}
    for job in jobs:
        title = job.get('title') or ''
        if job.get('assigneeAgentId') not in builders or CHECK.match(title) or job.get('status') == 'cancelled':
            continue
        out.setdefault(goal(title), []).append(job)
    for items in out.values():
        items.sort(key=lambda j: j.get('createdAt') or '')
    return out


def tally(jobs, builders, names, rounds_of, merged_of, model_of, since):
    """Per bot and per model: merged, firstTry, reworked and roundTrips, for work whose last job closed since `since`.

    rounds_of(job)  -> how many times the job was sent back
    merged_of(job)  -> True when the job's commit is in its project's main
    model_of(job)   -> the model that built it ('' when unknown)"""
    bots, models = {}, {}
    for items in chains(jobs, builders).values():
        last = max(items, key=lambda j: j.get('completedAt') or j.get('updatedAt') or '')
        if last.get('status') != 'done' or stamp(last.get('completedAt') or last.get('updatedAt')) < since:
            continue
        if not any(merged_of(j) for j in items if j.get('status') == 'done'):
            continue
        first = items[0]
        # Each send-back on a job is a round trip, and so is each newer job made to redo it (a fix job, a track's round).
        trips = sum(rounds_of(j) for j in items) + sum(1 for j in items[1:] if FIX.match(j.get('title') or '') or ROUND.search(j.get('title') or ''))
        for key, book in ((names.get(first.get('assigneeAgentId')) or 'unknown', bots), (model_of(first) or 'unknown', models)):
            row = book.setdefault(key, {'merged': 0, 'firstTry': 0, 'reworked': 0, 'roundTrips': 0})
            row['merged'] += 1
            row['firstTry' if trips == 0 else 'reworked'] += 1
            row['roundTrips'] += trips
    for book in (bots, models):
        for row in book.values():
            row['share'] = round(row['firstTry'] / row['merged'], 2) if row['merged'] else 0.0
    return {'bots': bots, 'models': models}


def in_main(repo, commit):
    """True when the commit is in the repo's main branch (main, else master)."""
    for branch in ('main', 'master'):
        found = subprocess.run(safe_git.command('-C', repo, 'merge-base', '--is-ancestor', commit, branch), capture_output=True, timeout=30)
        if found.returncode == 0:
            return True
        if found.returncode == 1:
            return False
    return False


def crew_builders(agents):
    spec = importlib.util.spec_from_file_location('setup_bots', os.path.join(HERE, 'setup-bots.py'))
    bots = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bots)
    names = set(bots.names_with_role('builder'))
    # A builder's copies on other AIs ("Builder on Codex") build too.
    return {a['id'] for a in agents if a['name'] in names or any(a['name'].startswith(n + ' on ') for n in names)}


def measure(days=7, now=None):
    now = now or time.time()
    studio = botyard_home.studio_id()
    agents = call('GET', f'/companies/{studio}/agents')
    names = {a['id']: a['name'] for a in agents}
    builders = crew_builders(agents)
    jobs = call('GET', f'/companies/{studio}/issues?limit=100000')
    repos = {}
    for project in call('GET', f'/companies/{studio}/projects'):
        place = (project.get('primaryWorkspace') or (project.get('workspaces') or [{}])[0] or {}).get('cwd')
        if place and os.path.isdir(place):
            repos[project['id']] = place
    since = now - days * 86400
    wanted = {j['id'] for items in chains(jobs, builders).values() for j in items
              if stamp(j.get('completedAt') or j.get('updatedAt')) >= since - 14 * 86400}
    comments, runs = {}, {}

    def thread(job):
        if job['id'] not in comments:
            comments[job['id']] = call('GET', f"/issues/{job['id']}/comments") if job['id'] in wanted else []
        return comments[job['id']]

    def rounds_of(job):
        return send_back.rounds(thread(job))

    def merged_of(job):
        repo = repos.get(job.get('projectId'))
        said = [c.get('body') or '' for c in thread(job) if c.get('authorAgentId')]
        found = [m for body in said for m in COMMIT.findall(body)]
        return bool(repo and found and in_main(repo, found[-1]))

    def model_of(job):
        if job['id'] not in runs:
            try:
                runs[job['id']] = call('GET', f"/issues/{job['id']}/runs")
            except urllib.error.HTTPError:
                runs[job['id']] = []
        for run in sorted(runs[job['id']], key=lambda r: r.get('startedAt') or r.get('createdAt') or ''):
            model = (run.get('usageJson') or {}).get('model') or (run.get('contextSnapshot') or {}).get('model')
            if model:
                return model
        return ''

    return {'days': days, 'at': int(now), **tally(jobs, builders, names, rounds_of, merged_of, model_of, since)}


def lines(result):
    """One plain line per bot and per model, most merged first."""
    out = []
    for what, book in (('bot', result.get('bots') or {}), ('model', result.get('models') or {})):
        for key, row in sorted(book.items(), key=lambda kv: (-kv[1]['merged'], kv[0])):
            out.append(f"{what} {key}: {row['firstTry']} of {row['merged']} merged without rework"
                       + (f", {row['reworked']} after {row['roundTrips']} round trip(s)" if row['reworked'] else ''))
    return out


def main(argv=None):
    parser = argparse.ArgumentParser(description='Merged without rework, per bot and per model. No AI.')
    parser.add_argument('--days', type=int, default=7)
    parser.add_argument('--print', action='store_true', help='say the numbers, write nothing')
    args = parser.parse_args(argv)
    result = measure(args.days)
    for line in lines(result) or ['nothing merged in the span']:
        print(line)
    if not args.print:
        path = botyard_home.state(OUT)
        with open(path + '.tmp', 'w', encoding='utf8') as f:
            json.dump(result, f, indent=1, sort_keys=True)
        os.replace(path + '.tmp', path)


if __name__ == '__main__':
    try:
        main()
    except (urllib.error.URLError, OSError) as err:
        print('Botyard is not reachable:', getattr(err, 'reason', err))
