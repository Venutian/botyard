#!/usr/bin/env python3
"""What is really known about each free model: one entry per model in free-checks.json, written only here (the
check helper and the free runner), read by the studio's Models panel. No AI, and nothing but the one-word probe the
free runner already uses is sent.

A state is written only for what was seen: a timeout or an empty reply is Busy (asked again in ten minutes), a
provider's 429 or limit words are Rate limited (with the time it gave, or its published reset, or none), a missing or
removed model is Unavailable, a probe that could not run is Check failed, and a model nobody asked is Not checked with
the reason it was skipped. A later skip never replaces what a real ask found going wrong. The words that tell these
apart are in free-states.json, which the studio reads too.

Run by the timetable as `free_checks.py`: asks every free model once, at most three at once.
"""
import fcntl
import json
import os
import re
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import botyard_home  # noqa: E402

HERE = os.path.dirname(os.path.realpath(__file__))
with open(os.path.join(HERE, 'free-states.json'), encoding='utf8') as _f:
    RULES = json.load(_f)
STATES = [s for s, _ in RULES['states']]
LABELS = dict(RULES['states'])
FILE = botyard_home.state('free-checks.json')


def now_s():
    return time.time()


def next_utc_day(now=None):
    now = now_s() if now is None else now
    return int(now // 86400 + 1) * 86400 + 300


# ── the safe text ───────────────────────────────────────────────────────────────────

SECRETS = [
    re.compile(r'\x1b\[[0-9;]*m'),
    re.compile(r'[\w.+-]+@[\w-]+(?:\.[\w-]+)+'),
    re.compile(r'(?i)\b(?:bearer|basic)\s+[\w.~+/=-]{6,}'),
    re.compile(r'(?i)\b(?:api[_-]?key|token|secret|password|authorization)\s*[=:]\s*\S+'),
    re.compile(r'\b(?:sk|pk|rk|nvapi|ghp|gho|xox[abp]|AIza|hf)[-_][\w-]{4,}'),
    re.compile(r'\bAIza[\w-]{10,}'),
    re.compile(r'\b[A-Za-z0-9_-]{32,}\b'),
]


def clean(text, most=None):
    """The provider's words with keys, tokens and addresses taken out, on one line, cut short."""
    most = most or RULES['errorMost']
    text = re.sub(r'\x1b\[[0-9;]*m', '', str(text or ''))  # the tool's colours are no words
    for pattern in SECRETS:
        text = pattern.sub('[removed]', text)
    return re.sub(r'\s+', ' ', text).strip()[:most]


# OpenCode ends a failed ask with a block that says only this. The provider's words are on its log line above, printed
# with --print-logs: `level=ERROR ... ref=err_1 error="..."`, with the block's ref.
CLOSING = 'unexpected server error'
_CHATTER = re.compile(r'\blevel=(?:INFO|DEBUG)\b')
_LOGGED = re.compile(r'\berror="((?:[^"\\]|\\.)*)')


def without_chatter(text):
    """The text without the tool's ordinary log lines, which are never the reason for anything."""
    return '\n'.join(line for line in str(text or '').splitlines() if not _CHATTER.search(line))


def logged_words(line):
    """The error a log line carries, or '' when it carries none or only the closing words."""
    found = _LOGGED.search(line or '')
    words = found.group(1).replace('\\"', '"').replace('\\n', ' ').strip() if found else ''
    return '' if CLOSING in words.lower() else words


def words_of(line):
    """A line as words: a log line's error without its time and fields, any other line as it is."""
    return (logged_words(line) or line) if 'level=ERROR' in line else line


def is_plain(line):
    """True for a line of the tool's own plain words about an error or a limit, not a log line."""
    return 'level=' not in line and ('error' in line.lower() or 'limit' in line.lower())


def telling(lines):
    """The line that says why, of those about an error: the last, unless it is a log line about something the tool's
    own plain words do not say."""
    last = lines[-1]
    plain = [line for line in lines if is_plain(line)]
    return plain[-1] if plain and 'level=' in last and words_of(last) not in plain[-1] else last


def logged_line(text):
    """The log line that says why an ask failed, whole (its cause and retry hints too), or ''. The line with the
    closing block's ref comes first. With no closing block, plain words the tool printed itself are not replaced."""
    lines = without_chatter(text).splitlines()
    found = [line for line in lines if 'level=ERROR' in line and logged_words(line)]
    if not found:
        return ''
    refs = re.findall(r'"ref"\s*:\s*"([\w-]+)"', str(text))
    same = [line for line in found if any(f'ref={ref} ' in line for ref in refs)]
    if same:
        return same[-1]
    closing = any(CLOSING in line.lower() for line in lines)
    if not closing and any(map(is_plain, lines)):
        return ''
    return found[-1]


def reason_of(text):
    """The most telling words of what a probe printed: the logged reason, else the last line that says error (never an
    unrelated log line over the tool's plain words), else the last one."""
    logged = logged_line(text)
    if logged:
        return clean(logged_words(logged))
    lines = [line.strip() for line in without_chatter(text).splitlines() if line.strip()]
    errors = [line for line in lines if 'error' in line.lower() or 'limit' in line.lower()]
    pick = telling(errors) if errors else lines[-1] if lines else ''
    return clean(words_of(pick))


# ── the classifier (one place; the studio reads the same word lists) ──────────────────

# Where a status code stands in the provider's words: "status: 429", "HTTP 404", "Error: 401", {"code":429},
# {"statusCode":404}, or a code that opens the text ("429: ..."). Never any number in the text: "retry after 404
# seconds" has no status. free-runner.py reads its kinds through the same patterns.
STATUS_PATTERNS = (re.compile(r'(?i)status(?:\s?code)?["\']?\s*[:=]\s*["\']?(\d{3})\b'), re.compile(r'(?i)\bhttp[/ \d.]*\s(\d{3})\b'),
                   re.compile(r'(?i)\b(?:error|code|status):?\s+(\d{3})\b'), re.compile(r'(?i)["\']code["\']\s*:\s*["\']?(\d{3})\b'),
                   re.compile(r'^\s*(\d{3})\s*[:\-]'))


def status_of(text):
    """The HTTP status the provider's words carry, from its position in them, or ''."""
    return next((m.group(1) for r in STATUS_PATTERNS for m in [r.search(text or '')] if m), '')


def has(text, words):
    return any(w in text for w in words)


def rule_state(text):
    """The state the rules give for a provider's words, or None when none fits."""
    text = (text or '').lower()
    return next((r['state'] for r in RULES['rules'] if has(text, r['words'])), None)


def retry_at(text, now):
    """When the provider says to ask again, as epoch seconds, or None: a Retry-After in seconds, 'retry in 33s',
    'try again in 2 minutes', or a reset header (X-RateLimit-Reset) in epoch seconds or milliseconds, or seconds from now."""
    low = (text or '').lower()
    header = re.search(r'(?:x-)?ratelimit-reset[\w-]*[:= ]+(\d+(?:\.\d+)?)', low)
    if header:
        n = float(header.group(1))
        if n > 1e11:
            return int(n / 1000)
        return int(n) if n > 1e9 else int(now + n)
    found = re.search(r'retry[- ]after[:= ]*(\d+(?:\.\d+)?)', low) or re.search(r'(?:retry|try again) in (\d+(?:\.\d+)?)\s*(s|sec|second|seconds|m|min|minute|minutes)?\b', low)
    if not found:
        return None
    n = float(found.group(1))
    unit = (found.groups()[1] if len(found.groups()) > 1 else None) or 's'
    return int(now + (n * 60 if unit.startswith('m') else n))


def classify(text, how=None, now=None, reset=None):
    """What a failed probe means: {'state', 'retryAt'}. how is 'timeout' or 'nostart' when the probe itself says so;
    reset is the provider's published daily reset (epoch seconds) when one is known."""
    now = now_s() if now is None else now
    low = (text or '').lower()
    busy_at = int(now + RULES['busySeconds'])
    if how == 'nostart':
        return {'state': 'check_failed', 'retryAt': busy_at}
    status = status_of(text)
    state = ('unavailable' if status in ('401', '403', '404') else 'rate_limited' if status in ('402', '429')
             else 'busy' if status in ('500', '502', '503', '504', '529') else None) or rule_state(low)
    if state == 'busy':
        return {'state': 'busy', 'retryAt': busy_at}
    if state == 'unavailable':
        return {'state': 'unavailable', 'retryAt': None}
    if state == 'rate_limited':
        given = retry_at(low, now)
        if given is not None:
            return {'state': 'rate_limited', 'retryAt': given}
        if has(low, RULES['day']):
            return {'state': 'rate_limited', 'retryAt': int(reset or next_utc_day(now))}
        return {'state': 'rate_limited', 'retryAt': int(reset) if reset else None}
    if how == 'timeout' or not low.strip() or has(low, RULES['busy']):
        return {'state': 'busy', 'retryAt': busy_at}
    return {'state': 'check_failed', 'retryAt': busy_at}


# ── the file ──────────────────────────────────────────────────────────────────────────

def read(path=None):
    try:
        with open(path or FILE, encoding='utf8') as f:
            got = json.load(f)
    except (OSError, ValueError):
        got = {}
    got = got if isinstance(got, dict) else {}
    return {'models': got.get('models') if isinstance(got.get('models'), dict) else {},
            'attempts': got.get('attempts') if isinstance(got.get('attempts'), list) else []}


def change(fn, path=None):
    """Reads the file, lets fn change it, writes it back whole, one writer at a time."""
    path = path or FILE
    os.makedirs(os.path.dirname(path) or '.', exist_ok=True)
    with open(path + '.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        data = read(path)
        fn(data)
        tmp = f'{path}.{os.getpid()}.tmp'
        with open(tmp, 'w', encoding='utf8') as f:
            json.dump(data, f, indent=1)
        os.replace(tmp, path)


def record(model, state, error='', retry_at=None, source='check', now=None, path=None):
    """One model's entry: what was seen, when, the provider's safe words, and when it is worth asking again."""
    if state not in STATES:
        raise ValueError(f'unknown state {state}')
    now = now_s() if now is None else now
    entry = {'state': state, 'checkedAt': None if state == 'not_checked' else int(now), 'error': clean(error), 'retryAt': int(retry_at) if retry_at else None, 'source': source}
    change(lambda data: data['models'].__setitem__(model, entry), path)
    return entry


def record_failure(model, text, how=None, source='check', now=None, reset=None, path=None):
    words = reason_of(text)
    text = logged_line(text) or without_chatter(text)
    got = classify(text, how, now, reset)
    if got['state'] == 'busy' and (how == 'timeout' or not words):
        words = f'no reply: {words}' if words else 'no reply'  # silence is said so, never left blank
    elif how == 'nostart' and not words:
        words = 'the tool could not start'
    return record(model, got['state'], words, got['retryAt'], source, now, path)


def record_attempt(bot, asked, skipped, result, now=None, path=None):
    """One fallback run's list: the models it asked in order with what each said, and the ones it did not ask."""
    now = now_s() if now is None else now
    item = {'at': int(now), 'bot': clean(bot, 60), 'asked': [{'model': m, 'state': s, 'error': clean(e)} for m, s, e in asked],
            'skipped': [{'model': m, 'why': clean(w)} for m, w in skipped], 'result': result}
    change(lambda data: data.__setitem__('attempts', (data['attempts'] + [item])[-RULES['attemptsKept']:]), path)
    return item


# ── the check ─────────────────────────────────────────────────────────────────────────

def skip_reason(model, existing, aside, now, has_key=True):
    """Why a model is not asked now, or '' when it should be."""
    if not has_key:
        return 'no key for its provider'
    when = existing.get('retryAt')
    if existing.get('state') == 'rate_limited' and when and when > now and has(str(existing.get('error', '')).lower(), RULES['day']):
        return f'its provider is at its daily cap until {time.strftime("%H:%M", time.localtime(when))}'
    rest = aside.get(model)
    if rest and has(str(rest.get('error', '')).lower(), RULES['day']) and rest.get('until', 0) > now:
        return f'its provider is at its daily cap until {time.strftime("%H:%M", time.localtime(rest["until"]))}'
    if existing.get('checkedAt') and now - existing['checkedAt'] < RULES['askedAgoSeconds'] and existing.get('state') in STATES:
        return 'asked less than 10 minutes ago'
    return ''


def kept(entry):
    """True when an entry says what a real ask found going wrong: a later "not asked" never replaces it."""
    return entry.get('state') not in (None, 'available', 'not_checked')


class Busy(Exception):
    pass


def check_all(models, probe, aside=None, has_key=None, reset_of=None, now=None, path=None, lock_path=None, clock=time.time, sleep=None):
    """Asks each model once. probe(model) -> (got, text, how) as free-runner's probe gives. Returns {'asked', 'skipped'}.
    Raises Busy when another check is running."""
    aside = aside or {}
    lock = open((lock_path or (path or FILE) + '.running'), 'a')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        lock.close()
        raise Busy('A check is already running')
    try:
        start = clock() if now is None else now
        known = read(path)['models']
        todo, skipped = [], []
        for model in models:
            why = skip_reason(model, known.get(model, {}), aside, start, has_key(model) if has_key else True)
            if why:
                skipped.append((model, why))
                if not (kept(known.get(model, {})) or why.startswith('asked less')):
                    record(model, 'not_checked', f'not asked: {why}', None, 'check', start, path)
            else:
                todo.append(model)
        slots = threading.Semaphore(RULES['atOnce'])
        pools = {p: threading.Lock() for p in RULES['sharedPools']}
        queue_lock = threading.Lock()
        pending = list(todo)
        asked = []
        deadline = start + RULES['totalSeconds']

        def worker():
            while True:
                with queue_lock:
                    if not pending:
                        return
                    if clock() > deadline:
                        left = list(pending)
                        pending.clear()
                    else:
                        left = None
                        model = pending.pop(0)
                if left is not None:
                    for m in left:
                        skipped.append((m, 'the check ran out of time'))
                        if not kept(known.get(m, {})):
                            record(m, 'not_checked', 'not asked: the check ran out of time', None, 'check', None, path)
                    return
                pool = next((pools[p] for p in pools if model.startswith(p)), None)
                with slots:
                    if pool:
                        pool.acquire()
                    try:
                        got, text, how = probe(model)
                    except Exception as err:   # the probe itself could not run: a fault of the check, not of the model
                        got, text, how = 'out', f'check helper error: {type(err).__name__}', 'nostart'
                    finally:
                        if pool:
                            pool.release()
                if got == 'ok':
                    record(model, 'available', '', None, 'check', None, path)
                else:
                    reset = reset_of(model) if reset_of else None
                    record_failure(model, text, how, 'check', None, reset, path)
                with queue_lock:
                    asked.append(model)
        threads = [threading.Thread(target=worker, daemon=True) for _ in range(RULES['atOnce'])]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        return {'asked': asked, 'skipped': skipped}
    finally:
        fcntl.flock(lock, fcntl.LOCK_UN)
        lock.close()


def main():
    import importlib.util
    def load(name, file):
        spec = importlib.util.spec_from_file_location(name, f'{HERE}/{file}')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    fallback = load('fallback', 'fallback.py')
    runner = load('free_runner', 'free-runner.py')
    bots = fallback.setup()
    os.environ.update(botyard_home.key_env())
    models = [m for m, _, _ in bots.free_list()]
    if not bots.OPENCODE:
        for m in models:
            record(m, 'check_failed', 'OpenCode is not installed on this computer', int(now_s() + RULES['busySeconds']))
        print(f'Checked {len(models)} models: OpenCode is not installed')
        return 1

    def probe(model):
        got = runner.probe(bots.OPENCODE, model, RULES['perModelSeconds'])
        return got, runner.SAID.get(model, ''), runner.HOW.get(model)
    limits = fallback.limits()
    try:
        done = check_all(models, probe, aside=bots.free_aside(), has_key=lambda m: bots.reachable(m),
                         reset_of=lambda m: limits.reset_at(m))
    except Busy as err:
        print(err)
        return 0
    print(f"Checked {len(done['asked'])} of {len(models)} models; {len(done['skipped'])} not asked")
    return 0


if __name__ == '__main__':
    sys.exit(main())
