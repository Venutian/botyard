#!/usr/bin/env python3
"""Finds the owner's projects: the git repos in the local project folders and on the GitHub account. No AI.
Read-only on GitHub and on the folders: it never clones, moves or deletes anything.

    find-projects.py                 dry run: what is new, what is left out and why, what is already a project
    find-projects.py --json          the same as JSON (the Projects page's "Find projects" reads this)
    find-projects.py --add [KEY]...  add the new ones (all, or only the keys given) and tell the lead
    find-projects.py --ignore KEY... remember these as not projects, never offered again
    find-projects.py --card          the daily run: new ones go to the owner on ONE card ("Found 2 new projects: add?"),
                                     or are added at once when the owner file says "autoAdd": true
    find-projects.py --settle [--card-id ID]   act on that card's answer: yes adds them, no remembers them as not projects
    find-projects.py --init-owner-file [--deny NAME]... [--allow NAME]...   create the owner's file, never overwriting

What is looked at: each git folder one level under `localRoots` (default: the folder Botyard was cloned beside),
and the repos of the GitHub account `gh` is signed in to (only `owner`'s, when set). The sign-in stays inside gh;
only names, descriptions, visibility and dates are read. A local folder whose remote is one of those repos is the
same candidate, not two.

Matching to the projects already there is by folder or by remote, never by name: a repo whose folder or remote a
live project already has is "have" (its remote is written on the project's folder when missing: "link"); one whose
project was archived is left out. Everything else is judged by find-project-rules.json, with the owner's own file
(~/.botyard/config/find-projects.json: owner, localRoots, deny, allow, ignoreFolders, staleMonths, autoAdd) merged
over it: forks, archives, backups, mirrors, dotfolders, worktree copies, coursework and samples, and anything with
no commit in `staleMonths` months are not projects. A new project gets a short name (1 or 2 words, 14 characters at
most: studio/server/engine/project-name-rule.json), status backlog, and its local folder when it has one.
"""
import argparse
import fnmatch
import json
import os
import re
import subprocess
import sys
import time
import unicodedata
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, HERE)
import botyard_home  # noqa: E402
import safe_git  # noqa: E402

RULES = os.path.join(HERE, 'find-project-rules.json')
NAME_RULE = os.path.join(os.path.dirname(HERE), 'studio', 'server', 'engine', 'project-name-rule.json')
STATE = botyard_home.state('find-projects.json')
OLD_STATE = botyard_home.state('github-projects.json')
LOG = botyard_home.state('find-projects.log')
SIGN = '\n\n<!-- botyard-script: find-projects -->'
FIELDS = '{name,full_name,description,private,fork,archived,pushed_at,size,default_branch,html_url,owner:.owner.login}'
CARD_TITLE = 'Found {n} new project{s}: add?'
WORKTREE_LIKE = re.compile(r'^(wt-)|-wt\d+$|-\d+$')


# ── the short-name rule (the same numbers as the engine's) ───────────────────────

def name_rule(path=NAME_RULE):
    try:
        with open(path, encoding='utf8') as f:
            rule = json.load(f)
        return {'most': int(rule['most']), 'words': int(rule['words']), 'upper': set(rule.get('upper') or [])}
    except (OSError, ValueError, KeyError, TypeError):
        return {'most': 14, 'words': 2, 'upper': {'ai', 'api', 'ui', 'ux', 'io', 'db', 'ci', 'seo', 'crm', 'saas', 'sdk', 'cli'}}


def _cased(word, upper):
    if word.lower() in upper:
        return word.upper()
    if any(c.isupper() for c in word[1:]) or word.isupper():
        return word
    return word[:1].upper() + word[1:]


def short_name(raw, rule=None):
    """A short name from a folder or repo name: plant-care-reminders-for-busy-people → Plant Care (project-names.mjs shortName)."""
    rule = rule or name_rule()
    text = unicodedata.normalize('NFKD', str(raw or '')).encode('ascii', 'ignore').decode()
    text = re.sub(r'\.git$', '', text, flags=re.I)
    parts = [_cased(w, rule['upper']) for w in re.split(r'[\s\-_.]+', text) if w]
    out = ''
    for part in parts:
        nxt = f'{out} {part}' if out else part
        if len(nxt.split()) > rule['words'] or len(nxt) > rule['most']:
            break
        out = nxt
    return out or (parts[0] if parts else '')[:rule['most']]


# ── what there is: GitHub and the local folders ──────────────────────────────────

class TooManyRequests(Exception):
    """GitHub or the engine said wait (HTTP 429, or a rate limit). It is a deferral, not a crash: the next run goes on."""

    def __init__(self, who, wait=''):
        self.who, self.wait = who, wait
        super().__init__(f"{who} said too many requests" + (f", retry after {wait}" if wait else ''))


def rate_limited(text):
    return bool(re.search(r'\b429\b|too many requests|rate limit exceeded|secondary rate limit', text or '', re.I))


def gh(*args):
    """Run gh and return its stdout; '' on any failure. Its token stays inside gh. A rate limit raises TooManyRequests."""
    try:
        done = subprocess.run(['gh', *args], capture_output=True, text=True, timeout=120, env={**os.environ, 'GH_PROMPT_DISABLED': '1'})
    except (OSError, subprocess.TimeoutExpired):
        return ''
    if done.returncode != 0 and rate_limited(done.stderr):
        raise TooManyRequests('GitHub')
    return done.stdout if done.returncode == 0 else ''


def repos(owner=None):
    """The signed-in account's own repositories (only `owner`'s when given): name, description, visibility and dates."""
    out = gh('api', 'user/repos?affiliation=owner&per_page=100', '--paginate', '--jq', f'.[] | {FIELDS}')
    found = []
    for line in out.splitlines():
        try:
            r = json.loads(line)
        except ValueError:
            continue
        if isinstance(r, dict) and r.get('name') and (not owner or str(r.get('owner') or '').lower() == owner.lower()):
            found.append({k: r.get(k) for k in ('name', 'full_name', 'description', 'private', 'fork', 'archived', 'pushed_at', 'size', 'default_branch', 'html_url', 'owner')})
    return found


def git(folder, *args):
    try:
        done = subprocess.run(safe_git.command('-C', folder, *args), capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return ''
    return done.stdout.strip() if done.returncode == 0 else ''


def norm(url):
    """A remote URL in one shape (host/owner/repo, lower case) so https and ssh forms match."""
    u = (url or '').strip().lower()
    u = re.sub(r'^git@([^:]+):', r'\1/', u)
    u = re.sub(r'^[a-z+]+://([^@/]*@)?', '', u)
    return re.sub(r'(\.git)?/*$', '', u)


def origin_of(folder):
    return norm(git(folder, 'remote', 'get-url', 'origin'))


def roots_of(rules):
    return [os.path.expanduser(r) for r in (rules.get('localRoots') or rules.get('cloneRoots') or [botyard_home.projects()])]


def local_repos(roots):
    """Each folder one level under the roots: {name, path, git ('dir', 'file' for a worktree or submodule, '' for none),
    origin, last (ISO day of the last commit), files (the root's names)}. Folders only; nothing is read inside .git."""
    found = []
    for root in roots:
        if not os.path.isdir(root):
            continue
        for name in sorted(os.listdir(root)):
            path = os.path.join(root, name)
            if not os.path.isdir(path) or os.path.islink(path):
                continue
            dot = os.path.join(path, '.git')
            kind = 'dir' if os.path.isdir(dot) else 'file' if os.path.exists(dot) else ''
            row = {'name': name, 'path': os.path.realpath(path), 'git': kind, 'origin': '', 'last': '', 'files': []}
            if kind == 'dir':
                row['origin'] = origin_of(path)
                row['last'] = git(path, 'log', '-1', '--format=%cI')
                try:
                    row['files'] = os.listdir(path)
                except OSError:
                    pass
            found.append(row)
    return found


def clones(roots):
    """{normalised origin: folder} for the git folders under the roots."""
    out = {}
    for r in local_repos(roots):
        if r['git'] == 'dir' and r['origin']:
            out.setdefault(r['origin'], r['path'])
    return out


# ── the owner's rules ────────────────────────────────────────────────────────────

def owner_file():
    """The owner's own rules, outside the repo: ~/.botyard/config/find-projects.json (github-projects.json before)."""
    new = os.path.join(botyard_home.config_dir(), 'find-projects.json')
    old = os.path.join(botyard_home.config_dir(), 'github-projects.json')
    return new if os.path.exists(new) or not os.path.exists(old) else old


LISTS = ('deny', 'allow', 'ignoreFolders', 'excludeNames', 'skipFolders')


def load_rules(path=RULES, owner=None):
    """The repo's default rules with the owner's file merged over them: the lists add up, any other key replaces."""
    with open(path, encoding='utf8') as f:
        rules = json.load(f)
    try:
        with open(owner or owner_file(), encoding='utf8') as f:
            mine = json.load(f)
    except (OSError, ValueError):
        return rules
    if isinstance(mine, dict):
        for k, v in mine.items():
            if k in LISTS and isinstance(v, list):
                rules[k] = list(rules.get(k) or []) + v
            elif k != 'about':
                rules[k] = v
    return rules


def init_owner_file(deny=(), allow=(), reason='old coursework or experiment, no recent work', path=None):
    """Write the owner file with the given names. Never overwrites an existing one. Returns True when written."""
    path = path or os.path.join(botyard_home.config_dir(), 'find-projects.json')
    if os.path.exists(path):
        return False
    body = {'about': 'Your project-finding rules, merged over crew/find-project-rules.json. owner: the GitHub account whose repos count. localRoots: the folders whose git folders count. deny: repo or folder names that are never projects (with the reason shown). allow: names that are projects even when old or with no README. ignoreFolders: folder names left out with no reason needed. autoAdd: true adds new ones at once instead of asking on a card. deny beats allow. Edit freely.',
            'deny': [{'name': n, 'reason': reason} for n in deny], 'allow': [{'name': n, 'reason': 'owner says this is a project'} for n in allow]}
    with open(path, 'w', encoding='utf8') as f:
        json.dump(body, f, indent=2)
        f.write('\n')
    return True


def listed_name(entry):
    """(lower-case name, reason) of a deny or allow entry, which may be a bare string."""
    if isinstance(entry, str):
        return entry.lower(), None
    return (entry.get('name') or '').lower(), entry.get('reason')


def months_ago(stamp, now=None):
    try:
        then = datetime.fromisoformat(str(stamp).replace('Z', '+00:00'))
    except ValueError:
        return 9999
    if then.tzinfo is None:
        then = then.replace(tzinfo=timezone.utc)
    now = now or datetime.now(timezone.utc)
    return (now.year - then.year) * 12 + now.month - then.month


def root_files(repo):
    out = gh('api', f"repos/{repo['full_name']}/contents", '--jq', '.[].name')
    return out.split()


def stale_months(rules):
    return int(rules.get('staleMonths', rules.get('pushedWithinMonths', 6)))


def named(rules, low):
    """(verdict, reason) when the deny or allow list names it, else None. deny beats allow."""
    for d in rules.get('deny', []):
        n, why = listed_name(d)
        if n == low:
            return False, why or 'on your deny list'
    for a in rules.get('allow', []):
        n, why = listed_name(a)
        if n == low:
            return True, why or 'on your allow list'
    return None


def by_pattern(rules, low, key, now=None, stamp=None):
    for e in rules.get(key, []):
        if fnmatch.fnmatch(low, e['pattern'].lower()) and months_ago(stamp, now) > e.get('olderThanMonths', -1):
            return e.get('reason') or f"name matches {e['pattern']}"
    return None


def has_readme_or_manifest(names, rules):
    manifests = (rules.get('orElse') or {}).get('manifestAtRoot', [])
    readme = any(f.lower().startswith('readme') for f in names)
    manifest = next((f for f in names if any(fnmatch.fnmatch(f, m) for m in manifests)), None)
    return readme, manifest


def verdict(repo, rules, now=None, files=root_files, last=None):
    """(True|False, reason) for one GitHub repo. `last` is the newest commit day seen locally, if a clone exists."""
    low = repo['name'].lower()
    if rules.get('excludeForks', True) and repo.get('fork'):
        return False, 'a fork'
    if rules.get('excludeArchived', True) and repo.get('archived'):
        return False, 'archived on GitHub'
    told = named(rules, low)
    if told:
        return told
    if low == f"{(repo.get('owner') or '').lower()}.github.io":
        return False, "the account's own pages repo"
    newest = max([s for s in (repo.get('pushed_at'), last) if s] or [''])
    why = by_pattern(rules, low, 'excludeNames', now, newest) or by_pattern(rules, low, 'skipFolders', now, newest)
    if why:
        return False, why
    if months_ago(newest, now) > stale_months(rules):
        return False, f'no commits in {stale_months(rules)} months'
    if rules.get('needsReadmeOrDescription', True) and not (repo.get('description') or '').strip():
        readme, manifest = has_readme_or_manifest(files(repo), rules)
        if not readme:
            return (True, 'no README: add one') if manifest else (False, 'no README or description')
    return True, f'commits within {stale_months(rules)} months'


def local_verdict(row, rules, now=None, names=()):
    """(True|False, reason) for a local git folder that is on no GitHub repo of the owner's."""
    low = row['name'].lower()
    if low.startswith('.'):
        return False, 'a hidden folder'
    if row['git'] == 'file':
        return False, 'a worktree or submodule of another repo'
    if row['git'] != 'dir':
        return False, 'not a git repo'
    if low in {str(n).lower() for n in rules.get('ignoreFolders', [])}:
        return False, 'on your ignore list'
    told = named(rules, low)
    if told:
        return told
    why = by_pattern(rules, low, 'skipFolders', now, row.get('last')) or by_pattern(rules, low, 'excludeNames', now, row.get('last'))
    if why:
        return False, why
    copy = next((n for n in names if n != row['name'] and row['name'].startswith(n + '-')), None)
    if WORKTREE_LIKE.search(low) or copy:
        return False, f'a working copy of {copy}' if copy else 'a working copy'
    owner = (rules.get('owner') or '').lower()
    if owner and row.get('origin', '').startswith('github.com/') and row['origin'].split('/')[1] != owner:
        return False, f"a copy of another account's repo ({row['origin']})"
    if months_ago(row.get('last'), now) > stale_months(rules):
        return False, f'no commits in {stale_months(rules)} months' if row.get('last') else 'no commits'
    readme, manifest = has_readme_or_manifest(row.get('files') or [], rules)
    if not readme and not manifest:
        return False, 'no README or manifest'
    return True, 'a local repo with recent commits' + ('' if row.get('origin') else ' (no remote)')


# ── matching to the projects there are ───────────────────────────────────────────

def project_marks(project, origin=origin_of):
    """(normalised remotes, real folders) this project's workspaces stand for, and its workspaces by folder."""
    remotes, folders = set(), {}
    for w in project.get('workspaces') or []:
        if w.get('repoUrl'):
            remotes.add(norm(w['repoUrl']))
        cwd = w.get('cwd')
        if cwd:
            real = os.path.realpath(cwd)
            folders[real] = w
            if os.path.isdir(cwd):
                o = origin(cwd)
                if o:
                    remotes.add(o)
    return remotes, folders


def candidates(listed, local):
    """One candidate per repo: a GitHub repo (with its local clone when there is one), or a local repo on no listed remote."""
    by_origin = {r['origin']: r for r in local if r['git'] == 'dir' and r['origin']}
    out, used = [], set()
    for r in sorted(listed, key=lambda x: x['name'].lower()):
        key = norm(r.get('html_url') or f"github.com/{r['full_name']}")
        clone = by_origin.get(key)
        if clone:
            used.add(clone['path'])
        out.append({'key': key, 'repo': r['name'], 'github': r, 'local': clone})
    for row in local:
        if row['path'] not in used:
            out.append({'key': 'local:' + row['path'], 'repo': row['name'], 'github': None, 'local': row})
    return out


def plan(rules, listed, projects, state, local, this_origin, now=None, files=root_files, origin=origin_of):
    """Decide each candidate. Returns {'add', 'drop', 'have', 'link', 'suggest'}; `local` is local_repos()."""
    out = {'add': [], 'drop': [], 'have': [], 'link': [], 'suggest': []}
    marks = [(p, *project_marks(p, origin)) for p in projects]
    made = set(state.get('made') or [])
    ignored = state.get('ignored') or {}
    names = [r['name'] for r in local]
    taken = {str(p.get('name') or '').lower(): p for p in projects if not p.get('archivedAt')}
    rule = name_rule()
    for c in candidates(listed, local):
        g, row = c['github'], c['local']
        folder = row['path'] if row and row['git'] == 'dir' else None
        info = {'key': c['key'], 'repo': c['repo'], 'url': (g or {}).get('html_url'), 'private': bool((g or {}).get('private')),
                'description': (g or {}).get('description') or '', 'folder': folder}
        mine = [(p, folders) for p, remotes, folders in marks
                if (g and c['key'] in remotes) or (folder and folder in folders) or (row and row.get('origin') and row['origin'] in remotes)]
        if mine:
            live = [(p, folders) for p, folders in mine if not p.get('archivedAt')]
            if live:
                p, folders = live[0]
                out['have'].append({**info, 'project': p['name'], 'reason': 'already a project'})
                space = (folders.get(folder) if folder else None) or next((w for w in p.get('workspaces') or [] if not w.get('repoUrl')), None)
                if g and g.get('html_url') and space and not space.get('repoUrl') and space.get('id'):
                    out['link'].append({'project': p['name'], 'projectId': p['id'], 'workspaceId': space['id'], 'repoUrl': g['html_url']})
                if this_origin and c['key'] == this_origin and p['name'] != 'Botyard':
                    out['suggest'].append({'project': p['name'], 'id': p['id'], 'alias': 'Botyard',
                                           'text': f'"{p["name"]}" is this Botyard repository. Rename it to Botyard if you like.'})
            else:
                out['drop'].append({**info, 'reason': 'you archived its project'})
            continue
        if c['key'] in made or c['repo'] in made:
            out['drop'].append({**info, 'reason': 'its project was archived or deleted'})
            continue
        if c['key'] in ignored:
            out['drop'].append({**info, 'reason': ignored[c['key']] or 'you said it is not a project'})
            continue
        ok, why = verdict(g, rules, now=now, files=(lambda _r: row['files']) if row and row['files'] and not g.get('description') else files,
                          last=(row or {}).get('last')) if g else local_verdict(row, rules, now=now, names=names)
        if not ok:
            out['drop'].append({**info, 'reason': why})
            continue
        title = short_name(c['repo'], rule)
        if title.lower() in taken:
            out['drop'].append({**info, 'reason': f'the name {title} is another project\'s (not this repo): add it by hand with another name'})
            continue
        taken[title.lower()] = {'name': title}
        note = None
        if not folder and g:
            note = f'no local copy: clone {g.get("html_url")} to {os.path.join(roots_of(rules)[0], g["name"])} to work on it'
        out['add'].append({**info, 'name': title, 'reason': why, 'note': note})
    return out


# ── the engine ───────────────────────────────────────────────────────────────────

API = botyard_home.api()


def call(method, path, body=None):
    req = urllib.request.Request(API + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            raw = res.read()
    except urllib.error.HTTPError as e:
        if e.code == 429:
            raise TooManyRequests('the engine', str((e.headers or {}).get('Retry-After') or '')) from None
        raise
    return json.loads(raw) if raw else {}


def read_state():
    for path in (STATE, OLD_STATE):
        try:
            with open(path, encoding='utf8') as f:
                s = json.load(f)
            if isinstance(s, dict):
                return s
        except (OSError, ValueError):
            continue
    return {}


def write_state(state):
    with open(STATE + '.tmp', 'w', encoding='utf8') as f:
        json.dump(state, f, indent=1)
    os.replace(STATE + '.tmp', STATE)


POLICY = {'enabled': True, 'defaultMode': 'isolated_workspace', 'allowIssueOverride': True,
          'workspaceStrategy': {'type': 'git_worktree', 'baseRef': 'main'}}


def create(company, item):
    about = (item.get('description') or '').strip()
    text = f'GOAL: {about}' if about else None
    body = {'name': item['name'], 'description': text, 'status': 'backlog', 'executionWorkspacePolicy': POLICY}
    if item.get('folder'):
        body['workspace'] = {'cwd': item['folder'], **({'repoUrl': item['url']} if item.get('url') else {})}
    return call('POST', f'/companies/{company}/projects', body)


def link(item):
    call('PATCH', f"/projects/{item['projectId']}/workspaces/{item['workspaceId']}", {'repoUrl': item['repoUrl']})


def lead_of(company):
    agents = call('GET', f'/companies/{company}/agents') or []
    return next((a for a in agents if a.get('role') == 'ceo' and a.get('status') != 'terminated'), None)


def tell_lead(company, names):
    lead = lead_of(company)
    if not lead:
        return
    chat = call('POST', f"/companies/{company}/chats/{lead['id']}", {})
    text = f"{len(names)} new project{'s' if len(names) != 1 else ''} found: {', '.join(names)}"
    call('POST', f"/issues/{chat['id']}/comments", {'body': text + SIGN, 'clientRequestId': str(uuid.uuid4())})


def where(item):
    if item.get('folder'):
        return item['folder'].replace(os.path.expanduser('~'), '~', 1)
    return (item.get('url') or '').replace('https://', '') + ' (no local copy)'


def ask_owner(company, items):
    """One card for all the new ones: yes adds them, no remembers them as not projects. Returns {'job', 'card'}."""
    n = len(items)
    title = CARD_TITLE.format(n=n, s='' if n == 1 else 's')
    lines = '\n'.join(f"- {i['name']}: {where(i)} ({i['reason']})" for i in items)
    job = call('POST', f'/companies/{company}/issues', {
        'title': title, 'status': 'in_review', 'priority': 'low',
        'description': f"find-projects.py found repos that look like projects and are not in Botyard yet:\n\n{lines}\n\n"
                       "Yes adds them as backlog projects with their folders. No remembers them as not projects. "
                       "To pick one by one, open Projects and press Find projects." + SIGN})
    card = call('POST', f"/issues/{job['id']}/interactions", {
        'kind': 'request_confirmation', 'title': title, 'decisionKind': 'other',
        'summary': f"{', '.join(i['name'] for i in items)}. Yes adds {'it' if n == 1 else 'them'} as projects; "
                   f"no keeps {'it' if n == 1 else 'them'} out for good.",
        'idempotencyKey': 'find-projects:' + ','.join(sorted(i['key'] for i in items))})
    return {'job': job['id'], 'card': card['id']}


def add_items(company, items, state):
    made = []
    for item in items:
        create(company, item)
        made.append(item['name'])
        state.setdefault('made', []).append(item['key'])
    if made:
        tell_lead(company, made)
    return made


def settle(company, state, card_id=None):
    """Act on the open card's answer. Returns a line, or '' when there is nothing to settle."""
    open_ = state.get('card') or {}
    if not open_ or (card_id and open_.get('card') != card_id):
        return ''
    cards = call('GET', f"/issues/{open_['job']}/interactions") or []
    card = next((c for c in cards if c.get('id') == open_['card']), None)
    status = (card or {}).get('status') or 'gone'
    if status == 'pending':
        return ''
    items = open_.get('items') or []
    if status in ('accepted', 'answered'):
        projects = call('GET', f'/companies/{company}/projects') or []
        have = {norm(w.get('repoUrl') or '') for p in projects for w in p.get('workspaces') or []} | \
               {os.path.realpath(w['cwd']) for p in projects for w in p.get('workspaces') or [] if w.get('cwd')}
        names = {str(p.get('name') or '').lower() for p in projects if not p.get('archivedAt')}
        fresh = [i for i in items if not ((i.get('url') and norm(i['url']) in have) or (i.get('folder') and i['folder'] in have)
                                          or i['name'].lower() in names)]
        made = add_items(company, fresh, state)
        line = f"added {len(made)}: {', '.join(made)}" if made else 'nothing left to add'
    elif status == 'rejected':
        for i in items:
            state.setdefault('ignored', {})[i['key']] = 'you said no on the card'
        line = f"kept out for good: {', '.join(i['name'] for i in items)}"
    else:
        for i in items:
            (state.get('asked') or {}).pop(i['key'], None)
        line = 'the card was taken back; they are asked again on the next run'
    try:
        call('POST', f"/issues/{open_['job']}/comments", {'body': line.capitalize() + '.' + SIGN})
        call('PATCH', f"/issues/{open_['job']}", {'status': 'done'})
    except OSError:
        pass
    state.pop('card', None)
    return line


def run(mode='dry', keys=(), listed=None, projects=None, rules=None, company=None, local=None):
    """mode: dry, add, ignore, card or settle. Returns the plan with 'summary' (and 'did' for what changed)."""
    rules = rules or load_rules()
    company = company or botyard_home.studio_id()
    state = read_state()
    if mode == 'settle':
        line = settle(company, state, keys[0] if keys else None)
        if line:
            write_state(state)
        return {'summary': line or 'nothing to settle', 'did': [line] if line else []}
    listed = repos(rules.get('owner')) if listed is None else listed
    local = local_repos(roots_of(rules)) if local is None else local
    projects = call('GET', f'/companies/{company}/projects') if projects is None else projects
    result = plan(rules, listed, projects, state, local, origin_of(botyard_home.repo()))
    did = []
    if mode in ('add', 'card', 'ignore'):
        for item in result['link']:
            link(item)
            did.append(f"linked {item['project']} to {item['repoUrl']}")
    if mode == 'ignore':
        wanted = set(keys)
        for item in result['add']:
            if item['key'] in wanted:
                state.setdefault('ignored', {})[item['key']] = 'you said it is not a project'
                did.append(f"kept out: {item['name']}")
        result['add'] = [i for i in result['add'] if i['key'] not in wanted]
    elif mode == 'add':
        chosen = [i for i in result['add'] if not keys or i['key'] in keys]
        did += [f'added {n}' for n in add_items(company, chosen, state)]
        result['added'] = [i['name'] for i in chosen]
    elif mode == 'card':
        asked = state.setdefault('asked', {})
        new = [i for i in result['add'] if i['key'] not in asked]
        if new and rules.get('autoAdd'):
            did += [f'added {n}' for n in add_items(company, new, state)]
        elif new and not state.get('card'):
            card = ask_owner(company, new)
            state['card'] = {**card, 'items': new}
            for i in new:
                asked[i['key']] = time.strftime('%Y-%m-%d')
            did.append(f"asked the owner about {len(new)}: {', '.join(i['name'] for i in new)}")
    if mode != 'dry':
        write_state(state)
    line = (f"{time.strftime('%Y-%m-%d %H:%M')} find-projects: {len(listed)} on GitHub, {len(local)} local folders, "
            f"{len(result['add'])} new, {len(result['drop'])} left out, {len(result['have'])} already projects"
            + (f"; {'; '.join(did)}" if did else ''))
    if mode != 'dry':
        try:
            with open(LOG, 'a', encoding='utf8') as f:
                f.write(line + '\n')
        except OSError:
            pass
    result['summary'], result['did'] = line, did
    return result


def show(result):
    for k, title in (('add', 'NEW'), ('drop', 'LEFT OUT'), ('have', 'ALREADY PROJECTS'), ('link', 'LINK (its remote written on the project folder)')):
        rows = result.get(k) or []
        if not rows:
            continue
        print(f'{title} ({len(rows)})')
        for i in rows:
            if k == 'link':
                print(f"  {i['project']}: {i['repoUrl']}")
                continue
            extra = f" -> {i['name']} in {where(i)}" if k == 'add' else (f" = {i['project']}" if k == 'have' else '')
            print(f"  {i['repo']}{' [private]' if i.get('private') else ''}{extra}: {i['reason']}")
    for s in result.get('suggest') or []:
        print('SUGGESTION:', s['text'])
    print(result['summary'])


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--add', nargs='*', metavar='KEY', help='add the new ones, or only these keys')
    ap.add_argument('--ignore', nargs='+', metavar='KEY', help='remember these keys as not projects')
    ap.add_argument('--card', action='store_true', help='ask the owner about new ones on one card (the daily run)')
    ap.add_argument('--settle', action='store_true', help="act on the card's answer")
    ap.add_argument('--card-id', default=None, help='with --settle: only this card')
    ap.add_argument('--json', action='store_true')
    ap.add_argument('--init-owner-file', action='store_true', help='create ~/.botyard/config/find-projects.json (never overwrites)')
    ap.add_argument('--deny', action='append', default=[], metavar='NAME', help='with --init-owner-file: a repo to deny')
    ap.add_argument('--allow', action='append', default=[], metavar='NAME', help='with --init-owner-file: a repo to allow')
    ap.add_argument('--reason', default='old coursework or experiment, no recent work', help='with --init-owner-file: the deny reason')
    a = ap.parse_args(argv)
    if a.init_owner_file:
        print(('wrote ' if init_owner_file(a.deny, a.allow, a.reason) else 'kept the existing ') + owner_file())
        return 0
    mode, keys = 'dry', ()
    if a.settle:
        mode, keys = 'settle', ((a.card_id,) if a.card_id else ())
    elif a.ignore:
        mode, keys = 'ignore', tuple(a.ignore)
    elif a.add is not None:
        mode, keys = 'add', tuple(a.add)
    elif a.card:
        mode = 'card'
    try:
        result = run(mode, keys)
    except TooManyRequests as e:
        # Told to wait: say so once, in the log too, and end clean so the timer is not counted as broken.
        line = f"{time.strftime('%Y-%m-%d %H:%M')} find-projects: deferred, {e}; it runs again on its next time"
        print(line)
        if mode != 'dry':
            try:
                with open(LOG, 'a', encoding='utf8') as f:
                    f.write(line + '\n')
            except OSError:
                pass
        return 0
    except (OSError, ValueError) as e:
        print('find-projects: could not run:', getattr(e, 'reason', e))
        return 1
    if a.json:
        print(json.dumps(result))
    elif mode == 'settle':
        print(result['summary'])
    else:
        show(result)
    return 0


if __name__ == '__main__':
    sys.exit(main())
