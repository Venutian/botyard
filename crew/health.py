#!/usr/bin/env python3
"""The crew's health: runs each check and exits non-zero when any fails. No AI.

    python3 health.py        one line per fault, then a summary
"""
import importlib.util
import os
import sys

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, HERE)


def load(file):
    spec = importlib.util.spec_from_file_location(file.replace('-', '_').replace('.py', ''), os.path.join(HERE, file))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def paused_by_budget(jobs=None):
    """Open jobs a budget holds (studio/server/engine/watch.mjs), each with its reason: work that waits is said."""
    if jobs is None:
        import json
        import urllib.request
        import botyard_home
        studio = botyard_home.studio_id()
        if not studio:
            return []
        try:
            # Only an open job can be held: the open ones are asked for, not the whole board.
            with urllib.request.urlopen(botyard_home.api() + botyard_home.jobs_path(studio, status=('todo', 'in_progress', 'blocked')), timeout=30) as res:
                jobs = json.loads(res.read() or b'[]')
        except OSError:
            return []
    return [f"{j.get('identifier')} {(j.get('title') or '')[:60]}: {(j.get('budgetHold') or {}).get('why')}"
            for j in jobs if j.get('budgetHold') and j.get('status') in ('todo', 'in_progress', 'blocked')]


CHECKS = {'identity': lambda: load('identity-check.py').faults(repos=[os.path.dirname(HERE)]),
          'connectors': lambda: load('connectors-check.py').faults(),
          'not-in-main': lambda: load('not-in-main.py').faults(),
          'open-work': lambda: load('open-work-check.py').faults(),
          'notes-backup': lambda: load('brain-backup-check.py').faults(),
          'folders': lambda: load('folder-check.py').faults(),
          'instructions': lambda: load('instruction-check.py').faults(),
          'main-checkouts': lambda: load('main-checkout.py').faults(dry=True),
          'paused': lambda: paused_by_budget(),
          'care': lambda: load('care-watch.py').faults()}


def main():
    bad = 0
    for name, check in CHECKS.items():
        found = check()
        bad += len(found)
        for line in found:
            print(f'{name}: {line}')
    print('health: ok' if not bad else f'health: {bad} fault(s)')
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
