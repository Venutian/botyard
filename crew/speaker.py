#!/usr/bin/env python3
"""Botyard's voice on a Cast speaker (a Google Nest Mini, Nest Audio, a Chromecast or a speaker group). No AI.

It watches the yard and says out loud what you would otherwise have to look up: a new card that needs you,
work merged into main, a ruling. The voice is made on this computer with Piper; the speaker is only sent a
short sound file, served from here for two minutes.

The speaker stays yours. While anything else is on it (music cast from YouTube Music or Spotify, a podcast,
a timer), nothing is said and nothing is stopped: what came up is held and said in one line once the speaker
is free again. After speaking, the speaker is handed back idle, with its own volume as it was.

    speaker.py               keep watching (the timetable's `speaker` keeper)
    speaker.py say TEXT      say TEXT now (quiet hours do not apply; a busy speaker still waits, or --over)
    speaker.py find          list the Cast speakers on the network
    speaker.py setup         make the private Python and fetch the voice (about 120 MB, once)
    speaker.py status        the settings and whether the speaker answers

Settings, all optional except the speaker, in `speaker.json` in Botyard's config folder:
    {"speaker": "Kitchen speaker" or "192.168.1.40", "volume": 0.45, "quiet": "23:00-08:00",
     "say": ["cards", "merged", "ruling"], "per_hour": 8, "voice": "en_US-lessac-medium"}
"""
import datetime
import json
import os
import re
import secrets
import socket
import sys
import tempfile
import threading
import time
import wave

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import botyard_home  # noqa: E402

DEFAULTS = {
    'speaker': '',
    'volume': 0.45,
    'quiet': '23:00-08:00',
    'say': ['cards', 'merged', 'ruling'],
    'per_hour': 8,
    'voice': 'en_US-lessac-medium',
    'botyard': '',
}
# What may be said. `cards` is every new "Needs you" card; the rest are kinds of the map's day feed.
KINDS = {'cards', 'merged', 'ruling', 'done', 'blocking', 'stopped', 'started'}
# The cards the map counts as waiting for you (studio/server/lib/cards.mjs DECISION_KINDS).
DECISION_KINDS = {'approval', 'question'}
SEEN_FOR_MS = 14 * 24 * 3600 * 1000
GONE_FOR_MS = 30 * 60 * 1000
LOOK_EVERY_S = 20
SERVE_FOR_S = 120
HELD_FOR_S = 3 * 3600
LEAD_SILENCE_S = 0.35
TAIL_SILENCE_S = 0.8
MAX_WORDS_ITEM = 16
# The Cast apps that mean "nothing is on": no app at all, or the idle screen.
IDLE_APPS = {None, '', 'E8C28D3C'}
VOICE_URL = 'https://huggingface.co/rhasspy/piper-voices/resolve/main'


# ---------------------------------------------------------------- where things are

def places(env=None):
    p = botyard_home.places(env)
    root = os.path.join(p['home'], 'speaker')
    return {
        'root': root,
        'venv': os.path.join(root, 'venv'),
        'python': os.path.join(root, 'venv', 'bin', 'python'),
        'voices': os.path.join(root, 'voices'),
        'state': os.path.join(root, 'state.json'),
        'settings': os.path.join(p['config'], 'speaker.json'),
    }


def settings(env=None):
    """The settings file laid over the defaults; a missing or broken file is the defaults."""
    out = dict(DEFAULTS)
    try:
        with open(places(env)['settings']) as f:
            given = json.load(f)
        if isinstance(given, dict):
            out.update({k: v for k, v in given.items() if k in DEFAULTS})
    except (OSError, ValueError):
        pass
    out['say'] = [k for k in (out['say'] if isinstance(out['say'], list) else []) if k in KINDS]
    try:
        out['volume'] = min(1.0, max(0.05, float(out['volume'])))
    except (TypeError, ValueError):
        out['volume'] = DEFAULTS['volume']
    try:
        out['per_hour'] = max(1, int(out['per_hour']))
    except (TypeError, ValueError):
        out['per_hour'] = DEFAULTS['per_hour']
    return out


def botyard_url(conf, env=None):
    env = os.environ if env is None else env
    return (conf.get('botyard') or f'http://127.0.0.1:{env.get("PORT") or 5274}').rstrip('/')


# ---------------------------------------------------------------- what to say (no speaker needed)

def in_quiet(quiet, now):
    """True when `now` (a datetime) is inside "HH:MM-HH:MM", which may run past midnight. Bad or empty: never."""
    m = re.fullmatch(r'\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*', str(quiet or ''))
    if not m:
        return False
    a = int(m[1]) * 60 + int(m[2])
    b = int(m[3]) * 60 + int(m[4])
    t = now.hour * 60 + now.minute
    if a == b:
        return False
    return a <= t < b if a < b else (t >= a or t < b)


REF = re.compile(r'\(?\b[A-Z]{2,6}-\d+\b\)?:?')


def spoken(text, words=MAX_WORDS_ITEM):
    """A card title or feed line as something worth hearing: no job numbers, no repeats, short."""
    text = REF.sub(' ', str(text or ''))
    text = re.sub(r'\b(Unblock|Fix \d+ of|Check|Plan|Audit)\s*:\s*', lambda m: m[1] + ' ', text)
    text = re.sub(r'\s*:\s*(:\s*)+', ': ', text)
    text = re.sub(r'[`*_#>\[\]]', '', text)
    text = re.sub(r'\s+', ' ', text).strip(' :;,-')
    parts = text.split(' ')
    if len(parts) > words:
        text = ' '.join(parts[:words]).rstrip(' :;,-')
    return text


def number(n):
    return ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][n] if 0 <= n <= 10 else str(n)


def plural(n, one, many=None):
    return f'{number(n)} {one if n == 1 else (many or one + "s")}'


def line_for(items):
    """One thing to say for everything that came up. A few items are read out; many are counted."""
    if not items:
        return ''
    cards = [i for i in items if i['kind'] == 'cards']
    rest = [i for i in items if i['kind'] != 'cards']
    if len(items) <= 2:
        out = []
        for i in items:
            if i['kind'] == 'cards':
                out.append(f'A card needs you: {spoken(i["text"])}.')
            else:
                out.append(f'{spoken(i["text"])}.')
        return ' '.join(out)
    bits = []
    if cards:
        bits.append(plural(len(cards), 'new card'))
    by = {}
    for i in rest:
        by[i['kind']] = by.get(i['kind'], 0) + 1
    names = {'merged': ('merge', None), 'ruling': ('ruling', None), 'done': ('finished job', None),
             'blocking': ('blocked check', None), 'stopped': ('stopped job', None), 'started': ('started job', None)}
    for kind, n in by.items():
        one, many = names.get(kind, (kind, None))
        bits.append(plural(n, one, many))
    head = (', '.join(bits[:-1]) + ' and ' + bits[-1]) if len(bits) > 1 else bits[0]
    first = cards[0] if cards else items[0]
    lead = 'First card' if cards else 'Latest'
    return f'Botyard: {head}. {lead}: {spoken(first["text"])}.'


def remembered(state, now_ms):
    """Card keys already met, with when: kept two weeks, so a card that drops off the list and comes back
    is not new again. An older state kept a plain list of keys; those count as met now."""
    seen = state.get('seen') or {}
    if isinstance(seen, list):
        seen = {k: now_ms for k in seen}
    return {k: t for k, t in seen.items() if isinstance(t, (int, float)) and now_ms - t < SEEN_FOR_MS}


def new_items(needs, feed, state, say, now_ms):
    """What is new since the last look, and the state to keep. The first look only learns what is there.

    A card is said only when it is a decision the owner is asked for (an approval or a question): what the map
    counts as waiting for you. Blocked jobs, failed runs and reviews come and go on their own and are not said."""
    seen = remembered(state, now_ms)
    since = state.get('since')
    first = since is None
    out = []
    open_keys = []
    closed_keys = []
    for card in needs or []:
        if card.get('kind') not in DECISION_KINDS:
            continue
        key = card.get('key') or f'{card.get("kind")}:{card.get("id") or card.get("title")}'
        (closed_keys if card.get('archived') or card.get('read') else open_keys).append(key)
        met = key in seen
        seen.setdefault(key, now_ms)
        if first or met or card.get('archived') or card.get('read'):
            continue
        if 'cards' in say:
            out.append({'kind': 'cards', 'text': card.get('title') or '', 'at': now_ms, 'key': key})
    newest = since or 0
    for line in feed or []:
        at = line.get('at') or 0
        newest = max(newest, at)
        if first or at <= (since or 0):
            continue
        if line.get('kind') in say:
            out.append({'kind': line['kind'], 'text': line.get('text') or '', 'at': at})
    out.sort(key=lambda i: i['at'])
    newest_keys = sorted(seen, key=seen.get)[-2000:]
    kept = {'seen': {k: seen[k] for k in newest_keys}, 'open': sorted(set(open_keys))[-500:], 'closed': sorted(set(closed_keys))[-500:], 'since': newest if newest else (since if since is not None else now_ms)}
    return out, kept


def still_open(held, open_keys, closed_keys=(), now_ms=0, gone_for_ms=GONE_FOR_MS):
    """Held items without the cards answered or archived meanwhile: nobody needs to hear about those.

    A card read or archived is dropped at once. A card missing from the list is dropped only once it has been
    missing for `gone_for_ms`: a busy or restarting Botyard can answer with a short list for a while, and a
    card held through the night must not be lost to one bad answer."""
    opened, closed = set(open_keys), set(closed_keys)
    out = []
    for i in held:
        if i['kind'] != 'cards':
            out.append(i)
            continue
        key = i.get('key')
        if key in closed:
            continue
        if key in opened:
            i.pop('missing_since', None)
            out.append(i)
            continue
        i.setdefault('missing_since', now_ms)
        if now_ms - i['missing_since'] < gone_for_ms:
            out.append(i)
    return out


class Pace:
    """At most `per_hour` things said an hour; the rest wait for the next free slot and are said together."""

    def __init__(self, per_hour, said=None):
        self.per_hour = per_hour
        self.said = list(said or [])

    def may(self, now):
        self.said = [t for t in self.said if now - t < 3600]
        return len(self.said) < self.per_hour

    def mark(self, now):
        self.said.append(now)


# ---------------------------------------------------------------- the sound file

def with_silence(path, lead=LEAD_SILENCE_S, tail=TAIL_SILENCE_S):
    """Pad a WAV with silence: Cast speakers clip the first and last part of a short clip."""
    with wave.open(path, 'rb') as w:
        params = w.getparams()
        frames = w.readframes(w.getnframes())
    pad = lambda s: b'\x00' * (int(params.framerate * s) * params.sampwidth * params.nchannels)  # noqa: E731
    with wave.open(path, 'wb') as w:
        w.setparams(params)
        w.writeframes(pad(lead) + frames + pad(tail))


_voices = {}


def to_mp3(wav_path):
    """The WAV as an MP3 beside it. A Google Home Mini (first generation) reboots on a WAV; every Cast speaker
    plays MP3."""
    import lameenc  # the private Python only
    with wave.open(wav_path, 'rb') as w:
        rate, channels, frames = w.getframerate(), w.getnchannels(), w.readframes(w.getnframes())
    enc = lameenc.Encoder()
    enc.set_bit_rate(96)
    enc.set_in_sample_rate(rate)
    enc.set_channels(channels)
    enc.set_quality(2)
    out = wav_path[:-4] + '.mp3'
    with open(out, 'wb') as f:
        f.write(enc.encode(frames) + enc.flush())
    return out


def make_sound(text, conf, folder, env=None):
    from piper import PiperVoice  # the private Python only
    name = conf['voice']
    model = os.path.join(places(env)['voices'], f'{name}.onnx')
    if name not in _voices:
        if not os.path.exists(model):
            raise RuntimeError(f'the voice {name} is not here; run: speaker.py setup')
        _voices[name] = PiperVoice.load(model)
    path = os.path.join(folder, f'{secrets.token_hex(8)}.wav')
    with wave.open(path, 'wb') as w:
        _voices[name].synthesize_wav(text, w)
    with_silence(path)
    return to_mp3(path)


def own_address(towards):
    """This computer's address on the network the speaker is on."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect((towards, 9))
        return s.getsockname()[0]
    finally:
        s.close()


AUDIO_TYPES = {'.mp3': 'audio/mpeg', '.wav': 'audio/wav'}


def serve_once(path, host, seconds=SERVE_FOR_S):
    """Serve one file at a random address for a short while; returns its URL."""
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    token = secrets.token_urlsafe(12)
    body = open(path, 'rb').read()
    ext = os.path.splitext(path)[1].lower()
    kind = AUDIO_TYPES.get(ext, 'application/octet-stream')

    class One(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            if self.path != f'/{token}{ext}':
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header('Content-Type', kind)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass

    server = ThreadingHTTPServer((host, 0), One)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    stop = threading.Timer(seconds, server.shutdown)
    stop.daemon = True  # never keeps the process alive after the sound is said
    stop.start()
    return f'http://{host}:{server.server_address[1]}/{token}{ext}'


# ---------------------------------------------------------------- the speaker

def looks_like_address(text):
    return bool(re.fullmatch(r'\d{1,3}(\.\d{1,3}){3}', str(text or '').strip()))


def connect(target, timeout=12):
    """The speaker named `target` (its name in Google Home, or its address), connected; or None."""
    import pychromecast
    target = str(target or '').strip()
    hosts = [target] if looks_like_address(target) else None
    names = None if hosts else [target]
    casts, browser = pychromecast.get_listed_chromecasts(friendly_names=names, known_hosts=hosts, discovery_timeout=8)
    try:
        if hosts:
            casts = [c for c in casts if c.cast_info.host == target]
        if not casts:
            return None
        cast = casts[0]
        # Discovery must keep running until the connection is up, or a speaker found by name never connects.
        cast.wait(timeout=timeout)
        return cast
    finally:
        browser.stop_discovery()


MEDIA_RECEIVER = 'CC1AD845'
TITLE = 'Botyard'


def busy(cast):
    """Something of the owner's is on the speaker: an app other than the idle screen. The plain media player
    counts as free only when it holds nothing, or only Botyard's own sound (a run that stopped half-way)."""
    if cast.status is None or cast.status.app_id in IDLE_APPS:
        return False
    if cast.status.app_id != MEDIA_RECEIVER:
        return True
    media = getattr(cast, 'media_controller', None)
    status = getattr(media, 'status', None)
    if status is None:
        return False
    ours = (status.title or '') == TITLE
    return not ours and status.player_state in ('PLAYING', 'BUFFERING', 'PAUSED')


def play(cast, url, volume, log=print):
    """Say one sound file and hand the speaker back as it was. False if the speaker became busy first."""
    mc = cast.media_controller
    before = cast.status.volume_level if cast.status else None
    cast.set_volume(volume)
    mc.play_media(url, AUDIO_TYPES.get(os.path.splitext(url)[1], 'audio/mpeg'), title=TITLE)
    mc.block_until_active(timeout=10)
    started = time.time()
    playing_seen = False
    while time.time() - started < 90:
        time.sleep(0.5)
        state = (mc.status.player_state or '') if mc.status else ''
        if state in ('PLAYING', 'BUFFERING'):
            playing_seen = True
        elif playing_seen and state in ('IDLE', ''):
            break
        # Someone cast something over us: theirs wins, we leave it be.
        if cast.status and cast.status.app_id not in IDLE_APPS | {MEDIA_RECEIVER}:
            log('speaker: something else started on the speaker; leaving it')
            return True
    try:
        cast.quit_app()
    except Exception:  # noqa: BLE001 - the speaker may have moved on already
        pass
    if before is not None:
        time.sleep(0.5)
        cast.set_volume(before)
    return True


def say_now(text, conf, over=False, env=None, log=print):
    """Say `text` on the speaker. Returns 'said', 'busy' or a reason it could not."""
    if not conf['speaker']:
        return 'no speaker is set in speaker.json'
    cast = connect(conf['speaker'])
    if cast is None:
        return f'the speaker {conf["speaker"]!r} did not answer'
    try:
        if busy(cast) and not over:
            return 'busy'
        with tempfile.TemporaryDirectory() as folder:
            path = make_sound(text, conf, folder, env)
            url = serve_once(path, own_address(cast.cast_info.host))
            play(cast, url, conf['volume'], log)
        return 'said'
    finally:
        cast.disconnect(timeout=3)


# ---------------------------------------------------------------- the watch

def fetch_json(url, timeout=15):
    import urllib.request
    with urllib.request.urlopen(url, timeout=timeout) as r:
        return json.load(r)


def read_state(env=None):
    try:
        with open(places(env)['state']) as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def write_state(state, env=None):
    path = places(env)['state']
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(state, f)
    os.replace(tmp, path)


def look(conf, env=None):
    base = botyard_url(conf, env)
    needs = fetch_json(f'{base}/api/studio/needs').get('needs') or []
    feed = ((fetch_json(f'{base}/api/studio').get('manager') or {}).get('feed')) or []
    return needs, feed


def stamped(text):
    print(f'{datetime.datetime.now():%Y-%m-%d %H:%M:%S} {text}', flush=True)


def watch(env=None, log=stamped, clock=time.time, sleep=time.sleep):
    state = read_state(env)
    held = [i for i in state.get('held') or [] if clock() * 1000 - i.get('at', 0) < HELD_FOR_S * 1000]
    pace = Pace(settings(env)['per_hour'], state.get('said'))
    log('speaker: watching')
    while True:
        conf = settings(env)
        pace.per_hour = conf['per_hour']
        try:
            needs, feed = look(conf, env)
            found, kept = new_items(needs, feed, state, conf['say'], int(clock() * 1000))
            state.update(kept)
            held = still_open(held, kept['open'], kept['closed'], int(clock() * 1000)) + found
        except Exception as err:  # noqa: BLE001 - Botyard restarting is normal; look again next time
            log(f'speaker: could not read the yard: {err}')
        now_s = clock()
        held = [i for i in held if now_s * 1000 - i.get('at', 0) < HELD_FOR_S * 1000 or i['kind'] == 'cards']
        quiet = in_quiet(conf['quiet'], datetime.datetime.now())
        if held and conf['speaker'] and not quiet and pace.may(now_s):
            text = line_for(held)
            try:
                result = say_now(text, conf, env=env, log=log)
            except Exception as err:  # noqa: BLE001 - a speaker that drops off the network is said, not fatal
                result = f'failed: {err}'
            if result == 'said':
                log(f'speaker: said: {text}')
                pace.mark(now_s)
                held = []
            elif result != 'busy':
                log(f'speaker: {result}')
        state['held'] = held[-50:]
        state['said'] = pace.said
        write_state(state, env)
        sleep(LOOK_EVERY_S)


# ---------------------------------------------------------------- set-up and the private Python

def setup(env=None, log=print):
    import subprocess
    import urllib.request
    p = places(env)
    if not os.path.exists(p['python']):
        log('making the private Python ...')
        subprocess.run([sys.executable, '-m', 'venv', p['venv']], check=True)
    subprocess.run([p['python'], '-m', 'pip', 'install', '-q', '--upgrade', 'pychromecast', 'piper-tts', 'lameenc'], check=True)
    voice = settings(env)['voice']
    m = re.fullmatch(r'([a-z]{2})_([A-Z]{2})-([a-z0-9_]+)-(x_low|low|medium|high)', voice)
    if not m:
        raise SystemExit(f'the voice name {voice!r} is not a Piper voice name like en_US-lessac-medium')
    os.makedirs(p['voices'], exist_ok=True)
    for ext in ('.onnx', '.onnx.json'):
        dest = os.path.join(p['voices'], voice + ext)
        if os.path.exists(dest):
            continue
        url = f'{VOICE_URL}/{m[1]}/{m[1]}_{m[2]}/{m[3]}/{m[4]}/{voice}{ext}'
        log(f'fetching {url}')
        urllib.request.urlretrieve(url, dest + '.part')
        os.replace(dest + '.part', dest)
    if not os.path.exists(p['settings']):
        os.makedirs(os.path.dirname(p['settings']), exist_ok=True)
        with open(p['settings'], 'w') as f:
            json.dump({'speaker': ''}, f, indent=2)
        log(f'now name your speaker in {p["settings"]} (speaker.py find lists them)')
    log('set up')


def in_private_python(env=None):
    """Run in the private Python when it is there, so pychromecast and Piper are found."""
    py = places(env)['python']
    if os.path.exists(py) and os.path.realpath(sys.prefix) != os.path.realpath(places(env)['venv']):
        os.execv(py, [py, os.path.realpath(__file__), *sys.argv[1:]])


def main(argv):
    # The timetable keeps the output in the helper's log: a line is written when it is said, not at exit.
    sys.stdout.reconfigure(line_buffering=True)
    cmd = argv[0] if argv else 'watch'
    if cmd == 'setup':
        return setup()
    in_private_python()
    conf = settings()
    if cmd == 'watch':
        if not os.path.exists(places()['python']):
            raise SystemExit('the speaker is not set up; run: speaker.py setup')
        return watch()
    if cmd == 'say':
        over = '--over' in argv
        text = ' '.join(a for a in argv[1:] if a != '--over').strip()
        if not text:
            raise SystemExit('say what? speaker.py say "text"')
        result = say_now(text, conf, over=over)
        print(result if result != 'busy' else 'the speaker is playing something; nothing said (add --over to say it anyway)')
        return 0 if result == 'said' else 1
    if cmd == 'find':
        import pychromecast
        casts, browser = pychromecast.get_chromecasts(timeout=10)
        browser.stop_discovery()
        for c in casts:
            print(f'{c.cast_info.friendly_name}\t{c.cast_info.host}\t{c.cast_info.model_name}')
        if not casts:
            print('no Cast speakers answered on this network')
        return 0
    if cmd == 'status':
        print(json.dumps({**conf, 'settings_file': places()['settings']}, indent=2))
        if conf['speaker']:
            cast = connect(conf['speaker'])
            print('speaker: ' + ('not answering' if cast is None else f'answering, {"busy" if busy(cast) else "free"}'))
            if cast:
                cast.disconnect(timeout=3)
        return 0
    raise SystemExit(__doc__)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]) or 0)
