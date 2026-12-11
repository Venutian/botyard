#!/usr/bin/env python3
"""Finds the crew scripts that ask the engine for every job.

The whole job list is megabytes an ask and grows with every job (17 MB with eight thousand jobs, 11 Dec 2026, asked
for by forty scripts, several every minute, which left the engine no time to start runs). A script asks for the jobs
it needs: botyard_home.open_jobs, jobs_since, jobs_back_to, project_jobs, job_by_code, or its own ask with a filter
(status=, settledSince=, projectId=, assigneeAgentId=). A search (q=) is no filter: it reads every comment.

A script that does need every job is named in jobs-ask-allowed.json beside it, with the reason:

    {"rework.py": "why nothing smaller will do"}

    python3 jobs-ask-check.py              this folder's scripts
    python3 jobs-ask-check.py FOLDER ...   other folders of scripts (each with its own jobs-ask-allowed.json)

Exit 1 when a script asks for everything and is not allowed, or is allowed and no longer does. No AI, reads only.
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.realpath(__file__))
ALLOWED = 'jobs-ask-allowed.json'
# The helpers are defined here, and this file names the shapes it looks for.
NOT_READ = ('botyard_home.py', 'jobs-ask-check.py')
MOST_ALLOWED = 8          # an allow-list that grows past this is the old habit coming back
SHORTEST_REASON = 40      # a reason says what the script reads and why a smaller ask cannot give it

FILTER = re.compile(r'\b(status|settledSince|projectId|assigneeAgentId)=')
# The list asked for whole in one go (a limit of 100000 or more is the engine's "every job"), or page after page.
WHOLE = re.compile(r'/issues\?([^\'"\n]*?)limit=(?:\d{6,}|\{\w+\})([^\'"\n]*)')
HELPER_FILTER = re.compile(r'\b(status|settled_since|project|assignee)\s*=')
PATH_CALL = re.compile(r'\bjobs_path\(([^()]*(?:\([^()]*\)[^()]*)*)\)')
EVERY_CALL = re.compile(r'\bevery_job\(')


def unfiltered(text):
    """[(line number, the ask)] for each place the text asks for every job."""
    found = []
    line_of = lambda at: text.count('\n', 0, at) + 1
    for m in WHOLE.finditer(text):
        query = m.group(1) + m.group(2)
        paged = '{' in m.group(0).split('limit=', 1)[1][:12]
        if FILTER.search(query) or (paged and 'offset=' not in query):
            continue
        found.append((line_of(m.start()), m.group(0)[:120]))
    for m in PATH_CALL.finditer(text):
        if not HELPER_FILTER.search(m.group(1)):
            found.append((line_of(m.start()), m.group(0)[:120]))
    for m in EVERY_CALL.finditer(text):
        found.append((line_of(m.start()), 'every_job('))
    return sorted(found)


def scripts(folder):
    return sorted(name for name in os.listdir(folder) if name.endswith('.py') and name not in NOT_READ)


def allowed(folder):
    try:
        with open(os.path.join(folder, ALLOWED), encoding='utf8') as f:
            data = json.load(f)
    except OSError:
        return {}
    return data if isinstance(data, dict) else {}


def faults(folder=HERE):
    """What is wrong in one folder of scripts, one line each; [] when every script asks only for what it needs."""
    ok = allowed(folder)
    out = []
    asking = {}
    for name in scripts(folder):
        with open(os.path.join(folder, name), encoding='utf8') as f:
            found = unfiltered(f.read())
        if found:
            asking[name] = found
    for name, found in asking.items():
        if name not in ok:
            where = ', '.join(f'line {n}' for n, _ in found)
            out.append(f"{name} asks for every job ({where}: {found[0][1]}). Ask for what it needs (botyard_home.open_jobs, "
                       f"jobs_since, project_jobs, job_by_code), or name it in {ALLOWED} with the reason.")
    for name, why in ok.items():
        if name not in asking:
            out.append(f'{ALLOWED} allows {name}, which no longer asks for every job: take it off the list.')
        elif len(str(why or '').strip()) < SHORTEST_REASON:
            out.append(f'{ALLOWED} allows {name} without saying why nothing smaller will do.')
    if len(ok) > MOST_ALLOWED:
        out.append(f'{ALLOWED} allows {len(ok)} scripts, more than {MOST_ALLOWED}: the list is for the few that truly need every job.')
    return out


def main(argv=None):
    folders = (sys.argv[1:] if argv is None else argv) or [HERE]
    found = [f'{os.path.basename(os.path.abspath(folder))}: {line}' for folder in folders for line in faults(folder)]
    for line in found:
        print(line)
    if not found:
        counted = sum(len(scripts(folder)) for folder in folders)
        print(f'{counted} scripts read: none asks for every job without a reason.')
    return 1 if found else 0


if __name__ == '__main__':
    sys.exit(main())
