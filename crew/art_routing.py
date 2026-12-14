"""Keeps Codex for visual art. No AI, no engine, no keys: it reads and plans over a CrewSet.

Codex belongs to one bot, the art bot ("artOnly": true in its file), and only for pictures. Every other bot (the lead,
the checkers, the free builder, the researcher) has no Codex assignment, fallback, backup or lane. setup-bots.py
--art-routing audit|dry|apply uses this to read the crew, preview the changes to a studio's own files, and make them.

A crew turns the rule on with "codexPolicy": "art-only" in its crew.json. From then on crew_set.py drops Codex from every
other bot's fallbacks however a file or an engine copy says, and refuses to run the art bot on anything but Codex.

What the art bot can make is what the installed Codex route is known to do, not what would be convenient: raster images
through its image generation, vector art written as code (SVG), and 3D made by code (a script it writes and runs, such as
a headless Blender script that exports a GLB, or a Three.js scene). It has no mesh generator, so it refuses a generated mesh.
"""
import copy
import json
import os

import crew_set

HERE = os.path.dirname(os.path.realpath(__file__))
# The art bot is shipped as a template, not in crew/bots: a new studio has no Codex, so it gets the art bot only when
# its owner runs setup-bots.py --art-routing apply.
TEMPLATE = os.path.join(HERE, 'art')
POLICY = 'art-only'
ART_SLUG = 'art-codex'
PAID = ('codex', 'gemini', 'claude')
# What the installed Codex route is proven to make. Add a kind here only once a run of it has made one: a picture from its
# image generation tool (raster-image), an SVG it wrote (vector-svg), a GLB exported by a Blender script it wrote and ran
# headless (3d-code).
PROVEN = ('raster-image', 'vector-svg', '3d-code')
MISSING = {'mesh-3d': 'Codex has no native mesh generation: it makes no mesh from text or a picture. 3D is made only by code it writes (3d-code).'}
# Where a bot that ran on Codex goes: the order the ruling gives (Gemini, then Claude).
MOVE_TO = ('gemini', 'claude')
CHECK_LANES = ('gemini', 'claude')
MOVED_FIELDS = ('model', 'effort', 'minutes', 'turns', 'mayNot')


def template(kind):
    """The art bot's shipped file: kind 'json' (a dict) or 'md' (text)."""
    path = os.path.join(TEMPLATE, f'{ART_SLUG}.{kind}')
    return crew_set.read_json(path) if kind == 'json' else crew_set.read_text(path)


def is_art(spec):
    return bool(spec.get('artOnly'))


def capabilities(spec):
    """What the art bot advertises: only kinds in PROVEN, and the kinds it refuses with the reason."""
    return {'can': [k for k in (spec.get('capabilities') or []) if k in PROVEN],
            'cannot': {k: MISSING.get(k, 'not proven in the installed Codex route') for k in (spec.get('refuses') or MISSING)}}


def accepts(spec, kind):
    """(True, '') when the art bot may take this kind of work, else (False, why). 3D production is refused."""
    if not is_art(spec):
        return False, f"{spec.get('name')} is not the art bot."
    if kind in capabilities(spec)['can']:
        return True, ''
    return False, MISSING.get(kind, f'{kind} is not a kind of art the installed Codex route is proven to make.')


# ── reading ──────────────────────────────────────────────────────────────────────────

def raw(files, slug):
    """A bot's file as written (the repository's and the studio's own laid together), before the policy strips anything."""
    _, repo = files._files(f'{slug}.json')
    base, over = crew_set.read_json(repo) or {}, files.overlay(slug)
    fb = {}
    for src in (base, over):
        for ai, f in (src.get('fallbacks') or {}).items():
            fb[ai] = {**fb.get(ai, {}), **(f or {})}
    return {**crew_set.DEFAULTS, **base, **over, 'fallbacks': fb}


def codex_uses(spec):
    """Every way a bot is assigned Codex: its own AI, a fallback, a backup or a lane."""
    out = []
    if spec.get('ai') == 'codex':
        out.append('ai')
    out += [f'fallbacks.{ai}' for ai in spec.get('fallbacks', {}) if ai == 'codex']
    return out


def free_only_kept(spec, project):
    """True when a checker's file keeps a project on free models alone: no paid AI may check it."""
    only = spec.get('freeOnly') or {}
    return isinstance(only, dict) and any(k.lower() == project.lower() and not v for k, v in only.items())


def findings(files, free_only=()):
    """What is wrong with this crew's Codex routing, as plain lines. Empty when it is right."""
    out = []
    if not files.codex_reserved():
        out.append(f'crew.json has no "codexPolicy": "{POLICY}": nothing stops Codex coming back to an ordinary bot')
    arts = [s for s in files.slugs() if is_art(raw(files, s))]
    if not arts:
        out.append('there is no art bot ("artOnly": true)')
    for slug in files.slugs():
        spec = raw(files, slug)
        name = spec.get('name') or slug
        if is_art(spec):
            if spec.get('ai') != 'codex':
                out.append(f'{name}: the art bot is on {spec.get("ai")}, not Codex')
            if spec.get('fallbacks'):
                out.append(f'{name}: the art bot has fallbacks ({", ".join(spec["fallbacks"])}): it never does general work')
            bad = [k for k in spec.get('capabilities') or [] if k not in PROVEN]
            if bad:
                out.append(f'{name}: advertises {", ".join(bad)}, which the installed Codex route is not proven to make')
            if spec.get('role') != 'artist':
                out.append(f'{name}: the art bot\'s role is "artist", not "{spec.get("role")}"')
            continue
        for use in codex_uses(spec):
            out.append(f'{name}: Codex is assigned ({use})')
        if spec.get('role') == 'checker' and spec.get('ai') == 'free':
            order = [ai for ai, f in spec['fallbacks'].items() if (f or {}).get('for') == 'checks']
            if [ai for ai in order if ai != 'codex'] != list(CHECK_LANES):
                out.append(f'{name}: checks fall back {" then ".join(["free"] + order)}, not free then gemini then claude')
            out += [f'{name}: {project} checks are not marked free-only ("freeOnly")' for project in free_only
                    if not free_only_kept(spec, project)]
    return out


def live_findings(agents, art_names):
    """What the engine holds that breaks the rule: a Codex agent that is not the art bot and can still run. A paused agent
    (the Codex lane apply pauses) runs nothing, so it is no fault."""
    return [f"live engine: {a.get('name')} runs on Codex" for a in agents
            if a.get('adapterType') == 'codex_local' and a.get('name') not in art_names and a.get('status') != 'paused']


# ── planning ─────────────────────────────────────────────────────────────────────────

def plan(files, free_only=()):
    """The changes that bring a crew in line, without making any: {'crew': new own crew.json or None, 'bots': {slug: new own
    <slug>.json}, 'texts': {slug: new own <slug>.md}, 'lanes': [names of Codex lane agents to pause], 'notes': [lines]}. Bots already right are left out."""
    notes, bots, lanes = [], {}, []
    mine = crew_set.read_json(os.path.join(files.own, 'crew.json')) or {}
    new_crew = copy.deepcopy(mine)
    if not files.codex_reserved() or new_crew.get('codexPolicy') != POLICY:
        new_crew['codexPolicy'] = POLICY
        notes.append(f'crew.json: codexPolicy = {POLICY}')
    made = ART_SLUG not in files.slugs()
    if made:
        bots[ART_SLUG] = template('json')
        notes.append(f'{ART_SLUG}.json and .md: the art bot is made (Codex, art only, no fallback)')
    if files.listed_by_studio and ART_SLUG not in (new_crew.get('bots') or []):
        new_crew['bots'] = [*(new_crew.get('bots') or files.crew.get('bots') or []), ART_SLUG]
        notes.append(f'crew.json: adds the art bot {ART_SLUG}')
    for slug in files.slugs():
        spec = raw(files, slug)
        if is_art(spec):
            continue
        over = copy.deepcopy(files.overlay(slug))
        fb = copy.deepcopy(spec['fallbacks'])
        if spec['ai'] == 'codex':
            to = next((ai for ai in MOVE_TO if ai in fb), MOVE_TO[-1])
            moved = {**crew_set.FALLBACK.get(to, {}), **fb.get(to, {})}
            if to == 'gemini' and 'model' not in moved:
                moved['model'] = crew_set.GEMINI_MODELS.get(spec.get('model'), crew_set.ANTIGRAVITY[0])
            over['ai'] = to
            for field in MOVED_FIELDS:
                if field in moved:
                    over[field] = moved[field]
            over.pop('codexOut', None)
            fb.pop(to, None)
            notes.append(f"{spec['name']}: Codex to {to}")
        if 'codex' in fb:
            fb.pop('codex')
            notes.append(f"{spec['name']}: Codex fallback removed")
            if spec['ai'] == 'free':
                lanes.append(crew_set.lane_name(spec['name'], 'codex'))
        if spec['role'] == 'checker' and (over.get('ai') or spec['ai']) == 'free':
            # Free, then Gemini, then Claude; anything else in the file stays after them.
            keep = {ai: {**(fb.get(ai) or {}), 'for': 'checks'} for ai in CHECK_LANES}
            fb = {**keep, **{ai: f for ai, f in fb.items() if ai not in keep}}
            only = spec.get('freeOnly') or {}
            only = {p: [] for p in only} if isinstance(only, list) else dict(only)
            for project in free_only:
                if not free_only_kept({'freeOnly': only}, project):
                    only = {k: v for k, v in only.items() if k.lower() != project.lower()}
                    only[project] = []
                    notes.append(f"{spec['name']}: {project} checks free-only")
            if only or 'freeOnly' in over:
                over['freeOnly'] = only
        if fb != spec['fallbacks']:
            over['fallbacks'] = fb
        if over != files.overlay(slug):
            bots[slug] = over
    return {'crew': new_crew if new_crew != mine else None, 'bots': bots, 'texts': {ART_SLUG: template('md')} if made else {},
            'lanes': sorted(set(lanes)), 'notes': notes}
