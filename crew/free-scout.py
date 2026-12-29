#!/usr/bin/env python3
"""Finds new free models, tests them, and hands the ones that pass to the free builder and the checker. No Claude.

Free offers rotate every week or two: OpenCode adds one and drops another, OpenRouter's :free list moves,
and a provider the owner signs in to (NVIDIA, Mistral, Kilo) brings models of its own. Once a day this
lists every model OpenCode can reach, picks the free ones worth a coding agent's time, and gives each
new one the same hidden 25-case coding test every model in setup-bots.py passed. A full
pass adds it as strong, 22 to 24 as light, and anything less is noted and tried again in a month, or
the next day when it only timed out.
Models that disappear from the listing are dropped. Botyard's timetable runs it.

    python3 ~/.botyard/crew/free-scout.py [--dry-run]
"""
import argparse
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import botyard_home  # noqa: E402
import free_checks  # noqa: E402

HERE = os.path.dirname(os.path.realpath(__file__))
BENCH = botyard_home.source('bench')
LOG = botyard_home.state('free-scout.log')
TRIED = botyard_home.state('free-tried.json')
# Each free provider as the scout last found it, for the Setup and Health pages: whether its key works, and why not.
PROVIDERS_STATE = botyard_home.state('free-providers-state.json')
RETRY_AFTER = 30 * 86400
MOST_PER_RUN = 10
QUICK = 3                   # models tested at once when a key is saved
# What a provider answers for a model the key's plan does not include (Mistral: "This model is not available
# in your subscription tier").
PAID = re.compile(r'not available in your (subscription|plan|tier)|subscription tier|requires? (a )?paid|insufficient (credit|balance|funds)|'
                  r'payment required|upgrade your plan|billing (is )?(not )?(set up|required|enabled)', re.I)
TEST_MINUTES = 7
TASK = ('Write calc.py in the current folder with evaluate(expr, vars=None) -> fractions.Fraction. It evaluates an '
        'arithmetic expression exactly, without eval(): numbers (integers and decimals like 1.5), variables from the '
        'vars dict, + - * / ^, unary minus, parentheses, and the functions min and max with one or more comma-separated '
        'arguments. ^ is power, right-associative, and binds tighter than unary minus (so -2^2 is -4, and 2^-1 is 1/2). '
        'Whitespace is ignored. Raise ValueError for every bad input: syntax errors, unknown names, division by zero, '
        'empty input, implicit multiplication like 2(3), and min/max with no arguments. Write your own tests and run '
        'them before you finish.')
# Which models are free: OpenCode's own free offers, OpenRouter's :free, and the free-tier providers the
# owner signs in to, where every model is free but only coding-grade families are worth testing. Not Groq:
# its free plan allows 8,000 tokens a minute, less than a coding agent's own instructions, so a run there
# never starts (measured: the call waits out the minute and times out).
# Not Hyperbolic: its docs say a free-tier account cannot run inference; it needs a $5 deposit
# and each request is paid from that balance, so none of its models is free.
FREE_PROVIDERS = ('nvidia/', 'mistral/')
WORTH = re.compile(r'kimi|glm-5|deepseek-v4|qwen3[.-]?(coder|8|6)|devstral|codestral|mistral-(large|medium)|'
                   r'nemotron-3-ultra|nemotron-3.5-super|gpt-oss-120b|minimax-m\d|step-5|kat-coder|north-mini-code', re.I)
SMALL = re.compile(r'(^|[-/:])(0\.\d|1(\.\d)?|2(\.\d)?|3|4|7|8|9)b\b|nano|(^|[-/:])mini([-:]|$)|lite|tiny|guard|safety|whisper|orpheus|embed', re.I)
FAMILIES = ('kimi', 'glm', 'deepseek', 'qwen', 'devstral', 'codestral', 'mistral', 'nemotron', 'gpt-oss', 'minimax',
            'gemma', 'kat', 'longcat', 'mimo', 'cohere', 'north', 'flint', 'beam', 'iceman', 'llama')


def setup():
    spec = importlib.util.spec_from_file_location('setup_bots', f'{HERE}/setup-bots.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def family(model):
    name = model.lower()
    found = next((f for f in FAMILIES if f in name), name.split('/')[-1].split('-')[0])
    return {'devstral': 'mistral', 'codestral': 'mistral', 'north': 'cohere'}.get(found, found)


def listed(bots):
    # With the free providers OpenCode does not know (free-providers.json), so their models are listed too.
    out = subprocess.run([bots.OPENCODE, 'models', '--refresh'], capture_output=True, text=True, timeout=180,
                         stdin=subprocess.DEVNULL, env=botyard_home.opencode_env())
    return [line.strip() for line in out.stdout.splitlines() if '/' in line and ' ' not in line.strip()]


def quiet_before(log=None):
    """The models the scout's log says did not answer: tried again, but after the models never tested."""
    try:
        with open(log or LOG, encoding='utf8') as f:
            return {line.split()[2].rstrip(':') for line in f if 'does not answer now' in line and len(line.split()) > 2}
    except OSError:
        return set()


def core(model):
    """The model's own name, without its provider or free mark. OpenRouter's free pool is small, so a model
    offered there and elsewhere is tested once; a provider with its own allowance adds a second supply."""
    return re.sub(r'(:free|-free)$', '', model.split('/')[-1].lower())


def is_free(model):
    if SMALL.search(model.split('/', 1)[1]):
        return False
    if model.startswith('opencode/'):
        # Big Pickle is free without saying so in its name (OpenCode's Zen page).
        return model.endswith('-free') or model == 'opencode/big-pickle'
    if model.startswith('openrouter/'):
        return model.endswith(':free')
    # The free providers' own rules (free-providers.json): "worth" is the strong-model list above, anything else a pattern on the
    # name, and `worth: true` beside a pattern asks for both. That is where the providers with only some models free say which:
    # Kilo sells hundreds of models on the same key and only those marked free cost nothing; Z.ai's Flash models cost nothing
    # and its others bill the key; Cloudflare's Workers Free plan refuses its bigger models (GLM and DeepSeek among them).
    provider, name = model.split('/', 1)
    entry = next((p for p in botyard_home.free_providers() if p['id'] == provider), None)
    rule = (entry or {}).get('models')
    if rule:
        if rule == 'worth':
            return bool(WORTH.search(model))
        return bool(re.search(rule, name, re.I)) and (not entry.get('worth') or bool(WORTH.search(model)))
    return model.startswith(FREE_PROVIDERS) and bool(WORTH.search(model))


def at(folder):
    """OpenCode works in the folder PWD names, not the one it is started in: without this the models
    wrote their test files into whatever folder the scout was run from."""
    # The free providers OpenCode does not know (AxForge, Gonka, Requesty...) are only in their own settings file: without
    # it every one of their models "did not answer".
    return botyard_home.opencode_env(folder=folder)


def why_not(out):
    """A failed answer in a few plain words: the logged reason, else the tool's last error line, without its colours."""
    text = re.sub(r'\x1b\[[0-9;]*m', '', f"{getattr(out, 'stderr', '') or ''}\n{getattr(out, 'stdout', '') or ''}")
    logged = free_checks.logged_line(text)
    if logged:
        return free_checks.clean(free_checks.logged_words(logged), 160)
    text = free_checks.without_chatter(text)
    errors = [line.strip() for line in text.splitlines() if re.search(r'error|denied|invalid|unauthori[sz]ed|missing|limit|quota', line, re.I)]
    message = re.search(r'"message":\s*"([^"]+)"', text)
    line = (message.group(1) if message else free_checks.telling(errors) if errors else 'it gave no answer').strip()
    return re.sub(r'^Error:\s*', '', free_checks.words_of(line))[:160]


def answers(bots, model):
    """(True, ''), (False, why) or ('paid', why) for one word first: a model out of its daily allowance or stuck in a queue is
    skipped, not judged, and one the key's plan does not include waits a month."""
    try:
        out = subprocess.run([bots.OPENCODE, 'run', '--print-logs', '--title', 'free check', '-m', model, 'Reply with exactly: pong'], capture_output=True,
                             text=True, timeout=90, stdin=subprocess.DEVNULL, cwd=tempfile.gettempdir(),
                             env=at(tempfile.gettempdir()))
    except subprocess.TimeoutExpired as late:
        printed = late.stderr.decode(errors='replace') if isinstance(late.stderr, bytes) else late.stderr or ''
        logged = free_checks.logged_line(printed)
        return False, 'no answer in 90 seconds' + (f': {free_checks.clean(free_checks.logged_words(logged), 160)}' if logged else '')
    if PAID.search(free_checks.without_chatter(out.stderr)):
        return 'paid', why_not(out)
    if 'pong' in out.stdout.lower():
        return True, ''
    return False, why_not(out)


def ping(bots, model):
    """A model already in use, asked one word only: whether the key works, as test() says it."""
    said, why = answers(bots, model)
    return ('answers' if said is True else 'paid' if said == 'paid' else None), 0, why


def test(bots, model):
    """(score out of 25, seconds, why): 0 when it wrote nothing; None when it does not answer now; 'paid' when the key's
    plan does not include it."""
    said, why = answers(bots, model)
    if said == 'paid':
        return 'paid', 0, why
    if not said:
        return None, 0, why
    work = tempfile.mkdtemp(prefix='free-scout-')
    start = time.time()
    try:
        subprocess.run([bots.OPENCODE, 'run', '--title', 'coding test', '--dangerously-skip-permissions', '-m', model, TASK], cwd=work, env=at(work),
                       capture_output=True, text=True, timeout=TEST_MINUTES * 60, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        pass
    took = int(time.time() - start)
    try:
        if not os.path.exists(f'{work}/calc.py'):
            return 0, took, 'it wrote no calc.py'
        shutil.copy(f'{BENCH}/calc_hidden.py', f'{work}/hidden.py')
        out = subprocess.run([sys.executable, 'hidden.py'], cwd=work, capture_output=True, text=True, timeout=30)
        found = re.findall(r'(\d+)/25', out.stdout)
        return (int(found[-1]) if found else 0), took, ''
    except subprocess.TimeoutExpired:
        return 0, took, 'the hidden test timed out'
    finally:
        shutil.rmtree(work, ignore_errors=True)


def provider_report(was, models, working, results, now=None):
    """Each free provider as found now: {id: {checkedAt, listed, free, working, lastAnswerAt, lastError, lastErrorAt}}.
    `results` are this run's [(model, points, seconds, why)]; a provider not tested this run keeps its last answer and error."""
    now = int(time.time() if now is None else now)
    out = {}
    for entry in botyard_home.free_providers():
        pid = entry['id']
        mine = [m for m in models if m.split('/')[0] == pid]
        row = dict(was.get(pid) or {})
        row.update({'checkedAt': now, 'listed': len(mine), 'free': sum(1 for m in mine if is_free(m)),
                    'working': sum(1 for m in working if m.split('/')[0] == pid)})
        for model, points, _took, why in results:
            if model.split('/')[0] != pid:
                continue
            if points is None or points == 'paid':
                row.update({'lastError': f'{model.split("/", 1)[1]}: {why or "no answer"}', 'lastErrorAt': now})
            else:
                row['lastAnswerAt'] = now
        out[pid] = row
    return out


def main():
    parser = argparse.ArgumentParser(description='Find, test and add new free models')
    parser.add_argument('--dry-run', action='store_true', help='list what would be tested, and test nothing')
    parser.add_argument('--provider', help='only this provider, now: what Setup runs when its key is saved (models tried '
                                           'before are tried again, and a provider with nothing new is asked one word)')
    args = parser.parse_args()
    bots = setup()
    if not bots.OPENCODE:
        sys.exit(botyard_home.INSTALL['opencode'])
    # Keys pasted in Botyard reach OpenCode as the variables it reads; with none, only its own free models are listed.
    os.environ.update(botyard_home.key_env())
    models = listed(bots)
    if not models:
        sys.exit('OpenCode listed no models, so nothing was changed. Check this computer is online, then run this again.')
    here = set(models)
    # What the tool lists now is what every script may offer a bot until the next listing.
    bots.keep_tool_models(models)
    # A model stays only while it is listed and still counts as free (a provider that starts charging drops out).
    found = [row for row in bots.read_json(bots.FREE_FOUND, []) if row[0] in here and is_free(row[0])]
    tried = {m: t for m, t in bots.read_json(TRIED, {}).items() if time.time() - t < RETRY_AFTER}
    known = {m for m, _, _ in bots.FREE} | {row[0] for row in found}
    cores = {core(m) for m in known}
    # A provider whose key is not pasted lists its models anyway (ModelScope) but answers none: not tested.
    keyless = {p['id'] for p in botyard_home.free_providers() if p.get('env') and not os.environ.get(p['env'])}
    new = [m for m in models if is_free(m) and m not in known and m not in tried and m.split('/')[0] not in keyless
           and not (m.startswith('openrouter/') and core(m) in cores)]
    # Models never tested come first, then those that did not answer last time (otherwise a few quiet ones take the run's
    # slots every day, and models from new keys wait); providers with their own allowance before OpenRouter, whose one
    # shared count of requests a day goes furthest last.
    quiet = quiet_before()
    new = sorted(new, key=lambda m: (m in quiet, m.startswith('openrouter/')))
    # One model a provider lists under two names (Requesty: "gemma-4-31b-it" and "google/gemma-4-31b-it") is tested once.
    seen = set()
    new = [m for m in new if not ((m.split('/')[0], core(m)) in seen or seen.add((m.split('/')[0], core(m))))]
    if args.provider:
        # A key just saved: its models are tried now, those tried before too (the old key may have been the fault), and a
        # provider whose models are all known is asked one word with one of them, so Setup can say whether the key works.
        mine = [m for m in models if m.split('/')[0] == args.provider and is_free(m)]
        new = [m for m in mine if m not in known][:QUICK] or mine[:1]
        tried = {m: t for m, t in tried.items() if m not in new}
    else:
        new = new[:MOST_PER_RUN]
    # A provider with no key here lists nothing: that is not its models going away.
    gone = [m for m, _, _ in bots.FREE if m not in here and bots.reachable(m)]
    lines = [f"gone from the listing, kept in setup-bots.py until removed there: {m}" for m in gone]
    if args.dry_run:
        print('would test:', *new, sep='\n  ')
        print(*lines, sep='\n')
        return
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(lambda m: (m, *(test(bots, m) if m not in known else ping(bots, m))), new))
    for model, points, took, why in results:
        if points == 'answers':
            lines.append(f"{model}: answers with the key now")
            continue
        if points is None:
            lines.append(f"{model}: does not answer now ({why}), tried again next run")
            continue
        if points == 'paid':
            # The provider says the key's plan does not include it: tried again in a month, not every day.
            tried[model] = time.time()
            lines.append(f"{model}: not on the key's free plan ({why}), tried again in a month")
            continue
        tier = 'strong' if points == 25 else 'light' if points >= 22 else None
        if tier:
            found.append([model, family(model), tier])
        elif points == 0 and took >= TEST_MINUTES * 60 - 5:
            # It never answered: a busy free queue (NVIDIA's hosted models at night), not a bad model.
            tried[model] = time.time() - RETRY_AFTER + 86400
        else:
            tried[model] = time.time()
        lines.append(f"{model}: {points}/25 in {took}s, {tier or 'not added'}{f' ({why})' if why else ''}")
    with open(bots.FREE_FOUND, 'w') as f:
        json.dump(found, f, indent=1)
    with open(TRIED, 'w') as f:
        json.dump(tried, f, indent=1)
    working = [m for m, _, _ in bots.FREE if m in here] + [row[0] for row in found]
    state = provider_report(bots.read_json(PROVIDERS_STATE, {}), models, working, results)
    with open(PROVIDERS_STATE, 'w') as f:
        json.dump(state, f, indent=1)
    if lines:
        with open(LOG, 'a') as f:
            f.writelines(f"{time.strftime('%Y-%m-%d %H:%M')} {line}\n" for line in lines)
    print(*(lines or ['no new free models']), sep='\n')


if __name__ == '__main__':
    main()
