#!/usr/bin/env python3
"""Instructions and settings that have gone stale: one plain line per fault, with the file and the line. No AI.

    python3 instruction-check.py              the live yard: every bot's written-out instructions and settings, every project's record
    python3 instruction-check.py --starter    the crew the repository ships (crew/bots), from its files alone
    python3 instruction-check.py --bots DIR   a studio's own crew files in DIR over the repository's, from the files alone
    python3 instruction-check.py --mend       first mend what a script can (see mend()), then say only what is left
    python3 instruction-check.py --mend --dry say what --mend would do, and do nothing
    python3 instruction-check.py --job        also ask the lead, in ONE job and at most once a week, to fix what is left
    python3 instruction-check.py --json       the same result as JSON
    python3 instruction-check.py --no-save    do not write the result for the health page

A bot's instructions are text, so nothing fails when they rot: a path that moved, a bot that was renamed, a limit that was
changed in the settings and not in the prose. This reads them the way a careful person would and says, per bot:

  missing      a path, script, command or skill the text names that is not on this computer
  name         a bot or project the crew file lists as retired or renamed, or that is not in the yard (ids too)
  differs      a number or a model in the text that is not what the bot's settings say (which is which is said);
               a written-out file that is no longer what the bot's template and settings give
  stale        a generated block (lessons, rosters) older than the refresh period it states, or the yard's default
  unfilled     a {{variable}} nobody filled in
  orphan       an instruction file in the crew folder that belongs to no live bot
  twice        one rule given twice in different words; contradicts: two rules that say the opposite
  history      dated notes and job numbers in the text: they cost tokens on every run and teach nothing general
  size         bytes, estimated tokens and skills listed per bot; a fault above the limit in the settings
  unread       settings keys nothing in the engine or the crew reads; a removed bot whose settings point at a missing folder
  project      a project whose folder is missing or not in its record, that has no GOAL or no DONE WHEN, whose repo has
               none of the files its bots' tools load (CLAUDE.md, AGENTS.md, GEMINI.md), or where those files differ and
               none imports the other. A frozen project (CARE: frozen) needs no folder and no DONE WHEN, and one whose
               record says `Folder: none` needs no folder

Limits are settings: `config/instruction-check.json` in Botyard's home, over DEFAULTS below. The result is kept in the
crew folder (instruction-check.json) for the health page and the project pages. The timetable runs it daily with
--mend, so a copy that fell behind its template, an orphan file or a key nothing reads never waits for a person.
Exit code 1 when anything was found. When the live yard's store cannot be read (a bot's sandbox hides it), nothing is
checked, mended, saved or asked for: one line says so (with --json, under "error") and the exit code is 2.
"""
import bisect
import difflib
import json
import os
import re
import shutil
import sqlite3
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, HERE)
import botyard_home  # noqa: E402
import care  # noqa: E402
import crew_set  # noqa: E402

DEFAULTS = {
    'maxBytes': 12000,        # a bot's instructions, written out: above this it is a fault
    'maxSkills': 30,          # skills listed to a bot on every run
    'staleDays': 7,           # a generated block that states no refresh period of its own
    'similar': 0.84,          # how alike two rules are before they count as the same rule (0 to 1)
    'minWords': 7,            # shorter lines are not compared
    'ignore': [],             # regular expressions: a fault line that matches one is left out
    'bots': {},               # per bot, by name: {"Lead": {"maxBytes": 16000, "maxSkills": 40}}
}
STATE = 'instruction-check.json'
JOB_STATE = 'instruction-check-job.json'
SIGN = '\n\n<!-- botyard-script: instruction-check -->'
WEEK = 7 * 86400
RULE_FILES = ('CLAUDE.md', 'AGENTS.md', 'GEMINI.md')
# How bad a kind is, for the three worst lines the health page shows.
WEIGHT = {'unfilled': 95, 'contradicts': 90, 'missing': 80, 'name': 70, 'differs': 60, 'stale': 50, 'orphan': 50,
          'project': 45, 'size': 40, 'twice': 30, 'history': 20, 'unread': 10}

NUMBER_WORDS = {w: i for i, w in enumerate('zero one two three four five six seven eight nine ten eleven twelve'.split())}
NUM = r'(\d+|' + '|'.join(list(NUMBER_WORDS)[1:]) + r')'
MODEL_ID = re.compile(r'\b(claude-(?:opus|sonnet|haiku|fable)-\d[\w.-]*|gpt-\d[\w.-]*|gemini-\d[\w.-]*)\b')
FAMILIES = [('opus', r'\bopus\b'), ('sonnet', r'\bsonnet\b'), ('haiku', r'\bhaiku\b'), ('fable', r'\bfable\b'),
            ('codex', r'\bcodex\b|\bgpt\b'), ('gemini', r'\bgemini\b|\bantigravity\b'), ('free', r'\bfree models?\b')]
UNFILLED = re.compile(r'\{\{[^{}\n]+\}\}')
PATH = re.compile(r'(?<![\w/.$:~-])(~|/)[\w.+@-]*(?:/[\w.+@~-]+)+')
SCRIPT = re.compile(r'(?<![\w/.~-])((?:\$?[\w{}"]+/)*[\w-]+\.(?:py|sh|mjs))\b')
COMMAND = re.compile(r'(?<![\w/.-])([a-z][a-z0-9]*(?:-[a-z0-9]+)+)(?![\w/.-])')
SKILL_SAID = re.compile(r'\bthe `?([a-z0-9]+(?:-[a-z0-9]+)+)`? skill\b|\bskill `([a-z0-9-]+)`|(?:(?<=[\s(`])|^)/([a-z][a-z0-9]+(?:-[a-z0-9]+)*)(?![\w/.-])')
UUID = re.compile(r'\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b')
DATE = r'(20\d\d-\d\d-\d\d|\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* 20\d\d)'
STAMP = re.compile(r'\b(?:counted|generated|refreshed|written|updated|made|measured)\b[^.\n]{0,40}?\bon ' + DATE, re.I)
PERIOD = re.compile(r'\b(hourly|daily|weekly|monthly|every (?:hour|day|week|month)|every (\d+) (hours?|days?|weeks?))\b', re.I)
DATED = re.compile(r'\b' + DATE + r'\b')
JOB_NUMBER = re.compile(r'\b([A-Z]{2,6})-(\d{1,6})\b')
NOT_JOBS = {'UTF', 'SHA', 'ISO', 'GPT', 'RFC', 'HTTP', 'CVE', 'MD', 'ES', 'RX', 'GTX', 'RTX', 'USB', 'PEP', 'IEEE', 'WCAG', 'COVID', 'ACP'}
PLACEHOLDERS = {'SLUG', 'NAME', 'ID', 'DATE', 'FILE', 'DIR', 'REPO', 'PROJECT', 'JOB', 'COMMIT', 'BRANCH', 'KEY', 'PATH', 'N', 'X', 'YYYY-MM-DD'}
MAKES = re.compile(r'\b(?:keep|keeps|write|rewrite|create|make|save|append|put)\b', re.I)
NEGATIONS = {'never', 'not', 'no', 'dont', 'cannot', 'cant', 'without', 'nothing', 'nobody', 'none', 'neither', 'nor', 'wont', 'doesnt', 'isnt'}
MONTHS = {m: i + 1 for i, m in enumerate('jan feb mar apr may jun jul aug sep oct nov dec'.split())}
GOAL = re.compile(r'\bGOAL(?:\s*\([^)]*\))?\s*:')
DONE_WHEN = re.compile(r'\bDONE WHEN(?:\s+[^:.]{1,40})?\s*:')
NO_FOLDER = re.compile(r'\bFolder\s*:\s*none\b', re.I)


class Fault:
    """One thing found: what kind, where, and the plain line that says it."""

    def __init__(self, kind, file, line, text, bot='', project=''):
        self.kind, self.file, self.line, self.text, self.bot, self.project = kind, file, int(line or 0), text, bot, project

    def __str__(self):
        where = f'{self.file}:{self.line}' if self.line else self.file
        return f'{self.kind}: {where}: {self.text}'

    def row(self):
        return {'kind': self.kind, 'file': self.file, 'line': self.line, 'text': self.text, 'bot': self.bot, 'project': self.project, 'said': str(self)}


def limits(env=None, own=None):
    """The yard's limits: DEFAULTS, with config/instruction-check.json laid over them."""
    out = dict(DEFAULTS)
    path = os.path.join(botyard_home.places(env)['config'], 'instruction-check.json')
    mine = crew_set.read_json(path) or {}
    out.update({k: v for k, v in {**mine, **(own or {})}.items() if k in DEFAULTS})
    return out


def number(word):
    return int(word) if str(word).isdigit() else NUMBER_WORDS.get(str(word).lower())


def short(path, home):
    return '~' + path[len(home):] if home and (path == home or path.startswith(home + '/')) else path


# ── what is checked: the bots and the projects, from the live yard or from files alone ─────────────

def _json(text):
    try:
        return json.loads(text) if text else {}
    except (TypeError, ValueError):
        return {}


def plain(value):
    return value.get('value') if isinstance(value, dict) else value


class Yard:
    """Everything the checks read, gathered once. A test hands in its own parts."""

    def __init__(self, env=None, db=None, bots_dir=None, starter=False, now=None, skills=None, code_words=None, own_limits=None, commands=None, repo=None):
        self.env = dict(os.environ if env is None else env)
        self.now = time.time() if now is None else now
        self.home = botyard_home.user_home(self.env)
        self.places = botyard_home.places(self.env)
        self.repo = repo or botyard_home.repo()
        self.limits = limits(self.env, own_limits)
        self.files_only = bool(starter or bots_dir)
        try:
            self.crew = crew_set.CrewSet(self.env, own=('' if starter else bots_dir) if self.files_only else None)
        except SystemExit:
            self.crew = None
        self._skills, self._code_words, self._commands = skills, code_words, commands
        self.bots, self.projects, self.prefixes = [], [], set()
        self.instruction_folders = set()
        self.unreadable = ''   # why the live yard could not be read, in one line; then nothing here says anything of it
        if self.files_only:
            self._from_files()
        else:
            try:
                self._from_store(db)
            except (sqlite3.Error, OSError) as err:
                self._cannot_read(db, str(err))
        self.live = [b for b in self.bots if b['status'] != 'terminated']
        self.live_names = {b['name'] for b in self.live}
        self.live_ids = {b['id'] for b in self.live if b.get('id')}

    # A bot, as the checks see it: its name, its file and text, its settings in the engine's words and in its file's.
    def _bot(self, **given):
        bot = {'id': '', 'slug': None, 'status': 'idle', 'adapter': '', 'file': '', 'text': None, 'config': {}, 'runtime': {}, 'raw': {},
               'spec': None, 'ai': None, 'lane': None, **given}
        bot['ai'] = bot['ai'] or crew_set.AI_OF.get(bot['adapter'])
        return bot

    def _slug_of(self, name, lane_of=None):
        if not self.crew:
            return None
        return self.crew.by_name(lane_of or name)

    def _from_files(self):
        """The crew as its files give it: each bot rendered now, with the settings the seeder would send."""
        # The roster a yard would write for the bot that hands out work, so its size is the size it has there.
        roster = 'CREW IDS, for assigneeAgentId: ' + ', '.join(f"{self.crew.spec(s)['name']} {'0' * 8}-0000-4000-8000-{'0' * 12}" for s in self.crew.slugs())
        for slug in self.crew.slugs():
            spec = self.crew.spec(slug)
            config = self.crew.config(spec, lambda: None)
            _, repo_md = self.crew._files(f'{slug}.md')
            own_md = os.path.join(self.crew.own, f'{slug}.md') if self.crew.own else None
            self.bots.append(self._bot(slug=slug, name=spec['name'], status='idle' if spec.get('on', True) else 'paused', adapter=crew_set.AIS[spec['ai']],
                                       file=own_md if own_md and os.path.isfile(own_md) else repo_md, text=self.crew.render(slug, crew_ids=roster if '{{crew-ids}}' in self.crew.template(slug) else ''), config=config,
                                       runtime={'heartbeat': self.crew.heartbeat(spec)}, spec=spec, rendered=True))
            # A lane is a second agent made from the same template on another AI: its text is written out apart, so it is
            # read apart too (what it says of its own model, its size).
            for ai in self.crew.lanes(slug):
                try:
                    built = self.crew.build(slug, ai, lambda: None, lane=True)
                except SystemExit:
                    continue
                on = self.crew.on(slug, ai)
                self.bots.append(self._bot(slug=slug, name=built['name'], status='idle', adapter=built['adapter'], file=own_md if own_md and os.path.isfile(own_md) else repo_md,
                                           text=self.crew.render(slug, ai), config=built['config'], runtime={'heartbeat': built['heartbeat']}, spec=on, lane=ai, rendered=True))

    def _from_store(self, db):
        import folders
        store = folders.open_store(self.env, db)
        if store is None:
            self._cannot_read(db, 'no file there, or this run may not see it')
            return
        try:
            row = store.execute('SELECT issue_prefix FROM company').fetchone()
            if row and row[0]:
                self.prefixes.add(row[0])
            for aid, name, status, adapter, raw in store.execute('SELECT id, name, status, adapter_type, raw FROM agents ORDER BY name'):
                record = _json(raw)
                config = record.get('adapterConfig') or {}
                meta = record.get('metadata') or {}
                slug = self._slug_of(name, meta.get('laneOf'))
                spec = None
                if slug:
                    try:
                        ai = meta.get('lane') or crew_set.AI_OF.get(adapter)
                        spec = self.crew.on(slug, ai if ai in self.crew.spec(slug)['fallbacks'] or ai == self.crew.spec(slug)['ai'] else None)
                    except SystemExit:
                        spec = None
                file = config.get('instructionsFilePath') or ''
                if file and status != 'terminated':
                    self.instruction_folders.add(os.path.dirname(file))
                self.bots.append(self._bot(id=aid, slug=slug, name=name, status=status, adapter=adapter, file=file, text=crew_set.read_text(file) if file else None,
                                           config=config, runtime=record.get('runtimeConfig') or {}, raw=record, spec=spec, lane=meta.get('lane')))
            for pid, name, description, archived, raw in store.execute('SELECT id, name, description, archived_at, raw FROM projects ORDER BY name'):
                record = _json(raw)
                folders_of = []
                primary = (record.get('primaryWorkspace') or {}).get('cwd')
                if primary:
                    folders_of.append(primary)
                for (cwd,) in store.execute('SELECT cwd FROM project_workspaces WHERE project_id = ? ORDER BY is_primary DESC', (pid,)):
                    if cwd and cwd not in folders_of:
                        folders_of.append(cwd)
                if record.get('code'):
                    self.prefixes.add(record['code'])
                self.projects.append({'id': pid, 'name': name, 'description': description or record.get('description') or '', 'archived': bool(archived or record.get('archivedAt')),
                                      'folders': folders_of})
        finally:
            store.close()

    def _cannot_read(self, db, why):
        path = short(db or os.path.join(self.places['data'], 'studio.db'), self.home)
        self.unreadable = f"instructions: not checked: the yard's store {path} could not be read ({why}). Run it where the store can be read."

    # ── what is on this computer ─────────────────────────────────────────────────────
    @property
    def skills(self):
        """Every skill a bot can be given: the PC's, the crew's own, the studio's own."""
        if self._skills is None:
            names = set()
            try:
                import skill_sets
                names |= {s['name'] for s in skill_sets.inventory()}
            except Exception:  # noqa: BLE001 - a PC with no skills folder has none
                pass
            for folder in (os.path.join(self.repo, 'crew', 'skills'), os.path.join(self.places['crew'], 'own', 'skills'), os.path.join(self.places['crew'], 'codex-safe', 'skills')):
                if os.path.isdir(folder):
                    names |= {n for n in os.listdir(folder) if os.path.isfile(os.path.join(folder, n, 'SKILL.md'))}
            self._skills = names
        return self._skills

    def script_names(self):
        """The file names of every script a bot's text may name without its folder."""
        if not hasattr(self, '_scripts'):
            crew = self.places['crew']
            found = set()
            roots = [(HERE, 0), (crew, 0), (os.path.join(crew, 'own'), 3), (os.path.join(self.repo, 'tools'), 1), (os.path.join(self.repo, 'studio', 'tools'), 1),
                     (os.path.join(self.repo, 'crew', 'skills'), 3), (os.path.join(crew, 'codex-safe', 'skills'), 3)]
            for root, depth in roots:
                if not os.path.isdir(root):
                    continue
                base = root.rstrip(os.sep).count(os.sep)
                for folder, dirs, files in os.walk(root, followlinks=True):
                    if folder.count(os.sep) - base >= depth:
                        dirs[:] = []
                    dirs[:] = [d for d in dirs if d not in ('node_modules', '.git', '__pycache__', 'tests', 'worktrees')]
                    found.update(files)
            self._scripts = found
        return self._scripts

    def exists(self, path):
        """Whether a path the text names is there. From the files alone, a path in the yard's home is looked for where the
        repository keeps what a seed puts there (the crew's scripts and skills)."""
        if os.path.lexists(path):
            return True
        crew = self.places['crew']
        if self.files_only and (path == crew or path.startswith(crew + os.sep)):
            rel = os.path.relpath(path, crew)
            if rel.startswith('codex-safe/skills'):
                rel = rel[len('codex-safe/'):]
            return rel == '.' or os.path.lexists(os.path.join(self.repo, 'crew', rel))
        return False

    def has_command(self, name, bot):
        if self._commands is not None:
            return name in self._commands
        path = plain((bot['config'].get('env') or {}).get('PATH')) or f"{self.places['crew']}/agy-bin:{botyard_home.bot_path(self.env)}"
        return bool(shutil.which(name, path=path))

    @property
    def code_words(self):
        """Every word in the engine's and the crew's code: a settings key that is none of them is read by nothing."""
        if self._code_words is None:
            words = set()
            roots = [os.path.join(self.repo, 'studio', 'server'), os.path.join(self.repo, 'studio', 'src'), os.path.join(self.repo, 'studio', 'tools'),
                     os.path.join(self.repo, 'crew'), os.path.join(self.repo, 'tools'), os.path.join(self.places['crew'], 'own')]
            word = re.compile(r'[A-Za-z_][A-Za-z0-9_]*')
            for root in roots:
                for folder, dirs, files in os.walk(root, followlinks=False):
                    dirs[:] = [d for d in dirs if d not in ('node_modules', '.git', '__pycache__', 'tests', 'test', 'fixtures', 'bots', 'worktrees', 'dist')]
                    for name in files:
                        if name.endswith(('.mjs', '.js', '.py', '.sh')):
                            try:
                                with open(os.path.join(folder, name), encoding='utf8', errors='ignore') as f:
                                    words.update(word.findall(f.read()))
                            except OSError:
                                pass
            self._code_words = words
        return self._code_words

    def limit(self, bot, what):
        own = (self.limits.get('bots') or {}).get(bot['name']) or {}
        return own.get(what, self.limits[what])


# ── where a line of a bot's text came from ───────────────────────────────────────────

def sources(crew, slug, ai=None):
    """Each line of the bot's rendered text, with the file and line it comes from: [(text, file, line)]."""
    spec = crew.on(slug, ai)
    marks = crew.marks(spec)
    own_md, repo_md = crew._files(f'{slug}.md')
    template_file = own_md if own_md and os.path.isfile(own_md) else repo_md

    def shared_file(name):
        own, repo = crew._files(os.path.join('shared', f'{name}.md'))
        return own if own and os.path.isfile(own) else repo

    note_name = crew.note_name(spec) if hasattr(crew, 'note_name') else (spec.get('notes') or {}).get(spec['ai'])
    out = []
    for i, line in enumerate(crew.template(slug).split('\n'), 1):
        names = crew_set.INCLUDE.findall(line)
        inside = {}
        for name in names + ([note_name] if note_name and '{{note}}' in line else []):
            for j, part in enumerate(crew._fill(crew.shared(name), marks).split('\n'), 1):
                inside.setdefault(part, (shared_file(name), j))
        filled = crew_set.INCLUDE.sub(lambda m: crew.shared(m[1]), line).replace('{{note}}', crew.note(spec))
        produced = crew._fill(filled, marks).split('\n')
        alone = line.strip() in ['{{shared: %s}}' % n for n in names] or line.strip() == '{{note}}'
        for j, text in enumerate(produced, 1):
            if alone and names:
                out.append((text, shared_file(names[0]), j))
            elif text in inside and text.strip():
                out.append((text, *inside[text]))
            else:
                out.append((text, template_file, i))
    return out


def crew_ids_line(yard):
    """The roster a seed writes for the bots that hand out work, from the bots in the yard now."""
    return 'CREW IDS, for assigneeAgentId: ' + ', '.join(f"{b['name']} {b['id']}" for b in sorted(yard.live, key=lambda b: b['name']) if b.get('id'))


class Text:
    """A bot's written-out text with, per line, where the line came from."""

    def __init__(self, yard, bot):
        self.bot, self.yard = bot, yard
        self.text = bot['text'] or ''
        self.lines = self.text.split('\n')
        self.file = bot['file']
        self.origin = {}
        self.expected = None
        if yard.crew and bot['slug']:
            try:
                ai = bot['spec']['ai'] if bot['spec'] else None
                rows = sources(yard.crew, bot['slug'], ai if ai != yard.crew.spec(bot['slug'])['ai'] else None)
            except (SystemExit, KeyError, OSError):
                rows = []
            for text, file, line in rows:
                self.origin.setdefault(text, (file, line))
            self.expected = rows

    def at(self, n):
        """Where line n (from 1) is, for a fault line: the written-out file, and the file it came from when that is another."""
        line = self.lines[n - 1] if 0 < n <= len(self.lines) else ''
        src = self.origin.get(line)
        if self.bot.get('rendered'):
            return src if src else (self.file, n)
        return (self.file, n)

    def came_from(self, n):
        line = self.lines[n - 1] if 0 < n <= len(self.lines) else ''
        src = self.origin.get(line)
        if not src or self.bot.get('rendered') or os.path.realpath(src[0]) == os.path.realpath(self.file or ''):
            return ''
        return f' (from {short(src[0], self.yard.home)}:{src[1]})'

    def fault(self, kind, n, said):
        file, line = self.at(n)
        return Fault(kind, short(file, self.yard.home), line, f"{self.bot['name']}: {said}{self.came_from(n)}", bot=self.bot['name'])


# ── the checks, one bot at a time ────────────────────────────────────────────────────

def facts(bot):
    """The bot's limits and model as its settings in the engine give them."""
    config = bot['config'] or {}
    beat = (bot['runtime'] or {}).get('heartbeat') or {}
    fresh = beat.get('sessionCompaction') or {}
    return {'model': config.get('model'), 'minutes': int(config['timeoutSec']) // 60 if config.get('timeoutSec') else None,
            'turns': config.get('maxTurnsPerRun'), 'atOnce': beat.get('maxConcurrentRuns') or 1,
            'freshRuns': fresh.get('maxSessionRuns'), 'freshHours': fresh.get('maxSessionAgeHours'), 'ai': bot['ai']}


def family_of(bot):
    model = str((bot['config'] or {}).get('model') or '').lower()
    if bot['ai'] == 'claude':
        return next((f for f in ('opus', 'sonnet', 'haiku', 'fable') if f in model), 'claude')
    return {'codex': 'codex', 'gemini': 'gemini', 'free': 'free'}.get(bot['ai'], '')


def unfilled(t):
    for n, line in enumerate(t.lines, 1):
        for m in UNFILLED.finditer(line):
            yield t.fault('unfilled', n, f'{m[0]} was never filled in')


def missing(t):
    """Paths, scripts, commands and skills the text names that are not here."""
    yard, bot = t.yard, t.bot
    seen = set()
    roots = {d for d in os.listdir('/') if os.path.isdir('/' + d)}
    for n, line in enumerate(t.lines, 1):
        for m in PATH.finditer(line):
            raw = m[0].rstrip('.,;:)\'"')
            if any(c in raw for c in '<>*$'):
                continue
            # The words after it are part of nothing: "/api/issues" is a route, "/tmp/x" comes and goes.
            parts = [p for p in raw.split('/') if p]
            if raw.startswith('/') and (not parts or parts[0] not in roots or parts[0] in ('tmp', 'dev', 'proc')):
                continue
            if any(re.fullmatch(r'[A-Z]{3,}', p) or p.split('.')[0] in PLACEHOLDERS for p in parts):
                continue  # REPO/.botyard, ideas/SLUG.md: a path with a placeholder in it
            path = os.path.expanduser(raw) if raw.startswith('~') else raw
            if raw.startswith('~'):
                path = yard.home + raw[1:]
            while path and not yard.exists(path) and path.endswith(('.', ',')):
                path = path[:-1]
            if not yard.exists(path) and raw not in seen:
                # A file the text tells the bot to keep is the bot's to make: only its folder has to be there.
                if MAKES.search(line) and yard.exists(os.path.dirname(path)):
                    continue
                seen.add(raw)
                yield t.fault('missing', n, f'names {raw}, which is not on this computer')
        for m in SCRIPT.finditer(line):
            token = m[1].strip('"')
            if token.startswith(('~', '/')) or token in seen:
                continue
            name = token.rsplit('/', 1)[-1]
            cwd = (bot['config'] or {}).get('cwd') or ''
            if name in yard.script_names() or (cwd and os.path.isfile(os.path.join(cwd, token))):
                continue
            seen.add(token)
            yield t.fault('missing', n, f'names the script {token}, which is in none of the crew\'s script folders')
    said_skills = set()
    for n, line in enumerate(t.lines, 1):
        for m in SKILL_SAID.finditer(line):
            name = m[1] or m[2] or m[3]
            if m[3] and (name in ('api', 'v1', 'dev', 'tmp', 'home') or not re.search(r'\bskill|/' + re.escape(name) + r'\b[^/]', line + ' ')):
                continue
            if m[3] and not re.search(r'\bskills?\b|\bslash\b|\bcommand\b', line, re.I):
                continue
            said_skills.add(name)
            if name not in yard.skills and name not in seen:
                seen.add(name)
                yield t.fault('missing', n, f'names the skill {name}, which is not on this computer')
    # A command: a hyphenated word used as one somewhere in the text (in backticks, after "run", or before a flag or a file).
    text = t.text
    for m in COMMAND.finditer(text):
        word = m[1]
        if word in seen or word in said_skills or MODEL_ID.fullmatch(word) or word in yard.skills or word in {b['slug'] for b in yard.bots if b['slug']}:
            continue
        before, after = text[max(0, m.start() - 16):m.start()], text[m.end():m.end() + 24]
        used = (before.endswith('`') or re.search(r'\b(?:[Rr]un|ran|start it with)\s+$', before)
                or re.match(r' (?:--?[a-z]|[\w./-]*[/.]\w)', after))
        if not used or (before.endswith('`') and not re.match(r'[ `]', after)):
            continue
        if yard.has_command(word, bot) or word in yard.script_names() or f'{word}.py' in yard.script_names():
            continue
        seen.add(word)
        yield t.fault('missing', text.count('\n', 0, m.start()) + 1, f'names the command {word}, which is not on the bot\'s PATH')

def names(t):
    """Bots and projects that are retired, renamed or not in the yard; ids of bots that are gone."""
    yard, bot = t.yard, t.bot
    crew = (yard.crew.crew if yard.crew else {}) or {}
    current = set(yard.live_names) | ({yard.crew.spec(s)['name'] for s in yard.crew.slugs()} if yard.crew else set())
    old = {}
    for name in crew.get('retired') or []:
        old[re.sub(r'\s*\([^)]*\)\s*$', '', name)] = 'is retired'
    for was, now in (crew.get('renamed') or {}).items():
        # "Sam" for "Sam Smith" is the short name, not an old one.
        if not now.startswith(was + ' '):
            old.setdefault(was, f'is now {now}')
    for other in yard.bots:
        if other['status'] == 'terminated' and other['name'] not in current:
            old.setdefault(re.sub(r'\s*\([^)]*\)\s*$', '', other['name']), 'was removed from the yard')
    live_projects = {p['name'] for p in yard.projects if not p['archived']}
    for p in yard.projects:
        if p['archived'] and p['name'] not in live_projects and (' ' in p['name'] or len(p['name']) > 6):
            old.setdefault(p['name'], 'is an archived project')
    old = {k: v for k, v in old.items() if k and k not in current and k not in live_projects}
    if old:
        keep = sorted(current | live_projects, key=len, reverse=True)
        pattern = re.compile(r'(?<![\w-])(' + '|'.join(re.escape(k) for k in sorted(old, key=len, reverse=True)) + r')(?![\w-])')
        said = set()
        for n, line in enumerate(t.lines, 1):
            # "Sam" inside "Sam Smith" is the bot's name today, not the old one.
            spans = [(m.start(), m.end()) for name in keep for m in re.finditer(re.escape(name), line)]
            for m in pattern.finditer(line):
                if m[1] in said or any(a <= m.start() and m.end() <= b and (b - a) > len(m[1]) for a, b in spans):
                    continue
                # A one-word name that starts a sentence may be the plain word ("Scout the folder first").
                if ' ' not in m[1] and re.search(r'(?:^|[.!?]\s+|^\s*[-*\d.)]+\s+)$', line[:m.start()]):
                    continue
                said.add(m[1])
                yield t.fault('name', n, f'names {m[1]}, which {old[m[1]]}')
    if not yard.files_only and yard.live_ids:
        for n, line in enumerate(t.lines, 1):
            if line.startswith('CREW IDS'):
                listed = dict((name.strip(), uid) for name, uid in re.findall(r'([^,:]+?) (' + UUID.pattern.strip(r'\b') + r')', line.split(':', 1)[-1]))
                gone = sorted(name for name, uid in listed.items() if uid not in yard.live_ids)
                absent = sorted(b['name'] for b in yard.live if b['id'] not in listed.values())
                if gone:
                    yield t.fault('name', n, f"the crew's ids list bots that are not in the yard: {', '.join(gone)}")
                if absent:
                    yield t.fault('name', n, f"the crew's ids leave out bots that are in the yard: {', '.join(absent)}")
            else:
                for found in UUID.finditer(line):
                    uid = found[0]
                    # A folder can be named like an id: one inside a path is the path's, and `missing` reads paths.
                    if '/' in re.search(r'\S*$', line[:found.start()])[0] + re.match(r'\S*', line[found.end():])[0]:
                        continue
                    if uid not in yard.live_ids and uid not in {p['id'] for p in yard.projects}:
                        yield t.fault('name', n, f'holds the id {uid}, which is no bot or project in the yard')


def sentences(text):
    """The text as rules: [(first line, words as written)]. A rule ends at a full stop, a blank line or a list item."""
    starts = [0] + [m.end() for m in re.finditer(r'\n', text)]
    out = []
    for m in re.finditer(r'[^\n.!?]+(?:[.!?](?!\s)[^\n.!?]*)*(?:\n(?!\s*\n|\s*(?:[-*•]|\d+[.)])\s)[^\n.!?]+(?:[.!?](?!\s)[^\n.!?]*)*)*[.!?]?', text):
        said = ' '.join(m[0].split())
        if said:
            out.append((bisect.bisect_right(starts, m.start() + (len(m[0]) - len(m[0].lstrip()))), said))
    return out


def differs(t):
    """A number or a model in the text that is not what the settings say."""
    bot, yard = t.bot, t.yard
    f = facts(bot)
    mine = family_of(bot)
    known_models = set(crew_set.ANTIGRAVITY) | set(crew_set.GEMINI_MODELS) | set(crew_set.GEMINI_MODELS.values()) | {v.get('model') for v in crew_set.FALLBACK.values()}
    for other in yard.bots:
        known_models.add((other['config'] or {}).get('model'))
        for fb in ((other['spec'] or {}).get('fallbacks') or {}).values():
            known_models.add((fb or {}).get('model'))
        known_models.add((other['spec'] or {}).get('model'))
    for n, said in sentences(t.text):
        low = said.lower()
        if mine and re.search(r'^you are\b|\byou run on\b|\byour model\b', low):
            for family, pattern in FAMILIES:
                if re.search(pattern, low) and family != mine and not (family == 'codex' and mine in ('codex',)) :
                    yield t.fault('differs', n, f'the text says "{re.search(pattern, low)[0]}" of this bot; its settings say {f["model"] or bot["ai"]} ({bot["adapter"]})')
                    break
        for m in MODEL_ID.finditer(said):
            if m[1] not in known_models:
                yield t.fault('differs', n, f'the text names the model {m[1]}; no bot\'s settings use it')
        checks = []
        if f['turns']:
            checks += [(rf'\b{NUM}[ -]turns?\b', f['turns'], 'turns', 'maxTurnsPerRun'), (rf'\bturn limit (?:of|is) {NUM}\b', f['turns'], 'turns', 'maxTurnsPerRun')]
        if f['minutes']:
            checks += [(rf'\b(?:time limit|limit of|limited to|stopped after|ends after|cut off after|at most)\D{{0,30}}?{NUM}[ -]minutes?\b', f['minutes'], 'minutes', 'timeoutSec'),
                       (rf'\b{NUM}[ -]minutes?\b\D{{0,20}}\b(?:time )?limit\b', f['minutes'], 'minutes', 'timeoutSec')]
        if re.search(r'\byou\b|\byour\b', low):
            checks += [(rf'\b{NUM} (?:of you|runs?|jobs?|sessions?|copies)\b[^.]{{0,20}}\b(?:at once|at a time|side by side)\b', f['atOnce'], 'at once', 'maxConcurrentRuns')]
        if f['freshRuns']:
            checks += [(rf'\bfresh (?:conversation|chat)[^.]{{0,30}}?\b{NUM} runs\b', f['freshRuns'], 'runs', 'maxSessionRuns')]
        if f['freshHours']:
            checks += [(rf'\bfresh (?:conversation|chat)[^.]{{0,40}}?\b{NUM} hours\b', f['freshHours'], 'hours', 'maxSessionAgeHours')]
        # What the text says of another kind of bot ("an Opus run is 300 turns or three hours"), against the bots on that model.
        others = []
        for m in re.finditer(rf'\b(opus|sonnet|haiku|fable|codex|gemini)\b[^.;,()]{{0,30}}?\b{NUM}(?: turns?)?(?: or {NUM})? (turns?|minutes?|hours?)\b', low):
            others.append((m.start(), m.end()))
            family, first, second, unit = m[1], number(m[2]), number(m[3]) if m[3] else None, m[4].rstrip('s')
            same = [facts(b) for b in yard.live if family_of(b) == family]
            pairs = [(first, 'turn')] + [(second, unit)] if second is not None else [(first, unit)]
            for value, what in pairs:
                have = sorted({x['turns'] if what == 'turn' else x['minutes'] for x in same if (x['turns'] if what == 'turn' else x['minutes'])})
                value = value * 60 if what == 'hour' else value
                if have and value not in have:
                    yield t.fault('differs', n, f"the text says a {family.capitalize()} run is {value} {'turns' if what == 'turn' else 'minutes'}; the settings of the bots on {family.capitalize()} say {', '.join(map(str, have))}")
        for pattern, want, unit, key in checks:
            for m in re.finditer(pattern, low):
                if any(a <= m.start() and m.end() <= b for a, b in others):
                    continue  # said of the bots on another model, and held to their settings above
                if number(m[1]) is not None and number(m[1]) != want:
                    yield t.fault('differs', n, f'the text says {m[1]} {unit}; its settings say {want} ({key})')


def wanted(yard, bot):
    """What the bot's written-out file should hold now: its template and shared parts, filled from its settings as the
    engine holds them (a limit changed in Botyard wins over the file's). None when it cannot be said."""
    if not yard.crew or not bot['slug']:
        return None
    spec = dict(bot['spec'] or {})
    f = facts(bot)
    for key in ('model', 'minutes', 'turns', 'atOnce'):
        if f.get(key) is not None and key in spec:
            spec[key] = f[key]
    try:
        ids = crew_ids_line(yard) if '{{crew-ids}}' in yard.crew.template(bot['slug']) else ''
        return yard.crew._text(bot['slug'], spec, yard.crew.marks(spec, ids))
    except (SystemExit, KeyError, OSError):
        return None


def drifted(t):
    """A written-out file that is no longer what the bot's template and its settings give: said by the first lines that differ."""
    bot, yard = t.bot, t.yard
    if bot.get('rendered') or not t.expected or bot['text'] is None:
        return
    want = wanted(yard, bot)
    if want is None or want == bot['text']:
        return
    got_lines, want_lines = bot['text'].split('\n'), want.split('\n')
    shown = 0
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, got_lines, want_lines, autojunk=False).get_opcodes():
        if tag == 'equal' or shown >= 3:
            continue
        shown += 1
        have, should = ' '.join(' '.join(got_lines[i1:i2]).split()), ' '.join(' '.join(want_lines[j1:j2]).split())
        same = len(os.path.commonprefix([have, should]))
        start = max(0, same - 25)
        have, should = (('...' if start else '') + x[start:start + 90] or '(nothing)' for x in (have, should))
        yield t.fault('differs', min(i1 + 1, len(got_lines)), f'the written-out file says "{have}"; its template and settings now give "{should}". Seed the bots again (setup-bots.py)')


def stale(t):
    """A generated block older than the period it states (or the yard's default when it states none)."""
    yard = t.yard
    for n, line in enumerate(t.lines, 1):
        m = STAMP.search(line)
        if not m:
            continue
        when = date_of(m[1])
        if when is None:
            continue
        p = PERIOD.search(line)
        days, said = yard.limits['staleDays'], f"no period is stated, so the yard's {yard.limits['staleDays']} days hold"
        if p:
            word = p[1].lower()
            unit = {'hourly': 1 / 24, 'every hour': 1 / 24, 'daily': 1, 'every day': 1, 'weekly': 7, 'every week': 7, 'monthly': 31, 'every month': 31}.get(word)
            if unit is None:
                unit = int(p[2]) * {'hour': 1 / 24, 'day': 1, 'week': 7}[p[3].rstrip('s')]
            days, said = unit, f'it says it is refreshed {word}'
        age = (yard.now - when) / 86400
        if age > days + 1:
            yield t.fault('stale', n, f'a generated block dated {m[1]} is {int(age)} days old; {said}')


def date_of(text):
    """Seconds since 1970 for '2026-11-30' or '30 Nov 2026' (noon UTC), or None."""
    import calendar
    m = re.fullmatch(r'(20\d\d)-(\d\d)-(\d\d)', text)
    if m:
        y, mo, d = int(m[1]), int(m[2]), int(m[3])
    else:
        m = re.fullmatch(r'(\d{1,2}) ([A-Za-z]{3})[a-z]* (20\d\d)', text)
        if not m or m[2].lower() not in MONTHS:
            return None
        y, mo, d = int(m[3]), MONTHS[m[2].lower()], int(m[1])
    try:
        return calendar.timegm((y, mo, d, 12, 0, 0))
    except (ValueError, OverflowError):
        return None


def history(t):
    """Dated notes and job numbers: one line a bot, with how many and where."""
    yard = t.yard
    hits = []
    for n, line in enumerate(t.lines, 1):
        if STAMP.search(line):
            continue  # a generated block's own date: `stale` reads that
        count = len(DATED.findall(line))
        for m in JOB_NUMBER.finditer(line):
            if (m[1] in yard.prefixes) if yard.prefixes else (m[1] not in NOT_JOBS):
                count += 1
        if count:
            hits.append((n, count))
    if hits:
        total = sum(c for _, c in hits)
        where = ', '.join(str(n) for n, _ in hits[:12]) + (', ...' if len(hits) > 12 else '')
        yield t.fault('history', hits[0][0], f'{total} dated note(s) and job number(s) in the text (lines {where}): they are read on every run and teach nothing general')


def _words(said):
    return re.findall(r"[a-z0-9]+", said.lower().replace("'", ''))


def repeats(t):
    """One rule said twice, or two rules that say the opposite. No AI: the words are compared."""
    yard = t.yard
    least, alike = yard.limits['minWords'], yard.limits['similar']
    rules = []
    for n, said in sentences(t.text):
        words = _words(said)
        if len(words) >= least and not said.lstrip().startswith(('{', '"', '$', 'curl ', 'bash ', 'python3 ')):
            core = [w for w in words if w not in NEGATIONS and w != 'always']
            rules.append((n, said, words, core, set(core), any(w in NEGATIONS for w in words)))
    found = set()
    for i, (n1, said1, w1, c1, s1, neg1) in enumerate(rules):
        for n2, said2, w2, c2, s2, neg2 in rules[i + 1:]:
            if n2 in found or not s1 or not s2:
                continue
            if w1 == w2:
                found.add(n2)
                yield t.fault('twice', n2, f'says again, word for word, what line {t.at(n1)[1]} says: "{said2[:80]}"')
                continue
            if len(s1 & s2) / len(s1 | s2) < 0.6:
                continue
            # The same words in another order are the same rule too.
            if difflib.SequenceMatcher(None, c1, c2, autojunk=False).ratio() < alike and len(s1 & s2) / len(s1 | s2) < 0.9:
                continue
            found.add(n2)
            first = f'{short(t.at(n1)[0], yard.home)}:{t.at(n1)[1]}'
            if neg1 != neg2:
                yield t.fault('contradicts', n2, f'says the opposite of {first}: "{said2[:70]}" against "{said1[:70]}"')
            else:
                yield t.fault('twice', n2, f'gives the rule of {first} again in other words: "{said2[:70]}" and "{said1[:70]}"')


class _Alone:
    """A piece of text with no bot and no yard around it, for lint()."""

    def __init__(self, text, limits_, prefixes, now):
        self.text, self.lines, self.file = text, text.split('\n'), ''
        self.yard = type('Yard', (), {'limits': limits_, 'prefixes': set(prefixes or ()), 'now': now, 'home': ''})()
        self.bot = {'name': ''}

    def at(self, n):
        return ('', n)

    def fault(self, kind, n, said):
        return Fault(kind, '', n, said)


def lint(text, old=None, prefixes=None, own_limits=None, now=None, env=None):
    """The faults the check would find in a piece of text alone: [Fault] with the line (from 1) in `line`.
    For a script that writes lines bots read (lessons, rosters, notes): it holds its own output to the check's rules
    before it writes, so what it writes never shows up here later. `old` is {name: why} for names that must not be
    used (retired bots, archived projects); `prefixes` are the job-number prefixes of the yard (none: any CODE-123)."""
    t = _Alone(text, limits(env, own_limits), prefixes, time.time() if now is None else now)
    out = []
    for n, line in enumerate(t.lines, 1):
        for name, why in sorted((old or {}).items()):
            if name and re.search(r'(?<![\w-])' + re.escape(name) + r'(?![\w-])', line):
                out.append(t.fault('name', n, f'names {name}, which {why}'))
        for m in UNFILLED.finditer(line):
            out.append(t.fault('unfilled', n, f'{m[0]} was never filled in'))
    # history() counts a whole text as one line; here each line is said, so a writer can leave out just that line.
    for n, line in enumerate(t.lines, 1):
        out += [Fault('history', '', n, f) for f in [s.text for s in history(_Alone(line, t.yard.limits, t.yard.prefixes, t.yard.now))]]
    out += list(stale(t)) + list(repeats(t))
    return sorted(out, key=lambda f: (f.line, f.kind))


def skills_listed(yard, bot):
    """How many skills the bot is shown on every run, and the ones in its list that are not on this computer."""
    spec = bot['spec'] or {}
    chosen = (bot['config'] or {}).get('skills') or spec.get('skills', 'all')
    if isinstance(chosen, list):
        return len(chosen), sorted(s for s in chosen if s not in yard.skills)
    return len(yard.skills), []


def size(yard, bot):
    text = bot['text'] or ''
    count, gone = skills_listed(yard, bot)
    return {'bot': bot['name'], 'file': short(bot['file'], yard.home), 'bytes': len(text.encode('utf8')), 'tokens': round(len(text.encode('utf8')) / 4), 'lines': text.count('\n') + 1 if text else 0,
            'skills': count, 'skillsGone': gone}


def too_big(yard, bot, row):
    file = short(bot['file'], yard.home)
    if row['bytes'] > yard.limit(bot, 'maxBytes'):
        yield Fault('size', file, 0, f"{bot['name']}: {row['bytes']} bytes (about {row['tokens']} tokens) of instructions on every run; the limit is {yard.limit(bot, 'maxBytes')} (maxBytes)", bot=bot['name'])
    if row['skills'] > yard.limit(bot, 'maxSkills'):
        yield Fault('size', file, 0, f"{bot['name']}: {row['skills']} skills are listed to it on every run; the limit is {yard.limit(bot, 'maxSkills')} (maxSkills). Give it a \"skills\" list of what its work needs", bot=bot['name'])
    if row['skillsGone']:
        yield Fault('missing', file, 0, f"{bot['name']}: its settings list skills that are not on this computer: {', '.join(row['skillsGone'])}", bot=bot['name'])


def unread_keys(yard, bot):
    """The keys of the bot's record in the engine that no word in the engine's or the crew's code names."""
    words = yard.code_words
    keys = []
    record = bot['raw'] or {}
    for part, held in (('', record), ('adapterConfig.', bot['config'] or {}), ('runtimeConfig.', bot['runtime'] or {}),
                       ('runtimeConfig.heartbeat.', (bot['runtime'] or {}).get('heartbeat') or {}), ('permissions.', record.get('permissions') or {}),
                       ('metadata.', record.get('metadata') or {})):
        keys += [part + k for k in held if isinstance(k, str) and k not in words]
    return sorted(keys)


def gone_keys(bot):
    """The settings of a removed bot that point at a folder or a file that is not there: ['adapterConfig.cwd', ...]."""
    config = bot['config'] or {}
    return [f'adapterConfig.{key}' for key in ('cwd', 'instructionsFilePath', 'instructionsRootPath') if config.get(key) and not os.path.exists(config[key])]


def unread(yard, bot):
    """Settings keys nothing reads, in the engine's copy of the bot and in its file."""
    words = yard.code_words
    keys = unread_keys(yard, bot)
    if keys:
        yield Fault('unread', "the engine's settings", 0, f"settings nothing in the engine or the crew reads: {', '.join(sorted(keys))}", bot=bot['name'])
    if yard.crew and bot['slug'] and not bot['lane']:
        raw = {}
        for path in yard.crew._files(f"{bot['slug']}.json"):
            raw.update(crew_set.read_json(path) or {} if path else {})
        mine = sorted(k for k in raw if k not in words and k not in crew_set.DEFAULTS)
        if mine:
            file = next((p for p in yard.crew._files(f"{bot['slug']}.json") if p and os.path.isfile(p)), f"{bot['slug']}.json")
            yield Fault('unread', short(file, yard.home), 0, f"{bot['name']}: keys in its file nothing reads: {', '.join(mine)}", bot=bot['name'])


def removed(yard, bot):
    """A removed bot whose settings still point at a folder or a file that is gone."""
    config = bot['config'] or {}
    gone = [f"{key.split('.', 1)[1]} {config[key.split('.', 1)[1]]}" for key in gone_keys(bot)]
    if gone:
        yield Fault('unread', f"the engine's settings of {bot['name']}", 0, f"{bot['name']} was removed, and its settings still point at what is gone: {'; '.join(gone)}", bot=bot['name'])


def orphans(yard):
    """Instruction files in the crew folder that belong to no live bot."""
    for path in orphan_files(yard):
        yield Fault('orphan', short(path, yard.home), 1, 'an instruction file that belongs to no bot in the yard: --mend moves it to the archive, or it is read as if it still held')


def orphan_files(yard):
    """The instruction files in the bots' folders that no live bot's settings name."""
    mine = {os.path.realpath(b['file']) for b in yard.live if b['file']}
    out = []
    for folder in sorted(yard.instruction_folders):
        try:
            files = sorted(os.listdir(folder))
        except OSError:
            continue
        for name in files:
            path = os.path.join(folder, name)
            if not name.endswith('.md') or not os.path.isfile(path) or os.path.realpath(path) in mine:
                continue
            try:
                with open(path, encoding='utf8', errors='ignore') as f:
                    head = f.read(200)
            except OSError:
                continue
            if re.match(r'You are [A-Z{]', head):
                out.append(path)
    return out


# ── projects ─────────────────────────────────────────────────────────────────────────

def imports(text):
    """The files a rules file pulls in: Claude Code's @path lines and Antigravity's @[label](path)."""
    return {m[1] or m[2] for m in re.finditer(r'(?m)^\s*@([\w./~-]+)\s*$|@\[[^\]]*\]\(([^)]+)\)', text)}


def rule_files(folder):
    """A project folder's rules files: {name: {'path', 'bytes', 'text', 'link'}} for the ones that are there."""
    out = {}
    for name in RULE_FILES:
        for path in ((os.path.join(folder, name),) + ((os.path.join(folder, '.claude', name),) if name == 'CLAUDE.md' else ())):
            if os.path.isfile(path):
                text = crew_set.read_text(path) or ''
                out[name] = {'path': path, 'bytes': len(text.encode('utf8')), 'text': text, 'link': os.path.realpath(path)}
                break
    return out


def same_rules(found):
    """True when every rules file in the folder says the same: one file, links, equal text, or one that imports the others."""
    names = list(found)
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            fa, fb = found[a], found[b]
            if fa['link'] == fb['link'] or fa['text'].strip() == fb['text'].strip():
                continue
            if b in {os.path.basename(p) for p in imports(fa['text'])} or a in {os.path.basename(p) for p in imports(fb['text'])}:
                continue
            return False, (a, b)
    return True, None


def project_faults(yard, project):
    name = project['name']
    here = name
    text = project['description'] or ''
    frozen = care.level_of(text) == 'frozen'
    # A frozen project has no runs, and one marked `Folder: none` has no folder on purpose.
    if not project['folders'] and not frozen and not NO_FOLDER.search(text):
        yield Fault('project', here, 0, 'no folder in its record, so a job in it has nowhere to work', project=name)
    for folder in project['folders']:
        if not os.path.isdir(folder):
            yield Fault('project', here, 0, f'its folder {short(folder, yard.home)} is missing', project=name)
    if not GOAL.search(text):
        yield Fault('project', here, 0, 'no GOAL in its record, so nobody can say what it is for', project=name)
    # A frozen project (CARE: frozen) gets no job and no run until the owner changes that: nothing there is to be finished.
    if not DONE_WHEN.search(text) and not frozen:
        yield Fault('project', here, 0, 'no DONE WHEN in its record, so nobody can say when it is finished', project=name)
    for folder in project['folders'][:1]:
        if not os.path.isdir(folder):
            continue
        found = rule_files(folder)
        if not found:
            yield Fault('project', short(folder, yard.home), 0, f"{name}: its repo has none of {', '.join(RULE_FILES)}, so no bot is told the project's own rules", project=name)
            continue
        same, pair = same_rules(found)
        if not same:
            yield Fault('project', short(found[pair[0]]['path'], yard.home), 0,
                        f'{name}: {pair[0]} and {pair[1]} differ and neither imports the other: two sets of rules to keep true. Keep the rules in one and have the other import it', project=name)


def project_rules(yard, project):
    """Which rules file a project's bots get and how big it is, for the project's page."""
    for folder in project['folders'][:1]:
        if os.path.isdir(folder):
            found = rule_files(folder)
            return [{'name': n, 'bytes': f['bytes'], 'path': short(f['path'], yard.home)} for n, f in found.items()]
    return []


# ── all of it ────────────────────────────────────────────────────────────────────────

def set_aside(yard, bot):
    """A lane its bot's file no longer lists, paused by hand: no run reads its text, so nothing in it is a fault and
    the mend leaves its copy alone. Listed in the file again, or started again, it is read like any other."""
    if not bot.get('lane') or bot['status'] != 'paused' or not yard.crew or not bot['slug']:
        return False
    if ((bot.get('raw') or {}).get('pauseReason') or '') != 'manual':
        return False
    try:
        return bot['lane'] not in yard.crew.lanes(bot['slug'])
    except SystemExit:
        return False


def run(yard):
    """Every check: {'faults': [Fault], 'sizes': [row], 'projects': {id: {...}}}."""
    faults, sizes, projects = [], [], {}
    for bot in yard.bots:
        if bot['status'] == 'terminated':
            faults += list(removed(yard, bot))
            continue
        if set_aside(yard, bot):
            continue
        if bot['text'] is None:
            if bot['file']:
                faults.append(Fault('missing', short(bot['file'], yard.home), 0, f"{bot['name']}: its instruction file is not there, so it runs with no rules", bot=bot['name']))
            else:
                faults.append(Fault('missing', f"the engine's settings of {bot['name']}", 0, f"{bot['name']} has no instruction file in its settings", bot=bot['name']))
            continue
        t = Text(yard, bot)
        for check in (unfilled, missing, names, differs, drifted, stale, history, repeats):
            faults += list(check(t))
        row = size(yard, bot)
        sizes.append(row)
        faults += list(too_big(yard, bot, row))
        if not yard.files_only:
            faults += list(unread(yard, bot))
    faults += list(orphans(yard))
    for project in yard.projects:
        if project['archived']:
            continue
        mine = list(project_faults(yard, project))
        faults += mine
        projects[project['id']] = {'name': project['name'], 'rules': project_rules(yard, project), 'found': [str(f) for f in mine]}
    # The same unread keys on several bots are one line that names the bots.
    grouped, rest = {}, []
    for f in faults:
        if f.kind == 'unread' and f.file == "the engine's settings":
            grouped.setdefault(f.text, []).append(f.bot)
        else:
            rest.append(f)
    faults = rest + [Fault('unread', "the engine's settings", 0, f"{', '.join(bots)}: {text}", bot=bots[0]) for text, bots in grouped.items()]
    ignore = [re.compile(p) for p in yard.limits.get('ignore') or []]
    seen, kept = set(), []
    for f in faults:
        said = str(f)
        if said in seen or any(p.search(said) for p in ignore):
            continue
        seen.add(said)
        kept.append(f)
    kept.sort(key=lambda f: (-WEIGHT.get(f.kind, 0), f.file, f.line))
    return {'faults': kept, 'sizes': sizes, 'projects': projects}


# ── mending what a script can ────────────────────────────────────────────────────────

def _caller(env):
    api, headers = botyard_home.api(env), {'Content-Type': 'application/json', **botyard_home.script_headers(env=env)}

    def call(method, route, body=None):
        req = urllib.request.Request(api + route, data=json.dumps(body).encode() if body is not None else None, headers=headers, method=method)
        return json.loads(urllib.request.urlopen(req, timeout=30).read() or b'{}')
    return call


def _write(path, text):
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf8') as f:
        f.write(text)
    os.replace(tmp, path)


def mend(yard, env=None, dry=False, run=None, call=None):
    """Mends in the live yard what needs no judgement, and says each thing done (or, dry, what it would do): [line].

      a written-out file that is not what its template and settings give: the bot is seeded again (setup-bots.py --only,
        which keeps what the owner changed in Botyard and writes the bot's lanes too); a lane's copy, which nobody edits
        in Botyard, is written again from its template here, a lane its bot's file no longer lists among them
      an orphan instruction file: moved to the archive folder in Botyard's home, never deleted
      settings keys nothing reads, and a removed bot's settings that point at what is gone: dropped through the engine

    What is left is text a person has to write (a template, a shared part, a project's record or rules file) or a
    limit only the owner may change."""
    if yard.files_only:
        return []
    import subprocess
    done = []
    run = run or subprocess.run
    call = call or _caller(env)
    reseed = []
    for bot in yard.live:
        if bot['text'] is None or not bot['file'] or not bot['slug'] or set_aside(yard, bot):
            continue
        want = wanted(yard, bot)
        if want is None or want == bot['text']:
            continue
        if bot['lane']:
            if not dry:
                _write(bot['file'], want)
            done.append(f"{'would write' if dry else 'wrote'} {short(bot['file'], yard.home)} again from its template ({bot['name']})")
        elif bot['slug'] not in reseed:
            reseed.append(bot['slug'])
    for slug in reseed:
        command = [sys.executable, os.path.join(HERE, 'setup-bots.py'), '--only', slug] + (['--dry'] if dry else [])
        try:
            r = run(command, capture_output=True, text=True, timeout=600, env=env)
            last = ((r.stdout or '') + (r.stderr or '')).strip().splitlines()[-1:] or ['']
            done.append(f"{'would seed' if dry else 'seeded'} {slug} again (setup-bots.py --only {slug}): {'ok' if r.returncode == 0 else 'FAILED ' + last[0][:160]}")
        except Exception as err:  # noqa: BLE001 - one bot that cannot be seeded leaves the others
            done.append(f'could not seed {slug} again: {err}')
    for path in orphan_files(yard):
        to = os.path.join(yard.places['home'], 'archive', 'crew', os.path.basename(path))
        if os.path.exists(to):
            to += time.strftime('.%Y%m%d-%H%M%S', time.gmtime(yard.now))
        if not dry:
            os.makedirs(os.path.dirname(to), exist_ok=True)
            shutil.move(path, to)
        done.append(f"{'would move' if dry else 'moved'} {short(path, yard.home)} to {short(to, yard.home)} (it belongs to no bot)")
    for bot in yard.bots:
        if not bot.get('id'):
            continue
        keys = gone_keys(bot) if bot['status'] == 'terminated' else unread_keys(yard, bot)
        if not keys:
            continue
        try:
            if not dry:
                call('POST', f"/agents/{bot['id']}/forget", {'keys': keys})
            done.append(f"{'would drop' if dry else 'dropped'} {', '.join(keys)} from the settings of {bot['name']}")
        except Exception as err:  # noqa: BLE001 - an engine that refuses leaves the line for the next run and the page
            done.append(f"could not drop the settings of {bot['name']} that nothing reads: {err}")
    return done


def faults(env=None, db=None):
    """One line per fault (health.py's shape)."""
    yard = Yard(env, db)
    return [yard.unreadable] if yard.unreadable else [str(f) for f in run(yard)['faults']]


def result(found, now):
    rows = [f.row() for f in found['faults']]
    by_kind = {}
    for r in rows:
        by_kind[r['kind']] = by_kind.get(r['kind'], 0) + 1
    return {'at': int(now), 'count': len(rows), 'kinds': by_kind, 'worst': [r['said'] for r in rows[:3]], 'faults': rows,
            'sizes': found['sizes'], 'projects': found['projects']}


def save(out, env=None):
    path = botyard_home.state(STATE, env)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf8') as f:
        json.dump(out, f, indent=1)
    os.replace(tmp, path)
    return path


def brief(out):
    lines = '\n'.join(f"- {r['said']}" for r in out['faults'][:150])
    more = f"\n- ... and {out['count'] - 150} more: python3 {botyard_home.scripts()}/instruction-check.py prints them all." if out['count'] > 150 else ''
    return (
        f"The instruction check found {out['count']} thing(s) in the bots' instructions, their settings and the projects' records "
        "that its own mend (--mend: seeding again, the archive, dropping keys) could not fix. "
        "Each line names the file and the line. Fix them in ONE pass; do not open a job per line.\n\n"
        f"{lines}{more}\n\n"
        "HOW\n"
        "- A line about a bot's text: fix it in the bot's own file (its template, or the shared part the line names), never in the written-out copy; the next --mend seeds it.\n"
        "- A line about text a script writes (a generated block): fix the script so it cannot write that line again, not the block.\n"
        "- `differs`: the settings are right unless the owner said otherwise; make the text follow them, best through a variable.\n"
        "- `unread` or `orphan` still here after --mend: say why the engine refused, from the mend lines.\n"
        "- `project`: write the missing GOAL or DONE WHEN with the owner's words, or ask on a card; a missing rules file is a job for a builder in that project.\n"
        f"PROOF: python3 {botyard_home.scripts()}/instruction-check.py prints `instructions: ok`, or only lines you say why you left."
        + SIGN)


def ask_lead(out, env=None, dry=False, now=None):
    """One job for the lead with everything found, at most once a week and never while the last one is open."""
    now = time.time() if now is None else now
    path = botyard_home.state(JOB_STATE, env)
    state = crew_set.read_json(path) or {}
    studio = botyard_home.studio_id(env)
    call = _caller(env)
    if not out['count']:
        return 'nothing to ask the lead for'
    if state.get('job'):
        try:
            job = call('GET', f"/issues/{state['job']}")
            if job.get('status') not in ('done', 'cancelled'):
                return f"the last job ({job.get('identifier', state['job'])}) is still open"
        except Exception:  # noqa: BLE001 - a job that cannot be read is treated as ended
            pass
    if now - float(state.get('at') or 0) < WEEK:
        return 'the lead was asked less than a week ago'
    if dry:
        return 'would ask the lead'
    lead = next((a for a in call('GET', f'/companies/{studio}/agents') if a.get('role') == 'ceo' and a.get('status') != 'terminated'), None)
    if not lead:
        return 'no lead in the crew to ask'
    made = call('POST', f'/companies/{studio}/issues', {'title': f"Crew: {out['count']} stale lines in the bots' instructions and settings", 'status': 'todo', 'priority': 'low',
                                                       'assigneeAgentId': lead['id'], 'description': brief(out)})
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf8') as f:
        json.dump({'at': now, 'job': made.get('id', ''), 'count': out['count']}, f, indent=1)
    os.replace(tmp, path)
    return f"asked the lead ({made.get('identifier', '')})"


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv

    def value(flag):
        return argv[argv.index(flag) + 1] if flag in argv and argv.index(flag) + 1 < len(argv) else None
    env = dict(os.environ)
    if value('--home'):
        env['BOTYARD_HOME'] = value('--home')
    yard = Yard(env, value('--db'), bots_dir=value('--bots'), starter='--starter' in argv)
    if '--mend' in argv and not yard.files_only and not yard.unreadable:
        done = mend(yard, env, dry='--dry' in argv)
        for line in done:
            print(f'mend: {line}')
        if done and '--dry' not in argv:
            yard = Yard(env, value('--db'))   # read again: only what is left is said
    if yard.unreadable:
        print(json.dumps({'at': int(yard.now), 'error': yard.unreadable}, indent=1) if '--json' in argv else yard.unreadable)
        return 2
    found = run(yard)
    out = result(found, yard.now)
    if '--json' in argv:
        print(json.dumps(out, indent=1))
    else:
        for f in found['faults']:
            print(f)
        for row in found['sizes']:
            print(f"size: {row['bot']}: {row['bytes']} bytes, about {row['tokens']} tokens, {row['lines']} lines, {row['skills']} skills listed")
    if not yard.files_only and '--no-save' not in argv:
        try:
            save(out, env)
        except OSError as err:
            print(f'could not keep the result: {err}', file=sys.stderr)
    if '--job' in argv and not yard.files_only:
        try:
            print(ask_lead(out, env, dry='--dry' in argv))
        except Exception as err:  # noqa: BLE001 - the check's own result stands whether or not the lead could be asked
            print(f'could not ask the lead: {err}', file=sys.stderr)
    if '--json' not in argv:
        print('instructions: ok' if not out['count'] else f"instructions: {out['count']} fault(s)")
    return 1 if out['count'] else 0


if __name__ == '__main__':
    sys.exit(main())
