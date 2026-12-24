"""Where Botyard keeps things, and what a run is told: the one place the crew's Python reads a name from.

The same answers as the server's `studio/server/lib/home.mjs`, and as `botyard-home.sh` for the shell
scripts. A studio's home is `$BOTYARD_HOME`, by default `~/.botyard`:

    studio.db, runs/, files/   the store and what runs leave behind    data_dir()
    repositories.json          whose git each project folder uses      repositories.py
    run-logs/                  every run's log                          run_logs()
    crew/                      bots, instructions, the crew's state     crew_dir()
    keys/                      pasted keys, readable by you alone       keys_dir()
    config/                    limits, paired phones, built previews    config_dir()

No script writes a folder of this computer, a variable's name or a tool's path out by hand:
    repo(), scripts()      the repository and its crew folder, from this file's own place
    projects()             the folder the studio's projects are in
    tool('opencode')       where a tool is, found on the bots' PATH
    studio_id()            this studio's id in the engine
    api(), base()          the engine's address
    run_var('JOB_ID')      what the run was told

    python3 botyard_home.py            prints every place
    python3 botyard_home.py crew_dir   prints one
"""
import json
import re
import os
import shutil
import sys

HERE = os.path.dirname(os.path.realpath(__file__))


def user_home(env=None):
    env = os.environ if env is None else env
    return env.get('HOME') or os.path.expanduser('~')


DEFAULT_PORT = 3210


def places(env=None):
    """Where each folder is, without making anything."""
    env = os.environ if env is None else env
    chosen = (env.get('BOTYARD_HOME') or '').strip()
    root = os.path.abspath(chosen or os.path.join(user_home(env), '.botyard'))
    return {'home': root, 'data': root, 'run_logs': os.path.join(root, 'run-logs'), 'crew': os.path.join(root, 'crew'),
            'keys': os.path.join(root, 'keys'), 'config': os.path.join(root, 'config')}


def _made(folder, mode=None):
    """The folder, made when it is missing. A folder that cannot be made (a bot's sandbox hides it, or the home is
    read-only there) is still named, not raised: a script that only asks where it is must not crash on it (a script that
    asked for config_dir() inside a lead bot's run would die, and no job could start)."""
    try:
        os.makedirs(folder, exist_ok=True)
    except OSError:
        return folder
    if mode:
        try:
            os.chmod(folder, mode)
        except OSError:
            pass
    return folder


def home(env=None):
    return _made(places(env)['home'])


def data_dir(env=None):
    return _made(places(env)['data'])


def crew_dir(env=None):
    return _made(places(env)['crew'])


def keys_dir(env=None):
    """Keys are for the owner's eyes only: the folder is closed to everyone else on the computer."""
    return _made(places(env)['keys'], 0o700)


def config_dir(env=None):
    """Settings the owner and the service keep: the token limits, paired phones, built previews."""
    return _made(places(env)['config'])


def run_logs(env=None):
    """The folder every run's log is in, as a list, so a script can loop over it: [] before a first run."""
    mine = places(env)['run_logs']
    return [mine] if os.path.isdir(mine) else []


# The one folder of the crew's that a bot in a sandbox may write (the rest holds the guards), and the state files
# that a script a bot runs itself has to write: they live in it.
BOT_WRITES = 'bot-writes'
BOT_WRITTEN = ('waits.json',)


def state(name, env=None):
    """A state file of the crew's, by its file name: state('pace.json')."""
    if name in BOT_WRITTEN:
        return os.path.join(crew_dir(env), BOT_WRITES, name)
    return os.path.join(crew_dir(env), name)


def repo():
    """The repository this script is in, wherever it was cloned. A copy of the crew (install.sh --copy)
    is not in it, and names it in a one-line .repo file beside itself."""
    try:
        with open(os.path.join(HERE, '.repo'), encoding='utf8') as f:
            told = f.read().strip()
        if told:
            return told
    except OSError:
        pass
    return os.path.dirname(HERE)


def scripts():
    """The crew's scripts: the repository's, or a copy of them (install.sh --copy)."""
    return HERE


def source(name=''):
    """The crew's data in the repository, which is never copied: source('bots'), source('skills')."""
    return os.path.join(repo(), 'crew', name) if name else os.path.join(repo(), 'crew')


def projects(env=None):
    """The folder the studio's projects are in: `$BOTYARD_PROJECTS`, else the folder the repository was
    cloned into, so projects sit beside Botyard."""
    env = os.environ if env is None else env
    return os.path.abspath(env.get('BOTYARD_PROJECTS') or os.path.dirname(repo()))


def short(path, env=None):
    """A path as a person writes it: the home folder as ~."""
    home_dir = user_home(env)
    return '~' + path[len(home_dir):] if path == home_dir or path.startswith(home_dir + os.sep) else path


# ── tools ────────────────────────────────────────────────────────────────────────────

def bot_path(env=None):
    """The PATH a bot's run gets. The service starts at login without the shell's PATH, so the places
    a person's tools are installed in are named here."""
    home_dir = user_home(env)
    return f'{home_dir}/.local/bin:{home_dir}/.npm-global/bin:/usr/local/bin:/usr/bin:/bin'


# Where a tool may be when it is on no PATH (the desktop apps bring their own copy).
ELSEWHERE = {
    'codex': ['/usr/lib/chatgpt/resources/codex', '/opt/chatgpt/resources/codex',
              '/Applications/ChatGPT.app/Contents/Resources/codex'],
    'opencode': ['~/.opencode/bin/opencode'],
    'claude': ['~/.claude/local/claude'],
}
INSTALL = {
    'opencode': 'OpenCode is not installed, and it is what runs the free models. Install it with: '
                'npm install -g opencode-ai   (or: curl -fsSL https://opencode.ai/install | bash), then run this again.',
    'claude': 'Claude Code is not installed. Install it with: npm install -g @anthropic-ai/claude-code, then sign in with: claude',
    'codex': 'Codex is not installed. Install it with: npm install -g @openai/codex, then sign in with: codex login',
    'agy': "Google's Antigravity CLI (agy) is not installed, so no bot can run on Gemini.",
}


def tool(name, env=None):
    """Where a tool is: on the bots' PATH first (so a timer and a person at a shell get the same answer),
    then on this shell's PATH, then where its desktop app keeps it. None when it is not installed."""
    env = os.environ if env is None else env
    found = shutil.which(name, path=bot_path(env)) or shutil.which(name, path=env.get('PATH', ''))
    if found:
        return found
    home_dir = user_home(env)
    for place in ELSEWHERE.get(name, []):
        place = place.replace('~', home_dir, 1)
        if os.access(place, os.X_OK):
            return place
    return None


def need(name, env=None):
    """The tool's path, or stop saying in plain words what to install."""
    found = tool(name, env)
    if not found:
        sys.exit(INSTALL.get(name, f'{name} is not installed on this computer.'))
    return found


# ── keys ─────────────────────────────────────────────────────────────────────────────

def key(name, env=None):
    """A pasted key by its name ('openrouter', 'nvidia'), or None. Read from Botyard's keys folder
    (`<name>.key`, one line), else from OpenCode's own file for a provider signed in to
    with `opencode auth login`. Never print what this returns."""
    env = os.environ if env is None else env
    try:
        with open(os.path.join(places(env)['keys'], f'{name}.key'), encoding='utf8') as f:
            value = f.read().strip()
        if value:
            return value
    except OSError:
        pass
    try:
        with open(os.path.join(user_home(env), '.local', 'share', 'opencode', 'auth.json'), encoding='utf8') as f:
            value = (json.load(f).get(name) or {}).get('key')
        return value or None
    except (OSError, ValueError, AttributeError):
        return None


def has_key(name, env=None):
    """True when the provider can be asked: its key was pasted in Botyard, or it was signed in to with
    `opencode auth login` (which may hold a sign-in that is not a key)."""
    env = os.environ if env is None else env
    if key(name, env):
        return True
    try:
        with open(os.path.join(user_home(env), '.local', 'share', 'opencode', 'auth.json'), encoding='utf8') as f:
            if json.load(f).get(name):
                return True
    except (OSError, ValueError, AttributeError):
        pass
    return name in configured_providers(env)


def configured_providers(env=None):
    """Providers set up by hand in OpenCode's own config (~/.config/opencode/opencode.json or .jsonc) with a key
    in their options: a provider OpenCode does not list itself, reached by its OpenAI-compatible address."""
    env = os.environ if env is None else env
    folder = os.path.join(user_home(env), '.config', 'opencode')
    for name in ('opencode.jsonc', 'opencode.json'):
        try:
            with open(os.path.join(folder, name), encoding='utf8') as f:
                text = f.read()
        except OSError:
            continue
        # JSONC: drop // comments that start a line or follow a value, but never inside a string.
        text = re.sub(r'("(?:\\.|[^"\\])*")|//[^\n]*', lambda m: m.group(1) or '', text)
        text = re.sub(r',(\s*[}\]])', r'\1', text)
        try:
            providers = json.loads(text).get('provider') or {}
        except (ValueError, AttributeError):
            return set()
        return {p for p, v in providers.items() if isinstance(v, dict) and (v.get('options') or {}).get('apiKey')}
    return set()


def free_providers():
    """The free AI providers the free bots can use (free-providers.json beside this file): id, name, env (the variable its key is
    given as, '' for one that needs none), signup, free (what its free tier gives), models (which of its models cost nothing), and an
    `opencode` block for a provider OpenCode does not know."""
    try:
        with open(os.path.join(os.path.dirname(os.path.realpath(__file__)), 'free-providers.json'), encoding='utf8') as f:
            return [p for p in json.load(f).get('providers', []) if isinstance(p, dict) and p.get('id')]
    except (OSError, ValueError, AttributeError):
        return []


def opencode_providers():
    """{id: OpenCode provider block} for the free providers OpenCode does not know (a keyless one such as Pollinations)."""
    return {p['id']: p['opencode'] for p in free_providers() if isinstance(p.get('opencode'), dict)}


def providers_config(env=None):
    """An OpenCode settings file holding only those provider blocks, for a tool started without a bot's own settings (the scout's
    listing, the free runner's): its path, written when it differs, or '' when there are none."""
    blocks = opencode_providers()
    if not blocks:
        return ''
    path = os.path.join(places(env)['crew'], 'free-providers.opencode.json')
    text = json.dumps({'$schema': 'https://opencode.ai/config.json', 'provider': blocks}, indent=1)
    try:
        with open(path, encoding='utf8') as f:
            same = f.read() == text
    except OSError:
        same = False
    if not same:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'w', encoding='utf8') as f:
            f.write(text)
    return path


def ensure_providers(settings):
    """Keeps a bot's own OpenCode settings in step with free-providers.json: the free providers' blocks are put in or
    brought up to date, other providers left alone. setup-bots.py wrote them once, so a
    provider added later was unknown to every free run until it ran again. True when the file changed."""
    blocks = opencode_providers()
    try:
        with open(settings, encoding='utf8') as f:
            config = json.load(f)
    except (OSError, ValueError):
        return False
    if not isinstance(config, dict):
        return False
    had = config.get('provider') if isinstance(config.get('provider'), dict) else {}
    now = {**had, **blocks}
    if now == had:
        return False
    config['provider'] = now
    tmp = f'{settings}.{os.getpid()}.tmp'
    with open(tmp, 'w', encoding='utf8') as f:
        json.dump(config, f, indent=1)
    os.replace(tmp, settings)
    return True


def opencode_env(env=None, settings=None, folder=None):
    """The environment for every OpenCode call: listing, the scout's test, a free bot's run. One place, so what the scout
    tests is what a run gets (a test run without the providers' settings finds every model of
    a provider the tool does not know "did not answer"). The keys pasted in Botyard; `settings` (a bot's own file, kept in step with the free
    providers) or else the providers-only file; `folder` as PWD, the folder OpenCode works in."""
    out = dict(os.environ if env is None else env)
    out.update(key_env(out))
    if settings:
        ensure_providers(settings)
        out['OPENCODE_CONFIG'] = settings
    else:
        extra = providers_config(out)
        if extra:
            out['OPENCODE_CONFIG'] = extra
    if folder:
        out['PWD'] = folder
    return out


# The variable each provider's own tools read its key from: OpenRouter and NVIDIA, and every keyed provider in free-providers.json.
KEY_VARS = {'openrouter': 'OPENROUTER_API_KEY', 'nvidia': 'NVIDIA_API_KEY', **{p['id']: p['env'] for p in free_providers() if p.get('env')}}
ALSO_VARS = {p['id']: tuple(p['envAlso']) for p in free_providers() if isinstance(p.get('envAlso'), list)}


def key_env(env=None):
    """The keys pasted in Botyard, as the variables OpenCode reads them from: {} when there are none.
    A variable already set is left alone. Merge this into the environment of anything that runs OpenCode."""
    env = os.environ if env is None else env
    out = {}
    for name, var in KEY_VARS.items():
        if env.get(var):
            continue
        try:
            with open(os.path.join(places(env)['keys'], f'{name}.key'), encoding='utf8') as f:
                value = f.read().strip()
        except OSError:
            continue
        if value:
            out[var] = value
            # A key some tools read under another name: Google's, which OpenCode reads as GOOGLE_GENERATIVE_AI_API_KEY and
            # the Gemini CLI as GEMINI_API_KEY (otherwise every Gemini test fails with "API key is missing").
            for also in ALSO_VARS.get(name, ()):
                if not env.get(also):
                    out[also] = value
    return out


# ── the engine ───────────────────────────────────────────────────────────────────────

def base(env=None):
    """The engine's address without a trailing slash: `BOTYARD_API_URL` when the service or the run was
    told it, else this computer on the engine's port (`BOTYARD_ENGINE_PORT`, 3210)."""
    env = os.environ if env is None else env
    told = (env.get('BOTYARD_API_URL') or '').strip().rstrip('/')
    if told:
        return told[:-4] if told.endswith('/api') else told
    return f"http://127.0.0.1:{(env.get('BOTYARD_ENGINE_PORT') or '').strip() or DEFAULT_PORT}"


def api(env=None):
    return base(env) + '/api'


def studio_id(env=None):
    """This studio's id in the engine: what the run was told, else the id kept in the crew's folder,
    else the engine's one studio (kept from then on). '' while Botyard is not running."""
    env = os.environ if env is None else env
    told = run_var('ID', env=env)
    if told:
        return told
    file = os.path.join(places(env)['crew'], 'studio-id')
    try:
        with open(file, encoding='utf8') as f:
            found = f.read().strip()
        if found:
            return found
    except OSError:
        pass
    import urllib.request
    try:
        with urllib.request.urlopen(api(env) + '/companies', timeout=10) as res:
            found = json.load(res)[0]['id']
    except Exception:  # noqa: BLE001
        # Not running: the caller's own first call says so in its own words. Nothing is kept.
        return ''
    with open(os.path.join(crew_dir(env), 'studio-id'), 'w', encoding='utf8') as f:
        f.write(found)
    return found


# ── the job list ─────────────────────────────────────────────────────────────────────
#
# A script asks the engine for the jobs it needs, never for every job: the whole board was 17 MB an ask with
# eight thousand jobs on it and grows by the day, while the open jobs are a few dozen rows. Each helper takes the
# script's own `call(method, path)` (so its errors, its key and its tests stay its own) and gives the rows in the
# engine's order. tests/test_jobs_ask.py refuses a script that asks for the whole list without a filter.

OPEN_STATES = ('backlog', 'todo', 'in_progress', 'in_review', 'blocked')
SETTLED_STATES = ('done', 'cancelled')
# The engine cuts a plain list at its page size; this limit is its word for "every job the filters let through".
EVERY_JOB = 100000
_RANK = {'critical': 0, 'high': 1, 'medium': 2, 'low': 3}


def since(hours=0, days=0, now=None):
    """The ISO time so many hours and days ago, as `settledSince` takes it."""
    import datetime
    now = datetime.datetime.now(datetime.timezone.utc) if now is None else datetime.datetime.fromtimestamp(now, datetime.timezone.utc)
    return (now - datetime.timedelta(hours=hours, days=days)).strftime('%Y-%m-%dT%H:%M:%SZ')


def jobs_path(studio=None, status=None, settled_since=None, project=None, assignee=None, q=None):
    """The path of a job list ask: /companies/<studio>/issues with the filters given and no page cut.
    `status` is one state or several; `settled_since` an ISO time (only jobs done or cancelled since then)."""
    import urllib.parse
    if isinstance(status, (list, tuple, set, frozenset)):
        status = ','.join(status)
    asked = [('status', status), ('settledSince', settled_since), ('projectId', project), ('assigneeAgentId', assignee), ('q', q)]
    words = ''.join(f"{name}={urllib.parse.quote(str(value), safe=',:')}&" for name, value in asked if value)
    return f'/companies/{studio or studio_id()}/issues?{words}limit={EVERY_JOB}'


def in_list_order(*lists):
    """Several answers as one list, each job once, in the order the engine lists jobs (priority, then the newest
    activity, the newest change, the id). One answer, or answers that repeat each other, keep their own order."""
    out, seen, mixed = [], set(), False
    for n, rows in enumerate(lists):
        for job in rows or []:
            key = job.get('id') or id(job)
            if key in seen:
                continue
            seen.add(key)
            out.append(job)
            mixed = mixed or n > 0
    if not mixed:
        return out
    for field in ('id', 'updatedAt', 'lastActivityAt'):
        out.sort(key=lambda j, f=field: j.get(f) or '', reverse=True)
    out.sort(key=lambda j: _RANK.get(j.get('priority'), 4))
    return out


def open_jobs(call, studio=None, **filters):
    """Every job that is not done or cancelled."""
    return call('GET', jobs_path(studio, status=OPEN_STATES, **filters)) or []


def settled_jobs(call, hours=0, days=0, studio=None, now=None, **filters):
    """The jobs done or cancelled in the last so many hours and days."""
    return call('GET', jobs_path(studio, settled_since=since(hours, days, now), **filters)) or []


def jobs_since(call, hours=0, days=0, studio=None, now=None, **filters):
    """The open jobs, and those done or cancelled in the last so many hours and days: what a script needs that
    acts on open work and looks back a set time at what finished."""
    return in_list_order(open_jobs(call, studio, **filters), settled_jobs(call, hours, days, studio, now, **filters))


def jobs_back_to(call, days=0, held=None, studio=None, now=None):
    """The open jobs, and those done or cancelled in the last `days` days, or since the oldest open job that `held`
    picks was made when that is longer ago. For a script that looks for the finished jobs that follow an open one (its
    check, its ruling, the job that replaced it): each was made after it, so it ended after it was made."""
    import datetime
    import time
    now = time.time() if now is None else now
    waiting = open_jobs(call, studio)
    start = now - days * 86400
    for job in waiting:
        if held is None or held(job):
            try:
                start = min(start, datetime.datetime.fromisoformat((job.get('createdAt') or '').replace('Z', '+00:00')).timestamp())
            except ValueError:
                pass
    return in_list_order(waiting, settled_jobs(call, hours=(now - start) / 3600 + 1, studio=studio, now=now))


def project_jobs(call, projects, studio=None, **filters):
    """Every job of these projects (ids), finished ones too: for a script that needs one project's whole past."""
    return in_list_order(*[call('GET', jobs_path(studio, project=p, **filters)) or [] for p in dict.fromkeys(p for p in projects if p)])


def every_job(call, studio=None):
    """The whole board, finished jobs of every age too. Megabytes an ask and growing: only for a script on the
    allow-list of tests/test_jobs_ask.py, which says why nothing smaller will do."""
    return call('GET', jobs_path(studio)) or []


def job_by_code(call, code):
    """The job with this code (or id), whatever its state, or None when there is none: one small ask in place of
    looking through every job for it."""
    import urllib.error
    if not code:
        return None
    try:
        job = call('GET', f'/issues/{code}')
    except urllib.error.HTTPError as err:
        if err.code == 404:
            return None
        raise
    return job if isinstance(job, dict) and job.get('id') else None


class JobsByCode(dict):
    """Jobs by code, made from a list that does not hold every job: a code the list lacks is asked for once
    (job_by_code), so a finished job outside the list's window is still found. `in`, `[]` and `.get` all ask."""
    KEY = 'identifier'

    def __init__(self, jobs, call):
        super().__init__((j.get(self.KEY), j) for j in jobs)
        self._call = call
        self._absent = set()

    def _found(self, code):
        if dict.__contains__(self, code):
            return True
        if not isinstance(code, str) or not code or code in self._absent:
            return False
        job = job_by_code(self._call, code)
        if job is None:
            self._absent.add(code)
            return False
        dict.__setitem__(self, code, job)
        return True

    def __contains__(self, code):
        return self._found(code)

    def __missing__(self, code):
        if self._found(code):
            return dict.__getitem__(self, code)
        raise KeyError(code)

    def get(self, code, default=None):
        return dict.__getitem__(self, code) if self._found(code) else default


class JobsById(JobsByCode):
    """The same by id. Only `.get` and `[]` ask for a job the list lacks: `in` says whether the list (or an earlier
    ask) holds it, so a script can still tell the jobs it listed from the ones it only knows of."""
    KEY = 'id'

    def __contains__(self, job_id):
        return dict.__contains__(self, job_id)


# ── what a run is told ───────────────────────────────────────────────────────────────

# The variables a run is told, by what each one is.
RUN_VARS = ('API_URL', 'API_KEY', 'RUN_ID', 'JOB_ID', 'BOT_ID', 'ID', 'CHAT')


def var_name(what):
    """The variable's own name: var_name('JOB_ID') is what a bot's rules write after a $."""
    if what not in RUN_VARS:
        raise KeyError(what)
    return 'BOTYARD_' + what


def run_var(what, default=None, env=None):
    """What the run was told: run_var('JOB_ID'), run_var('API_KEY'). `default` when it was not."""
    env = os.environ if env is None else env
    return env.get(var_name(what)) or default


def run_headers(env=None, json_body=True):
    """The headers a bot's own call to the engine carries: its pass, which also says which run it is."""
    out = {'Content-Type': 'application/json'} if json_body else {}
    if run_var('API_KEY', env=env):
        out['Authorization'] = f"Bearer {run_var('API_KEY', env=env)}"
    return out



# ── who a script is, to the engine ───────────────────────────────────────────────────
#
# The engine tells its callers apart (studio/server/engine/caller.mjs): a bot by its run's pass, the
# owner's side of Botyard by the owner key, and a crew script by the scripts key and its own name, so
# its comments and jobs show as `script:<name>` and never as the owner. A script needs nothing for
# this: importing this module adds the scripts key to every urllib call it makes to the engine that
# carries no pass of its own. Where the key cannot be read and the script is in a bot's run, the call
# carries that run's pass instead: the script is then the bot. The owner key is never read here.

SCRIPTS_KEY_FILE = 'engine-scripts.key'
KEY_HEADER = 'X-Botyard-Key'
SCRIPT_HEADER = 'X-Botyard-Script'


def script_name(argv0=None):
    """This script's name as the engine shows it: the file's name without its extension."""
    name = os.path.basename(argv0 if argv0 is not None else (sys.argv[0] if sys.argv and sys.argv[0] else 'python'))
    name = re.sub(r'\.(py|sh|mjs|js)$', '', name.lower())
    name = re.sub(r'[^a-z0-9._-]+', '-', name).strip('-.') or 'python'
    return name[:64]


def scripts_key(env=None):
    """The key crew scripts call the engine with, or '' before Botyard has made it."""
    try:
        with open(os.path.join(places(env)['keys'], SCRIPTS_KEY_FILE), encoding='utf8') as f:
            return f.read().strip()
    except OSError:
        return ''


def script_headers(name=None, env=None):
    """The headers a crew script's own call to the engine carries: {} before the key exists."""
    found = scripts_key(env)
    return {KEY_HEADER: found, SCRIPT_HEADER: name or script_name()} if found else {}


def _to_engine(url, env=None):
    url = str(url or '')
    if url.startswith(base(env) + '/'):
        return True
    port = (os.environ if env is None else env).get('BOTYARD_ENGINE_PORT', '').strip() or str(DEFAULT_PORT)
    return bool(re.match(rf'^https?://(127\.0\.0\.1|localhost|\[::1\]):{port}/', url))


def _install_script_identity():
    """Every urllib call this process makes to the engine without a pass carries the scripts key."""
    import urllib.request

    class ScriptIdentity(urllib.request.BaseHandler):
        handler_order = 100

        def _add(self, req):
            try:
                if _to_engine(req.full_url) and not req.has_header('Authorization') and not req.has_header(KEY_HEADER.capitalize()):
                    headers = script_headers()
                    # A script a bot starts inside a tool whose own sandbox denies the keys folder (Codex's) cannot read
                    # the scripts key: it then calls as the bot whose run it is in, by the run's pass, and never with
                    # no name at all (which the engine refuses: a lead's cost check then failed in every run).
                    if not headers and run_var('API_KEY'):
                        headers = {'Authorization': f"Bearer {run_var('API_KEY')}"}
                    for name, value in headers.items():
                        req.add_unredirected_header(name, value)
            except Exception:  # noqa: BLE001  the key is a help; a call never fails over it
                pass
            return req

        http_request = _add
        https_request = _add

    opener = urllib.request.build_opener(ScriptIdentity())
    urllib.request.install_opener(opener)


if os.environ.get('BOTYARD_SCRIPT_IDENTITY', 'on') != 'off':
    _install_script_identity()


if __name__ == '__main__':
    answers = {**places(), 'repo': repo(), 'scripts': scripts(), 'projects': projects(), 'crew_dir': places()['crew'],
               'keys_dir': places()['keys'], 'data_dir': places()['data'], 'config_dir': places()['config'], 'bot_path': bot_path()}
    if len(sys.argv) > 1:
        if sys.argv[1] == 'var' and len(sys.argv) > 2:
            print(var_name(sys.argv[2]))
        elif sys.argv[1] == 'tool' and len(sys.argv) > 2:
            print(need(sys.argv[2]))
        elif sys.argv[1] in answers:
            print(answers[sys.argv[1]])
        else:
            sys.exit(f'botyard_home.py knows: {", ".join(sorted(answers))}, var NAME, tool NAME')
    else:
        for name in sorted(answers):
            print(f'{name:10} {answers[name]}')
