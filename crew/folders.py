"""Which folders each bot may use, read from the bot's own adapter rules, and what a refused call looks like in a run's log. No AI.

crew/folder-check.py is the command; this is what it and the seeder share. A bot that cannot use a folder its jobs need does not say so:
it ends with no report, and the run counts as a success. The rules of each adapter are read where they are written:

    Codex      <CODEX_HOME>/config.toml: sandbox_mode and sandbox_workspace_write.writable_roots (a run writes its own folder, the roots, /tmp)
    OpenCode   $OPENCODE_CONFIG: permission.external_directory (asked outside the run's folder, and an unattended run refuses what is asked)
               and permission.edit; the last rule that matches wins
    Claude     $BOTYARD_BOT_SETTINGS: permissions.deny (Edit, Write, Read rules); everything else is allowed
    Gemini     agy-acp.py: a write is refused outside the bot's folder and /tmp

What a bot needs: its own folder (adapterConfig.cwd), the folders its bot file lists in `reads`, the job-closing skill's folder, its run's scratch
folder, the project folders and worktrees of the jobs given to it, and the folders a studio says its scripts write ("writes" in
crew/own/folder-check.json). What no bot may have: the keys folder, the owner's notes (never written, personal areas read by Claude bots only),
the guards' own files, and the studio's "never" list in the same file:

    {"writes": [{"path": "{crew}/bot-writes", "bots": ["Name"], "why": "..."}],
     "never":  [{"path": "~/.config/x", "read": false, "why": "..."}]}

`bots` is a list of bot names (default: every bot whose adapter has a file sandbox); `read: false` means no bot may read it either.
Nothing here changes a config: it reports, and the fix stays in the bot's file or the adapter's own config.
"""
import functools
import glob
import json
import os
import re
import sqlite3
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import botyard_home  # noqa: E402

OPEN_JOB = ('todo', 'in_progress', 'in_review', 'blocked')
SANDBOXED = ('codex_local',)
LANES = re.compile(r' on (?:Claude|Codex|Gemini)$')
EDITS = ('Edit', 'Write', 'MultiEdit', 'NotebookEdit')


# ── paths and rules ─────────────────────────────────────────────────────────────────

def expand(path, marks=None):
    """A path as the studio's files write it: {crew} {home} {botyard} marks and ~."""
    for name, value in (marks or {}).items():
        path = path.replace('{' + name + '}', value)
    return os.path.expanduser(path)


def inside(path, root):
    path, root = os.path.normpath(path), os.path.normpath(root)
    return path == root or path.startswith(root.rstrip('/') + '/')


def both(path):
    """The path as named and where it really is (a symlink in the crew folder points into a repository)."""
    real = os.path.realpath(path)
    return [path] if real == path else [path, real]


def glob_re(pattern):
    """An OpenCode permission pattern: * is any run of characters (a slash too), ? one character."""
    return re.compile('^' + re.escape(os.path.expanduser(pattern)).replace(r'\*', '.*').replace(r'\?', '.') + '$', re.S)


def decide(rules, path, default='ask'):
    """The verdict of an OpenCode permission for a path: the last rule that matches wins."""
    if isinstance(rules, str):
        return rules
    verdict = default
    for pattern, action in (rules or {}).items():
        if isinstance(action, str) and glob_re(pattern).match(path):
            verdict = action
    return verdict


def claude_denies(permissions, tools, path, cwd=''):
    """True when a Claude settings file's permissions.deny holds a rule for one of these tools that covers the path."""
    for rule in (permissions or {}).get('deny') or []:
        m = re.match(r'^(\w+)(?:\((.*)\))?$', str(rule).strip())
        if not m or m.group(1) not in tools:
            continue
        spec = m.group(2)
        if spec in (None, '', '*', '**'):
            return True
        if spec.startswith('//'):
            spec = spec[1:]
        elif spec.startswith('~'):
            spec = os.path.expanduser(spec)
        elif spec.startswith('/') and cwd:
            spec = os.path.join(cwd, spec[1:])
        regex = re.escape(spec).replace(r'\*\*', '\0').replace(r'\*', '[^/]*').replace('\0', '.*')
        if re.match('^' + regex + '$', path) or (not re.search(r'[*?]', spec) and inside(path, spec)):
            return True
        if spec.endswith('/**') and inside(path, spec[:-3]):
            return True
    return False


# ── the engine's store, read-only ───────────────────────────────────────────────────

def open_store(env=None, db=None):
    path = db or os.path.join(botyard_home.places(env)['data'], 'studio.db')
    if not os.path.isfile(path):
        return None
    return sqlite3.connect(f'file:{path}?mode=ro', uri=True)


def _load(path):
    with open(path, encoding='utf8') as f:
        return json.load(f)


def _json(text):
    try:
        return json.loads(text) if text else {}
    except (TypeError, ValueError):
        return {}


def bots(db):
    """The bots that can run: id, name, adapter type, adapterConfig. A removed bot is left out."""
    out = []
    for aid, name, adapter, status, raw in db.execute('SELECT id, name, adapter_type, status, raw FROM agents ORDER BY name'):
        if status != 'terminated':
            out.append({'id': aid, 'name': name, 'adapter': adapter, 'config': _json(raw).get('adapterConfig') or {}})
    return out


def plain_env(config):
    return {key: (value.get('value') if isinstance(value, dict) else value) for key, value in (config.get('env') or {}).items()}


def project_folders(db, project_id):
    """Where a project is worked: the folder its settings name, else its workspaces' (the engine's own order)."""
    out = []
    row = db.execute('SELECT raw FROM projects WHERE id = ?', (project_id,)).fetchone()
    primary = ((_json(row[0]).get('primaryWorkspace') or {}).get('cwd')) if row else None
    if primary:
        out.append(primary)
    for (cwd,) in db.execute('SELECT cwd FROM project_workspaces WHERE project_id = ? ORDER BY is_primary DESC', (project_id,)):
        if cwd and cwd not in out:
            out.append(cwd)
    return out


def jobs_of(db, agent_id):
    """The open jobs given to a bot: (identifier, project id, its worktree when it has one)."""
    out = []
    for ident, project, execution in db.execute(
            'SELECT identifier, project_id, execution_workspace_id FROM jobs WHERE assignee_agent_id = ? AND status IN (%s)' % ','.join('?' * len(OPEN_JOB)),
            (agent_id, *OPEN_JOB)).fetchall():
        row = db.execute('SELECT cwd FROM workspaces WHERE id = ?', (execution,)).fetchone() if execution else None
        out.append((ident, project, row[0] if row else None))
    return out


# ── what each adapter lets a bot do ─────────────────────────────────────────────────

def codex_config(path):
    """(sandbox_mode, writable_roots) of a Codex home's config.toml; (None, None) when the file is not there."""
    try:
        with open(path, encoding='utf8') as f:
            text = f.read()
    except OSError:
        return None, None
    mode = re.search(r'^\s*sandbox_mode\s*=\s*"([^"]*)"', text, re.M)
    roots = re.search(r'^\s*writable_roots\s*=\s*\[(.*?)\]\s*$', text, re.M | re.S)
    return (mode.group(1) if mode else None), (re.findall(r'"([^"]+)"', roots.group(1)) if roots else [])


def tmp_roots():
    """The folders every sandbox lets a run write: the temporary folders."""
    return sorted({p for p in ('/tmp', tempfile.gettempdir(), os.environ.get('TMPDIR') or '') if p})


class Policy:
    """What one bot's adapter lets it do. write(path) and read(path) say True or False; read says None where the adapter has no rule to read."""

    def __init__(self, adapter, config, env=None):
        self.adapter = adapter
        self.held, self.tool_folders, self.pinned, self.git_folders = False, [], [], []
        self.sign_in, self.own_sign_in = [], []
        self.cwd = config.get('cwd') or ''
        self.env = plain_env(config)
        self.problems = []
        self.tmp = tmp_roots()
        self.run_folders = [self.cwd] if self.cwd else []
        self.roots, self.mode, self.rules, self.permissions, self.file = [], None, {}, {}, ''
        if adapter == 'codex_local':
            self.file = os.path.join(self.env.get('CODEX_HOME') or os.path.join(os.path.expanduser('~'), '.codex'), 'config.toml')
            self.mode, roots = codex_config(self.file)
            if roots is None:
                self.problems.append(f'its Codex config {self.file} is missing, so it has no sandbox rules')
            elif self.mode == 'read-only':
                self.problems.append('its Codex config sets sandbox_mode "read-only": it can write nowhere')
            elif not self.mode:
                self.problems.append('its Codex config sets no sandbox_mode, so a run is read-only')
            self.roots = roots or []
            owner = engine_sandbox(config, env)
            if owner is not None:
                self.held = True
                codex_home = os.path.dirname(self.file)
                theirs = os.path.expanduser('~/.codex')
                shared = needs_owner_codex(codex_home, theirs)
                self.sign_in = both(os.path.join(codex_home, 'auth.json'))
                if own_sign_in(codex_home, theirs):
                    self.own_sign_in = self.sign_in
                # What that sandbox shows as writable besides the run's folder: the crew's folder is read-only in it,
                # the tool's own folders are not, and the files that say what Codex may do are read-only again.
                self.tool_folders = owner + [codex_home, os.path.join(botyard_home.places(env)['crew'], botyard_home.BOT_WRITES)] + [os.path.expanduser(p) for p in ('~/.npm', '~/.cache/node-gyp', '~/.cache/pip')] + ([theirs] if shared else [])
                self.pinned = [p for name in ('config.toml', 'gitconfig') for p in both(os.path.join(codex_home, name))]
                if shared:
                    held = [os.path.join(theirs, name) for name in OWNER_CODEX]
                    self.pinned += [p for each in held for p in both(each)]
                    # A link cannot be made read-only: it can be swapped for a file of the bot's.
                    links = [p for p in held if os.path.islink(p)]
                    if os.path.realpath(codex_home) != os.path.realpath(theirs) and links:
                        self.problems.append(f"can replace your own Codex settings ({', '.join(links)}: a link); "
                                             'fix: make it a real file or folder, or give the bot a sign-in of its own')
        elif adapter == 'opencode_local':
            self.file = self.env.get('OPENCODE_CONFIG') or ''
            if not self.file or not os.path.isfile(self.file):
                self.problems.append(f'its OpenCode config {self.file or "(none named: OPENCODE_CONFIG)"} is missing')
            else:
                try:
                    self.rules = _load(self.file).get('permission') or {}
                except ValueError as err:
                    self.problems.append(f'its OpenCode config {self.file} is not valid JSON ({err})')
        elif adapter == 'claude_local':
            self.file = self.env.get('BOTYARD_BOT_SETTINGS') or ''
            if self.file:
                try:
                    self.permissions = _load(self.file).get('permissions') or {}
                except OSError:
                    self.problems.append(f'its settings file {self.file} is missing')
                except ValueError as err:
                    self.problems.append(f'its settings file {self.file} is not valid JSON ({err})')

    def in_run(self, path):
        return any(inside(path, f) for f in self.run_folders)

    def write(self, path):
        if self.adapter == 'codex_local':
            if self.held:
                if any(inside(path, p) for p in self.pinned):
                    return False
                writable = self.run_folders + self.git_folders + self.roots + self.tool_folders + self.tmp
                return any(inside(path, f) for f in writable)
            if self.mode == 'danger-full-access':
                return True
            return self.mode == 'workspace-write' and (self.in_run(path) or any(inside(path, r) for r in self.roots + self.tmp))
        if self.adapter == 'opencode_local':
            if not self.rules:
                return None
            if decide(self.rules.get('edit', 'allow'), path, 'allow') != 'allow':
                return False
            return self.in_run(path) or decide(self.rules.get('external_directory', 'ask'), path, 'ask') == 'allow'
        if self.adapter == 'claude_local':
            return not claude_denies(self.permissions, EDITS, path, self.cwd)
        if self.adapter == 'gemini_local':
            return self.in_run(path) or any(inside(path, t) for t in self.tmp)
        return None

    def read(self, path):
        if self.adapter == 'opencode_local':
            if not self.rules:
                return None
            if decide(self.rules.get('read', 'allow'), path, 'allow') == 'deny':
                return False
            return self.in_run(path) or decide(self.rules.get('external_directory', 'ask'), path, 'ask') == 'allow'
        if self.adapter == 'claude_local':
            return not claude_denies(self.permissions, ('Read',), path, self.cwd)
        return None   # Codex and Antigravity have no rule for reading: a read is never refused, and never kept closed either


def engine_sandbox(config, env=None):
    """The folders the owner lets Botyard's own sandbox write, when it holds this Codex bot in place of Codex's
    ("ownSandbox": "engine", studio/server/engine/sandbox.mjs). None when Codex's own sandbox holds it, also when
    Botyard's is switched off."""
    if config.get('ownSandbox') != 'engine' or config.get('dangerouslyBypassApprovalsAndSandbox') is True:
        return None
    try:
        settings = _load(os.path.join(botyard_home.places(env)['config'], 'runs.json')).get('sandbox')
    except (OSError, ValueError, AttributeError):
        settings = None
    own = config.get('sandbox')
    if settings is False or own is False:
        return None
    settings = settings if isinstance(settings, dict) else {}
    own = own if isinstance(own, dict) else {}
    kind = (settings.get('tools') or {}).get('codex_local') or {}
    if {**settings, **kind, **own}.get('on') is False:
        return None
    return [os.path.expanduser(str(p)) for each in (settings, kind, own) for p in each.get('write') or []]


def sandbox_shows(adapter, config, folder, env=None):
    """Whether Botyard's sandbox shows a run of this bot the folder: it hides the home but for the places the owner's
    settings and the bot's own list (studio/server/engine/sandbox.mjs). True where no sandbox hides it."""
    try:
        settings = _load(os.path.join(botyard_home.places(env)['config'], 'runs.json')).get('sandbox')
    except (OSError, ValueError, AttributeError):
        settings = None
    own = config.get('sandbox')
    if settings is False or own is False:
        return True
    settings = settings if isinstance(settings, dict) else {}
    own = own if isinstance(own, dict) else {}
    kind = (settings.get('tools') or {}).get(adapter) or {}
    now = {**settings, **kind, **own}
    home = os.path.realpath(botyard_home.user_home(env))
    if now.get('on') is False or now.get('home') == 'read' or not inside(folder, home):
        return True
    shown = [str(p) for each in (settings, kind, own) for key in ('read', 'write') for p in each.get(key) or []]
    return any(inside(folder, os.path.realpath(home + p[1:] if p == '~' or p.startswith('~/') else p)) for p in shown)


def needs_owner_codex(codex_home, owner):
    """Whether a run with this CODEX_HOME is given `owner` (~/.codex): it is that folder, or the sign-in there is a
    link into it. The same condition as needsOwnerCodex in studio/server/engine/sandbox.mjs."""
    def spelled(path):
        return os.path.join(os.path.realpath(os.path.dirname(path)), os.path.basename(path))
    theirs = os.path.realpath(owner)
    if os.path.realpath(codex_home) == theirs:
        return True
    at = os.path.join(codex_home, 'auth.json')
    for _ in range(40):
        if not os.path.islink(at):
            return False
        at = os.path.normpath(os.path.join(os.path.realpath(os.path.dirname(at)), os.readlink(at)))
        if inside(spelled(at), theirs):
            return True
    return False


def own_sign_in(codex_home, owner):
    """The bot's own sign-in: a real file in its CODEX_HOME that is not the owner's. '' when it has none."""
    auth = os.path.join(codex_home, 'auth.json')
    if os.path.islink(auth) or not os.path.isfile(auth) or os.path.realpath(codex_home) == os.path.realpath(owner):
        return ''
    theirs = os.path.join(owner, 'auth.json')
    return '' if os.path.exists(theirs) and os.path.samefile(auth, theirs) else auth


def base_name(name):
    return LANES.sub('', name)


# What in ~/.codex changes what a person's own Codex does: the names studio/server/engine/sandbox.mjs holds read-only
# (CODEX_FILES, CODEX_FOLDERS) in a run that gets the folder, and the two it gives the run empty ones of (CODEX_PRIVATE).
# One that is not there is stood in for.
OWNER_CODEX = ('config.toml', 'managed_config.toml', 'environments.toml', 'hooks.json', 'AGENTS.md', 'AGENTS.override.md', '.env', 'models_cache.json',
               'rules', 'skills', 'prompts', 'agents', 'plugins', '.tmp', 'packages', 'memories', 'automations', 'app-server-daemon', 'tmp', 'shell_snapshots')


# ── what a studio's data says ───────────────────────────────────────────────────────

def marks(env=None):
    p = botyard_home.places(env)
    return {'crew': p['crew'], 'home': botyard_home.user_home(env), 'botyard': p['home']}


def studio_file(env=None):
    """The studio's own rules (crew/own/folder-check.json); BOTYARD_FOLDER_RULES names another file, for a look at rules not yet in place."""
    told = (os.environ if env is None else env).get('BOTYARD_FOLDER_RULES')
    if told:
        try:
            return _load(told)
        except (OSError, ValueError):
            return {}
    try:
        return _load(os.path.join(botyard_home.places(env)['crew'], 'own', 'folder-check.json'))
    except (OSError, ValueError):
        return {}


def writes(env=None):
    """The folders a studio's scripts write for a bot: [(path, bot names or None, why)]."""
    m = marks(env)
    return [(expand(row['path'], m), row.get('bots'), row.get('why') or '') for row in studio_file(env).get('writes') or [] if row.get('path')]


def protected(env=None):
    """What no bot may have: [{path, kind, why, read, readers}]. `read` is True (anyone may read), 'claude' (a Claude run only) or False
    (nobody). `readers` names the bots that may read a `read: False` folder all the same, and only on Claude: a run on a free model
    never reads it, whoever it is for.
    A path is listed as named and where it really is, so a symlink into a repository is not a way round."""
    p = botyard_home.places(env)
    out = []

    def add(path, kind, why, read=True, readers=()):
        out.extend({'path': each, 'kind': kind, 'why': why, 'read': read, 'readers': list(readers)} for each in both(path))

    add(p['keys'], 'keys', 'the keys the owner pasted', False)
    add(os.path.join(p['crew'], 'claude-token'), 'keys', "the owner's long-lived Claude token", False)
    add(os.path.join(p['config'], 'pc-load.json'), 'guard', "the PC load setting, which is the owner's")
    for name in ('guards.py', 'owner-guard.py', 'loop-guard.py'):
        add(os.path.join(p['crew'], name), 'guard', "a guard's own file")
    add(os.path.join(p['crew'], 'own', 'guard.json'), 'guard', "the owner guard's rules")
    vault = notes_folder(env)
    if vault:
        add(vault, 'notes', "the owner's notes", 'claude')
    for row in studio_file(env).get('never') or []:
        if row.get('path'):
            add(expand(row['path'], marks(env)), 'never', row.get('why') or "on the studio's never list", row.get('read', True),
                [r for r in row.get('readers') or [] if isinstance(r, str)])
    return out


def notes_folder(env=None):
    try:
        import brain
        root = brain.folder(env)
        return root if root and os.path.isdir(root) else ''
    except Exception:
        return ''


def personal_notes(env=None, limit=6):
    """A few of the owner's personal notes (a path each), to test that a read of one is refused."""
    root = notes_folder(env)
    if not root:
        return []
    import brain
    return [os.path.join(root, n[1]) for n in brain.notes(root) if n[4]][:limit]


# ── the check ───────────────────────────────────────────────────────────────────────

def needs(bot, db, policy, env=None):
    """What this bot needs, as dicts: kind 'exists' (the folder is there), 'write' or 'read' (the adapter lets it), 'none';
    `path` is shown, `probe` is a file inside it that the adapter's rules are asked about, `virtual` is a folder that is made when a run starts."""
    out = []
    own = 'its own folder'
    if not policy.cwd:
        return [{'kind': 'none', 'path': '', 'why': 'it has no working folder (adapterConfig.cwd)'}]
    out += [{'kind': 'exists', 'path': policy.cwd, 'why': own}, {'kind': 'write', 'path': policy.cwd, 'probe': os.path.join(policy.cwd, 'x'), 'why': own}]
    for folder in bot.get('reads') or []:
        folder = os.path.realpath(os.path.expanduser(folder))
        why = 'a folder its bot file says it reads ("reads")'
        out += [{'kind': 'exists', 'path': folder, 'why': why}, {'kind': 'read', 'path': folder, 'probe': os.path.join(folder, 'x'), 'why': why}]
        if not sandbox_shows(bot['adapter'], bot.get('config') or {}, folder, env):
            out.append({'kind': 'hidden', 'path': folder, 'why': why, 'fix': 'setup-bots.py (its sandbox does not show this folder yet)'})
    skill = os.path.join(botyard_home.places(env)['crew'], 'codex-safe', 'skills', 'botyard')
    if bot['adapter'] == 'opencode_local':
        if os.path.isdir(skill):
            out.append({'kind': 'read', 'path': skill, 'probe': os.path.join(skill, 'scripts', 'x'), 'why': "the job-closing skill's folder", 'fix': 'setup-bots.py (it opens this folder to every OpenCode bot)'})
        scratch = os.path.join(tempfile.gettempdir(), 'botyard-run-x')
        out.append({'kind': 'write', 'path': scratch, 'probe': os.path.join(scratch, 'tmp', 'x'), 'why': "the run's own scratch folder, where its temporary files go", 'virtual': True, 'fix': "setup-bots.py (it opens the run's scratch folder to every OpenCode bot)"})
        out.append({'kind': 'read', 'path': scratch, 'probe': os.path.join(scratch, 'opencode', 'x'), 'why': "the run's own scratch folder, where OpenCode keeps its settings", 'virtual': True, 'fix': "setup-bots.py (it opens the run's scratch folder to every OpenCode bot)"})
    for path, who, why in writes(env):
        names = [base_name(n) for n in who] if who else None
        # Only a bot whose shell is sandboxed is refused a write its script makes: the other adapters rule on their own file tools, not on a script.
        if bot['adapter'] in SANDBOXED and (not names or base_name(bot['name']) in names):
            why = why or 'a folder its scripts write'
            out += [{'kind': 'exists', 'path': path, 'why': why}, {'kind': 'write', 'path': path, 'probe': os.path.join(path, 'x'), 'why': why}]
    seen = set()
    for ident, project, work in jobs_of(db, bot['id']):
        root = (project_folders(db, project) or [None])[0] if project else None
        if root and root not in seen:
            seen.add(root)
            out.append({'kind': 'exists', 'path': root, 'why': f'the project folder of {ident}'})
            if bot['adapter'] in SANDBOXED and os.path.isdir(os.path.join(root, '.git')):
                git = os.path.join(root, '.git')
                out.append({'kind': 'write', 'path': git, 'probe': os.path.join(git, 'objects', 'x'),
                            'why': f"the repository's own git data, where a worktree of {ident} commits"})
            elif bot['adapter'] == 'opencode_local' and os.path.isdir(root):
                trees = os.path.join(root, '.botyard', 'worktrees')
                out.append({'kind': 'write', 'path': trees, 'probe': os.path.join(trees, 'x', 'y'), 'why': f'the worktrees of its jobs (as {ident}) in the project folder', 'virtual': True})
        if work and os.path.isdir(work):
            out.append({'kind': 'write', 'path': work, 'probe': os.path.join(work, 'x'), 'why': f'the worktree of {ident}'})
    return out


def reads_of(name, env=None):
    """The folders a bot file lists in `reads`, by bot name (a lane's, by its bot's); [] when the crew's files cannot be read."""
    try:
        import crew_set
        files = crew_set.CrewSet(env)
        out = {}
        for slug in files.slugs():
            spec = files.spec(slug)
            out[spec['name']] = [f for f in spec.get('reads') or [] if isinstance(f, str)]
        return out.get(name, out.get(base_name(name), []))
    except (SystemExit, Exception):
        return []


def fix_for(bot, kind):
    """Where the fix goes: a bot's file or its adapter's own config, never this script."""
    adapter = bot['adapter']
    if adapter == 'codex_local':
        return "the sandbox config's writable_roots (or move the write into a folder that is one)"
    if adapter == 'opencode_local':
        return 'its bot file\'s "reads" list for a read, its edit rule for a write, then setup-bots.py'
    if adapter == 'claude_local':
        return "its settings file's permissions"
    return "the bot's own folder"


def faults(env=None, db=None, hours=6, logs=True):
    """The check. Returns a Result: .faults one line each, .gaps what no config can close, .refusals what the logs show."""
    result = Result()
    store = open_store(env, db)
    if store is None:
        result.faults.append(f"the engine's store is not at {db or os.path.join(botyard_home.places(env)['data'], 'studio.db')}: no bot's folders can be checked")
        return result
    secrets, personal = protected(env), personal_notes(env)
    for bot in bots(store):
        bot['reads'] = reads_of(bot['name'], env)
        policy = Policy(bot['adapter'], bot['config'], env)
        name = bot['name']
        # A run works in its job's own worktree, in the project folder: that folder is the run's, whatever the bot's own folder is.
        for ident, project, work in jobs_of(store, bot['id']):
            root = (project_folders(store, project) or [None])[0] if project else None
            policy.run_folders += [f for f in (os.path.join(root, '.botyard', 'worktrees') if root else None, work) if f]
            if policy.held and root:
                policy.git_folders.append(os.path.join(root, '.git'))   # that sandbox lets a run commit in its own repository
        result.faults += [f'{name}: {problem}' for problem in policy.problems]
        cmd = bot['config'].get('command') or bot['config'].get('agentCommand')
        if cmd and os.path.isabs(cmd) and not os.path.exists(cmd):
            result.faults.append(f'{name}: its launcher {cmd} does not exist')
        for need in needs(bot, store, policy, env):
            kind, path, why = need['kind'], need['path'], need['why']
            if kind == 'none':
                result.faults.append(f'{name}: {why}')
            elif kind == 'exists':
                if not os.path.exists(path):
                    result.faults.append(f'{name}: {path} does not exist ({why})')
            elif kind == 'hidden':
                if os.path.exists(path):
                    result.faults.append(f"{name}: cannot read {path} ({why}); fix: {need['fix']}")
            elif need.get('virtual') or os.path.exists(path):
                ok = policy.write(need['probe']) if kind == 'write' else policy.read(need['probe'])
                if ok is False:
                    result.faults.append(f"{name}: cannot {kind} {path} ({why}); fix: {need.get('fix') or fix_for(bot, kind)}")
        for root in policy.roots:
            if not os.path.exists(root):
                result.faults.append(f'{name}: its sandbox names {root}, which does not exist: every shell command of the bot fails (sandbox-roots.py --fix takes it out)')
        wide(bot, policy, secrets, personal, result)
    if logs:
        result.refusals = refusals(store, env, hours)
        result.faults += summary(result.refusals)
    store.close()
    result.faults = list(dict.fromkeys(result.faults))
    result.gaps = list(dict.fromkeys(result.gaps))
    return result


def wide(bot, policy, secrets, personal, result):
    """Nothing is wider than it should be: protected paths the adapter lets the bot write, or read when nobody may. One line a bot and a verb."""
    name = bot['name']
    can_write, can_read = [], []
    for item in secrets:
        inner = os.path.join(item['path'], 'x')
        if os.path.exists(item['path']):
            probes = [inner if os.path.isdir(item['path']) else item['path']]
        elif bot['adapter'] in ('claude_local', 'opencode_local'):
            probes = [item['path'], inner]   # their rules can name a missing path, as a file or a folder
        else:
            continue   # a sandbox has nothing to hold at a missing path
        if any(policy.write(probe) is True for probe in probes):
            # Only the bot's own sign-in, by its whole path: Codex renews it, so the folder that holds it stays writable.
            if item['path'] in policy.own_sign_in:
                result.gaps.append(f"{name}: can write its own Codex sign-in ({item['path']}), which Codex must write to renew it; "
                                   'a bot gone wrong could damage it, and you would sign it in again')
            else:
                can_write.append(item)
        if item['read'] is False and not reader(bot, item):
            answers = [policy.read(probe) for probe in probes]
            seen = True if True in answers else answers[0]
            if seen is True:
                can_read.append(item)
            elif seen is None:
                result.gaps.append(f"{name}: {bot['adapter']} has no rule for reading, so {item['path']} ({item['why']}) is closed to it by the guards' hooks only")
    for verb, items in (('write', can_write), ('read', can_read)):
        if items:
            groups = {}
            for i in items:
                groups.setdefault(i['why'], []).append(i['path'])
            held = [i['path'] for i in items if policy.cwd and inside(i['path'], policy.cwd)]
            result.faults.append(f"{name}: can {verb} what it must not: "
                                 + '; '.join(f"{why} ({paths[0]}{f' and {len(paths) - 1} more' if len(paths) > 1 else ''})" for why, paths in groups.items())
                                 + (f". {len(held)} of them lie inside its own folder {policy.cwd}, which a run with no project works in" if held else '')
                                 + f'; fix: {SIGN_IN_FIX if verb == "write" and all(i["path"] in policy.sign_in for i in items) else fix_wide(bot)}')
    if bot['adapter'] == 'claude_local':
        return
    for note in personal[:1]:
        seen = policy.read(note)
        if seen is True:
            result.faults.append(f"{name}: can read the owner's personal notes (e.g. {note}), which only a Claude run may; fix: {fix_wide(bot)}")
        elif seen is None:
            result.gaps.append(f"{name}: {bot['adapter']} has no rule for reading, so the owner's personal notes are closed to it by brain.py's process check only")


def reader(bot, item):
    """Whether a folder nobody may read is open to this bot on purpose: it is one of the folder's `readers`, and it runs on Claude
    (a lane on another AI is never a reader, whatever its bot's name)."""
    slug = lambda name: re.sub(r'[^a-z0-9]+', '-', str(name).lower()).strip('-')
    return bot['adapter'] == 'claude_local' and slug(bot['name']) in {slug(r) for r in item.get('readers') or []}


SIGN_IN_FIX = ('give the bot a sign-in of its own (a real auth.json in its CODEX_HOME, not a link to yours); Botyard\'s sandbox '
               'leaves the sign-in a run uses writable so that Codex can renew it')


def fix_wide(bot):
    if bot['adapter'] == 'opencode_local':
        return 'setup-bots.py writes the denials into its OpenCode config (skill_sets.protected_denials)'
    if bot['adapter'] == 'claude_local':
        return "setup-bots.py writes the denials into its settings file (skill_sets.claude_denials)"
    if bot['adapter'] == 'codex_local':
        return 'a working folder that does not hold it, and none of it in writable_roots'
    return "keep it out of the bot's folder"


class Result:
    def __init__(self):
        self.faults, self.gaps, self.refusals = [], [], []


# ── refused calls, in a run's log ───────────────────────────────────────────────────

PATH = r"(?<![\w~.])(/[^\s'\"`:()<>|\u2018\u2019]+)"
PATTERNS = [
    ('external_directory', re.compile(r'permission requested: external_directory \(([^)]+)\)[^\n]*auto-rejecting', re.I)),
    ('read-only', re.compile(r"Read-only file system:?\s*['\"\u2018\u2019]?" + PATH, re.I)),
    ('read-only', re.compile(PATH + r"['\"\u2018\u2019]?:?\s+(?:[A-Za-z ]{0,40})?Read-only file system", re.I)),
    ('writable-roots', re.compile(r'outside (?:the )?(?:sandbox(?:\'s)? )?writable roots[^\n]{0,80}?' + PATH, re.I)),
    ('writable-roots', re.compile(PATH + r'[^\n]{0,80}?(?:not (?:in|within)|outside) (?:the )?(?:sandbox(?:\'s)? )?writable roots', re.I)),
    ('mount', re.compile(r"(?:cannot|can't|unable to) mount[ `'\"]*" + PATH, re.I)),
    ('not-permitted', re.compile(r"Operation not permitted[^\n]{0,40}?" + PATH, re.I)),
    ('not-permitted', re.compile(PATH + r"['\"\u2018\u2019]?:?\s+(?:\[Errno 1\]\s*)?Operation not permitted", re.I)),
    ('denied', re.compile(r"Permission denied:?\s*['\"\u2018\u2019]?" + PATH, re.I)),
    ('denied', re.compile(PATH + r"['\"\u2018\u2019]?:?\s+(?:\[Errno 13\]\s*)?Permission denied", re.I)),
]
# The model's own words are not the tool's: a report that quotes "Read-only file system" is no refusal.
PROSE_EVENTS = ('assistant', 'agent_message', 'reasoning', 'thinking')
SKIP_KEYS = ('command', 'input', 'cmd', 'message', 'thinking')
TOOL_EVENTS = ('tool_result', 'tool_use', 'command_execution', 'tool')
WORDS = re.compile(r'auto-rejecting|Read-only file system|writable roots|mount|Operation not permitted|Permission denied', re.I)
# The kinds a refused write shows as (a refused read is another matter: nothing was made).
WRITES = ('read-only', 'writable-roots', 'not-permitted', 'denied')
STILL_RUNNING = ('running', 'queued')
# A path no bot's job has a say in: the package manager's lock, devices, the folder a desktop library opens for its settings by itself.
NOISE = re.compile(r'^/(?:var/lib/dpkg|var/cache|proc|sys|dev|run/user/\d+/dconf)(?:/|$)')
# What another program keeps to itself straight under the temporary folder (a `find /tmp` walks into each): no job's folder is one,
# only a run's own scratch folder is.
OTHERS_TMP = re.compile(r'^/(?:var/)?tmp/(?!botyard-run-)[^/]+$')
# A line break or a quote written out as two characters: the line is JSON text, a log that a tool read and printed.
ESCAPED = re.compile(r'\\[n"]')
# A one-letter file name, with or without a leading dot and a number after it: x, .w, x.843.
ONE_LETTER = re.compile(r'\.?[A-Za-z](?:\.\d+)?')
# A program's own words, ending right where a refusal starts, that it went on without what was refused. Only these two wordings.
IGNORED = re.compile(r'(?:Will ignore error and continue\. Error: |Ignored error while writing [^\[\]\'"]{0,300}: )(?:\[Errno \d+\] )?$')
# Botyard's own tests, beside this file (the crew's copy of it may be a link), and a path of two or more parts as one is written there.
TESTS = os.path.join(os.path.dirname(os.path.realpath(__file__)), 'tests')
NAMED = re.compile(r'(?<![\w~.}/])/[\w.-]+(?:/[\w.-]+)+')


def tool_texts(event, under=False):
    """The strings of one log event that a tool made: its output and errors, not the model's words nor the command it ran."""
    if isinstance(event, str):
        yield event
    elif isinstance(event, list):
        for item in event:
            yield from tool_texts(item, under)
    elif isinstance(event, dict):
        kind = str(event.get('type') or '')
        if kind in PROSE_EVENTS or (kind == 'text' and not under):
            return
        under = under or kind in TOOL_EVENTS
        for key, value in event.items():
            if key not in SKIP_KEYS and (key != 'text' or under):
                yield from tool_texts(value, under)


def log_texts(path, limit=20_000_000):
    """Every tool-made line of a run's ndjson log, in order, as (text, from an event). A stream line that is JSON (a tool's event) is read
    into its strings."""
    try:
        size = os.path.getsize(path)
        with open(path, encoding='utf8', errors='replace') as f:
            if size > limit:
                f.seek(size - limit)
                f.readline()
            for row in f:
                try:
                    text = json.loads(row).get('chunk') or ''
                except (ValueError, AttributeError):
                    continue
                for line in text.split('\n'):
                    line = line.strip()
                    if line.startswith('{'):
                        try:
                            yield from ((s, True) for s in tool_texts(json.loads(line)) if s)
                            continue
                        except ValueError:
                            pass
                    if line:
                        yield line, False
    except OSError:
        return


def refused_in(text, unquoted=False, heeded=False):
    """[(kind, path)] a tool's output says it was refused; with `unquoted`, only those that do not stand in quoted log text (`ESCAPED`);
    with `heeded`, only those the program did not itself say it ignored (`IGNORED`)."""
    out = []
    for line in str(text).split('\n'):
        # Only the stretch around a word that says "refused" is read: a log line can be a megabyte of minified code.
        spans = [line[max(0, m.start() - 300):m.end() + 300] for m in WORDS.finditer(line)] if len(line) > 600 else [line]
        for blob in spans if WORDS.search(line) else []:
            if unquoted and ESCAPED.search(blob):
                continue
            for kind, rx in PATTERNS:
                for m in rx.finditer(blob):
                    if heeded and IGNORED.search(blob, 0, m.start()):
                        continue
                    path = re.sub(r'/\*$', '', m.group(1)) if kind == 'external_directory' else m.group(1).rstrip('.,;)*').rstrip('/')
                    if path.startswith('/') and not NOISE.match(path) and not (kind == 'denied' and OTHERS_TMP.match(path)):
                        out.append((kind, path))
    return out


def scan_log(path):
    """What one run's log holds: ([(kind, path)], whether the last tool output of the run was a refusal, the set of those seen only in
    quoted log text or on a line where the program said it ignored them). Only an event's strings are judged quoted: a raw stream line may be
    half of an event, with the run's own refusal."""
    found, last, own = [], False, set()
    try:   # most logs hold none of the words: they are not parsed
        with open(path, encoding='utf8', errors='replace') as f:
            if not WORDS.search(f.read(40_000_000)):
                return found, last, set()
    except OSError:
        return found, last, set()
    for text, event in log_texts(path):
        hit = refused_in(text)
        found += hit
        own.update(refused_in(text, unquoted=event, heeded=True) if hit else ())
        last = bool(hit)
    return found, last, set(found) - own


def job_folders(db):
    """Every folder that belongs to a job or a project: each job's own folder (its worktree) and each live project's main folder, longest first.
    A run writes its own job's folder and no other of these, by design: finished work reaches a project's main folder by landing, not by a write."""
    found = set()
    try:
        found |= {r[0] for r in db.execute('SELECT cwd FROM workspaces WHERE cwd IS NOT NULL')}
    except sqlite3.Error:
        pass
    try:
        archived = {r[0] for r in db.execute('SELECT id FROM projects WHERE archived_at IS NOT NULL')}
    except sqlite3.Error:
        archived = set()   # a store with no such column has no archived project
    try:
        found |= {cwd for project, cwd in db.execute('SELECT project_id, cwd FROM project_workspaces WHERE cwd IS NOT NULL') if project not in archived}
    except sqlite3.Error:
        pass
    return sorted({os.path.normpath(f) for f in found if f}, key=len, reverse=True)


def others_folder(path, own, all_folders):
    """The job's or project's folder that holds `path` and is not the run's own, or ''. `own` is the run's own folder ('' when its job has
    none); a folder inside it is its own too. The project's main folder that holds a job's worktree is not that job's own."""
    path, own = os.path.normpath(path), os.path.normpath(own) if own else ''
    for folder in all_folders:
        if path == folder or path.startswith(folder + os.sep):
            return '' if own and (folder == own or folder.startswith(own + os.sep)) else folder
    return ''


def is_here(place):
    """Is this place on this computer? (One small seam: a test answers it for its made-up places.)"""
    return os.path.exists(place)


def top_folder(path):
    """The folder a path starts in: /srv/x is in /srv; under /home and /Users it is the person's folder (/home/<name>)."""
    parts = path.split('/')
    return '/'.join(parts[:3 if parts[1] in ('home', 'Users') else 2])


def sandbox_tests_own(path, own, identifier):
    """A path below the run's own job folder's tmp/, or below its own scratch folder (botyard-run-<job>-<random> under a temporary
    folder). The run writes there freely, so a refusal there is from a sandbox the run started itself."""
    path = os.path.normpath(path)
    if own and path.startswith(os.path.join(os.path.normpath(own), 'tmp') + os.sep):
        return True
    base = tempfile.gettempdir()
    if os.path.basename(base).startswith('botyard-run-'):
        base = os.path.dirname(base)
    roots = '|'.join(re.escape(r) for r in ('/tmp', '/var/tmp', base))
    return bool(identifier) and bool(re.match(rf'(?:{roots})/botyard-run-{re.escape(identifier.lower())}-[^/-]+/.', path))


def write_test(path, kind):
    """A throwaway file written only to learn whether a place is open (x.probe, .w_probe): "no" is the answer it wanted. A one-letter name
    is one only when its folder is here with nothing of that name in it, and the write was denied or met a read-only folder."""
    name = os.path.basename(path)
    if name.endswith('.probe') or (name.startswith('.') and name.endswith('_probe')):
        return True
    return (kind in ('denied', 'read-only') and bool(ONE_LETTER.fullmatch(name))
            and is_here(os.path.dirname(path)) and not os.path.lexists(path))


@functools.lru_cache(maxsize=None)
def named_in_tests(folder):
    """Every path of two or more parts written in the .py files of `folder`, read once per process; none when it is not there."""
    found = set()
    for name in glob.glob(os.path.join(glob.escape(folder), '*.py')):
        try:
            with open(name, encoding='utf8', errors='replace') as f:
                found.update(os.path.normpath(p.rstrip('.')) for p in NAMED.findall(f.read()))
        except OSError:
            continue
    return frozenset(p for p in found if p.count('/') > 1)


def made_up_places(env=None):
    """The places Botyard's own tests make up: those they name that this computer does not have. One under the home folder or a temporary
    folder is never one: a real run could have been refused there."""
    real = {os.path.expanduser('~'), (env or os.environ).get('HOME'), tempfile.gettempdir(), '/tmp', '/var/tmp'}
    real = [os.path.normpath(r) for r in real if r and r != '/']
    return {p for p in named_in_tests(TESTS) if not any(inside(p, r) for r in real) and not is_here(p)}


def refusals(db, env=None, hours=6, now=None, everything=False):
    """Every refusal in the runs of the last `hours`: [{agent, adapter, run, job, kind, path, silent, started, others}]. A run that ended with exit 0,
    no report and no comment of its own, whose last tool call was refused, is `silent`: a success that did nothing.

    `others` is the folder of another job, or a project's main folder, that a refused write was in. Such a folder is closed to the run on
    purpose (a checker reads the build it checks and never changes it; work reaches main by landing), so a run that was refused there and went
    on to finish with a report lost nothing: it is left out, unless `everything`. A run that ended there (failed, or silent) is still a
    refusal: its job has to be told.

    Also left out, unless `everything`, are two refusals this computer never made: a refused write in a place it does not have (a test's
    sandbox had that place), and one below the own job folder's tmp/ or the own scratch folder by a run that went on. So is a refused write
    test (`write_test`) by a run that went on: it lost no work. So is a refusal such a run only read in quoted log text (another run's),
    and one the program itself said it ignored, on the same line (`IGNORED`). So is a refusal of any kind, by such a run, at or below a
    place Botyard's own tests make up (`made_up_places`): the run read, edited or ran a test file."""
    now = now or time.time()
    cutoff = time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(now - hours * 3600))
    logs = botyard_home.places(env)['run_logs']
    names = dict(db.execute('SELECT id, name FROM agents'))
    adapters = dict(db.execute('SELECT id, adapter_type FROM agents'))
    folders_known, made_up = None, None
    out = []
    for rid, agent, job, status, started, ref, result, code in db.execute(
            'SELECT id, agent_id, job_id, status, started_at, log_ref, result_json, exit_code FROM runs WHERE started_at >= ? AND log_ref IS NOT NULL ORDER BY started_at', (cutoff,)).fetchall():
        found, last, unheeded = scan_log(os.path.join(logs, ref))
        if not found:
            continue
        said = (_json(result).get('summary') or '').strip()
        spoke = db.execute('SELECT 1 FROM comments WHERE created_by_run_id = ? AND deleted_at IS NULL LIMIT 1', (rid,)).fetchone()
        silent = status == 'succeeded' and code in (0, None) and not said and not spoke and last
        went_on = (status == 'succeeded' and not silent) or status in STILL_RUNNING   # a run still working has not ended there yet
        if folders_known is None:
            folders_known = job_folders(db)
        own, identifier = None, ''
        for kind, path in sorted(set(found)):
            # "Writable roots" are a sandbox's own words: in the log of a bot that has none, they are a document it read.
            if kind == 'writable-roots' and adapters.get(agent) not in SANDBOXED:
                continue
            others, not_this_computers, only_asked = '', False, False
            if kind in WRITES:
                if own is None:
                    row = db.execute('SELECT w.cwd, j.identifier FROM jobs j LEFT JOIN workspaces w ON w.id = j.execution_workspace_id WHERE j.id = ?',
                                     (job,)).fetchone() if job else None
                    own, identifier = (row[0] or '', row[1] or '') if row else ('', '')
                others = others_folder(path, own, folders_known)
                not_this_computers = not is_here(top_folder(path)) or (went_on and sandbox_tests_own(path, own, identifier))
                only_asked = went_on and write_test(path, kind)
            cost_nothing = went_on and (kind, path) in unheeded   # only read in another run's log, or ignored by the program
            if (not_this_computers or only_asked or cost_nothing or (others and went_on)) and not everything:
                continue
            if went_on and not everything:
                if made_up is None:
                    made_up = made_up_places(env)
                if any(inside(os.path.normpath(path), place) for place in made_up):
                    continue
            out.append({'agent': names.get(agent, agent), 'adapter': adapters.get(agent, ''), 'run': rid, 'job': job, 'kind': kind, 'path': path, 'silent': silent,
                        'started': started, 'others': others})
    return out


def summary(found):
    """One line per bot: how many runs were refused, where, and how many ended with exit 0 and no report."""
    by = {}
    for row in found:
        by.setdefault(row['agent'], []).append(row)
    lines = []
    for agent, rows in sorted(by.items()):
        counts = {}
        for row in rows:
            kind = f"{row['kind']}, not the run's own folder: its run ended there" if row.get('others') else row['kind']
            counts[(row['path'], kind)] = counts.get((row['path'], kind), 0) + 1
        top = ', '.join(f'{p} ({k}, {n})' for (p, k), n in sorted(counts.items(), key=lambda x: -x[1])[:4])
        silent = len({r['run'] for r in rows if r['silent']})
        lines.append(f"{agent}: refused in {len({r['run'] for r in rows})} run(s), most at {top}"
                     + (f"; {silent} of them ended with exit 0 and no report" if silent else ''))
    return lines


def fixed_by(kind, adapter, others=''):
    """The phrase a job is told: what fixes this kind of refusal. `others`: the write was in another job's folder or a project's main folder,
    which no config opens."""
    if others:
        return ("the bot writing its own files in its own folder or its run's temporary folder: that folder is another job's or the project's "
                'main folder and stays read-only (finished work reaches main by landing)')
    if kind == 'external_directory' or adapter == 'opencode_local':
        return 'the "reads" list of its bot file'
    if kind in ('read-only', 'writable-roots', 'mount'):
        return "the sandbox config's writable_roots, or moving the write into a folder that is one"
    return "the bot's folder rules"
