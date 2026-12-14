#!/usr/bin/env python3
"""How many free runs start on a model that has not answered in days. No AI, read-only.

For each free model the store knows, over the last N days: runs that began on it, runs that succeeded, runs held by
the free pace (the pace's own wait, never the model's fault), and the error text of the failures. A model with at
least MIN_RUNS runs that were not pace-held and no success at all is a "dead start" model, and every run on it is a
dead start. After the runner sets such a model out for the right length (free-runner.py `dead_streak`), this number
reads 0 for the days after the fix.

The model of a run is read from the run's `usage_json` field "model" (what the engine recorded when the run ended:
the model it was on, or the one it last asked when none answered). Runs are those of agents whose adapter is
`opencode_local`. The store is opened read-only.

    python3 free-dead-starts.py [days]        default 7
    python3 free-dead-starts.py [days] --json
"""
import collections
import datetime
import json
import os
import re
import sqlite3
import sys

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import botyard_home  # noqa: E402

FREE = 'opencode_local'
MIN_RUNS = 3
HELD = re.compile(r'held by the free pace|pace_hold', re.I)


def kind(status, code, text):
    """One word for how a run ended: ok, held (the pace's own wait), or fail."""
    if status == 'succeeded':
        return 'ok'
    if HELD.search(f'{code or ""} {text or ""}'):
        return 'held'
    return 'fail'


def short(text):
    """An error text with its numbers and names folded, so the same refusal counts as one."""
    text = re.sub(r'\s+', ' ', text or '').strip()
    text = re.sub(r'\d[\d,.:-]*', '#', text)
    return text[:90]


def measure(db=None, days=7, now=None, min_runs=MIN_RUNS):
    """{'days', 'runs', 'models': {model: {...}}, 'dead': [model, ...], 'dead_runs': n}."""
    now = now or datetime.datetime.now(datetime.timezone.utc)
    since = (now - datetime.timedelta(days=days)).strftime('%Y-%m-%dT%H:%M:%S')
    path = db or os.path.join(botyard_home.home(), 'studio.db')
    conn = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
    rows = conn.execute("select r.status, r.error_code, coalesce(r.error, ''), r.usage_json from runs r "
                        "join agents a on a.id = r.agent_id where a.adapter_type = ? and r.started_at >= ?",
                        (FREE, since)).fetchall()
    conn.close()
    models = collections.defaultdict(lambda: {'runs': 0, 'ok': 0, 'held': 0, 'fail': 0, 'errors': collections.Counter()})
    for status, code, error, usage in rows:
        try:
            model = (json.loads(usage) if usage else {}).get('model') or ''
        except ValueError:
            model = ''
        if not model:
            continue
        got, how = models[model], kind(status, code, error)
        got['runs'] += 1
        got[how] += 1
        if how == 'fail':
            got['errors'][short(error) or str(code or status)] += 1
    dead = sorted(m for m, g in models.items() if g['ok'] == 0 and g['runs'] - g['held'] >= min_runs)
    return {'days': days, 'runs': sum(g['runs'] for g in models.values()),
            'models': {m: {**g, 'errors': g['errors'].most_common(3)} for m, g in sorted(models.items())},
            'dead': dead, 'dead_runs': sum(models[m]['runs'] - models[m]['held'] for m in dead)}


def render(out):
    lines = [f"last {out['days']} days: {out['runs']} free runs; {out['dead_runs']} began on {len(out['dead'])} "
             f"model(s) with no success at all"]
    for m in out['dead']:
        g = out['models'][m]
        lines.append(f"  {m}: {g['runs'] - g['held']} runs, 0 ok ({g['held']} held by the pace); "
                     f"{'; '.join(f'{n}x {t}' for t, n in g['errors'])}")
    return '\n'.join(lines)


if __name__ == '__main__':
    days = float(next((a for a in sys.argv[1:] if not a.startswith('-')), 7))
    result = measure(days=days)
    print(json.dumps(result, indent=1) if '--json' in sys.argv else render(result))
