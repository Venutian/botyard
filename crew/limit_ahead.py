#!/usr/bin/env python3
"""Moves a bot to its backup AI before its limit runs out, instead of after a run is refused. No AI.

fallback.py asks this every two minutes for each bot on a paid AI (Claude, Codex, Gemini). It is the
decision only: what each AI has left, what this bot's runs usually use, and where the bot should run now.

- The chain: a bot's own AI, then each of its "fallbacks" marked "for": "backup", in the order its file gives
  (crew_set.chain). The first backup's backup is the next one. An AI is in a chain once, so a move never loops.
- What is left: the tool's own reading of each usage window (usage.py: Claude's run logs, Codex's session
  files), less what this yard's runs on that AI used since the reading was taken. Antigravity says only
  which models are used up, and until when.
- What a run needs: the bigger end (three in four) of what this bot's last runs on that AI used, as a share of
  the window. The share a run's tokens (Codex) or cost (Claude) take is learned from the window's own reading
  and every run booked in it. A bot with too few runs there is judged by all runs on that AI, and with none at
  all by DEFAULT_NEED. So a bot whose runs are small keeps using the last part of a window: it is not
  stranded by a flat 10 %.
- An AI covers the run when what is left is at least what the run needs, in every window it has. One that does
  not, and resets within RESET_SOON, is waited for instead of moved off. A bot is moved down the chain to the
  first AI that covers it, and back up only once the AI it left has reset.
- When nothing in the chain covers it, the bot is out of its limit and waits until the first reset.
"""
import time

# Within this long of an AI's reset, a bot waits for it instead of moving to a backup.
RESET_SOON = 30 * 60
# What a run needs when nothing on that AI was ever measured, by the kind of window.
DEFAULT_NEED = {'short': 0.10, 'week': 0.02}
# A window this little used says too little to learn from: a run's share is DEFAULT_NEED there.
LEARN_FROM = 0.05
# A bot's own runs are its measure once it has this many on that AI.
OWN_RUNS = 3
LAST_RUNS = 20
AI_NAMES = {'claude': 'Claude', 'codex': 'Codex', 'gemini': 'Gemini', 'free': 'the free models'}
WEEK_MINUTES = 7 * 24 * 60


def name(ai):
    return AI_NAMES.get(ai, ai)


def when(stamp, now=None):
    """A time as a person reads it here: 14:00, or Fri 14:00 when it is not within the next day."""
    now = time.time() if now is None else now
    if not stamp:
        return 'its reset'
    return time.strftime('%H:%M' if stamp - now < 20 * 3600 else '%a %H:%M', time.localtime(stamp))


def ai_of_run(run, adapter=''):
    """The AI a run used: its booked model says, else the adapter of the bot that ran it."""
    model = str(((run.get('usageJson') or {}).get('model')) or '').lower()
    if model.startswith('claude') and adapter != 'gemini_local':
        return 'claude'
    if model.startswith('gpt') or 'codex' in model:
        return 'codex'
    if model.startswith('gemini'):
        return 'gemini'
    return {'claude_local': 'claude', 'codex_local': 'codex', 'gemini_local': 'gemini', 'opencode_local': 'free'}.get(adapter, '')


def weight(ai, run):
    """What a run took from its AI's window, in that AI's own measure: Claude's limit follows cost, Codex's tokens
    (a cached token counts a tenth)."""
    usage = run.get('usageJson') or {}
    if ai == 'claude' and usage.get('costUsd'):
        return float(usage['costUsd'])
    return float((usage.get('inputTokens') or 0) + (usage.get('outputTokens') or 0) + (usage.get('cachedInputTokens') or 0) / 10)


def stamp(text):
    from datetime import datetime
    try:
        return datetime.fromisoformat(str(text).replace('Z', '+00:00')).timestamp()
    except ValueError:
        return None


def upper(values):
    """Three in four of the values are at most this."""
    got = sorted(v for v in values if v > 0)
    return got[min(len(got) - 1, int(len(got) * 0.75))] if got else 0.0


def kind(window):
    return 'week' if (window.get('minutes') or WEEK_MINUTES) >= WEEK_MINUTES else 'short'


def weight_of_total(ai, row):
    """The same measure as weight(), for the engine's cost totals of one bot and model (costs/by-agent-model):
    a subscription's cost is booked as nothing, so Claude's is its list price."""
    if ai == 'claude':
        return float(((row.get('list') or {}).get('cents') or 0)) / 100
    return float((row.get('inputTokens') or 0) + (row.get('outputTokens') or 0) + (row.get('cachedInputTokens') or 0) / 10)


def window_left(window, ai, runs, bot_runs, now, totals=None):
    """`{'left', 'need', 'resets'}` for one window. `runs` are every run on this AI (any bot), `bot_runs` this bot's.
    `totals(start, end)`, when given, is what every run on this AI used between two times, in weight()'s measure:
    the engine's own sums, so a week of runs is not read one by one."""
    resets = window.get('resets')
    if not resets or resets <= now:
        return {'left': 1.0, 'need': 0.0, 'resets': None}
    used = float(window.get('used') or 0)
    start = resets - (window.get('minutes') or WEEK_MINUTES) * 60
    seen = window.get('seen') or now
    booked = [(stamp(r.get('createdAt')), stamp(r.get('finishedAt')), weight(ai, r)) for r in runs]
    # Only a run that began after the reading was taken is new to it. A run that began before it is in the reading
    # already, even when it ended (or its cost was written) a few seconds later: counted again, and scaled by what the
    # reading says per unit, it read as the whole week gone. The bot then waited a week, no run refreshed the reading,
    # and the wait never cleared (20 Dec 2026: the Codex Artist held until the weekly reset at 24 % of the week used).
    after = sum(w for made, ended, w in booked if made and made > seen and ended)
    if totals is not None:
        before = max(0.0, totals(start, now) - after)
    else:
        before = sum(w for made, ended, w in booked if made and made >= start and made <= seen and ended)
    per = used / before if used >= LEARN_FROM and before > 0 else None
    own = [weight(ai, r) for r in bot_runs[:LAST_RUNS] if r.get('finishedAt')]
    pool = own if len([w for w in own if w > 0]) >= OWN_RUNS else [w for made, ended, w in booked if made and made >= start and ended]
    need = upper(pool) * per if per is not None and upper(pool) > 0 else DEFAULT_NEED[kind(window)]
    left = 1.0 - used - (after * per if per is not None else 0.0)
    return {'left': max(0.0, left), 'need': need, 'resets': resets}


def ai_state(ai, windows, runs=(), bot_runs=(), now=None, room=None, signed_in=True, totals=None):
    """Whether `ai` covers this bot's next run: `{'covers', 'until', 'why'}`. `windows` are the tool's readings
    (none: nothing is known, so it covers); `room` is for Antigravity: `(has_room, until)`."""
    now = time.time() if now is None else now
    if not signed_in:
        return {'covers': False, 'until': None, 'why': f'{name(ai)} is not signed in'}
    if room is not None:
        has, until = room
        return {'covers': bool(has), 'until': None if has else until, 'why': '' if has else f'{name(ai)} is out of its limit'}
    short = []
    for window in windows or []:
        got = window_left(window, ai, runs, bot_runs, now, totals)
        if got['resets'] and got['left'] < got['need']:
            short.append(got)
    if not short:
        return {'covers': True, 'until': None, 'why': ''}
    # The window that holds it longest is the one it waits for.
    until = max(s['resets'] for s in short)
    out = all(s['left'] <= 0.005 for s in short)
    return {'covers': False, 'until': until, 'why': f"{name(ai)} is {'out of' if out else 'low on'} its limit"}


def plan(chain, states, now=None, on=None):
    """Where a bot runs now, from its chain and each AI's state:
    `{'ai': ai}` to run there, `{'wait': until, 'ai': ai, 'why'}` to wait for that AI's reset, or `{'out': until, 'why'}`
    when nothing in the chain covers it. Walks the chain once, so it never loops. `on` is the AI the bot is on now: one
    before it in the chain is not waited for, since the bot already runs past it."""
    now = time.time() if now is None else now
    seen, short = set(), []
    past = chain.index(on) if on in chain else 0
    for at, ai in enumerate(chain):
        if ai in seen:
            continue
        seen.add(ai)
        state = states.get(ai) or {'covers': True}
        if state.get('covers'):
            return {'ai': ai, 'short': short}
        until = state.get('until')
        if until and until - now <= RESET_SOON and at >= past:
            return {'wait': until, 'ai': ai, 'why': state.get('why') or f'{name(ai)} is low on its limit', 'short': short}
        short.append((ai, until, state.get('why') or ''))
    times = [u for _, u, _ in short if u]
    return {'out': min(times) if times else None, 'why': short[0][2] if short else '', 'short': short}


def settle(chain, now_on, picked, moved_until, now=None):
    """The AI a bot goes to: `picked`, except that a bot on a backup goes back up the chain only once the AI it
    left has reset (`moved_until`), so a reading that wobbles does not send it to and fro."""
    now = time.time() if now is None else now
    if now_on not in chain or picked not in chain:
        return picked
    if chain.index(picked) < chain.index(now_on) and moved_until and now < moved_until:
        return now_on
    return picked


# ── what a person reads ─────────────────────────────────────────────────────────────

def moved_line(left, to, until, now=None, too=False):
    """The line on a job when its bot moves off an AI that is low: one plain sentence."""
    return f"{name(left)} was low on its limit{' too' if too else ''}, so this job moved to {name(to)} until {when(until, now)}."


def back_line(own):
    return f'{name(own)} has room again, so this job is back on {name(own)}.'


def out_line(until, now=None):
    """What the map and the phone say of a bot that is out of its limit and has no backup left."""
    return f'Out of its limit. Runs again at {when(until, now)}.' if until else 'Out of its limit. Runs again when it resets.'


def wait_line(ai, until, now=None):
    """Why a bot's runs wait, on its jobs: the near reset, or no backup."""
    return f'{name(ai)} is low on its limit and resets at {when(until, now)}, so this bot waits for it instead of moving'
