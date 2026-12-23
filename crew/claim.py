#!/usr/bin/env python3
"""Take a piece of a project for work outside the board, see who holds what, or let one go. No AI.

A coding session of the owner's (or a person) shows nowhere on the board, so the crew could start the same piece
beside it. This says "this one is mine" to the engine (studio/server/engine/claims.mjs, docs/pieces.md): from then on
new work on the piece is written down for the holder and is not started next to them. A session in a worktree of its
own is noticed by itself some minutes after its first change; taking the piece by hand is for before that, for work in
the project's main folder, and to give the piece its name.

    python3 claim.py list [--project NAME]
    python3 claim.py take --project NAME --piece "WHAT IS BEING MADE" [--area src/render,data/look] [--who NAME] [--hours 12] [--over]
    python3 claim.py release ID [--why TEXT]

`take` again with the same piece renews it. It ends by itself after its hours (12 unless said).
"""
import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import botyard_home  # noqa: E402


def call(method, path, body=None):
    req = urllib.request.Request(botyard_home.api() + path, method=method, headers={'Content-Type': 'application/json'},
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read() or b'null')
    except urllib.error.HTTPError as err:
        said = err.read().decode('utf8', 'replace')
        try:
            said = json.loads(said).get('error') or said
        except ValueError:
            pass
        sys.exit(said)


def line(c):
    area = ', '.join(c.get('areas') or []) or 'no folders named'
    asked = c.get('notes') or []
    out = f"{c['id'][:8]}  {c.get('project') or 'no project'}: {c.get('piece') or '(changes seen in a worktree)'}\n          {c['holder']}, since {c['createdAt'][:16].replace('T', ' ')}; {area}"
    return out + ''.join(f"\n          asked meanwhile: {n['title']}{' (' + n['from'] + ')' if n.get('from') else ''}" for n in asked)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    sub = p.add_subparsers(dest='what', required=True)
    ls = sub.add_parser('list')
    ls.add_argument('--project')
    take = sub.add_parser('take')
    take.add_argument('--project', required=True)
    take.add_argument('--piece', required=True)
    take.add_argument('--area', default='')
    take.add_argument('--who', default='')
    take.add_argument('--hours', type=float, default=0)
    take.add_argument('--over', action='store_true', help='take it from whoever holds it now, when you have agreed it')
    let = sub.add_parser('release')
    let.add_argument('id')
    let.add_argument('--why', default='')
    args = p.parse_args(argv)
    company = botyard_home.studio_id()
    held = lambda project=None: call('GET', f'/companies/{company}/claims' + (f'?project={urllib.parse.quote(project)}' if project else ''))
    if args.what == 'list':
        rows = held(args.project)
        print('\n'.join(line(c) for c in rows) if rows else 'Nobody holds a piece now.')
    elif args.what == 'take':
        made = call('POST', f'/companies/{company}/claims', {'project': args.project, 'piece': args.piece, 'areas': args.area, 'who': args.who,
                                                             'hours': args.hours, 'over': args.over, 'folder': os.getcwd()})
        print(f"Yours until {made['until'][:16].replace('T', ' ')} UTC: {args.piece}. Let it go with: python3 {os.path.realpath(__file__)} release {made['id'][:8]}")
    else:
        found = [c for c in held() if c['id'].startswith(args.id)]
        if len(found) != 1:
            sys.exit(f'No piece held under {args.id}.' if not found else f'{args.id} fits more than one: give more of its id.')
        call('POST', f"/claims/{found[0]['id']}/release", {'why': args.why})
        print(f"Let go: {found[0].get('piece') or found[0]['holder']}.")


if __name__ == '__main__':
    main()
