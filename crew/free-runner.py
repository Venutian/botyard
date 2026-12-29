#!/usr/bin/env python3
"""The free builder's OpenCode: when his free model runs out mid-job, he carries on in the same session
on the next free model, inside the same run. No AI of its own.

Free models run out often and without an error: over its limit OpenCode just goes quiet. Before this,
fallback.py stopped the run and the engine started a new one, which began with no memory of the job and
spent 10 to 15 minutes reading it all again. Here, a run quiet
for QUIET seconds asks its model for one word. A model that answers is busy (a long build or test), so
the run goes on. One that does not is set aside for an hour, and OpenCode is started again with
--session on the best free model that answers, told to continue where it stopped. When a model of
another family does not answer either, the connection is down, and the run waits instead.

Free limits are counted per model, so the free builder's runs at once each take a different model, of another family
where one answers: two jobs on one model can run a model out of its limit in half an hour. Each run
claims its model in free-busy.json, which every other run reads before it picks.

A model can also go round in circles: the same command with the same arguments, again and again, with
nothing changed in the worktree between. That is never a new question, only a run that burns its free
limit. Loops counts each tool call against the files as they stood (OpenCode's snapshot at each step):
the fifth identical call with nothing changed stops the run, which goes on once, in the same session, on
a model of another family told what it was repeating. A second loop ends the run. Re-running a test after
an edit is a new snapshot, so it never counts.

A model can also wait inside its run: a poll for a done file with a sleep in it. A wait is measured by
what the command says (waits.py), so one whose number changes each time is counted too. A wait with no
end, one long wait, or more waiting than a run's budget stops the run the same way, and it goes on once
told how to wait without spending a run (start the job detached, botyard-wait, end the run).

A checker runs here too. She does not judge a build on the model family that made it: every pick takes
another family first, a lighter model of another family before a strong one of the same. When no other
family answers at all, the check still runs, and says so on its own job (SAME-FAMILY CHECK), so the
pipeline tells the lead it was not an independent check.

The engine runs it as the free builder's command with OpenCode's own arguments and the prompt on stdin.
"""
import atexit
import collections
import fcntl
import importlib.util
import json
import os
import queue
import signal
import subprocess
import sys
import threading
import time
import re
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import botyard_home  # noqa: E402
import safe_git  # noqa: E402
import free_checks  # noqa: E402
import git_identity  # noqa: E402  (imported directly: tests stub load())
import guards  # noqa: E402
import waits  # noqa: E402

HERE = os.path.dirname(os.path.realpath(__file__))
QUIET = 240
MOST_SWITCHES = 8
BUSY = botyard_home.state('free-busy.json')
# A provider that answers 429 ("Too Many Requests", "usage limit reached") rests here for REST_FOR seconds: every run
# picks another provider's model meanwhile, instead of each run waiting out the same provider in turn.
RESTING = botyard_home.state('free-rest.json')
REST_FOR = 600
# The same call with nothing changed: this many is a loop.
REPEATS = 5
# How old the kept listing of the tool's models may be before a run asks the tool again.
LIST_AGAIN = 6 * 3600
WAITED = ('You were waiting inside your run ({call}): {why}')
PAYLOAD = ('You put something into your session that must not be there ({call}): {why} Carry on without it: check it '
           'by name and size, or run a script that prints only what you need.')
# How often the run looks for a foreground command that has gone past guards.FOREGROUND_MAX.
LOOK_EVERY = 15
SAME_FAMILY = 'SAME-FAMILY CHECK:'
# STANDARDS.md rule 22: a run whose limit is over LONG_RUN minutes is told at NOTICE_AT of it to write its state
# and finish its step, so a stop at the time limit loses nothing. The limit comes from the bot's own file
# (crew_set.py sets BOTYARD_RUN_MINUTES); the runner cannot see the engine's clock.
LONG_RUN = 45
NOTICE_AT = 0.8
# The notice waits for the end of a step (OpenCode's step_finish) but not longer than this many seconds.
NOTICE_WAIT = 120
NOTICE = ('You are at {used} of the {limit} minutes this run is allowed, and it is stopped at the limit. Write your '
          'state now: add your checkpoint to your ledger as your rules say (what is done, what is next, in one '
          'line), finish the step you are on, and do not start a new large one. The next run carries on from that '
          'checkpoint.')
LOOPED = ('You were going round in circles: you ran {call} {times} times with nothing in the worktree changing '
          'between. Stop repeating it. Read what it returned, decide what that means, and take a different next '
          'step; if you are blocked, say what blocks you and end the task with OUTCOME: NOT MET and why.')
CONTINUE = ('The free model you were running on ran out partway through this task, so you are now on another '
            'model in the same session. Carry on from exactly where you stopped: check what is already done in '
            'the worktree (git status, the last files you changed) instead of starting over.')
# A run that ends as done (exit 0) while its job is still open is woken again and again for nothing: on one build a
# free model ended seven runs in a row with "the work is already complete" and never closed the job, so it stood still
# until the lead was told. Such a run is told once, in the same session, to close the job or carry on.
LEFT_OPEN = ('You stopped, but your job is still open: a job only ends when its status changes, and a run that stops '
             'with it open is woken again for nothing. If the work is done, close it now with job-update.sh --status done '
             'and your report, its last lines OUTCOME, CHANGE and COMMIT naming your newest commit. If it is not done, '
             'carry on. If you cannot finish it, close it with --status blocked and say exactly what you need.')
OPEN_STATES = ('backlog', 'todo', 'in_progress')
# A run that ends without one tool call did none of its work: every job is read, done and closed through tools. On
# Runs of one scout on one free model once wrote only "grant me read access" (the files were readable): the
# resumed session kept repeating an old refusal. Such a model is set aside for NO_TOOLS_FOR and the job starts again
# once on another model in a new session, so nothing the old session believed comes with it.
NO_TOOLS_FOR = 86400


class Loops:
    """Counts identical tool calls against the worktree as it stood. feed() takes OpenCode's JSON events
    one at a time and returns a short description of the call once it has repeated too often."""

    def __init__(self):
        self.snapshot = ''
        self.seen = collections.Counter()
        self.waited = 0
        # What the model is told when feed() stops the run for something that is not a circle.
        self.prompt = None
        # Tool calls seen this start, whatever they returned.
        self.tools = 0

    def feed(self, event):
        part = event.get('part') or {}
        if event.get('type') == 'step_start':
            self.snapshot = part.get('snapshot') or self.snapshot
            return None
        if event.get('type') != 'tool_use':
            return None
        state = part.get('state') or {}
        if state.get('status') not in (None, 'completed', 'error'):
            return None
        self.tools += 1
        tool, given = part.get('tool') or '?', state.get('input') or {}
        key = (tool, json.dumps(given, sort_keys=True), self.snapshot)
        self.seen[key] += 1
        command = str(given.get('command') or '')
        shown = command or json.dumps(given)[:120]
        # STANDARDS.md rule 14: a binary or a huge file read whole, or an output past the cap. It has already
        # run (OpenCode reports a call when it ends), so the run stops here, in the same session, told why.
        big = guards.unreadable(tool, given, os.getcwd())
        if not big and len(str(state.get('output') or '')) > guards.OUTPUT_MAX:
            big = f'its output was {len(str(state["output"])):,} characters, over the {guards.OUTPUT_MAX:,} a tool result may have.'
        if big:
            self.prompt = PAYLOAD.format(call=f'{tool} `{shown[:120]}`', why=big)
            return f'{tool} `{shown[:160]}`', big
        # A wait is judged by what it says, so a poll with a new number each time is seen too. It has
        # already run by now: what it waited is counted, and the one past the rule stops the run.
        why, added = waits.judge(command, self.waited)
        if why:
            self.prompt = WAITED.format(call=f'{tool} `{shown[:160]}`', why=why)
            return f'{tool} `{shown[:160]}`', why
        self.waited += added
        if self.seen[key] < REPEATS:
            return None
        return f'{tool} `{shown[:160]}`', self.seen[key]


def pause(seconds):
    time.sleep(seconds)


def clock():
    return time.time()


def run_minutes(env=None):
    """The run's time limit in minutes from the bot's file, or 0 when it is not told."""
    try:
        return int((env if env is not None else os.environ).get('BOTYARD_RUN_MINUTES') or 0)
    except ValueError:
        return 0


def notice_due(started, minutes, now, noticed, step_ended, since=None):
    """True when a run that may last over LONG_RUN minutes has used NOTICE_AT of its limit and has not yet been
    told: at a step's end, or NOTICE_WAIT seconds after the point if no step ends by then."""
    if noticed or minutes <= LONG_RUN:
        return False
    point = started + minutes * 60 * NOTICE_AT
    return now >= point and (step_ended or now >= point + NOTICE_WAIT)


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, f'{HERE}/{file}')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# What a provider says when a model will never serve this PC: blocked in the owner's region, or gone from
# the offer. Runs kept switching to such models (403, not in this region; no longer offered) while a failed model was
# only set aside for an hour; each switch sent the whole session, hundreds of thousands of tokens, to a model that could
# only refuse it.
GONE = ('not available in your region', 'model is unavailable', 'model not found', 'unknown model',
        'no endpoints found', 'not a valid model', 'model does not exist', 'modelnotfound', 'model_not_found')
GONE_FOR = 30 * 86400
# The provider refuses this yard's key or its free use as a whole: the key is paused, wrong or missing, or free calls ended.
# Ten minutes later the answer is the same, and every run asked again (one of its few asks, for a certain no), so all its
# models rest CLOSED_FOR; then one ask finds out whether the owner has put it right.
KEY_REFUSED = ('api key is paused', 'access disabled', 'missing api key', 'invalid api key', 'incorrect api key',
               'authentication token is invalid')
CLOSED = KEY_REFUSED + ('free requests are off', 'there is no prepaid balance', 'balance is too low')
CLOSED_FOR = 6 * 3600
# A provider's own daily cap on free use: every model of that provider is out until its day resets.
PER_DAY = ('free-models-per-day', 'per day', 'daily limit', 'daily')
# STANDARDS.md rule 22: "quota" alone may be one model's; with one of these it speaks for the whole provider.
WIDE = ('every model', 'all models', 'all free models', 'provider', 'account', 'free tier', 'free-tier')
BUSY_WORDS = ('too many requests', '429', 'rate limit', 'overloaded')
# A prompt that outgrew the model's context window: the model cannot take the work, so the run hands
# over to a model that can (same session), instead of failing the run.
CONTEXT = ('context length', 'context window', 'context limit', 'maximum context length', 'prompt is too long', 'token count exceeds', 'exceeds the context', 'too many tokens')

# A session that grows past CONTEXT_HANDOVER tokens hands over to a fresh one at the end of a step, before the model's
# window fills (runs die on "exceeds the model maximum context length", and every token spent on them is lost). The size is OpenCode's own count of the last step (part.tokens.total), which is the whole
# context sent. CONTEXT_HANDOVER_FOR moves the point for a free model whose window is known to be smaller than 262144.
CONTEXT_HANDOVER = 200000
CONTEXT_HANDOVER_FOR = {}
# The session is asked once for its state before it is left; an answer that takes longer than this is not waited for.
STATE_WAIT = 180
ASK_STATE = ('This session is near the end of its context window ({size:,} of about 262,144 tokens), so the work goes '
             'on in a new session that knows nothing of this one. Do not call any tool. Answer now in under 200 words of '
             'plain text with three parts. DONE: what is finished (and committed, with the commit). LEFT: what is still '
             'to do, in order, starting with the very next step. FILES: the files you changed.')
RESUME = ('That is the state a previous session on this task wrote when its context filled; you go on from it in a new '
          'session. Check it against the worktree (git status, git log) before you trust it, then carry on from where '
          'it stopped: do not start the task again from the top. The task as it was first given:\n\n{task}')
CONTEXT_FRESH = ('A previous session on this task ran out of context before it could write its state, so you go on in a '
                 'new session. Look at git status, git log and the job\'s comments to see what is already done, then '
                 'carry on from there: do not start again from the top. The task as it was first given:\n\n{task}')


# Providers whose daily caps are one model's each (free-limits.py PUBLISHED: OpenCode's longcat has its own 100
# requests a day), so a bare "per day" there sets that model aside and no other.
PER_MODEL_DAY = ('opencode/',)


def provider_wide(text, model=None):
    """True when an error names a cap on the whole provider (a day's count, a quota for every model), not one
    model: STANDARDS.md rule 22. Such a cap sets every model of that provider aside."""
    text = (text or '').lower()
    if 'free usage limit' in text:
        # OpenCode's own free allowance is for all its free models together, until its day turns over.
        return True
    if 'free-models-per-day' in text or any(w in text for w in WIDE) and any(w in text for w in ('quota',) + PER_DAY):
        return True
    if model and model.startswith(PER_MODEL_DAY):
        return False
    return any(w in text for w in PER_DAY)


# A model's own counted quota used up (Google: "Quota exceeded for metric: ...free_tier_requests, limit: 20, model: ..."),
# as against a provider-wide cap above or a per-minute rate. A short "retry in 33s" hint means a rate, which is
# back in seconds: only a quota without one is a day's count.
QUOTA_WORDS = ('quota exceeded', 'exceeded your current quota')
RATE_RETRY_SECONDS = 120


def model_quota(text):
    """True when an error says one model's counted quota is used up and it will not be back within a rate
    window. Which quota it is (the day's, the minute's) is only known by the retry hint, so a hint of two minutes or
    less is read as a rate and is not this."""
    text = (text or '').lower()
    if not any(w in text for w in QUOTA_WORDS):
        return False
    hint = re.search(r'retry in (\d+(?:\.\d+)?)\s*s\b', text)
    return not (hint and float(hint.group(1)) <= RATE_RETRY_SECONDS)


# What each asked model last said, so a one-word ask refused for a provider's daily cap is understood as
# one and sets the whole provider aside, instead of every model of it being asked in turn.
SAID = {}
# How an ask failed when the ask itself says: 'timeout' (no reply in time) or 'nostart' (OpenCode would not start).
HOW = {}


def closed(text):
    """True when the provider refuses the key or all free use, not this one ask (CLOSED)."""
    text = (text or '').lower()
    return any(w in text for w in CLOSED)


def said(model, got):
    """Why a model that was asked and did not answer is out: its words when they name a provider-wide cap or refusal."""
    if got == 'gone':
        return 'model is unavailable (asked before the switch)'
    text = SAID.get(model) or ''
    return text if closed(text) or provider_wide(text, model) or model_quota(text) else None


# What OpenCode logs when a provider refuses for its allowance. OpenCode then retries for minutes and prints nothing,
# so the ask is ended as soon as one of these is logged (otherwise a new yard's first hello waits half an hour on
# "Free usage limit reached" while every free model is asked in turn).
REFUSED_NOW = ('free usage limit', 'usage limit reached', 'insufficient balance', 'quota exceeded', 'rate limit exceeded')


# What each asked model did when it did not answer, kept as fields (not only as words) so the owner can be told which
# provider and model said what: SAID above keeps the raw tail for the set-aside decision, FAILED the shaped record,
# NEXT what was done about it.
FAILED = {}
NEXT = {}
ASK_SECONDS = 30

_SECRET = re.compile(
    r'(?i)\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,})\b'
    r'|(\bBearer\s+)[A-Za-z0-9._~+/-]{8,}=*'
    r'|(\b(?:authorization|x-api-key|api-key|proxy-authorization)["\']?\s*[:=]\s*["\']?)[^\r\n"\',}]*'
    r'|(\b(?:api[_-]?key|key|token|access_token)=)[^&\s"\']+')


def redact(text):
    """The words with every key, bearer token and authorization header value hidden (the same shapes the map hides in
    a run's log, plus header lines and key= values): this text is written to the run's log."""
    def hide(m):
        lead = m.group(1) or m.group(2) or m.group(3)
        return f'{lead}[hidden]' if lead else '[hidden]'
    return _SECRET.sub(hide, text or '')


def cut_words(text, most):
    """The text on one line, at most `most` characters, ended at a whole word."""
    text = ' '.join((text or '').split())
    if len(text) <= most:
        return text
    cut = text[:most - 1]
    if text[most - 1] != ' ' and ' ' in cut:
        cut = cut[:cut.rfind(' ')]
    return cut.rstrip(' ,;:.') + '…'


# The status reader is free_checks.py's (one reader for the panel and the run): a status comes from its place in the words, never from any number in them.
_STATUS = free_checks.STATUS_PATTERNS
_RETRY = (re.compile(r'(?i)retry-after["\']?\s*[:=]\s*["\']?(\d+(?:\.\d+)?)'), re.compile(r'(?i)retry(?:ing)? (?:in|after) (\d+(?:\.\d+)?)\s*s\b'),
          re.compile(r'(?i)retrydelay["\']?\s*[:=]\s*["\']?(\d+(?:\.\d+)?)s'), re.compile(r'(?i)try again in (\d+(?:\.\d+)?)\s*s\b'))
_CODE = (re.compile(r'"code"\s*:\s*"([A-Za-z0-9_.-]{2,60})"'), re.compile(r'"type"\s*:\s*"([A-Za-z0-9_.-]{2,60})"'))
_MESSAGE = re.compile(r'"message"\s*:\s*"((?:[^"\\]|\\.){2,300})"')
_PREFIX = re.compile(r'^\s*(?:(?:level=)?(?:ERROR|WARN|INFO)\s+)?(?:\d{4}-\d\d-\d\dT[\d:.+-]+Z?\s+)?(?:\+\d+ms\s+)?')


def classify(text, how='', model=''):
    """The kind of a refusal, from what the provider said: quota, rate limit, overload, auth, model not found,
    network, timeout, could not start, or unknown. Only the words and the status decide; nothing is guessed."""
    low = (text or '').lower()
    status = next((m.group(1) for r in _STATUS for m in [r.search(text or '')] if m), '')
    if how in ('timeout', 'no_start'):
        return 'timeout' if how == 'timeout' else 'could not start'
    if any(w in low for w in GONE) or status == '404':
        return 'model not found'
    if status in ('401', '403') or any(w in low for w in KEY_REFUSED) or any(w in low for w in ('unauthorized', 'invalid api key', 'invalid_api_key', 'incorrect api key', 'authentication', 'forbidden')):
        return 'auth'
    if closed(low) or 'free usage limit' in low or 'insufficient balance' in low or 'insufficient_quota' in low or model_quota(low) or status == '402':
        return 'quota'
    if status == '429' or any(w in low for w in ('rate limit', 'rate_limit', 'too many requests')):
        return 'rate limit'
    if status in ('500', '502', '503', '504', '529') or any(w in low for w in ('overloaded', 'unavailable', 'at capacity', 'high demand')):
        return 'overload'
    if any(w in low for w in ('econnrefused', 'enotfound', 'etimedout', 'econnreset', 'fetch failed', 'getaddrinfo', 'network is unreachable', 'socket hang up')):
        return 'network'
    return 'unknown'


def shape(model, err_lines, out_text='', how='', code=None, seconds=ASK_SECONDS):
    """What a model that did not answer said, as fields: provider, the model id asked, the HTTP status, a short safe
    code or message, a retry time in seconds when the provider gave one, the kind, and what happened to the ask (how:
    'timeout' when it did not reply in time, 'no_start' when the tool could not start, 'silent' when it ended and printed
    nothing, 'refused' or '' otherwise). Secrets are hidden before anything is kept."""
    lines = [redact(l.rstrip('\n')) for l in err_lines]
    text = '\n'.join(lines)
    logged = free_checks.logged_line(text)
    errors = [l for l in free_checks.without_chatter(text).split('\n') if 'level=ERROR' in l or 'error' in l.lower() or any(w in l.lower() for w in REFUSED_NOW)]
    pool = logged or '\n'.join(errors) or text
    got = {'model': model, 'provider': provider_name(model, pool), 'how': how, 'status': '', 'said': '', 'retry': None, 'phrase': '', 'seconds': seconds, 'exit': code}
    if how in ('timeout', 'no_start'):
        got['kind'] = classify(pool, how, model)
        return got
    if not pool.strip() and not (out_text or '').strip():
        got['how'] = 'silent'
        got['kind'] = 'unknown'
        return got
    pool = pool or redact(out_text)
    got['status'] = next((m.group(1) for r in _STATUS for m in [r.search(pool)] if m), '')
    got['retry'] = next((float(m.group(1)) for r in _RETRY for m in [r.search(pool)] if m), None)
    got['phrase'] = next((w for w in REFUSED_NOW if w in pool.lower()), '')
    found = next((m.group(1) for r in _CODE for m in [r.search(pool)] if m), '')
    message = _MESSAGE.search(pool)
    if logged:
        said = free_checks.logged_words(logged)
    elif message:
        said = message.group(1).replace('\\"', '"').replace('\\n', ' ')
    else:
        last = pool.strip().split('\n')[-1] if not errors else errors[-1] if how == 'refused' else free_checks.telling(errors)
        said = _PREFIX.sub('', free_checks.words_of(last))
    got['said'] = f'{found}: {said}' if found and found.lower() not in said.lower() else said
    got['kind'] = classify(pool, '', model)
    return got


def provider_name(model, text=''):
    """The provider a model belongs to: the id OpenCode logged for it, else the start of the model id."""
    m = re.search(r'providerID=([A-Za-z0-9_.-]+)', text or '')
    name = m.group(1) if m else (model.split('/')[0] if '/' in (model or '') else (model or 'unknown'))
    return name[:1].upper() + name[1:]


def utc_clock(epoch):
    return time.strftime('%H:%M UTC', time.gmtime(epoch))


def describe(got, note, following):
    """One line for a model that was asked and did not answer: provider, model id, kind, status, what the provider
    said, when it may be asked again (only when the provider gave a time), what was done, and what came next."""
    parts = []
    how, kind = got.get('how'), got.get('kind', 'unknown')
    if how == 'timeout':
        parts.append(f"no reply in {got.get('seconds', ASK_SECONDS)} s")
    elif how == 'no_start':
        parts.append('tool could not start')
    elif how == 'silent':
        parts.append('ended with no output' + (f" (exit code {got['exit']})" if got.get('exit') not in (None, 0) else '') + ', reason not given by the provider')
    else:
        label = {'quota': 'quota', 'rate limit': 'rate limit', 'overload': 'overload', 'auth': 'bad key or no access',
                 'model not found': 'model not found', 'network': 'network failure', 'unknown': 'reason not recognised'}[kind]
        head = f"{label}, HTTP {got['status']}" if got.get('status') else f'{label}, no HTTP status in the log'
        parts.append(head + (f", \"{cut_words(got['said'], 110)}\"" if got.get('said') else ', reason not given by the provider'))
        if got.get('phrase') and kind == 'quota':
            parts.append(f"matched \"{got['phrase']}\"")
    retry = got.get('retry')
    reset = (note or {}).get('reset')
    if retry is not None:
        parts.append(f"retry after {int(retry) if retry == int(retry) else retry} s")
    elif reset:
        parts.append(f'provider resets at {utc_clock(reset)}')
    elif kind in ('quota', 'rate limit', 'overload') and how not in ('timeout', 'no_start', 'silent'):
        parts.append('no retry time given')
    if note and note.get('action'):
        parts.append(note['action'])
    parts.append(f'next tried: {following}' if following else 'no more left to ask')
    line = f"{got['model']} (provider {got['provider']}): " + '; '.join(parts)
    return cut_words(line, 300)


def details(asked, most=2000):
    """One line per asked model in the order tried, the whole block no longer than `most` characters."""
    out, size = [], 0
    for i, model in enumerate(asked):
        got = FAILED.get(model)
        if not got:
            line = f'{model} (provider {provider_name(model)}): no reason was kept for this ask'
        else:
            line = describe(got, NEXT.get(model), asked[i + 1] if i + 1 < len(asked) else None)
        if size + len(line) + 1 > most - 60 and out:
            out.append(f'and {len(asked) - i} more asked, not listed here')
            break
        out.append(line)
        size += len(line) + 1
    return '\n'.join(out)


def probe(opencode, model, timeout=ASK_SECONDS):
    """One word from the model, never from a cache: 'ok' when it answers, 'gone' when the provider says it
    can never serve us, else 'out' (its limit, or busy). OpenCode's own log is read as it comes, so a refusal
    for the provider's allowance ends the ask at once instead of at the timeout. What the model said is kept
    in FAILED, shaped, with secrets hidden."""
    SAID.pop(model, None)
    HOW.pop(model, None)
    FAILED.pop(model, None)
    try:
        # With no title OpenCode asks a model of its own choice to name the session, and that one's refusal would be
        # read here as the asked model's.
        child = subprocess.Popen([opencode, 'run', '--print-logs', '--title', 'ping', '-m', model, 'Reply with exactly: pong'],
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, stdin=subprocess.DEVNULL,
                                 cwd='/tmp', env={**os.environ, 'PWD': '/tmp'}, start_new_session=True)
    except OSError:
        HOW[model] = 'nostart'
        FAILED[model] = shape(model, [], how='no_start')
        return 'out'
    out, err, every, refused, why, plain = [], [], [], [], [], []

    def read_err():
        for line in child.stderr:
            if len(every) < 200:
                every.append(line[-600:])
            if ('level=ERROR' in line or 'error' in line.lower()) and free_checks.without_chatter(line):
                err.append(line[-400:])
            # What names the reason, kept past the 200 lines above and cut at its end: the reason is near the start.
            if len(why) < 200 and ('level=ERROR' in line or '"ref"' in line or free_checks.CLOSING in line.lower()):
                why.append(line[:2000])
            # The tool's own plain words, the latest kept: with them in view an unrelated log error is not the reason.
            if free_checks.is_plain(line):
                plain.append(line[:400])
                del plain[:-2]
            if any(w in line.lower() for w in REFUSED_NOW) or closed(line):
                refused.append(line)
                try:
                    os.killpg(child.pid, signal.SIGTERM)
                except OSError:
                    pass
                return
    readers = [threading.Thread(target=read_err, daemon=True),
               threading.Thread(target=lambda: out.extend(child.stdout), daemon=True)]
    for reader in readers:
        reader.start()
    timed_out = False
    try:
        child.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        HOW[model] = 'timeout'
        timed_out = True
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except OSError:
            pass
        child.wait()
    for reader in readers:
        reader.join(1)
    text = ''.join(out)
    if 'pong' in text.lower() and not refused:
        return 'ok'
    logged = '' if refused else free_checks.logged_line(''.join(why + plain))
    # Only the provider's words from it: the line's own fields (providerID=) would read as a cap on the whole provider.
    said_text = redact(free_checks.logged_words(logged) if logged else text + ' ' + ''.join(refused or [l for l in err[-2:] if l not in plain] + plain))
    SAID[model] = said_text[:600] if logged else said_text[-600:]
    FAILED[model] = shape(model, every + ([logged] if logged else plain), text, how='timeout' if timed_out and not refused else 'refused' if refused else '',
                          code=child.returncode, seconds=timeout)
    return 'gone' if any(w in said_text.lower() for w in GONE) else 'out'


def no_free_model(asked, states=None, skipped=None):
    """What the owner reads when no free model answers: why, and the two ways on, then one line for each model asked
    (provider, model id, status, what the provider said, what was done)."""
    for m in asked:
        if m not in FAILED and SAID.get(m):
            FAILED[m] = shape(m, SAID[m].split('\n'))
    used_up = any(FAILED.get(m, {}).get('kind') == 'quota' and FAILED[m].get('phrase') for m in asked)
    head = ("No free model answers now: today's free allowance is used up" if used_up
            else 'No free model answers now: each one asked was busy or did not reply')
    told = ''
    if states:
        told = ' Asked, in order: ' + ', '.join(f"{m} {states.get(m, 'did not answer').lower()}" for m in asked) + '.'
    if skipped:
        shown = '; '.join(f'{m} ({w})' for m, w in skipped[:6])
        told += f" Not asked: {shown}{f' and {len(skipped) - 6} more' if len(skipped) > 6 else ''}."
    out = (f"{head} ({len(asked)} asked).{told} Free models come back by themselves, at the latest when the provider's day "
           "turns over. To go on sooner, paste a free key on the Setup page (OpenRouter, NVIDIA, Google Gemini and "
           "others need no card), or sign in to Claude, Codex or Gemini there.\n")
    lines = details(asked)
    return out + (lines + '\n' if lines else '')


def skipped_models(bots, asked, avoid_family=None, now=None):
    """The free models a run did not ask, each with why: set aside (until when), its provider resting, the build's
    own family for a checker, or simply not reached before the run stopped."""
    now = now or time.time()
    aside, rested = bots.free_aside(), resting(now)
    out = []
    for model, family, _ in bots.free_list():
        if model in asked:
            continue
        if model in aside:
            until = time.strftime('%H:%M', time.localtime(aside[model].get('until', now)))
            out.append((model, f"set aside until {until}: {free_checks.clean(aside[model].get('error', ''), 80)}"))
        elif provider_of(model) in rested:
            out.append((model, f"its provider is resting until {time.strftime('%H:%M', time.localtime(rested[provider_of(model)]))}"))
        elif family in NEVER or family == avoid_family:
            out.append((model, "same family as the build, so a check does not use it"))
        else:
            out.append((model, 'not reached before the run stopped asking'))
    return out


def note_ask(model, got, source='run'):
    """Writes what one ask found to free-checks.json; a file that cannot be written never stops a run. Returns the
    state's words for the attempt list and the message."""
    try:
        if got == 'ok':
            return 'available', free_checks.record(model, 'available', '', None, source)['error']
        entry = free_checks.record_failure(model, SAID.get(model, ''), HOW.get(model), source)
        return entry['state'], entry['error']
    except (OSError, ValueError):
        return free_checks.classify(SAID.get(model, ''), HOW.get(model))['state'], ''


def answers(opencode, model):
    return probe(opencode, model) == 'ok'


def next_utc_day(now=None):
    now = time.time() if now is None else now
    return int(now // 86400 + 1) * 86400 + 300


def provider_reset(fallback, model, now=None):
    """When the model's provider turns its day over: free-limits knows it for the providers that publish it,
    else the start of the next UTC day."""
    try:
        got = fallback.limits().reset_at(model, now)
    except (AttributeError, TypeError):
        got = None
    return got or next_utc_day(now)


def model_reset(fallback, model, now=None):
    """When the provider turns this model's free day over, or None when it publishes none (the caller then goes by
    the model's own history)."""
    try:
        return fallback.limits().reset_at(model, now)
    except (AttributeError, TypeError):
        return None


def set_aside(fallback, bots, model, why):
    """Sets a model aside for as long as the reason lasts: a month when it can never serve us, the rest of
    the provider's day for its daily cap (every model of that provider), else what its history says."""
    text = (why or '').lower()
    if any(w in text for w in GONE):
        fallback.set_free_aside(bots, model, f'never serves this PC: {why}'[:200], until=int(time.time() + GONE_FOR))
    elif closed(text):
        provider = model.split('/')[0] + '/'
        for m in {model, *(m for m, _, _ in bots.free_list() if m.startswith(provider))}:
            fallback.set_free_aside(bots, m, f'its provider refuses the key or free use: {why}'[:200], until=int(time.time() + CLOSED_FOR))
    elif provider_wide(text, model):
        provider = model.split('/')[0] + '/'
        until = provider_reset(fallback, model)
        for m, _, _ in bots.free_list():
            if m.startswith(provider):
                fallback.set_free_aside(bots, m, f'its provider\'s daily free cap: {why}'[:200], until=until)
    elif model_quota(text):
        # One model's quota is used up: until the provider's reset where it publishes one, else as its history says
        # (the reason is kept either way, so free-limits learns it as a quota and not as "did not answer").
        fallback.set_free_aside(bots, model, f"this model's quota is used up: {why}"[:200], until=model_reset(fallback, model))
    else:
        # A timeout, an empty reply or words that name no limit rest ten minutes and are never learned as a quota: a
        # day-long set-aside needs the provider's own words (the branches above). A rate keeps its learned pause.
        ambiguous = free_checks.rule_state(text) != 'rate_limited'
        fallback.set_free_aside(bots, model, (why or 'did not answer')[:200],
                                until=int(time.time() + free_checks.RULES['busySeconds']) if ambiguous else None)
    return fallback.setup()


def engine_model(bots, model, asked):
    """The model the engine started this run on, as the last one to ask when pick() has none left: not when it was
    already asked, and not when it is set aside now (its own words said it is out until a time not yet reached), so a
    run with every free model out ends at once with "no free model answers" and does not spend a request to learn it."""
    return model if model and model not in asked and model not in bots.free_aside() else None


def next_working(fallback, bots, avoid_family=None, tries=4):
    """The next free model that answers now, asked before it is handed the session: a model that cannot
    answer one word would only take the whole session's tokens and fail. None when none answers."""
    for _ in range(tries):
        nxt = pick(bots, avoid_family=avoid_family)
        if not nxt:
            return None, bots
        claim(nxt)
        got = probe(bots.OPENCODE, nxt)
        if got == 'ok':
            fallback.limits().answered(nxt)
            note_ask(nxt, got)
            return nxt, bots
        note_ask(nxt, got)
        bots = set_aside(fallback, bots, nxt, said(nxt, got))
    return None, bots


def find_model(bots, fallback, model, ask=None):
    """Asks free models one word each, best first, until one answers or MOST_SWITCHES are used. Every ask is written
    to free-checks.json. Returns (answered, chosen, asked, told, bots): told is (model, state, safe words) in order."""
    ask = ask or probe
    answered, chosen, asked, told = False, None, [], []
    for _ in range(MOST_SWITCHES):
        chosen = pick(bots) or engine_model(bots, model, asked)
        claim(chosen)  # before asking it, so a run starting at the same moment picks another
        if not chosen:
            break
        asked.append(chosen)
        got = ask(bots.OPENCODE, chosen)
        state, said_text = note_ask(chosen, got)
        told.append((chosen, state, said_text))
        if got == 'ok':
            fallback.limits().answered(chosen)
            answered = True
            break
        if got == 'out' and fallback.outage(bots, chosen):
            NEXT[chosen] = {'action': 'provider line is down, not set aside'}
            answered = True  # the line is down, not the offer: the run goes on and waits it out as before
            break
        NEXT[chosen] = {'action': 'set aside for a month' if got == 'gone' else 'set aside', 'reset': model_reset(fallback, chosen)}
        bots = set_aside(fallback, bots, chosen, said(chosen, got))
    return answered, chosen, asked, told, bots


def error_of(event):
    """The provider's message in one of OpenCode's error events, or None."""
    if not isinstance(event, dict) or event.get('type') != 'error':
        return None
    err = event.get('error') or {}
    data = err.get('data') if isinstance(err, dict) else None
    return str((data or {}).get('message') or (err.get('name') if isinstance(err, dict) else err) or 'error')[:300]


def context_error(text):
    """True when an error says the prompt outgrew the model's context window. A session with history then goes on
    in a fresh session; a new session that overflows on its first call goes on with a model that can take it."""
    text = (text or '').lower()
    return any(w in text for w in CONTEXT)


def alive(pid):
    try:
        os.kill(int(pid), 0)
        return True
    except (OSError, ValueError):
        return False


def context_size(event):
    """The session's context size in tokens at the end of a step: OpenCode's step_finish carries part.tokens with
    total, input, output, reasoning and cache.read / cache.write (read from opencode.db). Each step sends
    the whole session, so the last step's count is the size; steps are never added up. None for any other event."""
    if not isinstance(event, dict) or event.get('type') != 'step_finish':
        return None
    tokens = (event.get('part') or {}).get('tokens')
    if not isinstance(tokens, dict):
        return None
    total = tokens.get('total')
    if isinstance(total, (int, float)) and total > 0:
        return int(total)
    cache = tokens.get('cache') if isinstance(tokens.get('cache'), dict) else {}
    parts = (tokens.get('input'), tokens.get('output'), tokens.get('reasoning'), cache.get('read'), cache.get('write'))
    return int(sum(n for n in parts if isinstance(n, (int, float)))) or None


def handover_at(model):
    """The context size at which a session on `model` hands over to a fresh one."""
    return CONTEXT_HANDOVER_FOR.get(model, CONTEXT_HANDOVER)


def carries_session(args):
    """True when the run starts in an earlier session (--session or -s), which brings that session's history along."""
    return any(a in ('--session', '-s') or a.startswith('--session=') for a in args)


def ask_state(opencode, args, model, session, size, out=None, wait=None):
    """Asks the full session once, with no tools, for a short state (done, left, files) and returns its text, or None
    when it gives none in time. Its events go on to the run's output so the engine books the tokens."""
    out = out or sys.stdout
    try:
        child = subprocess.Popen([opencode, *with_model(without_session(args), model, session)], stdin=subprocess.PIPE,
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, start_new_session=True)
        got, _ = child.communicate(ASK_STATE.format(size=size), timeout=wait or STATE_WAIT)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except OSError:
            pass
        got = child.communicate()[0] or ''
    except OSError:
        return None
    said = []
    for line in (got or '').splitlines():
        out.write(line + '\n')
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if isinstance(event, dict) and event.get('type') == 'text':
            said.append(str((event.get('part') or {}).get('text') or ''))
    out.flush()
    text = '\n'.join(t.strip() for t in said if t.strip()).strip()
    return text[:3000] or None


def changed_files(run=subprocess.run):
    """The worktree's changed files (git status), at most 20: the state when the model gives none."""
    try:
        got = run(safe_git.command('status', '--porcelain'), capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.SubprocessError, safe_git.Waits):
        return []
    return [line[3:] for line in (got.stdout or '').splitlines() if len(line) > 3][:20]


def handover_comment(size, model, state, files=None):
    """The comment the job gets at a handover: the session's size and model, then the model's own state."""
    if not state:
        state = ('The session did not write its state in time. Files changed in the worktree: '
                 f"{', '.join(files) if files else 'none'}.")
    return f"Context handover at {size:,} tokens on {model}: this session stops and a fresh one goes on.\n\n{state}"


def post_comment(text):
    """Posts `text` as a comment on the run's own job. False when the run has no job or the post fails."""
    base, job = botyard_home.run_var('API_URL'), botyard_home.run_var('JOB_ID')
    if not (base and job):
        return False
    try:
        req = urllib.request.Request(f"{base.rstrip('/')}/api/issues/{job}/comments", method='POST',
                                     data=json.dumps({'body': text + '\n\n<!-- botyard-script: free-runner -->'}).encode(),
                                     headers={'Content-Type': 'application/json', 'Authorization': f"Bearer {botyard_home.run_var('API_KEY', '')}"})
        urllib.request.urlopen(req, timeout=20).close()
        return True
    except (OSError, ValueError):
        return False


def stop_child(child, wait=30):
    """Waits for a stopped OpenCode to exit, and kills it if it has not after `wait` seconds: a slow exit crashed the
    whole run with TimeoutExpired."""
    try:
        child.wait(timeout=wait)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except OSError:
            pass
        child.wait()


PACE_WAIT, PACE_MOST = 300, 45 * 60


def pace_kind(env=None):
    env = env or os.environ
    # The bot's role sets its pace (BOTYARD_PACE_KIND), apart from the models it takes: a scout may run on strong models.
    kind = env.get('BOTYARD_PACE_KIND', '').strip()
    if kind in ('build', 'check', 'scout'):
        return kind
    return 'check' if env.get('BOTYARD_CHECKER') else 'scout' if env.get('BOTYARD_FREE_TIER') == 'light' else 'build'


def paced(env=None, run=subprocess.run, sleep=time.sleep, clock=time.time):
    """Asks the studio's pace gate (BOTYARD_FREE_PACE, a command that exits 0 to go and 3 to hold) before the run's
    first model call, so no starter can drain a daily free allowance at once. Waits while it holds, up to PACE_MOST;
    '' when the run may go, else why it was held. No gate named: the run goes.

    The engine asks the same gate before it makes the run and holds the wake, not the run, while it says no (the
    studio's free-pace.mjs: 194 runs slept here and ended as failures in one week, 11 Dec 2026). A run it started that
    way carries BOTYARD_FREE_PACE_ASKED and is not asked again, so one start is counted once. This check is what is
    left for a run started any other way."""
    env = env or os.environ
    gate = env.get('BOTYARD_FREE_PACE', '').strip()
    if not gate or not os.path.isfile(gate) or env.get('BOTYARD_FREE_PACE_ASKED') == '1':
        return ''
    begun, told, why = clock(), False, ''
    while True:
        try:
            done = run([sys.executable, gate, '--kind', pace_kind(env), '--grant'], capture_output=True, text=True, timeout=60)
        except (OSError, subprocess.SubprocessError):
            return ''
        if done.returncode != 3:
            return ''
        why = (done.stdout or '').strip()[:200]
        if clock() - begun >= PACE_MOST:
            return why
        if not told:
            note(f"A free run waits for the day's pace: {why}")
            told = True
        sleep(PACE_WAIT)


def held_at_stop(env=None, sleep=time.sleep, every=30):
    """The owner's Pace is at Stop while the engine's marker file (BOTYARD_PACE_STOPPED_FILE) exists: OpenCode is not
    started or restarted until it is gone. The run waits where it is, so nothing is lost. True when it had to wait."""
    env = env or os.environ
    marker = env.get('BOTYARD_PACE_STOPPED_FILE', '').strip()
    if not marker:
        return False
    told = False
    while os.path.exists(marker):
        if not told:
            note('The pace is at Stop: this run waits and goes on when the pace lifts')
            told = True
        sleep(every)
    return told


PAUSE_GAP = 60   # a turn of the watch loop that took this much longer than its wait was a pause (the owner's Stop)


def held_gap(before, after, wait):
    """Seconds this run was paused (SIGSTOP at the owner's Stop) during one turn that should have taken at most
    `wait`, or 0. The time held is not the run's: its clocks are moved on by it, so it is not cut for it after."""
    gap = after - before - wait
    return gap if gap >= PAUSE_GAP else 0


def unpaused_age(age, now, pauses):
    """A process's age less the time it was paused: pauses is a list of (start, end)."""
    born = now - age
    return age - sum(max(0, end - max(start, born)) for start, end in pauses if end > born)


def provider_of(model):
    return (model or '').split('/')[0]


def resting(now=None):
    """The providers resting after a 429 now, with until when."""
    now = now or time.time()
    try:
        with open(RESTING) as f:
            got = json.load(f)
    except (OSError, ValueError):
        return {}
    return {p: t for p, t in got.items() if isinstance(t, (int, float)) and t > now} if isinstance(got, dict) else {}


def rest(model, seconds=REST_FOR, now=None):
    """Rests the model's provider for `seconds` after a 429. Returns the provider."""
    provider, now = provider_of(model), now or time.time()
    if not provider:
        return provider
    with open(RESTING, 'a+') as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        f.seek(0)
        try:
            got = json.loads(f.read() or '{}')
        except ValueError:
            got = {}
        got = {p: t for p, t in (got.items() if isinstance(got, dict) else []) if isinstance(t, (int, float)) and t > now}
        got[provider] = max(got.get(provider, 0), now + seconds)
        f.seek(0)
        f.truncate()
        json.dump(got, f)
    return provider


def light_first():
    """True for a run whose bot takes the light free models first (a scout), keeping the strong ones for builds and checks."""
    return os.environ.get('BOTYARD_FREE_TIER') == 'light'


def best_first():
    """True for a run whose bot takes the strongest free model answering, by measured pass rate, even one another run
    is on (a money scout: its work is worth more than the share of a model's requests it takes)."""
    return os.environ.get('BOTYARD_FREE_TIER') == 'best'


def claim(model):
    """Records this run's model, or none, and returns the models the free builder's other live runs are on."""
    with open(BUSY, 'a+') as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        f.seek(0)
        try:
            busy = json.loads(f.read() or '{}')
        except ValueError:
            busy = {}
        busy = {pid: m for pid, m in busy.items() if pid != str(os.getpid()) and alive(pid)}
        others = set(busy.values())
        if model:
            busy[str(os.getpid())] = model
        f.seek(0)
        f.truncate()
        json.dump(busy, f)
    return others


# A checker runs here too, with BOTYARD_CHECKER set: she must not judge a build on the family that made
# it, so that family is avoided at every pick, the way fallback.py chose for her before.
NEVER = set()


def build_family(bots):
    """The family of the model that made the build this check is for, from its job: None when unknown."""
    base, task = botyard_home.run_var('API_URL'), botyard_home.run_var('JOB_ID')
    if not (base and task):
        return None
    try:
        req = urllib.request.Request(f"{base.rstrip('/')}/api/issues/{task}",
                                     headers={'Authorization': f"Bearer {botyard_home.run_var('API_KEY', '')}"})
        with urllib.request.urlopen(req, timeout=20) as res:
            text = json.load(res).get('description') or ''
    except (OSError, ValueError):
        return None
    built = (re.findall(r'built-on: (\S+) -->', text) or [None])[0]
    return bots.free_family(built) if built and built != 'None' else None


def same_family(bots, model):
    """True when this run is a check and the model is of the family that made the build."""
    return bool(NEVER) and bool(model) and bots.free_family(model) in NEVER


def say_same_family(bots, model, post=None):
    """Says on the check's own job that it could not be run on another family than the build's. Once a
    run. The pipeline reads the line and tells the lead the check was not independent."""
    if getattr(say_same_family, 'said', False):
        return False
    say_same_family.said = True
    base, job = botyard_home.run_var('API_URL'), botyard_home.run_var('JOB_ID')
    text = (f"{SAME_FAMILY} no free model of another family than the build's ({', '.join(sorted(NEVER))}) answers now, so "
            f"this check runs on {model}, the family that made the build. It is a second look by the same kind of "
            "model, not an independent check.\n\n<!-- botyard-script: free-runner -->")
    note(f'The checker had only the build\'s own family left: {model}')
    sys.stderr.write(text.split('\n')[0] + '\n')
    if post:
        return post(text)
    if not (base and job):
        return False
    try:
        req = urllib.request.Request(f"{base.rstrip('/')}/api/issues/{job}/comments", method='POST', data=json.dumps({'body': text}).encode(),
                                     headers={'Content-Type': 'application/json', 'Authorization': f"Bearer {botyard_home.run_var('API_KEY', '')}"})
        urllib.request.urlopen(req, timeout=20).close()
        return True
    except (OSError, ValueError):
        return False


def list_again(bots, run=subprocess.run, now=None):
    """Asks the tool which models it has when the kept listing is older than LIST_AGAIN, so a name that
    left the offer is not handed a run. A tool that does not answer changes nothing."""
    now = time.time() if now is None else now
    kept = bots.read_json(bots.FREE_LISTED, {})
    if isinstance(kept, dict) and now - kept.get('at', 0) < LIST_AGAIN:
        return False
    try:
        out = run([bots.OPENCODE, 'models'], capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL,
                  env=botyard_home.opencode_env())
    except (OSError, subprocess.TimeoutExpired):
        return False
    return bots.keep_tool_models([line.strip() for line in out.stdout.splitlines() if '/' in line and ' ' not in line.strip()], now=now)


def skipped_for_bot(env=None, read=None):
    """The free models this bot's runs do not use, from `free-skip.json` in the state folder:
    `{"<bot id>": ["provider/model", ...], "*": [...]}`. A studio writes it from its own measurements (a model that
    does a bot's kind of work badly). Missing or unreadable: none."""
    env = os.environ if env is None else env
    try:
        got = (read or (lambda: json.load(open(botyard_home.state('free-skip.json'), encoding='utf8'))))()
    except (OSError, ValueError):
        return set()
    if not isinstance(got, dict):
        return set()
    out = set()
    for key in ('*', env.get('BOTYARD_BOT_ID', '')):
        if key and isinstance(got.get(key), list):
            out |= {str(m) for m in got[key]}
    return out


def pick(bots, avoid_family=None):
    """The best strong free model no other builder run is on, of a family none of them uses where one is
    left; then any strong one; then any that is not set aside. A check takes a model of another family
    than the build's before any of these, a light one if no strong one is left."""
    used = claim(None)
    families = {bots.free_family(m) for m in used} | {avoid_family} | NEVER
    aside = bots.free_aside()
    rows = [(m, f, t) for m, f, t in bots.free_list() if m not in aside]
    # A model this bot is told not to use is left out, unless that would leave it with no model at all.
    skip = skipped_for_bot()
    rows = [r for r in rows if r[0] not in skip] or rows
    rested = resting()
    awake = [r for r in rows if provider_of(r[0]) not in rested]
    rows = awake or rows
    if best_first() and not NEVER:
        best = bots.free_best(rows, bots.read_json(bots.FREE_SCORES, {}))
        if best:
            return best[0]
    if light_first() and not NEVER:
        light = [m for m, f, t in rows if t != 'strong']
        for choice in ([m for m in light if m not in used], light):
            if choice:
                return choice[0]
    if NEVER:
        other = [(m, f, t) for m, f, t in rows if f not in NEVER]
        for choice in ([m for m, f, t in other if t == 'strong' and m not in used and f not in families],
                       [m for m, f, t in other if t == 'strong' and m not in used], [m for m, f, t in other if t == 'strong'],
                       [m for m, f, t in other if m not in used], [m for m, _, _ in other]):
            if choice:
                return choice[0]
    strong = [(m, f) for m, f, t in rows if t == 'strong']
    # NVIDIA's requests a minute are shared by every model on the key, so a second run there takes from
    # the first: a builder and a checker on two NVIDIA models can get "Too Many Requests" all night.
    pools = {m.split('/')[0] for m in used if m.startswith('nvidia/')}
    for choice in ([m for m, f in strong if m not in used and f not in families and m.split('/')[0] not in pools],
                   [m for m, f in strong if m not in used and f not in families], [m for m, f in strong if m not in used],
                   [m for m, _ in strong], [m for m, _, _ in rows]):
        if choice:
            return choice[0]
    return None


def read_job(job):
    """The run's own job as the engine has it now, or None when it cannot be read."""
    base = botyard_home.run_var('API_URL')
    if not (base and job):
        return None
    try:
        req = urllib.request.Request(f"{base.rstrip('/')}/api/issues/{job}",
                                     headers={'Authorization': f"Bearer {botyard_home.run_var('API_KEY', '')}"})
        with urllib.request.urlopen(req, timeout=20) as res:
            return json.load(res)
    except (OSError, ValueError):
        return None


def left_open(code, tools, chat, waiting=(), read=None):
    """True when a run ended as done (code 0) after doing work while its own job is still open and waits on no heavy
    job it registered (botyard-wait): the model stopped without closing it. A chat, a run with no job and a job that
    cannot be read are never that."""
    job = botyard_home.run_var('JOB_ID')
    if chat or code != 0 or not tools or not job or job in waiting:
        return False
    found = (read or read_job)(job) or {}
    return found.get('id', job) not in waiting and found.get('status') in OPEN_STATES


def no_tools(code, tools, prompt, chat=False):
    """True when a run ended as if done (code 0) with no tool call at all on a real task: it did none of the work.
    A chat with the owner is only talk: answering in words is its whole job."""
    return not chat and code == 0 and tools == 0 and len(prompt or '') >= 200


def without_session(args):
    """The run's arguments with no --session (or -s): the next start is a new session."""
    args, out, skip = list(args), [], False
    for i, a in enumerate(args):
        if skip:
            skip = False
            continue
        if a in ('--session', '-s'):
            skip = True
            continue
        if a.startswith('--session='):
            continue
        out.append(a)
    return out


def with_model(args, model, session):
    args = list(args)
    at = args.index('--model') if '--model' in args else args.index('-m') if '-m' in args else -1
    if at >= 0:
        args[at + 1] = model
    else:
        args += ['--model', model]
    if session and '--session' not in args:
        args += ['--session', session]
    return args


def hand_prompt(child, prompt):
    """Write the prompt to the tool and close its input. A tool that ended before it read the prompt (it could not
    start, or it refused its arguments) closes the pipe first: that is not this runner's failure, and the tool's own
    exit and output say why, so the run carries on to read them instead of ending in a traceback."""
    for step in (lambda: child.stdin.write(prompt), child.stdin.close):
        try:
            step()
        except BrokenPipeError:
            pass


def say_model(model, out=None):
    """One line on the run's own output naming the model this start runs on: the engine books the run on the model
    that actually ran (every one, after a switch), not on the bot's set model (a run booked on the set model sends
    the pass rates to the wrong model)."""
    if not model:
        return
    out = out or sys.stdout
    # sessionID marks the line as OpenCode's for the engine's reader; it is filled in by the events that follow.
    out.write(json.dumps({'type': 'model', 'model': model, 'sessionID': '', 'timestamp': int(time.time() * 1000)}) + '\n')
    out.flush()


def note(line):
    try:
        with open(botyard_home.state('fallback.log'), 'a') as f:
            f.write(f"{time.strftime('%Y-%m-%d %H:%M')} {line}\n")
    except OSError:
        pass


def with_connectors(env, folder=None):
    """The bot's OpenCode settings with the connectors the owner gave it in Botyard added.

    Botyard writes each bot's list next to the skills file's name (`<bot>.opencode.json`, under `mcp`); the bot
    reaches a service through Botyard's gateway and never holds a key. Returns the settings file to run with:
    the bot's own when it was given nothing, when BOTYARD_CONNECTORS is off, or when anything cannot be read.
    """
    own = env.get('OPENCODE_CONFIG') or ''
    if not own or env.get('BOTYARD_CONNECTORS') == 'off':
        return own
    folder = folder or env.get('BOTYARD_BOT_CONNECTORS') or botyard_home.state('connectors')
    given = os.path.join(folder, re.sub(r'(\.with-connectors)+\.opencode\.json$', '.opencode.json', os.path.basename(own)))
    try:
        with open(given) as f:
            mcp = json.load(f).get('mcp') or {}
        if not mcp:
            return own
        with open(own) as f:
            config = json.load(f)
        # One merged file per bot, whatever it is started from: a run started with the merged file already in
        # OPENCODE_CONFIG stacked ".with-connectors" on each start (files piled up, with a suffix added on every start).
        base = re.sub(r'(\.with-connectors)+\.opencode\.json$', '.opencode.json', os.path.basename(own))
        merged = os.path.join(folder, base.replace('.opencode.json', '.with-connectors.opencode.json'))
        text = json.dumps({**config, 'mcp': {**(config.get('mcp') or {}), **mcp}}, indent=1)
        try:
            with open(merged) as f:
                same = f.read() == text
        except OSError:
            same = False
        if not same:
            fd = os.open(merged, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, 'w') as f:
                f.write(text)
        return merged
    except (OSError, ValueError):
        return own


OPENCODE_STATE = botyard_home.state('free-opencode.json')
OPENCODE_MISSES = 2          # misses in a row before free dispatch is paused
OPENCODE_PAUSE = 30 * 60     # seconds the pause lasts


def opencode_gate(find=None, now=None, state_file=None, notify=None):
    """Before a run: is OpenCode there? Returns (path, why). A miss is counted; the second in a row pauses free runs
    for 30 minutes (each launch in the pause stops at once, silently) and sends one notice per outage, not one per
    wake. A found OpenCode clears the count, so the next outage is told again."""
    find = find or (lambda: botyard_home.tool('opencode'))
    state_file = state_file or OPENCODE_STATE
    try:
        with open(state_file, encoding='utf8') as f:
            st = json.load(f)
    except (OSError, ValueError):
        st = {}
    found = find()
    if found:
        if st:
            try:
                os.remove(state_file)
            except OSError:
                pass
        return found, ''
    now = clock() if now is None else now      # read only on a miss: a found OpenCode costs no clock look
    if st.get('until', 0) > now:
        return None, 'OpenCode is missing; free runs are paused until it is back.'
    st['misses'] = st.get('misses', 0) + 1
    if st['misses'] >= OPENCODE_MISSES:
        st['until'] = now + OPENCODE_PAUSE
        if not st.get('noticed'):
            st['noticed'] = True
            (notify or send_notice)('OpenCode is not installed: free runs are paused for 30 minutes and tried again after. '
                                    + botyard_home.INSTALL['opencode'])
    try:
        with open(state_file, 'w', encoding='utf8') as f:
            json.dump(st, f)
    except OSError:
        pass
    return None, botyard_home.INSTALL['opencode']


def send_notice(text):
    """One line for the owner in the crew's notices file."""
    try:
        with open(botyard_home.state('notices.jsonl'), 'a', encoding='utf8') as f:
            f.write(json.dumps({'id': f'{int(time.time() * 1000):x}', 'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
                                'kind': 'free-opencode-missing', 'needsDecision': False, 'text': text}) + '\n')
    except OSError:
        pass


def main():
    if os.environ.get('OPENCODE_CONFIG'):
        botyard_home.ensure_providers(os.environ['OPENCODE_CONFIG'])   # a provider added since setup-bots ran
    settings = with_connectors(os.environ)
    if settings:
        os.environ['OPENCODE_CONFIG'] = settings
    # Keys pasted in Botyard reach OpenCode as the variables it reads; with none, its own free models still work.
    os.environ.update(botyard_home.key_env())
    # Free bots commit as themselves with the no-reply address only (git_identity.py), whatever the model runs in git.
    git_identity.apply()
    fallback = load('fallback', 'fallback.py')
    spec = importlib.util.spec_from_file_location('identity_check', f'{HERE}/identity-check.py')
    check = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(check)
    wrong = check.faults(sandbox_only=True)
    if wrong and sys.argv[1:2] == ['run']:
        # The sandbox gitconfig names an address that is not the studio's: no run until it is written again.
        sys.exit('\n'.join(wrong))
    bots = fallback.setup()
    args = sys.argv[1:]
    if args[:1] == ['run']:
        found, why = opencode_gate(find=lambda: bots.OPENCODE)   # the same OpenCode the run would start
        if not found:
            sys.exit(why)
    if not bots.OPENCODE:
        sys.exit(botyard_home.INSTALL['opencode'])
    if args[:1] != ['run']:
        # The engine also lists models and checks the version through this command: those go straight through.
        os.execv(bots.OPENCODE, [bots.OPENCODE, *args])
    list_again(bots)
    held = paced()
    if held:
        sys.stderr.write(f'Held by the free pace for {PACE_MOST // 60} minutes ({held}); the job is woken again later.\n')
        return 1
    prompt = sys.stdin.read() if not sys.stdin.isatty() else ''
    scratch = os.environ.get('TMPDIR') or ''
    if prompt and 'botyard-run-' in scratch:
        # Runs that wrote /tmp/report.md, outside every folder they may use, ended on the refusal.
        prompt += (f"\n\nScratch files go in {scratch} (also in $TMPDIR), never in /tmp itself. Folders outside your job's "
                   "folders are closed to you: a refused path is closed, so do not try it again; use this folder instead.")
    model = next((args[i + 1] for i, a in enumerate(args[:-1]) if a in ('--model', '-m')), None)
    session = None
    child = None
    atexit.register(lambda: claim(None))
    if os.environ.get('BOTYARD_CHECKER'):
        NEVER.discard(None)
        NEVER.add(build_family(bots))
        NEVER.discard(None)
    answered, chosen, asked, told, bots = find_model(bots, fallback, model)
    skipped = skipped_models(bots, asked, build_family(bots) if os.environ.get('BOTYARD_CHECKER') else None)
    if not answered or len(told) > 1:
        # A run that had to ask more than one model, or none answered: its list is kept (the last twenty).
        try:
            free_checks.record_attempt(botyard_home.run_var('BOT_ID', 'a free bot'), told,
                                       skipped, 'answered' if answered else 'no free model answered')
        except (OSError, ValueError):
            pass
    if not answered:
        sys.stderr.write(no_free_model(asked, {m: free_checks.LABELS[s] for m, s, _ in told}, skipped))
        return 1
    if chosen and chosen != model:
        args, model = with_model(args, chosen, None), chosen
    claim(model)
    if same_family(bots, model):
        say_same_family(bots, model)

    def stop(signum, _frame):
        if child and child.poll() is None:
            os.killpg(child.pid, signal.SIGTERM)
        claim(None)
        os._exit(128 + signum)
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    loops = Loops()
    looped = 0
    retried = 0
    crashed = False
    # The session's context size at its last step end, whether it brings history from before this start, and the last
    # handover comment of this run (the state a fresh session after a context error starts from).
    size, carried, handed = 0, carries_session(args), None
    # Tool calls over the whole run (every start of it), so a short last step after a notice does not count as none.
    first_prompt, fresh_start, ran_tools = prompt, False, 0
    reminded = False   # told once that the job is still open (LEFT_OPEN)
    started, minutes, noticed = clock(), run_minutes(), False
    looked = time.time()
    pauses = []
    for switch in range(MOST_SWITCHES + 1 + len(guards.RETRY_WAITS)):
        held_at_stop()
        say_model(model)
        child = subprocess.Popen([bots.OPENCODE, *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                                 start_new_session=True)
        hand_prompt(child, prompt)
        lines = queue.Queue()
        threading.Thread(target=lambda: [lines.put(line) for line in child.stdout] + [lines.put(None)], daemon=True).start()
        heard, ended, ran_out, circling, failed = time.time(), False, False, None, None
        told = handing = False
        while not ended:
            before = time.time()
            try:
                line = lines.get(timeout=10)
            except queue.Empty:
                line = ''
            gap = held_gap(before, time.time(), 10)
            if gap:
                pauses.append((time.time() - gap, time.time()))
                heard, started, looked = heard + gap, started + gap, time.time()
                note(f'This run was paused {int(gap // 60)} minutes by the pace; its clocks move on by that')
            if line is None:
                ended = True
                break
            # STANDARDS.md rule 16: a foreground command past 5 minutes is killed, and the model is told how to
            # run it. Looking costs one pass over /proc every LOOK_EVERY seconds.
            if time.time() - looked >= LOOK_EVERY:
                looked = time.time()
                now = time.time()
                rows = [(pid, ppid, unpaused_age(age, now, pauses), cmd) for pid, ppid, age, cmd in guards.processes()]
                long = guards.overlong(rows, child.pid)
                if long:
                    for pid in guards.tree(rows, long[0]):
                        try:
                            os.kill(pid, signal.SIGKILL)
                        except OSError:
                            pass
                    shown = long[2][:160]
                    loops.prompt = guards.killed(shown, int(long[1]))
                    circling = (f'bash `{shown}`', f'ran {int(long[1])} seconds in the foreground')
                    os.killpg(child.pid, signal.SIGTERM)
                    stop_child(child)
                    break
            if line:
                heard = time.time()
                sys.stdout.write(line)
                sys.stdout.flush()
                try:
                    event = json.loads(line)
                    session = event.get('sessionID') or session
                    circling = loops.feed(event) or circling
                    failed = error_of(event) or failed
                    step_ended = event.get('type') == 'step_finish'
                    size = context_size(event) or size
                except ValueError:
                    step_ended = False
                if step_ended and session and size >= handover_at(model):
                    # Past the handover point at a step's end: stopped here, before the window fills.
                    handing = True
                    os.killpg(child.pid, signal.SIGTERM)
                    stop_child(child)
                    break
                if not circling and session and notice_due(started, minutes, clock(), noticed, step_ended):
                    # STANDARDS.md rule 22: the model is told once at 80% of the limit. OpenCode takes its prompt
                    # once per start, so the run is stopped at a step's end and goes on in the same session with the notice.
                    told = noticed = True
                    os.killpg(child.pid, signal.SIGTERM)
                    stop_child(child)
                    break
                if circling:
                    os.killpg(child.pid, signal.SIGTERM)
                    stop_child(child)
                    break
                continue
            if time.time() - heard < QUIET:
                continue
            if answers(bots.OPENCODE, model):
                heard = time.time()
                continue
            if fallback.outage(bots, model):
                heard = time.time()
                continue
            ran_out = True
            os.killpg(child.pid, signal.SIGTERM)
            stop_child(child)
            break
        code = child.wait()
        ran_tools += loops.tools
        if handing:
            # Once per session: the full session is asked for its state, the state goes on the job, and the work
            # goes on in a new session (no --session) whose prompt begins with that state.
            state = ask_state(bots.OPENCODE, args, model, session, size)
            handed = handover_comment(size, model, state, None if state else changed_files())
            post_comment(handed)
            task = botyard_home.run_var('JOB_ID', '?')[:8]
            note(f'The free builder handed over on {task} at {size:,} tokens on {model}; {"state written" if state else "no state"}, fresh session')
            sys.stderr.write(f'The session reached {size:,} tokens: its state is on the job and a fresh session goes on.\n')
            args, session, size, carried = with_model(without_session(args), model, None), None, 0, False
            prompt = handed + '\n\n' + RESUME.format(task=first_prompt)
            loops = Loops()
            continue
        if told:
            used = int((clock() - started) / 60)
            note(f'The free builder was told at {used} of {minutes} minutes to write its state ({model}, same session)')
            sys.stderr.write(f'{used} of {minutes} minutes used: the model is told to write its checkpoint.\n')
            args = with_model(args, model, session)
            prompt = NOTICE.format(used=f'{used} minutes', limit=minutes)
            loops = Loops()
            continue
        if circling:
            looped += 1
            what, times = circling
            task = botyard_home.run_var('JOB_ID', '?')[:8]
            if isinstance(times, str):
                # A wait, not a circle: the same model goes on, told how to wait without spending a run.
                if looped > 1 or not session:
                    note(f'The free builder stopped waiting inside its run on {task}: {what}')
                    sys.stderr.write(f'Stopped: the model kept waiting inside its run ({what}).\n')
                    return 1
                note(f'The free builder was waiting inside its run on {task} ({what}); told how to wait, same session')
                args = with_model(args, model, session)
                prompt = loops.prompt or WAITED.format(call=what, why=times)
                loops = Loops()
                continue
            if looped > 1 or not session:
                note(f'The free builder stopped looping on {task}: {model} ran {what} {times} times with nothing changed')
                sys.stderr.write(f'Stopped: the model ran {what} {times} times with nothing changed between, twice over.\n')
                return 1
            nxt = next_working(fallback, bots, avoid_family=bots.free_family(model))[0] or model
            note(f'The free builder looped on {task} ({what} {times} times on {model}); going on with {nxt}, same session')
            sys.stderr.write(f'{model} was repeating itself; continuing the same session on {nxt}.\n')
            args, model = with_model(args, nxt, session), nxt
            claim(model)
            prompt = LOOPED.format(call=what, times=times)
            loops = Loops()
            continue
        # A 429 rests the provider for REST_FOR and the run goes on at once, same session, on another provider's model
        # that answers (otherwise runs wait again and again on a provider that keeps saying "usage limit
        # reached"). Only when no other provider answers is it waited out below.
        low = (failed or '').lower()
        if (code and failed and any(w in low for w in BUSY_WORDS + ('usage limit',))
                and not provider_wide(failed, model) and not any(w in low for w in guards.NOT_TRANSIENT)):
            tired = rest(model)
            nxt, bots = next_working(fallback, bots, avoid_family=None)
            if nxt and provider_of(nxt) != tired:
                note(f'The free builder met a 429 on {model} ({failed[:80]}); {tired} rests {REST_FOR // 60} minutes, going on with {nxt}, same session')
                sys.stderr.write(f'{tired} is busy (429); continuing the same session on {nxt}.\n')
                args, model = with_model(args, nxt, session), nxt
                claim(model)
                if session:
                    prompt = guards.RETRY.format(why=failed[:80])
                loops = Loops()
                retried = 0
                continue
        # STANDARDS.md rule 15: a burst limit or a network error is waited out and the same call tried again, on
        # this model in this session, 20, 60 and 180 seconds later. Only a fourth failure in a row counts.
        if code and failed and guards.transient(failed) and retried < len(guards.RETRY_WAITS):
            wait = guards.retry_wait(retried)
            retried += 1
            note(f'The free builder met a temporary error on {model} ({failed[:80]}); trying again in {wait}s, same session ({retried} of {len(guards.RETRY_WAITS)})')
            sys.stderr.write(f'Temporary error ({failed[:80]}); trying the same call again in {wait} seconds.\n')
            pause(wait)
            args = with_model(args, model, session)
            if session:
                prompt = guards.RETRY.format(why=failed[:80])
            loops = Loops()
            continue
        # OpenCode itself crashed (the Bun runtime, a signal): it exits non-zero with no provider error. Ending the run
        # here restarted the whole job and lost its tokens (millions of tokens wasted). Once per run it
        # goes on in the same session on the next model; a second crash fails the run as before.
        if code and not failed and not ran_out and session and not crashed:
            crashed = True
            nxt, bots = next_working(fallback, bots, avoid_family=None)
            if nxt:
                note(f'The free builder crashed (exit {code}) on {model}; going on with {nxt}, same session')
                sys.stderr.write(f'OpenCode exited with {code} on {model}; continuing the same session on {nxt}.\n')
                args, model = with_model(args, nxt, session), nxt
                claim(model)
                prompt = CONTINUE
                loops = Loops()
                continue
        if not code:
            retried = 0
        # A run that ended on the provider's error (403 region, 429, a daily cap) is the model failing, not
        # the work: it goes on in the same session on a model that answers, instead of failing the run.
        wide = bool(code and failed and provider_wide(failed, model))
        if code and failed and context_error(failed) and (size or carried):
            # The session outgrew the window: every model would get the same oversized session, so the work goes on
            # in a new one, from the last handover's state when there is one. A new session that overflows on its first
            # call (its prompt alone is too big) still goes to another model below.
            task = botyard_home.run_var('JOB_ID', '?')[:8]
            note(f'The free builder overflowed the context on {task} ({model}, {size:,} tokens); fresh session')
            sys.stderr.write(f'{model} ran out of context; going on in a fresh session.\n')
            args, session, size, carried = with_model(without_session(args), model, None), None, 0, False
            prompt = handed + '\n\n' + RESUME.format(task=first_prompt) if handed else CONTEXT_FRESH.format(task=first_prompt)
            loops = Loops()
            continue
        if code and failed and (wide or any(w in failed.lower() for w in GONE + BUSY_WORDS) or context_error(failed)):
            ran_out = True
        if no_tools(code, ran_tools, first_prompt, chat=bool(botyard_home.run_var('CHAT'))):
            task = botyard_home.run_var('JOB_ID', '?')[:8]
            SAID[model] = 'made no tool calls on a real task'
            HOW.pop(model, None)
            note_ask(model, 'out')
            fallback.set_free_aside(bots, model, 'made no tool calls on a real task', until=int(time.time() + NO_TOOLS_FOR))
            nxt, bots = next_working(fallback, bots, avoid_family=bots.free_family(model))
            if fresh_start or not nxt:
                note(f'The free builder made no tool calls on {task} ({model}); {"no other model answers" if not nxt else "twice over"}, the run fails')
                sys.stderr.write(f'{model} ended without one tool call: none of the work was done.\n')
                return 1
            note(f'The free builder made no tool calls on {task} ({model}); set aside a day, starting again on {nxt} in a new session')
            sys.stderr.write(f'{model} ended without one tool call; starting the task again on {nxt} in a new session.\n')
            args, model, session = with_model(without_session(args), nxt, None), nxt, None
            claim(model)
            prompt, fresh_start, ran_tools = first_prompt, True, 0
            loops = Loops()
            continue
        if (not ran_out and not reminded and session
                and left_open(code, ran_tools, bool(botyard_home.run_var('CHAT')), getattr(fallback, 'waiting_jobs', set)())):
            reminded = True
            note(f"The free builder stopped with {botyard_home.run_var('JOB_ID', '?')[:8]} still open ({model}); told to close it or carry on, same session")
            sys.stderr.write('The model stopped with its job still open; it is told to close it or carry on, same session.\n')
            args = with_model(args, model, session)
            prompt = LEFT_OPEN
            loops = Loops()
            continue
        if not ran_out and (code == 0 or answers(bots.OPENCODE, model)):
            return code
        # The run's own error words are what was seen; with none, the one-word ask just made (silent) stands.
        if failed:
            SAID[model] = failed
            HOW.pop(model, None)
        note_ask(model, 'out')
        bots = set_aside(fallback, bots, model, failed)
        nxt, bots = next_working(fallback, bots, avoid_family=bots.free_family(model))
        if not nxt:
            note(f'The free builder ran out of free models mid-run on {botyard_home.run_var('JOB_ID', "?")[:8]}')
            if wide:
                # STANDARDS.md rule 22 (like rule 3): a provider's day is used up and no other provider answers. The
                # run rests, it does not fail; fallback.py wakes the job again once a model answers.
                sys.stderr.write(f'{model.split("/")[0]} has used up its free day and no other provider answers: resting, not failing.\n')
                return 0
            sys.stderr.write('Every free model is out now; this run stops and is woken again when one answers.\n')
            return 1
        note(f'The free builder switched mid-run from {model} to {nxt}, same session')
        sys.stderr.write(f'{model} ran out; continuing the same session on {nxt}.\n')
        args, model = with_model(args, nxt, session), nxt
        claim(model)
        if same_family(bots, model):
            say_same_family(bots, model)
        if session:
            prompt = CONTINUE
    return 1


if __name__ == '__main__':
    sys.exit(main())
