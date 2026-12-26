"""A crew as files: reads the studio's bots and works out what each bot is given, its settings for
the engine and its instructions as text.

    crew/bots/crew.json          the crew: the studio's name, the lead, the order, places
    crew/bots/<slug>.json        one bot's settings
    crew/bots/<slug>.md          its instructions, a template
    crew/bots/shared/<name>.md   paragraphs several bots share

The repository ships one crew, in crew/bots. A studio's own is in `$BOTYARD_HOME/crew/bots/` and wins:
an `.md` there replaces the repository's whole, a `.json` is laid over it and need hold only what
differs, a bot that is only there is the studio's own, and a `crew.json` there that lists `bots` makes
exactly those the studio's crew.

In a template, and nothing else is special:
    {{shared: long-jobs}}   the text of shared/long-jobs.md, without its last newline
    {{note}}                the part for the AI tool the bot runs on now: shared/on-claude.md, on-codex.md, on-free.md or
                            on-gemini.md; a bot whose file has "notes" gets only the parts that names, per AI
    {{minutes}} {{turns}}   the bot's own limits, from its settings, so no number is typed into prose and left to drift;
    {{at-once}} {{fresh-runs}} {{fresh-hours}}   how many of its runs go side by side, and when its chat starts afresh
    {{bot: builder}}        the name of the bot with that file name, so a renamed bot is renamed everywhere
    {{name}} {{title}} {{studio}}
    {{home}} {{crew}} {{crew~}} {{own}} {{own~}} {{projects}} {{projects~}}   folders (~ is the home folder written short)
    {{finish}}              the command that closes a job; {{skill}} is the folder of the skill it comes from
    {{$JOB_ID}}             a run variable, as the bot's shell knows it
    {{crew-ids}}            the line listing every bot's id
and any name under "places" in crew.json.

What depends on the moment stays code and reads this data: which free model a bot starts on, and
where a bot thinks while its own AI is out of its limit (setup-bots.py).
"""
import json
import os
import re

import botyard_home
import git_identity

AIS = {'claude': 'claude_local', 'codex': 'codex_local', 'gemini': 'gemini_local', 'free': 'opencode_local'}
AI_OF = {adapter: ai for ai, adapter in AIS.items()}

DENY_ALWAYS = ','.join([
    'Bash(git push:*)', 'Bash(git merge:*)', 'Bash(git rebase:*)', 'Bash(git reset --hard:*)',
    'Bash(git clean:*)', 'Bash(git worktree remove:*)', 'Bash(rm -rf:*)', 'Bash(sudo:*)',
    'Bash(npm publish:*)', 'Bash(eas submit:*)', 'Bash(gh:*)',
])
# A Claude bot that builds (role builder, free to edit) works in its job's own worktree and branch, and
# must be able to bring another branch into it (a merge job, or catching up with main). It may merge,
# fetch and abort a merge there; every other deny stays, and push is still blocked for good by no_push().
MERGE = 'Bash(git merge:*)'
ALLOW_MERGE = ','.join([MERGE, 'Bash(git fetch:*)', 'Bash(git merge --abort)'])
DENY_REVIEW = DENY_ALWAYS + ',Edit,Write,NotebookEdit,Bash(git commit:*)'

# Every Antigravity model the plan offers, in the order a bot falls back on them after its own. The
# names are what agy really answers on, read from a failed run's log of 17 Dec 2026: set_model was
# refused ("not offered") for gemini-3.8-flash-high, -medium, -low, claude-opus-4-6-thinking,
# claude-sonnet-4-6 and gpt-oss-120b-medium, and the session ran on gemini-4-hydrogen-high. Add a
# name only when a run log or agy's own list shows it; a name agy refuses is never noted as used up.
ANTIGRAVITY = ['gemini-4-hydrogen-high']
# A Codex bot with no "fallbacks" of its own, by the Codex model it runs on.
GEMINI_MODELS = {'gpt-6.1-sol': ANTIGRAVITY[0], 'gpt-6-luna': ANTIGRAVITY[0]}
# Where a bot thinks when its file does not say, while its own AI is out. On Claude it is a reviewer:
# it cannot edit files or commit.
FALLBACK = {'gemini': {}, 'claude': {'model': 'claude-haiku-5-5', 'effort': 'medium', 'turns': 80, 'minutes': 45,
                                     'mayNot': ['push', 'edit']}}

# A job's folder is a worktree, which Codex does not take for a repository of its own.
CODEX_ARGS = ['--skip-git-repo-check']

HEARTBEAT = {'enabled': False, 'wakeOnDemand': True, 'maxConcurrentRuns': 1, 'cooldownSec': 10}
SLUG = re.compile(r'^[a-z0-9][a-z0-9-]*$')
# What a bot is in the crew, and the engine's own word for it.
ROLES = {'lead': 'ceo', 'builder': 'engineer', 'artist': 'engineer', 'checker': 'qa', 'reviewer': 'qa', 'ruler': 'qa', 'researcher': 'researcher',
         'general': 'general'}
INCLUDE = re.compile(r'\{\{shared: ([a-z0-9-]+)\}\}')
DEFAULTS = {'role': 'general', 'tier': 'strong', 'look': {}, 'title': '', 'does': '', 'reportsTo': None, 'model': 'auto', 'effort': 'medium', 'minutes': 60,
            'turns': None, 'mayNot': ['push'], 'atOnce': 1, 'freshChat': None, 'folder': None, 'skills': 'all',
            # A Claude bot whose "lean" is true starts on its own rules, skills and tools only, none of the owner's own Claude set-up
            # (skill_sets.lean_for); "tools" names the tools it then has, when the usual few are not enough.
            'lean': False, 'tools': None,
            'variables': [], 'on': True}


LANE_LABEL = {'claude': 'Claude', 'codex': 'Codex', 'gemini': 'Gemini'}


def lane_name(name, ai):
    """The agent that takes a free bot's checks or builds on a paid AI: 'Checker on Codex'."""
    return f'{name} on {LANE_LABEL.get(ai, ai)}'


def slug_of(name):
    return re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')


def plain(value):
    return {'type': 'plain', 'value': value}


def read_json(path, empty=None):
    try:
        with open(path, encoding='utf8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return empty


def read_text(path):
    try:
        with open(path, encoding='utf8') as f:
            return f.read()
    except OSError:
        return None


def own_dir(env=None):
    """A studio's own copies of its bots."""
    return os.path.join(botyard_home.places(env)['crew'], 'bots')


class Places:
    """The folders and commands a bot's settings and instructions name. A test gives its own."""

    def __init__(self, env=None, **given):
        env = os.environ if env is None else env
        self.home = given.get('home') or botyard_home.user_home(env)
        self.crew = given.get('crew') or botyard_home.places(env)['crew']
        self.projects = given.get('projects') or botyard_home.projects(env)
        self.path = given.get('path') or botyard_home.bot_path(env)
        self.codex = given.get('codex') or botyard_home.tool('codex', env) or 'codex'
        self.own = f'{self.crew}/own'
        self.safe = f'{self.crew}/codex-safe'
        # The job-closing skill and its script, as crew/skills has them.
        self.skill = f'{self.safe}/skills/botyard'
        self.finish = f'bash {self.skill}/scripts/job-update.sh'

    def short(self, path):
        return '~' + path[len(self.home):] if path == self.home or path.startswith(self.home + '/') else path


class PaidEngine(ValueError):
    """A script tried to put a free-model bot on a paid engine."""


class CodexReserved(ValueError):
    """A script tried to put a bot on Codex that is not the art bot, or the art bot on anything but Codex."""


class CrewSet:
    def __init__(self, env=None, places=None, own=None, repo_dir=None):
        self.dir = repo_dir or botyard_home.source('bots')
        # A test, or a look at the repository's crew alone, passes own='' for "no copies of the studio's own".
        self.own = own_dir(env) if own is None else own
        self.places = places or Places(env)
        mine = (read_json(os.path.join(self.own, 'crew.json')) or {}) if self.own else {}
        self.crew = {**(read_json(os.path.join(self.dir, 'crew.json')) or {}), **mine}
        # A studio that lists its own bots has exactly those; else the repository's, and any it added.
        self.listed_by_studio = bool(mine.get('bots'))
        if not self.slugs():
            raise SystemExit(f'No crew found in {self.dir}: it needs a crew.json and one .json and .md a bot.')

    # ── reading ──────────────────────────────────────────────────────────────────────
    def _files(self, name):
        """The studio's own copy and the repository's, each None when there is none."""
        return (os.path.join(self.own, name) if self.own else None), os.path.join(self.dir, name)

    def slugs(self):
        """Every bot of the set in seeding order, then the bots only this studio has."""
        listed = list(self.crew.get('bots') or [])
        extra = []
        for folder in ((self.own,) if self.listed_by_studio else (self.dir, self.own)):
            if folder and os.path.isdir(folder):
                for file in sorted(os.listdir(folder)):
                    slug = file[:-5]
                    if file.endswith('.json') and file != 'crew.json' and SLUG.match(slug) and slug not in listed + extra:
                        extra.append(slug)
        return listed + extra

    def overlay(self, slug):
        """What the studio's own <slug>.json holds: only what differs from the repository's."""
        own, _ = self._files(f'{slug}.json')
        return (read_json(own) or {}) if own else {}

    def spec(self, slug):
        """A bot's settings: the repository's, with the studio's own laid over them."""
        _, repo = self._files(f'{slug}.json')
        base, over = read_json(repo) or {}, self.overlay(slug)
        if not base and not over:
            raise SystemExit(f'There is no bot "{slug}" in {self.dir} or {self.own}.')
        spec = {**DEFAULTS, **base, **over}
        # The order the file gives is kept: a checker's "fallbacks" are the order it moves down (check_order).
        names = [*(base.get('fallbacks') or {}), *(ai for ai in (over.get('fallbacks') or {}) if ai not in (base.get('fallbacks') or {}))]
        spec['fallbacks'] = {ai: {**(base.get('fallbacks') or {}).get(ai, {}), **(over.get('fallbacks') or {}).get(ai, {})}
                             for ai in names}
        spec['slug'] = slug
        if self.codex_reserved():
            # Codex is the art bot's alone: no other bot has it as a fallback or a lane, whatever a file or an engine copy
            # says, and the art bot has no fallback at all (it idles while Codex is out, it never does general work).
            spec['fallbacks'] = {} if spec.get('artOnly') else {ai: f for ai, f in spec['fallbacks'].items() if ai != 'codex'}
        if not spec.get('name') or spec.get('ai') not in AIS:
            raise SystemExit(f'{slug}.json needs a "name" and an "ai" that is one of: {", ".join(AIS)}.')
        if spec['role'] not in ROLES:
            raise SystemExit(f'{slug}.json: "role" is one of: {", ".join(ROLES)}.')
        return spec

    def codex_reserved(self):
        """True when this crew keeps Codex for art alone (crew.json: "codexPolicy": "art-only")."""
        return self.crew.get('codexPolicy') == 'art-only'

    def sources(self, slug):
        """Where each of the bot's files came from, for Botyard's editor."""
        out = {}
        for kind in ('json', 'md'):
            own, repo = self._files(f'{slug}.{kind}')
            out[kind] = {'own': own if own and os.path.isfile(own) else None, 'default': repo if os.path.isfile(repo) else None}
        return out

    def template(self, slug):
        own, repo = self._files(f'{slug}.md')
        text = (read_text(own) if own else None)
        return text if text is not None else (read_text(repo) or '')

    def shared(self, name):
        own, repo = self._files(os.path.join('shared', f'{name}.md'))
        text = (read_text(own) if own else None)
        text = text if text is not None else read_text(repo)
        if text is None:
            raise SystemExit(f'shared/{name}.md is named in a bot\'s instructions but is not in {self.dir}/shared.')
        return text[:-1] if text.endswith('\n') else text

    def shared_names(self):
        names = set()
        for folder in (self.dir, self.own):
            if folder and os.path.isdir(os.path.join(folder, 'shared')):
                names |= {f[:-3] for f in os.listdir(os.path.join(folder, 'shared')) if f.endswith('.md')}
        return sorted(names)

    def by_name(self, name):
        return next((slug for slug in self.slugs() if self.spec(slug)['name'] == name), None)

    def with_role(self, *roles, ai=None, tier=None):
        """The bots that are this in the crew, in seeding order: with_role('builder', ai='free')."""
        out = []
        for slug in self.slugs():
            spec = self.spec(slug)
            if spec['role'] in roles and (ai is None or spec['ai'] == ai) and (tier is None or spec['tier'] == tier):
                out.append(slug)
        return out

    # ── a bot on an AI ───────────────────────────────────────────────────────────────
    # STANDARDS.md rule 22: a bot whose file says "ai": "free" never falls back to a paid engine (Antigravity,
    # Codex, Claude) for its work: build() refuses, and its "fallbacks" are for a person to ask for on purpose.
    # The one exception is the owner's own word in the bot's file: a fallback marked "for": "backup" may be used by a
    # script when no free model answers, so a free bot is never idle for days.
    paid_by_hand = False

    def backups(self, slug):
        """The paid AIs a script may move a free bot to when no free model answers: its fallbacks marked
        "for": "backup", in the order its file gives. Empty for a bot on a paid AI (its own chain moves it)."""
        spec = self.spec(slug)
        if spec['ai'] != 'free':
            return []
        return [ai for ai, f in spec['fallbacks'].items() if ai in AIS and ai != 'free' and (f or {}).get('for') == 'backup']

    def chain(self, slug):
        """The AIs a bot runs on, in turn, when the one before is low on its limit: its own, then each of its
        "fallbacks" marked "for": "backup", in the order its file gives (the first backup's backup is the next one).
        Each AI is in it once, so a move down it never loops. A Codex bot whose file names none keeps the old way:
        Gemini, then Claude ("codexOut": "claude" goes to Claude alone). The art bot has no backup."""
        spec = self.spec(slug)
        out = [spec['ai']]
        if spec.get('artOnly'):
            return out
        for ai, f in spec['fallbacks'].items():
            if ai in AIS and (f or {}).get('for') == 'backup' and ai not in out:
                out.append(ai)
        if spec['ai'] == 'codex' and len(out) == 1:
            out += ['claude'] if spec.get('codexOut') == 'claude' else ['gemini', 'claude']
        return out

    def check_order(self, slug):
        """The AIs a checker's checks move down, in the order its file gives: its own, then each of its "fallbacks"
        that says "for": "checks" (a bot that runs on a paid AI lists them all). A free bot's other fallbacks are
        for a person to ask for and are left out."""
        spec = self.spec(slug)
        lanes = [ai for ai, f in spec['fallbacks'].items() if ai in AIS and ai != spec['ai']
                 and (spec['ai'] != 'free' or f.get('for') == 'checks')]
        return [spec['ai']] + lanes

    def check_lanes(self, slug):
        """The AIs of a free checker that checks may be given to besides its own: the ones its file lets (\"for\": \"checks\")."""
        return [ai for ai in self.check_order(slug)[1:] if self.spec(slug)['ai'] == 'free']

    def build_lanes(self, slug):
        """The AIs a free builder's builds may be handed to besides its own, when no free model has room: its
        "fallbacks" marked "for": "builds", in the order its file gives. Which projects may use them is the studio's
        own rule; this only says the lane exists."""
        spec = self.spec(slug)
        if spec['ai'] != 'free':
            return []
        return [ai for ai, f in spec['fallbacks'].items() if ai in AIS and ai != 'free' and (f or {}).get('for') == 'builds']

    def lanes(self, slug):
        """Every lane of a free bot: an agent of its own on another AI, for its checks or for its builds."""
        return self.check_lanes(slug) + [ai for ai in self.build_lanes(slug) if ai not in self.check_lanes(slug)]

    def on(self, slug, ai=None):
        """The bot's settings as they hold on `ai`: its own AI when none is given, else its "fallbacks"."""
        spec = self.spec(slug)
        ai = ai or spec['ai']
        if ai == spec['ai']:
            return spec
        over = {**FALLBACK.get(ai, {}), **spec['fallbacks'].get(ai, {})}
        if ai == 'gemini' and 'model' not in over:
            over['model'] = GEMINI_MODELS.get(spec['model'], ANTIGRAVITY[0])
        return {**spec, **over, 'ai': ai}

    # ── instructions ─────────────────────────────────────────────────────────────────
    def soft(self, spec):
        """What comes from settings that change: the bot's limits and the other bots' names. Filled in like every mark; read
        back into a template line by line (unrender), because "120" alone does not say which setting it was."""
        fresh = spec.get('freshChat') or {}
        out = {'minutes': spec.get('minutes'), 'turns': spec.get('turns') or (150 if spec.get('ai') == 'claude' else None),
               'at-once': spec.get('atOnce') or 1, 'fresh-runs': fresh.get('runs'), 'fresh-hours': fresh.get('hours')}
        out = {name: '' if value is None else str(value) for name, value in out.items()}
        for slug in self.slugs():
            try:
                out[f'bot: {slug}'] = self.spec(slug)['name']
            except SystemExit:
                pass
        return out

    def marks(self, spec, crew_ids='', soft=True):
        p = self.places
        marks = {'name': spec['name'], 'title': spec['title'], 'studio': self.crew.get('studio', 'this studio'),
                 'finish': p.finish, 'skill': p.skill, 'crew-ids': crew_ids, **(self.soft(spec) if soft else {})}
        folders = {'home': p.home, 'crew': p.crew, 'own': p.own, 'projects': p.projects}
        for name, value in (self.crew.get('places') or {}).items():
            folders[name] = self._fill(value, {**folders, 'crew~': p.short(p.crew), 'own~': p.short(p.own), 'projects~': p.short(p.projects)})
        for name, value in list(folders.items()):
            if name != 'home':
                folders[name + '~'] = p.short(value)
        return {**marks, **folders, **{'$' + what: '$' + botyard_home.var_name(what) for what in botyard_home.RUN_VARS}}

    @staticmethod
    def _fill(text, marks):
        return re.sub(r'\{\{([^{}\n]+)\}\}', lambda m: marks[m[1]] if m[1] in marks else m[0], text)

    def note_name(self, spec):
        """The shared part for the AI tool the bot runs on now: the one its file names, else on-<ai> when there is one."""
        if spec.get('notes'):
            return spec['notes'].get(spec['ai'])
        return f"on-{spec['ai']}" if f"on-{spec['ai']}" in self.shared_names() else None

    def note(self, spec):
        name = self.note_name(spec)
        return self.shared(name) if name else ''

    def _text(self, slug, spec, marks):
        text = INCLUDE.sub(lambda m: self.shared(m[1]), self.template(slug))
        return self._fill(text.replace('{{note}}', self.note(spec)), marks)

    def render(self, slug, ai=None, crew_ids=''):
        """The bot's instructions as text, exactly as the bot is given them."""
        spec = self.on(slug, ai)
        return self._text(slug, spec, self.marks(spec, crew_ids))

    def unrender(self, slug, text, ai=None, crew_ids=''):
        """A bot's instructions as text, back into a template: what the owner changed in Botyard stays as
        they wrote it, and every shared paragraph still whole goes back in as its {{shared: ...}} line."""
        spec = self.on(slug, ai)
        # A limit or a bot's name goes back to its mark only in a line that still reads as the template gives it: the
        # same line with the mark left unfilled takes its place, and from here on those marks are text like any other.
        marks = self.marks(spec, crew_ids, soft=False)
        for filled, kept in zip(self._text(slug, spec, self.marks(spec, crew_ids)).split('\n'), self._text(slug, spec, marks).split('\n')):
            if filled != kept and len(filled) >= 20:
                text = text.replace(filled, kept)
        note_name = self.note_name(spec)
        if note_name:
            text = text.replace(self._fill(self.shared(note_name), marks), '{{note}}', 1)
        notes = set((spec.get('notes') or {}).values()) | {f'on-{ai}' for ai in AIS}
        whole = sorted(((self._fill(self.shared(name), marks), name) for name in self.shared_names() if name not in notes),
                       key=lambda pair: -len(pair[0]))
        for rendered, name in whole:
            if len(rendered) > 40:
                text = text.replace(rendered, '{{shared: %s}}' % name)
        if crew_ids:
            text = text.replace(crew_ids, '{{crew-ids}}')
        head = f"You are {spec['name']}, {spec['title']} at {marks['studio']}."
        if text.startswith(head):
            text = 'You are {{name}}, {{title}} at {{studio}}.' + text[len(head):]
        text = text.replace(marks['finish'], '{{finish}}').replace(marks['skill'], '{{skill}}')
        # Folders, longest first, so a folder inside another is named by its own mark.
        folders = sorted(((value, name) for name, value in marks.items()
                          if name in ('home', 'crew', 'crew~', 'own', 'own~', 'projects', 'projects~') or name.rstrip('~') in (self.crew.get('places') or {})),
                         key=lambda pair: (-len(pair[0]), pair[1]))
        for value, name in folders:
            if len(value) > 3:
                text = re.sub(re.escape(value) + r'(?![\w.-])', '{{%s}}' % name, text)
        for what in botyard_home.RUN_VARS:
            text = re.sub(re.escape('$' + botyard_home.var_name(what)) + r'\b', '{{$%s}}' % what, text)
        return text

    # ── settings ─────────────────────────────────────────────────────────────────────
    def no_push(self):
        """The real block: every bot runs with no way to authenticate to GitHub. The deny lists only
        catch honest mistakes."""
        safe = self.places.safe
        return {'GIT_CONFIG_GLOBAL': plain(f'{safe}/gitconfig'), 'GH_CONFIG_DIR': plain(f'{safe}/gh-empty'),
                'GIT_TERMINAL_PROMPT': plain('0')}

    @staticmethod
    def git_id(spec):
        """The bot's commit identity (its first name, the studio's no-reply address) for engines with no launcher of
        ours: Codex and Antigravity. Claude and free bots set it themselves at launch (git_identity.py)."""
        return {k: plain(v) for k, v in git_identity.identity_env(spec['slug']).items()}

    def claude_tools(self, spec, may_not):
        """The tool rules of a Claude bot: --disallowedTools, and for a builder that may edit, the merge allow too."""
        if 'edit' in may_not:
            return ['--disallowedTools', DENY_REVIEW]
        if spec.get('role') == 'builder':
            deny = ','.join(d for d in DENY_ALWAYS.split(',') if d != MERGE)
            return ['--disallowedTools', deny, '--allowedTools', ALLOW_MERGE]
        return ['--disallowedTools', DENY_ALWAYS]

    def config(self, spec, free_model=None):
        """The engine's settings for a bot on its AI."""
        p = self.places
        marks = self.marks(spec)
        cwd = self._fill(spec['folder'], marks) if spec.get('folder') else p.projects
        # Codex always lets a run write its own folder, and the projects root holds the guards' real files: a Codex
        # bot with no folder of its own gets an empty one (setup-bots makes it).
        if spec['ai'] == 'codex' and not spec.get('folder'):
            cwd = f"{p.crew}/sandbox/{spec['slug']}"
        seconds = int(spec['minutes']) * 60
        path_env = {'PATH': plain(p.path)}
        guarded = {'PATH': plain(f"{p.crew}/agy-bin:{p.path}")}
        # Claude and Codex bots keep their own git rules; the crew's git adds only that a main checkout never moves.
        main_only = {'PATH': plain(f"{p.crew}/agy-bin:{p.path}"), 'BOTYARD_GIT_MAIN_ONLY': plain('1')}
        may_not = spec.get('mayNot') or []
        ai = spec['ai']
        if ai == 'claude':
            # claude-bot.sh gives Claude Code the owner's long-lived token, so the bots outlast the desktop sign-in.
            config = {'engine': 'cli', 'command': f'{p.crew}/claude-bot.sh', 'cwd': cwd, 'model': spec['model'], 'effort': spec['effort'],
                      'maxTurnsPerRun': spec['turns'] or 150, 'timeoutSec': seconds, 'graceSec': 15,
                      'dangerouslySkipPermissions': True,
                      'extraArgs': self.claude_tools(spec, may_not),
                      'env': {**self.no_push(), **main_only}}
        elif ai == 'codex':
            # CODEX_HOME is the bots' own: connected apps (mail, GitHub, calendar) are off in its config.toml.
            config = {'engine': 'cli', 'cwd': cwd, 'model': spec['model'], 'modelReasoningEffort': spec['effort'],
                      'command': p.codex, 'timeoutSec': seconds, 'graceSec': 15,
                      'dangerouslyBypassApprovalsAndSandbox': False, 'extraArgs': CODEX_ARGS,
                      # "sandbox": "engine" in the bot's file: Codex's own sandbox keeps a worktree's git folder
                      # read-only, so a builder cannot commit in one. The engine then leaves it off, and only for a
                      # run its own sandbox holds. The owner's choice, per bot or per lane; never the default.
                      **({'ownSandbox': 'engine'} if spec.get('sandbox') == 'engine' else {}),
                      'env': {**self.no_push(), **self.git_id(spec), **main_only, 'CODEX_HOME': plain(p.safe)}}
        elif ai == 'gemini':
            # Over ACP the prompt goes through a pipe: on the command line a long job thread is too big for Linux.
            # agy-acp.py sets the model and answers agy's permission requests within the bots' rules; agy-bin
            # comes first on PATH so its git refuses those commands too.
            config = {'engine': 'acp', 'agentCommand': f'{p.crew}/agy-acp.py', 'cwd': cwd, 'model': spec['model'],
                      'timeoutSec': seconds, 'graceSec': 15,
                      'env': {**self.no_push(), **self.git_id(spec), **guarded,
                              'AGY_MODELS': plain(','.join(m for m in ANTIGRAVITY if m != spec['model']))}}
        else:
            # OpenCode allows every tool to a bot, so the git on its PATH refuses what the owner does by hand
            # (commit too, unless it builds), and no_push leaves it nothing to push with. Every OpenCode bot
            # runs through free-runner.py: a free model that runs out hands over mid-run.
            builds = 'commit' not in may_not and 'edit' not in may_not
            model = spec['model'] if spec['model'] not in ('auto', None, '') else (free_model() if free_model else None)
            config = {'command': f'{p.crew}/free-runner.py', 'cwd': cwd, 'model': model, 'variant': spec['effort'],
                      'timeoutSec': seconds, 'graceSec': 15, 'dangerouslySkipPermissions': True,
                      'env': {**self.no_push(), **guarded, **({'BOTYARD_GIT_ALLOW': plain('commit')} if builds else {})}}
            # The runner tells a run over 45 minutes to write its state at 80% of its limit (STANDARDS.md rule 22).
            config['env']['BOTYARD_RUN_MINUTES'] = plain(str(int(spec['minutes'])))
            if spec.get('checker') or spec['role'] == 'checker':
                # A checker never judges a build on the model family that made it.
                config['env']['BOTYARD_CHECKER'] = plain('1')
            if spec.get('freeModels') == 'light':
                # A scout takes the light free models first, leaving the strong ones to builds and checks.
                config['env']['BOTYARD_FREE_TIER'] = plain('light')
            elif spec.get('freeModels') == 'best':
                # The strongest free model answering, by measured pass rate, even one another run is on.
                config['env']['BOTYARD_FREE_TIER'] = plain('best')
            if spec.get('pace') in ('build', 'check', 'scout'):
                # How the day's free pace counts this bot's starts, set by its role, not by the models it takes.
                config['env']['BOTYARD_PACE_KIND'] = plain(spec['pace'])
        # "reads": folders outside its job the bot may read and never write. The engine's sandbox hides the home, so they
        # are handed to it here, for every AI the bot runs on; an OpenCode bot's own rules are opened too (skill_sets.py).
        reads = [f for f in spec.get('reads') or [] if isinstance(f, str) and f.strip()]
        if reads:
            config['sandbox'] = {'read': reads}
        for name in spec.get('variables') or []:
            value = (self.crew.get('variables') or {}).get(name)
            if value is not None:
                config['env'][name] = plain(str(value))
        return config

    @staticmethod
    def heartbeat(spec):
        """How the bot's conversations and runs are kept: a fresh conversation after so many runs or hours,
        or several runs side by side."""
        fresh = spec.get('freshChat')
        if fresh:
            return {**HEARTBEAT, 'sessionCompaction': {'enabled': True, 'maxSessionRuns': fresh['runs'], 'maxSessionAgeHours': fresh['hours']}}
        if (spec.get('atOnce') or 1) > 1:
            return {**HEARTBEAT, 'maxConcurrentRuns': spec['atOnce']}
        return dict(HEARTBEAT)

    def build(self, slug, ai=None, free_model=None, lane=False):
        """Everything the seeder needs for one bot on an AI. A free bot is never moved to a paid one, except as a
        lane: a second agent of its own that takes only its checks or its builds, when its file lists that AI
        "for": "checks" or "for": "builds"."""
        own = self.spec(slug)
        lane = bool(lane and ai and ai != own['ai'])
        if lane and ai not in self.lanes(slug):
            raise PaidEngine(f"{own['name']} has no lane on {ai}: its file lists none with \"for\": \"checks\" or \"builds\".")
        if (ai and ai != own['ai'] and own['ai'] == 'free' and not self.paid_by_hand and not lane
                and ai not in self.backups(slug)):
            raise PaidEngine(f"{own['name']} runs on free models only: it is never moved to {ai} by a script (STANDARDS.md rule 22).")
        if self.codex_reserved():
            if own.get('artOnly') and (ai or own['ai']) != 'codex':
                raise CodexReserved(f"{own['name']} is the art bot: it runs on Codex only and has no fallback for general work.")
            if not own.get('artOnly') and (ai or own['ai']) == 'codex':
                raise CodexReserved(f"{own['name']} may not run on Codex: Codex is kept for the art bot. Run setup-bots.py --art-routing dry.")
        spec = self.on(slug, ai)
        if lane:
            spec = {**spec, 'name': lane_name(own['name'], ai), 'on': True}
        return {'slug': slug, 'name': spec['name'], 'role': ROLES[spec['role']], 'title': spec['title'], 'caps': spec['does'],
                'ai': spec['ai'], 'adapter': AIS[spec['ai']], 'config': self.config(spec, free_model),
                'heartbeat': self.heartbeat(spec), 'reportsTo': spec.get('reportsTo'),
                'rulesFile': (f'{slug}-{ai}' if lane else spec.get('rulesFile') or slug), 'spec': spec,
                **({'lane': ai, 'laneOf': own['name']} if lane else {})}

    def listing(self):
        """The set as data, for Botyard's editor: every bot with its settings and where its files are."""
        return {'folder': self.dir, 'own': self.own, 'studio': self.crew.get('studio'),
                'lead': self.crew.get('lead'), 'shared': self.shared_names(),
                'bots': [{**{k: v for k, v in self.spec(slug).items()}, 'files': self.sources(slug)} for slug in self.slugs()]}


# ── the engine's copy of a bot, as the same simple fields ────────────────────────────

def view(agent, slug_by_id=None):
    """A bot as the engine holds it (or as it is about to be sent), in the words of <slug>.json. Only
    what can be read back with certainty is here; the rest is the seeder's to set."""
    config = agent.get('adapterConfig') or {}
    ai = AI_OF.get(agent.get('adapterType'))
    # A list entry that leaves a field out says nothing about it.
    out = {field: agent.get(key) or '' for field, key in (('name', 'name'), ('title', 'title'), ('does', 'capabilities'))
           if key in agent}
    if not ai:
        return out
    out['ai'] = ai
    if ai != 'free':
        out['model'] = config.get('model')
    effort = config.get({'claude': 'effort', 'codex': 'modelReasoningEffort', 'free': 'variant'}.get(ai, ''))
    if effort:
        out['effort'] = effort
    if config.get('timeoutSec'):
        out['minutes'] = int(config['timeoutSec']) // 60
    if ai == 'claude' and config.get('maxTurnsPerRun'):
        out['turns'] = config['maxTurnsPerRun']
    out['atOnce'] = ((agent.get('runtimeConfig') or {}).get('heartbeat') or {}).get('maxConcurrentRuns') or 1
    # Botyard's editor writes the owner's choice under mayNot. Otherwise it is read from what enforces it,
    # and only from what is there: a setting that is missing says nothing (an older seed, or an editor
    # that sent a clean config), and "nothing" must never read as a choice of the owner's.
    if isinstance(config.get('mayNot'), list):
        out['mayNot'] = sorted(config['mayNot'])
    elif ai == 'claude':
        args = config.get('extraArgs') or []
        if '--disallowedTools' in args:
            out['mayNot'] = ['edit', 'push'] if ',Edit,' in ' '.join(args) else ['push']
    elif ai == 'free':
        allow = ((config.get('env') or {}).get('BOTYARD_GIT_ALLOW') or {})
        allow = allow.get('value') if isinstance(allow, dict) else allow
        if allow == 'commit':
            out['mayNot'] = ['push']
    if 'reportsTo' in agent and slug_by_id is not None:
        out['reportsTo'] = slug_by_id.get(agent.get('reportsTo')) if agent.get('reportsTo') else None
    return out
