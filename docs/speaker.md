# A voice on your speaker

Botyard can say out loud what needs you, on any Cast speaker on your network: a Google Nest Mini, a Nest
Audio, a Chromecast, a speaker group. It says new cards that wait for your decision (an approval or a
question, the ones the map counts as waiting for you), work merged into main, and rulings. Blocked jobs,
failed runs and reviews come and go by themselves and are not said. A card is said once: if it drops off
the list and comes back within two weeks, it is not said again.
Uses no AI: the voice is made on your computer with [Piper](https://github.com/OHF-Voice/piper1-gpl), and
the speaker only fetches a short MP3 from your computer (an MP3 because a first-generation Google Home
Mini restarts when it is sent a WAV).

The speaker stays yours. While you play something on it (music cast from YouTube Music, Spotify, a
podcast), Botyard says nothing and stops nothing. What came up is held and said in one line when the
speaker is free again. After speaking it hands the speaker back idle, at the volume it had.

## Set up

```bash
python3 crew/speaker.py setup      # a private Python with pychromecast and Piper, and the voice (about 120 MB)
python3 crew/speaker.py find       # the Cast speakers on your network
```

Put the speaker's name (as in the Google Home app) or its address in `speaker.json` in Botyard's config
folder (`~/.botyard/config/speaker.json`):

```json
{ "speaker": "Kitchen speaker" }
```

Try it with `python3 crew/speaker.py say "Hello from Botyard"`, then switch on the `speaker` helper on the
Helpers page. It keeps running and looks at the yard every 20 seconds.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `speaker` | none | The speaker's name or address |
| `volume` | `0.45` | The volume Botyard speaks at, 0.05 to 1; the speaker's own volume is put back after |
| `quiet` | `23:00-08:00` | Nothing is said in these hours; what came up is said when they end |
| `say` | `["cards", "merged", "ruling"]` | What is said. Also: `done`, `blocking`, `stopped`, `started` |
| `per_hour` | `8` | At most this many times an hour; the rest is said together in the next free slot |
| `voice` | `en_US-lessac-medium` | Any [Piper voice](https://huggingface.co/rhasspy/piper-voices); run `setup` again after changing it |

Two to three things are read out; more are counted ("three new cards and one merge. First card: ...").
A card you answered or archived before it was said is not said. `speaker.py say --over TEXT` speaks even
over your music; nothing in Botyard does that by itself.

The speaker has to reach your computer on the network to fetch the sound: a firewall that blocks other
devices on your network blocks it too.
