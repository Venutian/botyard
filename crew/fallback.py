#!/usr/bin/env python3
"""Keeps the crew on an AI that answers. No AI of its own.

Free bots: a free model that stops answering (its daily limit, or the offer ended) is set aside until it
is worth asking again, and the free builder and the checker are moved to one that answers; a job left
with no run is woken again.

Paid bots, before their limit runs out (limit_ahead.py says how it is decided): a bot whose AI is unlikely to
cover its next run moves to its backup first, and each of its open jobs says so in one plain line; it moves back
once that AI has reset. Within 30 minutes of the reset it waits instead, and a bot with no backup left waits
until the first reset: the engine holds its runs, and the map and the phone say "Out of its limit. Runs again
at 14:00." `fallback.py --dry-run` prints what it would move and changes nothing.

Codex bots: when Codex refuses a run because its limit is used up, they would sit idle until it resets,
and the owner's message would wait with them. This moves them to Gemini (or, where a bot's file says so,
to Claude) until then, retries each bot's refused run there so nothing is left unanswered, and moves
them back when Codex resets. The Claude bots and their sessions are not touched. Botyard's timetable
runs it every two minutes.

Gemini runs in Google's Antigravity CLI, which the owner signs in once by running: agy
"""
import calendar
import importlib.util
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import botyard_home  # noqa: E402
import free_checks  # noqa: E402
import limit_ahead  # noqa: E402

HOME = os.path.expanduser('~')
API = botyard_home.api()
COMPANY = botyard_home.studio_id()
HERE = os.path.dirname(os.path.realpath(__file__))
THINKER = botyard_home.state('thinker.json')
AGY = botyard_home.tool('agy') or f'{HOME}/.local/bin/agy'
THINKERS = ('codex_local', 'gemini_local')
SWITCHES = botyard_home.state('fallback.log')
# agy-acp.py notes here each Antigravity model that is used up, and when it resets.
USED_UP = botyard_home.state('agy-used-up.json')
# Read from agy's real answers (see crew_set.ANTIGRAVITY); the two lists must name the same models.
ANTIGRAVITY = ['gemini-4-hydrogen-high']
# A Codex window this full counts as out, so the bots come back when that window resets.
FULL = 0.95
# When Codex refuses but its readings show no full window, try it again after this long.
RETRY_AFTER = 30 * 60
# An older refusal belongs to a limit that has reset since.
RECENT = 2 * 3600


def call(method, path, body=None):
    req = urllib.request.Request(API + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as res:
        raw = res.read()
    return json.loads(raw) if raw else {}


def setup():
    spec = importlib.util.spec_from_file_location('setup_bots', f'{HERE}/setup-bots.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# A free model that stops answering is set aside this long, then tried again: offers have no published end.
FREE_PAUSE = 3600
FREE_OK = botyard_home.state('free-ok.json')


def limits():
    """free-limits.py: what each free model's limit looks like, learned from these reports."""
    spec = importlib.util.spec_from_file_location('free_limits', f'{HERE}/free-limits.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def note_free(model, works, text='', how=None):
    """Writes what one ask found to free-checks.json; a file that cannot be written never stops the move."""
    try:
        if works:
            free_checks.record(model, 'available', '', None, 'run')
        else:
            free_checks.record_failure(model, text, how, 'run')
    except (OSError, ValueError):
        pass


def failed_words(printed):
    """What of a failed ask's output can be its reason: the logged line, else the lines that say error or limit."""
    return free_checks.logged_line(printed) or '\n'.join(
        line for line in free_checks.without_chatter(printed).splitlines() if 'error' in line.lower() or 'limit' in line.lower())


def free_works(bots, model):
    """Asks a free model for one word. Over its free limit OpenCode does not fail a run, it hangs until
    the run times out: the lead can lose hours to that before anything notices. A good answer
    is trusted for ten minutes, so the check itself spends little of the free allowance."""
    try:
        ok = json.load(open(FREE_OK))
    except (OSError, ValueError):
        ok = {}
    if time.time() - ok.get(model, 0) < 600:
        return True
    if not bots.OPENCODE:
        return False
    try:
        out = subprocess.run([bots.OPENCODE, 'run', '--print-logs', '--title', 'free check', '-m', model, 'Reply with exactly: pong'], capture_output=True,
                             text=True, timeout=30, stdin=subprocess.DEVNULL, cwd='/tmp',
                             env={**os.environ, 'PWD': '/tmp'})
    except subprocess.TimeoutExpired as late:
        said = (x.decode(errors='replace') if isinstance(x, bytes) else x or '' for x in (late.stdout, late.stderr))
        note_free(model, False, failed_words('\n'.join(said)), 'timeout')
        return False
    except OSError:
        note_free(model, False, how='nostart')
        return False
    works = 'pong' in out.stdout.lower()
    # Its reply and any error lines: the tool's own banner is no reason.
    note_free(model, works, free_checks.logged_line(out.stderr) or '\n'.join([out.stdout, failed_words(out.stderr)]))
    if works:
        ok[model] = time.time()
        with open(FREE_OK, 'w') as f:
            json.dump(ok, f)
        limits().answered(model)
    return works


# Each provider's model list, which answers without a key: reachable means the line and the provider are up.
PROVIDER_UP = {'opencode/': 'https://opencode.ai/zen/v1/models', 'nvidia/': 'https://integrate.api.nvidia.com/v1/models',
               'openrouter/': 'https://openrouter.ai/api/v1/models'}


def outage(bots, model):
    """True when the model's provider cannot be reached at all: the line or the provider is down, not the
    offer. Several free models were once set aside one after another that way.
    Asking another model instead misled: it was out of its limit too."""
    url = next((u for p, u in PROVIDER_UP.items() if model.startswith(p)), 'https://opencode.ai/zen/v1/models')
    try:
        with urllib.request.urlopen(url, timeout=10) as res:
            return res.status >= 500
    except urllib.error.HTTPError as err:
        return err.code >= 500
    except OSError:
        return True


def set_free_aside(bots, model, why, until=None):
    """Sets a model aside until it is worth asking again: the provider's own reset when it gives one,
    else what the model's history says (free-limits.py), in place of the flat hour used before."""
    aside = bots.free_aside()
    learn = limits()
    learn.stopped(model, why, fixed_until=until)
    aside[model] = {'until': until or int(time.time() + learn.retry_in(model)), 'error': why}
    with open(bots.FREE_OUT, 'w') as f:
        json.dump(aside, f, indent=1)


def clear_free_aside(bots, model):
    """A model that answers again is a model the free builder may be moved onto, so its set-aside entry is
    dropped from free-out.json. The file is read fresh, because set_free_aside writes it from the models
    still resting and an earlier one in the same loop may have been rewritten there."""
    out = read_json(bots.FREE_OUT)
    if isinstance(out, dict) and out.pop(model, None) is not None:
        with open(bots.FREE_OUT, 'w') as f:
            json.dump(out, f, indent=1)


# Fewer free requests than this left today cannot carry one more run.
OPENROUTER_SPARE = 10


def openrouter_left():
    """How many free requests OpenRouter still allows the owner's key today, or None when it will not say."""
    try:
        key = botyard_home.key('openrouter')
        if not key:
            return None
        req = urllib.request.Request('https://openrouter.ai/api/v1/key', headers={'Authorization': f'Bearer {key}'})
        with urllib.request.urlopen(req, timeout=20) as res:
            return int(json.load(res)['data']['free_model_daily_requests']['remaining'])
    except (OSError, ValueError, KeyError, TypeError):
        return None


def openrouter_day_limit():
    """OpenRouter's free models share one count of requests a day on the owner's key: 1,000 since the
    key has credit on it, 50 without. A run over it fails with 'free-models-per-day', while
    the one-word ask only hangs, so each model looked like its own limit and was tried again an hour
    later: that day a check went round four of them for two hours while a model elsewhere
    answered. So OpenRouter is asked what is left, and when too little is, all its models are set aside
    until the day turns over, at 00:00 UTC. If it will not say, one such failure today does the same."""
    bots = setup()
    turns = (int(time.time()) // 86400 + 1) * 86400
    aside = bots.free_aside()
    ours = [m for m, _, _ in bots.free_list() if m.startswith('openrouter/') and aside.get(m, {}).get('until', 0) < turns]
    if not ours:
        return
    left = openrouter_left()
    if left is None:
        today = time.strftime('%Y-%m-%d', time.gmtime())
        left = OPENROUTER_SPARE + 1
        for agent in call('GET', f'/companies/{COMPANY}/agents'):
            if agent['name'] not in (bots.BUILDER, bots.CHECKER):
                continue
            runs = call('GET', f"/companies/{COMPANY}/heartbeat-runs?agentId={agent['id']}&limit=10")
            if any('free-models-per-day' in (r.get('error') or '') and (r.get('finishedAt') or '')[:10] == today for r in runs):
                left = 0
    if left <= OPENROUTER_SPARE:
        for model in ours:
            set_free_aside(bots, model, "OpenRouter's free requests for today are used up", turns)
        print("OpenRouter's free requests for today are used up: its models wait for tomorrow")


def count_free_work():
    """Adds each finished free run's tokens and minutes to its model's round, once per run."""
    bots, learn = setup(), limits()
    for agent in call('GET', f'/companies/{COMPANY}/agents'):
        if agent['name'] not in (bots.BUILDER, bots.CHECKER):
            continue
        for run in call('GET', f"/companies/{COMPANY}/heartbeat-runs?agentId={agent['id']}&limit=20"):
            usage = run.get('usageJson') or {}
            if not usage.get('model') or not run.get('finishedAt') or not run.get('startedAt'):
                continue
            seconds = calendar.timegm(time.strptime(run['finishedAt'][:19], '%Y-%m-%dT%H:%M:%S')) - calendar.timegm(
                time.strptime(run['startedAt'][:19], '%Y-%m-%dT%H:%M:%S'))
            ended = calendar.timegm(time.strptime(run['finishedAt'][:19], '%Y-%m-%dT%H:%M:%S'))
            learn.used(usage['model'], (usage.get('inputTokens') or 0) + (usage.get('outputTokens') or 0), seconds, run['id'], now=ended)


def try_resting():
    """Asks each set-aside model one word once its wait is over, whether or not the free builder has a run: that is
    how the time a model stays out is learned, and how one that is back is known before a job needs it."""
    bots = setup()
    out = read_json(bots.FREE_OUT)
    for model, _, _ in bots.free_list():
        when = out.get(model)
        if not isinstance(when, dict):
            continue
        known = limits().read().get('models', {}).get(model, {}).get('state')
        if known is None:  # set aside before the ledger existed
            limits().stopped(model, when.get('error') or '', fixed_until=when['until'] if 'today' in (when.get('error') or '') else None)
        if when.get('until', 0) > time.time() or known == 'up':
            continue
        if free_works(bots, model):
            clear_free_aside(bots, model)
            print(model, 'answers again')
        elif not outage(bots, model):
            set_free_aside(bots, model, when.get('error') or 'did not answer')


def read_json(path):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def live_runs(agent):
    return [r for r in call('GET', f"/companies/{COMPANY}/heartbeat-runs?agentId={agent['id']}&limit=10")
            if r['status'] in ('queued', 'running')]


# How long after the free builder left a model before he moves back to it on his own. A model set aside for
# its limit is tried again two minutes later the first time (free-limits.py's STEPS), answers the one word it
# is asked and wins as best model again, which moved him off a model that was answering and back to it two
# minutes later: 35 "moved from" lines in one night's fallback.log, mostly in pairs two minutes apart
# (19:30 to 19:32, 21:30 to 21:32, 22:31 to 22:33), each one re-running setup() and rewriting his settings
# through the engine.
MOVE_BACK = 30 * 60
LEFT = botyard_home.state('free-left.json')
# The providers resting after a 429 (free-runner.py's file): a model of theirs only fails a run.
RESTING = botyard_home.state('free-rest.json')


def providers_resting(now=None):
    """The providers resting after a 429 now, as free-runner.py keeps them."""
    now = time.time() if now is None else now
    got = read_json(RESTING)
    return {p for p, t in (got.items() if isinstance(got, dict) else []) if isinstance(t, (int, float)) and t > now}


def left_recently(model, now=None):
    """When the free builder last left `model`, when that was less than MOVE_BACK ago, else None: he is not
    moved straight back to a model he has just left."""
    now = time.time() if now is None else now
    kept = read_json(LEFT)
    when = kept.get(model) if isinstance(kept, dict) else None
    return when if isinstance(when, (int, float)) and 0 < now - when < MOVE_BACK else None


def note_left(model, now=None):
    """Records that the free builder left `model` now, so he is not moved back to it at once. What is older
    than the window is dropped: this file holds one line per model at most."""
    now = int(time.time() if now is None else now)
    kept = read_json(LEFT)
    rows = {m: t for m, t in (kept.items() if isinstance(kept, dict) else [])
            if isinstance(t, (int, float)) and 0 < now - t < MOVE_BACK}
    rows[model] = now
    with open(LEFT, 'w') as f:
        json.dump(rows, f)


def keep_free_builder_going():
    """The free builder starts each run on the best free model that answers. His model is asked only while
    he has a run, so an idle builder spends nothing; a set-aside model is tried again an hour later. A move
    onto a better model is made only once that model answers: one set aside, or resting with its wait still
    running, or one that does not answer, is not worth the rewrite of every bot's model it costs (otherwise "moved from" lines pile up, in pairs
    minutes apart).

    The move itself is debounced. A model set aside for its limit comes back within minutes, is
    asked one word and answers, and wins as best model again, which moved him off a model that was
    answering and back to it two minutes later, every two minutes all night. So he is never moved onto a
    model that is set aside or whose provider is resting, and not back to one he left less than MOVE_BACK
    ago unless the model he is on has stopped answering."""
    bots = setup()
    agent = next((a for a in call('GET', f'/companies/{COMPANY}/agents') if bots.BUILDER and a['name'] == bots.BUILDER), None)
    if not agent:
        return
    now = agent['adapterConfig'].get('model')
    runs = live_runs(agent)
    if runs and now and not free_works(bots, now):
        if outage(bots, now):
            print('No free model answers: the connection is down, so none is set aside')
            return
        set_free_aside(bots, now, 'did not answer: its free limit, or the offer ended')
    want = bots.free_model()
    if runs:
        while want and want != now and not free_works(bots, want):
            set_free_aside(bots, want, 'did not answer')
            want = bots.free_model()
    if not want or want == now:
        if not want and runs:
            print('Every free model is out: the free builder waits until one answers again')
        return
    # Read again: the bots' settings are worked out when setup-bots.py loads, after the set-asides above.
    bots = setup()
    # A move costs a rewrite of every bot's model through the engine, so it is worth only a model that
    # answers: one moved onto while it does not fails the run it is given, is set aside again and sends him
    # straight back, which is what flipped him between two models every two minutes. His own model set aside
    # or failing is the one exception: he has to move on then, and the best left is the best he can have.
    # A run asks his own model above and sets it aside when it fails, so not set aside means it answers; an
    # idle builder is never asked for it, and he spends nothing while he has no run. Free-out.json means
    # resting the way the rest of this codebase reads it: setup-bots.py:90 keeps an entry only while its
    # until is still in the future, and try_resting drops the entry once the model answers again, so a
    # model whose wait is over is a model this builder may be moved onto. A provider resting after a 429
    # (free-rest.json) is resting too: its models only fail a run until that rest is over.
    aside, resting = bots.free_aside(), providers_resting()
    if now and now not in aside and (want in aside or want.split('/')[0] in resting or not free_works(bots, want)):
        if want in aside:
            why = f'{want} is resting until ' + time.strftime('%d %b %H:%M', time.localtime(aside[want]['until']))
        elif want.split('/')[0] in resting:
            why = f'{want} is resting after a 429'
        else:
            why = f'{want} does not answer'
        print(f'The free builder stays on {now}: {why}')
        return
    # Debounce: a model set aside for its limit comes back within minutes, answers the one word it is asked
    # and wins as best model again, which moved him off a model that was answering and back to it two
    # minutes later. So he is not moved back to one he left less than MOVE_BACK ago unless the model he is
    # on has stopped answering: set aside, or its own provider resting after a 429.
    left = left_recently(want)
    if left and now and now not in aside and now.split('/')[0] not in resting:
        print(f'The free builder stays on {now}: {want} was left {int((time.time() - left) / 60)} minutes ago')
        return
    existing = {a['name']: a for a in call('GET', f'/companies/{COMPANY}/agents')}
    bots.put(next(b for b in bots.BOTS if b['name'] == bots.BUILDER), existing, existing.get(bots.LEAD or '', {}).get('id'))
    with open(SWITCHES, 'a') as f:
        f.write(f"{time.strftime('%Y-%m-%d %H:%M')} the free builder moved from {now} to {want}\n")
    if now:
        note_left(now)
    # Only his next runs: a live run moves itself in free-runner.py, keeping its session.
    print(f'The free builder moves from {now} to {want}')


def rerun(agent, run):
    """Starts a stopped run's job again where the bot runs now. The engine will not retry a run stopped
    partway (only one that failed), so a run that holds a job is woken for that job instead: otherwise that refusal leaves
    the free builder's jobs waiting all night after a model change."""
    body = ({'reason': 'issue_assigned', 'payload': {'issueId': run['issueId']}} if run.get('issueId')
            else {'failedRunId': run['id'], 'reason': 'retry_failed_run'})
    call('POST', f"/agents/{agent['id']}/wakeup", body)


def checker_model(bots, job):
    """The best strong free model for a check: of another family than the build's where one answers."""
    built = (re.findall(r'built-on: (\S+) -->', job.get('description') or '') or [None])[0]
    family = bots.free_family(built) if built and built != 'None' else None
    # Not on NVIDIA while the free builder is, where another answers: its requests a minute are one shared count.
    try:
        fred_on = set(json.load(open(botyard_home.state('free-busy.json'))).values())
    except (OSError, ValueError):
        fred_on = set()
    if any(m.startswith('nvidia/') for m in fred_on):
        aside = bots.free_aside()
        other = [m for m, f, t in bots.free_list() if t == 'strong' and m not in aside and not m.startswith('nvidia/')]
        pick = next((m for m in other if bots.free_family(m) != family), None) or next(iter(other), None)
        if pick:
            return pick
    return bots.free_model('strong', not_family=family) or bots.free_model('strong')


# ── a check goes to the AI that answers now ─────────────────────────────────────────
# A checker whose file lists lanes ("fallbacks" marked "for": "checks") never lets a check wait on busy free models:
# free ones first, then each lane in the order the file gives, and the lane on Claude only when every other is out.
# The pick is made when the check is opened (check_engine) and again by route_checks for a check that waits.
CHECK_WAIT = int(os.environ.get('BOTYARD_CHECK_WAIT') or 4 * 60)
CHECK_REST = botyard_home.state('check-rest.json')
CHECK_REST_FOR = 30 * 60
READY_FOR = 5 * 60
READY_CACHE = botyard_home.state('check-ready.json')
ENGINE_FAMILY = {'codex': 'openai', 'gemini': 'google', 'claude': 'anthropic'}
MARK_ENGINES = re.compile(r'check-engines: ([a-z,]+)')
MARK_BUILT_BY = re.compile(r'built-by: ([a-z]+)')


def runner():
    spec = importlib.util.spec_from_file_location('free_runner', f'{HERE}/free-runner.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def pick_engine(order, ready, builder_family=None, waited=0, budget=CHECK_WAIT, never=(), free_family=None):
    """Which AI takes a check, from `order` (the checker's own AI first, then its lanes) and `ready` (the AIs that
    answer now: the free model to use for 'free', True for the others). Returns {'ai', 'model', 'sameFamily', 'why'},
    or None when nothing answers.
    - A free model that is not answering, or a check that has waited `budget` seconds for one, moves down the order.
    - A family other than the builder's is taken where one answers (a Codex build's check goes to Gemini).
    - Claude takes a check only when no other AI answers at all: it is the last resort.
    - Never an AI in `never` (a project that may not use Claude, say)."""
    family = lambda ai: (free_family(ready[ai]) if ai == 'free' and free_family and ready.get(ai) else ENGINE_FAMILY.get(ai, ai))
    chain = [ai for ai in order if ai not in never and ready.get(ai)]
    patient = [ai for ai in chain if not (ai == 'free' and waited >= budget)]
    pool = [ai for ai in patient if ai != 'claude'] or [ai for ai in patient if ai == 'claude']
    why = ''
    if not pool and chain:   # nothing else answers: a free model that was passed over is still better than none
        pool, why = chain, 'nothing else answers'
    if not pool:
        return None
    other = [ai for ai in pool if builder_family is None or family(ai) != builder_family]
    ai = (other or pool)[0]
    if not why and ai != order[0]:
        why = ('the free models are busy or resting' if not ready.get(order[0]) or waited >= budget else 'a different family than the build')
    return {'ai': ai, 'model': ready[ai] if ai == 'free' else None, 'sameFamily': builder_family is not None and family(ai) == builder_family,
            'why': why}


def _read(path):
    try:
        with open(path) as f:
            got = json.load(f)
        return got if isinstance(got, dict) else {}
    except (OSError, ValueError):
        return {}


def engines_resting(now=None):
    now = now or time.time()
    return {ai: t for ai, t in _read(CHECK_REST).items() if isinstance(t, (int, float)) and t > now}


def rest_engine(ai, seconds=CHECK_REST_FOR, now=None):
    """A lane whose check was refused for its limit rests, and checks go to the next one meanwhile."""
    now = now or time.time()
    got = engines_resting(now)
    got[ai] = now + seconds
    with open(CHECK_REST, 'w') as f:
        json.dump(got, f)


def _cached(key, fn, now=None, ttl=READY_FOR):
    now = now or time.time()
    kept = _read(READY_CACHE)
    row = kept.get(key)
    if isinstance(row, dict) and now - row.get('at', 0) < ttl:
        return bool(row.get('ok'))
    ok = bool(fn())
    kept[key] = {'at': now, 'ok': ok}
    try:
        with open(READY_CACHE, 'w') as f:
            json.dump(kept, f)
    except OSError:
        pass
    return ok


def engines_ready(bots, build_family=None, have=None, now=None):
    """{ai: model or True} for the AIs that answer now. `have` are the AIs whose lane agent exists. Free: the best
    strong model of another family than the build's whose provider is not resting after a 429 and that is not set
    aside; Codex: it has not moved the thinkers off itself and is signed in; Gemini: signed in and with room;
    Claude: signed in. Each lane also rests after a refusal (rest_engine)."""
    now = now or time.time()
    out = {}
    rested = runner().resting(now)
    aside = bots.free_aside()
    rows = [(m, f) for m, f, t in bots.free_list() if t == 'strong' and m not in aside and m.split('/')[0] not in rested]
    pick = next((m for m, f in rows if f != build_family), None) or next((m for m, _ in rows), None)
    if pick:
        out['free'] = pick
    off = engines_resting(now)
    for ai in ('codex', 'gemini', 'claude'):
        if have is not None and ai not in have or ai in off or not bots.signed_in(ai):
            continue
        if ai == 'codex' and _read(THINKER).get('on', 'codex') != 'codex':
            continue
        if ai == 'gemini' and not (_cached('gemini', gemini_ready, now) and antigravity_has_room()):
            continue
        out[ai] = True
    return out


def check_engine(bots, order, build_family=None, builder_ai=None, waited=0, never=(), have=None):
    """The AI for a check right now: pick_engine over what answers. The builder's own AI counts as its family."""
    ready = engines_ready(bots, build_family, have)
    family = build_family or (ENGINE_FAMILY.get(builder_ai) if builder_ai and builder_ai != 'free' else None)
    return pick_engine(order, ready, family, waited, never=never, free_family=bots.free_family)


def checker_never(spec, project):
    """The AIs a project's checks may not use: a project in the checker's "freeOnly" list takes free models alone.
    The list may be a table instead, {project: [the AIs it may use besides free]}, for a project that stays off some
    paid AIs but not all of them."""
    free_only = spec.get('freeOnly') or []
    if project not in free_only:
        return ()
    may = free_only.get(project) or [] if isinstance(free_only, dict) else []
    return tuple(ai for ai in ('codex', 'gemini', 'claude') if ai not in may)


def never_for(text, spec, project):
    """The AIs this check may not go to. A check that carries its own list (`<!-- check-engines: gemini -->`) goes to
    those alone, free models included: the list was written for this one check (a check only a model that reads
    pictures can make, say), so it comes before its project's rule. A check without a list keeps the project's rule."""
    allowed = [ai for ai in (MARK_ENGINES.findall(text or '') or [''])[0].split(',') if ai]
    if allowed:
        return tuple(ai for ai in ('free', 'codex', 'gemini', 'claude') if ai not in allowed)
    return tuple(checker_never(spec, project))


def whole_text(call, job):
    """A check's whole description. The job list cuts a description (descriptionTruncated) and the marks this script
    reads (check-engines, built-by, built-on) are its last lines, so a cut one is read from the job's own page."""
    text = job.get('description') or ''
    if not job.get('descriptionTruncated'):
        return text
    try:
        page = call('GET', f"/issues/{job['id']}")
    except (urllib.error.URLError, OSError, ValueError):
        return text
    return (page.get('description') if isinstance(page, dict) else None) or text


def lanes_of(agents, spec_name, lanes):
    """{ai: agent} for the checker's lane agents that exist."""
    import crew_set
    by_name = {a['name']: a for a in agents}
    return {ai: by_name[crew_set.lane_name(spec_name, ai)] for ai in lanes if crew_set.lane_name(spec_name, ai) in by_name}


# A check job: the review script's "Check NGE-1: ..." and a track's check step, "<the work> · Check" or "· Check (round 2)".
CHECK_STEP = re.compile(r' · Check( \(round \d+\))?$')


def is_check(title):
    title = title or ''
    return title.startswith('Check ') or bool(CHECK_STEP.search(title))


CHECK_STALLED = 20 * 60     # a check in progress with no run and no live wait for this long is not being worked
WAITS = botyard_home.state('waits.json')


def waiting_jobs(path=None):
    """The ids of the jobs that wait for a heavy job's done file (botyard-wait): those are being worked."""
    try:
        with open(path or WAITS) as f:
            got = json.load(f)
    except (OSError, ValueError):
        return set()
    rows = got if isinstance(got, list) else list(got.values()) if isinstance(got, dict) else []
    return {w.get('issueId') for w in rows if isinstance(w, dict)}


def failed_at(call, job, now=None, waiting=()):
    """When this check in progress stopped being worked (epoch seconds), else None. Its newest run failed: at once.
    Its newest run ended without closing it and it registered no wait: after CHECK_STALLED (a check can run many times on free models, each run ending
    "succeeded" with no verdict). No run at all: not ours to judge."""
    now = now or time.time()
    try:
        runs = call('GET', f"/issues/{job['id']}/runs") or []
    except (urllib.error.URLError, ValueError):
        return None
    newest = max(runs, key=lambda r: r.get('createdAt') or '', default=None)
    if not newest or newest.get('status') in ('running', 'queued'):
        return None
    stamp = newest.get('finishedAt') or newest.get('createdAt') or ''
    try:
        ended = datetime.fromisoformat(stamp.replace('Z', '+00:00')).timestamp()
    except ValueError:
        return None
    if newest.get('status') == 'failed':
        return ended
    return ended if job.get('id') not in waiting and now - ended >= CHECK_STALLED else None


def check_moved_line(left, pick):
    """The one plain line on a check that moves to another AI: where it went and why."""
    why = {'nothing else answers': 'nothing else answers now', 'a different family than the build': 'it is of another family than the build'}.get(pick['why'], pick['why'])
    return (f"This check moved from {limit_ahead.name(left)} to {limit_ahead.name(pick['ai'])}" + (f' because {why}' if why else '')
            + ('. It is the same family as the build: no other answers now.' if pick['sameFamily'] else '.'))


def route_checks(call=call, now=None):
    """Checks that wait for the checker are moved down the order: a check on a free model that is busy or resting, or one
    that has waited CHECK_WAIT, goes to the first lane that answers, and a check that is waiting on a lane that is out
    moves on. A check waits when it has not started, or when its newest run failed. Only a check with no live run is
    touched. Returns the moves, as text."""
    now = now or time.time()
    bots = setup()
    files = bots.crew()
    slug = next(iter(files.with_role('checker')), None)
    if not slug:
        return []
    spec = files.spec(slug)
    lanes = files.check_lanes(slug)
    if not lanes:
        return []
    agents = call('GET', f'/companies/{COMPANY}/agents')
    main_agent = next((a for a in agents if a['name'] == spec['name']), None)
    found = lanes_of(agents, spec['name'], lanes)
    if not main_agent:
        return []
    ours = {main_agent['id']: 'free', **{a['id']: ai for ai, a in found.items()}}
    for ai, agent in found.items():
        newest = call('GET', f"/companies/{COMPANY}/heartbeat-runs?agentId={agent['id']}&limit=1")
        run = newest[0] if newest else None
        error = (run.get('error') or '').lower() if run else ''
        if run and run.get('status') == 'failed' and (run.get('errorCode') == 'provider_quota' or re.search(r'quota|usage limit|rate limit|429', error)):
            started = datetime.fromisoformat(run['createdAt'].replace('Z', '+00:00')).timestamp()
            if now - started < CHECK_REST_FOR:
                rest_engine(ai, now=now)
    rows = call('GET', f'/companies/{COMPANY}/projects')
    project_names = {p['id']: p['name'] for p in rows if isinstance(p, dict)} if isinstance(rows, list) else {}
    moves = []
    waiting_now = waiting_jobs()
    for agent_id, now_on in ours.items():
        waiting = [(job, None) for job in call('GET', f"/companies/{COMPANY}/issues?assigneeAgentId={agent_id}&status=todo")]
        # A check whose run started and then failed is in progress with no run: it waits for an AI as much as one that
        # never started, and was woken on the same failing free models for hours (while a stronger model still had room).
        for job in call('GET', f"/companies/{COMPANY}/issues?assigneeAgentId={agent_id}&status=in_progress") or []:
            if not job.get('executionRunId') and is_check(job.get('title')):
                failed = failed_at(call, job, now, waiting_now)
                if failed:
                    waiting.append((job, failed))
        for job, failed in waiting:
            if job.get('executionRunId') or not is_check(job.get('title')):
                continue
            made = datetime.fromisoformat((job.get('updatedAt') or job['createdAt']).replace('Z', '+00:00')).timestamp()
            # A run that failed on this AI has had its wait: the check moves down the order now, not after CHECK_WAIT more.
            waited = max(now - made, CHECK_WAIT) if failed else now - made
            text = whole_text(call, job)
            built_by = (MARK_BUILT_BY.findall(text) or [None])[0]
            built_on = (re.findall(r'built-on: (\S+) -->', text) or [None])[0]
            family = bots.free_family(built_on) if built_on and built_on != 'None' else None
            never = never_for(text, spec, project_names.get(job.get('projectId')))
            pick = check_engine(bots, files.check_order(slug), family, built_by, waited, never, have=set(found))
            order = files.check_order(slug)
            # Only down the order, so a check never flips back and forth; up again only when its lane is resting.
            if not pick or pick['ai'] == now_on or (order.index(pick['ai']) < order.index(now_on) and now_on not in engines_resting(now)):
                continue
            target = main_agent if pick['ai'] == 'free' else found[pick['ai']]
            body = {'assigneeAgentId': target['id']}
            if pick['ai'] == 'free':
                body['assigneeAdapterOverrides'] = {'adapterConfig': {'model': pick['model']}}
            call('PATCH', f"/issues/{job['id']}", body)
            call('POST', f"/issues/{job['id']}/comments", {'body': check_moved_line(now_on, pick) + MARK, 'wake': False})
            try:
                call('POST', f"/agents/{target['id']}/wakeup", {'reason': 'issue_assigned', 'payload': {'issueId': job['id']}})
            except urllib.error.HTTPError as err:
                print(f"could not wake {target['name']} for {job.get('identifier')}: {err.read()[:200].decode()}")
            line = f"the check {job.get('identifier')} moved from {now_on} to {pick['ai']} after {int(waited)} s{(': ' + pick['why']) if pick['why'] else ''}"
            with open(SWITCHES, 'a') as f:
                f.write(f"{time.strftime('%Y-%m-%d %H:%M')} {line}\n")
            moves.append(line)
            print(line)
    return moves


def keep_checker_going():
    """Each of the checker's live checks runs on the model its job names. One whose model stopped answering
    moves to the next strong model of another family than the build's, and runs again."""
    bots = setup()
    agent = next((a for a in call('GET', f'/companies/{COMPANY}/agents') if a['name'] == bots.CHECKER), None)
    if not agent:
        return
    # The checker on the runner switches models inside her run; cancelling it would only start her over.
    if (agent.get('adapterConfig') or {}).get('command', '').endswith('free-runner.py'):
        return
    for run in live_runs(agent):
        job = call('GET', f"/issues/{run['issueId']}") if run.get('issueId') else {}
        model = ((job.get('assigneeAdapterOverrides') or {}).get('adapterConfig') or {}).get('model')
        if not model or free_works(bots, model):
            continue
        if outage(bots, model):
            print('No free model answers: the connection is down, so none is set aside')
            return
        set_free_aside(bots, model, 'did not answer: its free limit, or the offer ended')
        want = checker_model(bots, job)
        if not want:
            print(f"Every strong free model is out: the checker's check {job.get('identifier')} waits")
            continue
        call('PATCH', f"/issues/{job['id']}", {'assigneeAdapterOverrides': {'adapterConfig': {'model': want}}})
        call('POST', f"/heartbeat-runs/{run['id']}/cancel", {})
        try:
            rerun(agent, run)
        except urllib.error.HTTPError as err:
            print(f"could not rerun the checker's check {job.get('identifier')}: {err.read()[:200].decode()}")
        with open(SWITCHES, 'a') as f:
            f.write(f"{time.strftime('%Y-%m-%d %H:%M')} the checker's check {job.get('identifier')} moved from {model} to {want}\n")
        print(f"the checker's check {job.get('identifier')} moves from {model} to {want}")


WOKEN = botyard_home.state('free-woken.json')


def pick_up_stranded():
    """A free bot's job left in progress with no run is woken again, at most every half hour per job, so
    one that ends at once does not loop. Nothing else wakes it. One that waits for its own heavy job
    (botyard-wait) is left to that wait."""
    bots = setup()
    if not bots.free_model('any'):
        return
    try:
        woken = json.load(open(WOKEN))
    except (OSError, ValueError):
        woken = {}
    waiting = waiting_jobs()
    for agent in call('GET', f'/companies/{COMPANY}/agents'):
        # Every free-model bot, not a list of names: a researcher's job would otherwise wait for ever.
        if agent.get('adapterType') != 'opencode_local' or agent.get('status') == 'paused' or live_runs(agent):
            continue
        jobs = call('GET', f"/companies/{COMPANY}/issues?assigneeAgentId={agent['id']}&status=in_progress")
        stranded = [j for j in jobs if not j.get('executionRunId') and j['id'] not in waiting and time.time() - woken.get(j['id'], 0) > 1800]
        if stranded:
            job = min(stranded, key=lambda j: j['updatedAt'])
            # A check names its own model: one set aside since would fail the new run at once.
            model = ((job.get('assigneeAdapterOverrides') or {}).get('adapterConfig') or {}).get('model')
            if model and model in bots.free_aside():
                want = checker_model(bots, job)
                if not want:
                    continue
                call('PATCH', f"/issues/{job['id']}", {'assigneeAdapterOverrides': {'adapterConfig': {'model': want}}})
                with open(SWITCHES, 'a') as f:
                    f.write(f"{time.strftime('%Y-%m-%d %H:%M')} the checker's check {job.get('identifier')} moved from {model} to {want}\n")
            rerun(agent, {'issueId': job['id']})
            woken[job['id']] = time.time()
            print(f"woke {agent['name']} for {job['identifier']}")
    with open(WOKEN, 'w') as f:
        json.dump(woken, f)


# ── a bot moves to its backup before its limit runs out ─────────────────────────────
MOVES = botyard_home.state('limit-moves.json')
PAID = ('claude', 'codex', 'gemini')
MARK = '\n\n<!-- botyard-script: fallback -->'


def usage_module():
    spec = importlib.util.spec_from_file_location('usage', f'{HERE}/usage.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def gemini_room(now=None):
    """(has room, until when it has none): Antigravity says only which of its models are used up, and until when."""
    now = time.time() if now is None else now
    noted = read_json(USED_UP)
    noted = noted if isinstance(noted, dict) else {}
    has = any(noted.get(model, 0) <= now for model in ANTIGRAVITY)
    return has, (None if has else min(noted.get(model, 0) for model in ANTIGRAVITY))


def note_jobs(call, agent, text):
    """One plain line on each open job of the bot, so the job's timeline says why it moved. Nobody is woken by it."""
    done = 0
    for status in ('in_progress', 'todo'):
        for job in call('GET', f"/companies/{COMPANY}/issues?assigneeAgentId={agent['id']}&status={status}") or []:
            call('POST', f"/issues/{job['id']}/comments", {'body': text + MARK, 'wake': False})
            done += 1
    return done


def iso(stamp):
    return datetime.fromtimestamp(stamp, tz=__import__('datetime').timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ') if stamp else None


def move_ahead(call=call, now=None, dry=False, readings=None, totals=True):
    """Each bot on a paid AI runs on the first AI of its chain that is likely to cover its next run (limit_ahead.py).
    A move rewrites the bot through setup-bots.py and notes each open job; a wait is written on the bot
    (metadata.limitWait), which the engine holds its runs on. Returns what it did (or, dry, would do), as lines."""
    now = time.time() if now is None else now
    bots = setup()
    files = bots.crew()
    readings = usage_module().windows() if readings is None else readings
    agents = call('GET', f'/companies/{COMPANY}/agents')
    by_name = {a['name']: a for a in agents}
    moves = read_json(MOVES)
    moves = moves if isinstance(moves, dict) else {}
    kept = {}

    def runs_of(agent):
        if agent['id'] not in kept:
            kept[agent['id']] = call('GET', f"/companies/{COMPANY}/heartbeat-runs?agentId={agent['id']}&limit=40") or []
        return kept[agent['id']]
    every = {}
    for agent in agents:
        if agent.get('adapterType') in ('claude_local', 'codex_local', 'gemini_local'):
            for run in runs_of(agent):
                every.setdefault(limit_ahead.ai_of_run(run, agent['adapterType']), []).append(run)
    adapters = {a['id']: a.get('adapterType') or '' for a in agents}
    sums = {}

    def totals_for(ai):
        """What every run on `ai` used between two times, from the engine's cost totals (asked once per span)."""
        def total(start, end):
            key = (int(start), int(end))
            if key not in sums:
                rows = call('GET', f"/companies/{COMPANY}/costs/by-agent-model?from={iso(start)}&to={iso(end)}") or []
                sums[key] = rows if isinstance(rows, list) else []
            return sum(limit_ahead.weight_of_total(ai, r) for r in sums[key]
                       if limit_ahead.ai_of_run({'usageJson': {'model': r.get('model')}}, adapters.get(r.get('agentId'), '')) == ai)
        return total
    lines = []
    for slug in files.slugs():
        spec = files.spec(slug)
        agent = by_name.get(spec['name'])
        if spec['ai'] not in PAID or not agent or agent.get('status') in ('paused', 'terminated'):
            continue
        chain = files.chain(slug)
        current = bots.ai_now(slug)
        entry = moves.get(spec['name']) if isinstance(moves.get(spec['name']), dict) else {}
        if current != chain[0] and not entry:
            continue   # moved by the Codex switch below, which brings it back itself
        mine = runs_of(agent)
        states = {}
        for ai in chain:
            if ai == 'gemini':
                states[ai] = limit_ahead.ai_state(ai, None, room=gemini_room(now), signed_in=bots.signed_in(ai), now=now)
            elif ai == 'free':
                states[ai] = {'covers': bool(bots.free_open('any')), 'until': None, 'why': 'no free model answers'}
            else:
                states[ai] = limit_ahead.ai_state(ai, readings.get(ai), every.get(ai, []),
                                                  [r for r in mine if limit_ahead.ai_of_run(r, agent['adapterType']) == ai],
                                                  now, signed_in=bots.signed_in(ai), totals=totals_for(ai) if totals else None)
        got = limit_ahead.plan(chain, states, now, on=current)
        target, wait = current, None
        if 'wait' in got:
            wait = {'until': iso(got['wait']), 'why': limit_ahead.wait_line(got['ai'], got['wait'], now), 'ai': got['ai'], 'kind': 'wait'}
        elif 'out' in got:
            until = got.get('out')
            wait = {'until': iso(until), 'ai': chain[0], 'kind': 'out',
                    'why': f"{got.get('why') or limit_ahead.name(chain[0]) + ' is out of its limit'} and no backup has room, so its runs wait"
                           + (f' until {limit_ahead.when(until, now)}' if until else ' until it resets')}
        if 'ai' in got and 'wait' not in got:
            target = limit_ahead.settle(chain, current, got['ai'], entry.get('until'), now)
        if target != current:
            if target == chain[0]:
                text, new = limit_ahead.back_line(chain[0]), None
            else:
                left = current if not states.get(current, {}).get('covers', True) else chain[0]
                until = states.get(left, {}).get('until') or states.get(chain[0], {}).get('until')
                text = limit_ahead.moved_line(left, target, until, now, too=left != chain[0])
                new = {'on': target, 'from': chain[0], 'until': until, 'why': text, 'at': int(now)}
            lines.append(f"{spec['name']}: {text}")
            if not dry:
                # Before the move is written down: a bot that cannot be set up again is not noted as moved.
                bots.record_ready()
                if new:
                    moves[spec['name']] = new
                else:
                    moves.pop(spec['name'], None)
                with open(MOVES, 'w') as f:
                    json.dump(moves, f, indent=1)
                existing = {a['name']: a for a in call('GET', f'/companies/{COMPANY}/agents')}
                bots.put(bots.build(slug), existing, existing.get(bots.LEAD or '', {}).get('id'))
                note_jobs(call, agent, text)
                with open(SWITCHES, 'a') as f:
                    f.write(f"{time.strftime('%Y-%m-%d %H:%M')} {spec['name']}: {text}\n")
        had = (agent.get('metadata') or {}).get('limitWait') or None
        if (had or {}).get('until') != (wait or {}).get('until') or (had or {}).get('why') != (wait or {}).get('why'):
            if wait:
                lines.append(f"{spec['name']}: {wait['why']}")
            elif had:
                lines.append(f"{spec['name']}: runs again, {limit_ahead.name(had.get('ai'))} has room")
            if not dry:
                call('PATCH', f"/agents/{agent['id']}", {'metadata': {'limitWait': wait}})
    for line in lines:
        print(('would: ' if dry else '') + line)
    return lines


def codex_back():
    """When Codex should have room again, from its own readings of its windows."""
    spec = importlib.util.spec_from_file_location('usage', f'{HERE}/usage.py')
    usage = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(usage)
    reading = usage.codex() or {}
    full = [reading.get(resets) for share, resets in (('shortWindow', 'shortResets'), ('week', 'resets'))
            if (reading.get(share) or 0) >= FULL and reading.get(resets)]
    return max(full) if full else int(time.time()) + RETRY_AFTER


def gemini_ready():
    """agy lists its models only when it is signed in, and the listing costs no requests."""
    try:
        listing = subprocess.run([AGY, 'models'], capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return 'sign in' not in (listing.stdout + listing.stderr).lower() and 'gemini' in listing.stdout.lower()


def antigravity_has_room():
    try:
        noted = json.load(open(USED_UP))
    except (OSError, ValueError):
        return True
    return any(noted.get(model, 0) <= time.time() for model in ANTIGRAVITY)


def refused(agents, since, on):
    """Each thinking bot's newest run, if the engine it is on now refused it for its limit after the last move."""
    runs = {}
    for agent in agents:
        if agent.get('adapterType') != on:
            continue
        newest = call('GET', f"/companies/{COMPANY}/heartbeat-runs?agentId={agent['id']}&limit=1")
        run = newest[0] if newest else None
        # The engine books a run a paid AI refused for its limit as provider_quota (studio/server/engine/limit-refusal.mjs).
        out = run and (run.get('errorCode') == 'provider_quota'
                       or (on != 'codex_local' and 'quota reached' in (run.get('error') or '').lower()))
        if (run and run.get('status') == 'failed' and out
                and datetime.fromisoformat(run['createdAt'].replace('Z', '+00:00')).timestamp() > since):
            runs[agent['name']] = (agent, run)
    return runs


def move(to, back=None, on_claude_now=()):
    args = ([sys.executable, '-I', f'{HERE}/setup-bots.py', '--think-on', to] + (['--back', str(back)] if back else [])
            + (['--on-claude', ','.join(sorted(on_claude_now))] if on_claude_now else []))
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL)
    # The weekly crew review counts these.
    with open(SWITCHES, 'a') as f:
        where = 'Codex' if to == 'codex' else 'Antigravity' + (f", on cheap Claude: {', '.join(sorted(on_claude_now))}" if on_claude_now else '')
        f.write(f"{time.strftime('%Y-%m-%d %H:%M')} moved to {where}\n")


def retry(runs):
    # The engine takes an exact retry of a failed run only with this reason and nothing else changed. The job is named:
    # a wake without one is skipped, and with it the wake the engine left for the limit's reset is the one that goes
    # (the bot is on another AI now, so it is no longer held).
    for name, (agent, run) in runs.items():
        try:
            call('POST', f"/agents/{agent['id']}/wakeup", {'failedRunId': run['id'], 'reason': 'retry_failed_run', 'issueId': run.get('issueId')})
            print('retried', name)
        except urllib.error.HTTPError as err:
            print(f'could not retry {name}: {err.read()[:200].decode()}')


def main():
    if '--dry-run' in sys.argv:
        # What the early move would do now, from the real readings: nothing is written, moved or noted.
        if not move_ahead(dry=True):
            print('Nothing to move: every paid bot has room for its next run')
        return
    try:
        move_ahead()
    except (urllib.error.URLError, ValueError, TypeError, KeyError, OSError, subprocess.SubprocessError) as err:
        print('Could not move the paid bots ahead of their limits:', err)
    try:
        state = json.load(open(THINKER))
    except (OSError, ValueError):
        state = {}
    on, moved = state.get('on', 'codex'), state.get('moved', 0)
    # Keys pasted in Botyard reach OpenCode as the variables it reads; with none, its own free models still work.
    os.environ.update(botyard_home.key_env())
    try:
        if not setup().OPENCODE:
            raise FileNotFoundError(botyard_home.INSTALL['opencode'])
        openrouter_day_limit()
        keep_free_builder_going()
        keep_checker_going()
        try:
            route_checks()
        except (urllib.error.URLError, ValueError, TypeError, OSError) as err:
            print('Could not route the checker\'s checks:', err)
        pick_up_stranded()
        count_free_work()
        try_resting()
    except (urllib.error.HTTPError, subprocess.SubprocessError, KeyError, StopIteration, FileNotFoundError) as err:
        print('Could not check the free bots:', err)
    agents = [a for a in call('GET', f'/companies/{COMPANY}/agents') if a.get('adapterType') in THINKERS]
    if on == 'codex':
        runs = refused(agents, max(moved, time.time() - RECENT), 'codex_local')
        if not runs:
            return
        if not gemini_ready() and not setup().ALWAYS_CLAUDE:
            print('Codex is out of its limit, but Gemini is not signed in, so the bots wait for Codex')
            return
        back = codex_back()
        move('gemini', back)
        print('Codex is out of its limit: the bots think on Gemini until', time.strftime('%a %H:%M', time.localtime(back)))
        for agent, _run in runs.values():
            note_jobs(call, agent, f'Codex ran out of its limit, so this job moved to Gemini until {limit_ahead.when(back)}.')
        retry(runs)
    elif time.time() < (state.get('back') or 0):
        # Every Antigravity model can run out too. Then that bot thinks on cheap Claude, as the owner
        # allowed, until Antigravity has room again or Codex resets.
        on_claude_now = set(state.get('claude') or [])
        runs = refused(agents, moved, 'gemini_local')
        if runs:
            move('gemini', state['back'], on_claude_now | set(runs))
            print('Every Antigravity model is out for', ', '.join(runs), '- they think on cheap Claude for now')
            retry(runs)
        elif on_claude_now and antigravity_has_room():
            move('gemini', state['back'])
            print('Antigravity has room again: the bots on Claude move back to it')
    else:
        # Runs Antigravity refused for its own limit get another go on Codex.
        runs = refused(agents, moved, 'gemini_local')
        move('codex')
        print('Codex has reset: the bots think on Codex again')
        files = setup().crew()
        codex_bots = {files.spec(slug)['name'] for slug in files.slugs() if files.spec(slug)['ai'] == 'codex'}
        for agent in agents:
            if agent.get('name') in codex_bots:
                note_jobs(call, agent, limit_ahead.back_line('codex'))
        retry(runs)


if __name__ == '__main__':
    try:
        main()
    except (urllib.error.URLError, OSError) as err:
        print('The engine is not reachable:', err)
