"""A project's care level, for the crew's scripts. No AI. The same reading as the studio's (studio/server/lib/goal.mjs).

The owner sets how much attention each project gets with a CARE mark in its description:

    build   the default (no mark): the lead plans toward DONE WHEN.
    keep    done, fixes allowed: no planned work; a job only when the owner asks (an OWNER ASKED: line).
    watch   done and checked by a script (care-watch.py) every few days, no AI; a job only when a check turns red.
    frozen  nothing runs and no job is opened.

The engine refuses a bot's or script's job that the level keeps out (studio/server/engine/guard.mjs); these helpers let
a planner or a slot filler leave such a project out before it tries.
"""
import re

LEVELS = ('build', 'keep', 'watch', 'frozen')
QUIET = ('keep', 'watch', 'frozen')    # a project at one of these gets no planned work
WATCH_EVERY = 7
WATCHER = 'script:care-watch'
MARK = re.compile(r'\bCARE\s*:\s*(build|keep|watch|frozen)\b(?:[\s,;]+every\s+(\d{1,3})\s*d(?:ays?)?\b)?', re.I)
OWNER_ASKED = re.compile(r'^\W*OWNER ASKED:\s*\S', re.M)
STEP_OF = re.compile(r'^\s*Fix \d+ of\s+|\s+·\s+.*$')


def care_of(description):
    """(level, every days, set) from a project's description: ('build', 0, False) when it has no CARE mark."""
    m = MARK.search(str(description or ''))
    if not m:
        return 'build', 0, False
    level = m.group(1).lower()
    every = min(max(int(m.group(2) or WATCH_EVERY), 1), 365) if level == 'watch' else 0
    return level, every, True


def level_of(description):
    return care_of(description)[0]


def quiet_names(projects):
    """{project name: level} for every project at keep, watch or frozen. `projects` is rows or engine projects (dicts
    with name and description)."""
    out = {}
    for p in projects:
        level = level_of(p.get('description'))
        if level in QUIET and p.get('name'):
            out[p['name']] = level
    return out


def base_title(title):
    return STEP_OF.sub('', str(title or '')).strip()


def made_by_owner(job):
    """True for a job the owner opened: no bot made it and no script signed it ('script:...', 'engine:...')."""
    agent = job.get('createdByAgentId', job.get('created_by_agent_id'))
    user = str(job.get('createdByUserId', job.get('created_by_user_id')) or '')
    return not agent and not user.startswith(('script:', 'engine:'))


def allowed(level, job, open_titles=()):
    """True when a job in a project at `level` may start: everything at build; nothing at frozen; at keep and watch the
    owner's, one he asked for, one under or a step of work already open there, and at watch the watch check's own."""
    if level == 'build':
        return True
    if level == 'frozen':
        return False
    title = str(job.get('title') or '')
    if made_by_owner(job) or OWNER_ASKED.search(job.get('description') or ''):
        return True
    if job.get('parentId', job.get('parent_id')):
        return True
    if level == 'watch' and str(job.get('createdByUserId', job.get('created_by_user_id')) or '') == WATCHER:
        return True
    base = base_title(title)
    return base != title.strip() and base in {base_title(t) for t in open_titles}
