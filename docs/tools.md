# Tools: the yard's tools, run with a form

The **Tools** page on the map's rail lists the tools a yard has, one card each, grouped by kind. Open a
card, fill its small form, press **Run**: the page shows what the tool prints while it works, then what it
made (pictures, video and sound shown in the page, other files listed to open or save), and keeps the last
runs with how each ended. The phone app has the same page under **Studio → Tools**.

A tool is any program on the computer: a script, a command-line program, a wrapper around a model. Botyard
does not know what a tool does. A small file beside it, `tool.json`, says what it is called, what it takes
and how the form becomes arguments.

## Where tools live

A tool is a folder with a `tool.json` in it. The folder's name is the tool's id (lower-case letters, digits
and dashes). Botyard reads three places; a later one replaces an earlier one with the same id.

| Place | What is there |
|---|---|
| `crew/tools/<id>/` in this repository | The few tools that ship with Botyard and work on a fresh install |
| Each folder listed under `from` in `config/tools.json` | Folders of tools you keep somewhere else, for example in a repository of your own |
| `$BOTYARD_HOME/tools/<id>/` | The yard's own tools. Not there until you make it; it may be a link |

Tools are never picked up from a project's folder by themselves: a bot's run may write there. A folder is
read only because you put it in one of the places above.

`$BOTYARD_HOME/config/tools.json` is optional, and so is everything in it:

```json
{
  "from": ["/home/me/our-tools/manifests"],
  "folders": ["/home/me/Pictures/product"],
  "heavy": ["/home/me/bin/heavy-job"],
  "path": ["/home/me/bin"]
}
```

| Word | Meaning |
|---|---|
| `from` | More folders of tools, each holding `<id>/tool.json` |
| `folders` | More folders a file may be picked from (see "Files") |
| `heavy` | The yard's heavy-job wrapper, as an argument list. A tool with `"heavy": true` is started as `<wrapper...> <program> <arguments...>`, so the wrapper decides when it runs |
| `path` | Folders searched for a tool's program before the service's own `PATH` |

## The ships-with tools

| Tool | Kind | What it does | Needs |
|---|---|---|---|
| Picture facts | Pictures | Says a picture's size, kind and weight | nothing |
| Resize a picture | Pictures | Saves a copy at another width, as PNG, JPEG or WebP | `ffmpeg` |
| Cut a clip | Video | Cuts a few seconds out of a video into an MP4 | `ffmpeg` |
| Check links | Web and pages | Finds links in a folder of HTML files that point at nothing | nothing |
| Folder sizes | Checks | Says what takes the room in a folder | nothing |
| Uncommitted changes | Checks | Shows what is changed and not committed in a project folder | `git` |

A tool whose program is not installed stays on the page and says what is missing.

## tool.json

```json
{
  "name": "Cut a clip",
  "does": "Cuts a few seconds out of a video and saves them as an MP4 that plays everywhere.",
  "kind": "video",
  "command": ["ffmpeg", "-nostdin", "-y", "-ss", "{start}", "-t", "{seconds}", "-i", "{video}",
    { "unless": "sound", "args": ["-an"] },
    "{out}/clip.mp4"],
  "inputs": [
    { "name": "video", "label": "Video", "type": "file", "accept": ["mp4", "mov", "webm"], "required": true },
    { "name": "start", "label": "Start at second", "type": "number", "min": 0, "max": 36000, "default": 0 },
    { "name": "seconds", "label": "Length in seconds", "type": "number", "min": 0.5, "max": 600, "default": 10 },
    { "name": "sound", "label": "Keep the sound", "type": "toggle", "default": true }
  ],
  "heavy": true,
  "limit": "20m"
}
```

### The manifest's words

| Word | Needed | Meaning |
|---|---|---|
| `name` | yes | The card's title, up to 60 characters |
| `does` | yes | One plain line under the title, up to 200 characters |
| `kind` | no | The group the card sits in: `pictures`, `video`, `sound` (sound and voice), `3d`, `web` (web and pages), `phone`, `checks`, `crew`, `other` (the default) |
| `command` | yes | The argument list. The first entry is the program; the rest are its arguments (see "The command") |
| `inputs` | no | The form's fields, up to 24 (see "Inputs") |
| `heavy` | no | `true`: start it through the yard's heavy-job wrapper when `config/tools.json` names one. `"itself"`: the tool queues itself; the card says it is heavy and nothing is wrapped. Default `false` |
| `limit` | no | The longest it may run: `90s`, `20m`, `2h`. Default `10m`, at most `12h`. It is stopped when the time is up |
| `reads` | no | `true`: it only reads and changes nothing. The card says so |
| `outside` | no | What it changes outside the yard: `sends`, `publishes`, `deletes` or `spends`. Such a tool is listed and cannot be started from the page (see "What a run is held to") |
| `many` | no | `true`: more than one run of it may go at the same time. Default: one at a time |
| `answer` | no | `true`: what it prints is the result (a report, a list), so the page does not say "it made no files" |
| `printed` | no | `true`: file paths it prints, one on a line, count as results when they are inside the yard's folders |
| `results` | no | Where its files land: `{out}` (the default, the run's own folder) or one folder input, written `{name}`. Files newer than the run's start in that folder are the results |
| `cwd` | no | The folder it starts in: `{out}` (the default), `{tool}` (the tool's own folder) or one needed folder input |
| `env` | no | Fixed variables for the program, `{ "NAME": "value" }`, upper-case names. A value may use `{out}`, `{tool}` and `{home}`, never an input |
| `needs` | no | Other programs it calls, by name, so the card can say which one is missing |
| `note` | no | One more line on the tool's page, up to 300 characters: what to know before running it |

### The command

Each argument is one string, and stays one argument whatever a value holds. Nothing is ever run through a
shell, so quotes, spaces, `;`, `$(...)` and the like in a value are plain characters.

| In an argument | Becomes |
|---|---|
| `{name}` | The value of the input `name` |
| `{out}` | The run's own folder, made empty for it: `$BOTYARD_HOME/tool-runs/<run>/out` |
| `{tool}` | The tool's own folder, where `tool.json` is |
| `{home}` | The yard's home folder |
| `{ "when": "name", "args": [...] }` | These arguments, only if the input has a value (a toggle: only if it is on) |
| `{ "unless": "name", "args": [...] }` | These arguments, only if the input is empty or off |

The program is `{node}` (the Node that runs Botyard), a name looked up on the path, an absolute path, or a
path that starts with `{tool}/`. It is never an input.

A plain argument may only use inputs that always have a value: needed ones and ones with a default. An
input that may be empty goes in a `when` group, and a toggle only ever in `when` or `unless`. A manifest
that breaks this is not loaded, and the page says why under "could not be read".

### Inputs

Every input has `name` (lower-case letters, digits and `_`, used in `{name}`), `type`, and may have
`label` (the field's title), `hint` (a line under it), `required` and `default`.

| Type | The form shows | Also takes | Checked |
|---|---|---|---|
| `text` | A line of text; a box with `"lines": true` | `max` (characters, default 500, at most 8000), `pattern` (a regular expression the whole text must match), `dash: true` | No control characters; no line breaks unless `lines`; may not begin with `-` unless `dash`, so a text cannot pose as an option |
| `number` | A number field | `min`, `max`, `step`, `whole: true` | A real number inside the bounds; whole if asked |
| `choice` | A list to pick from | `options`: strings, or `{ "value", "label" }` | One of the options |
| `file` | A button that opens the yard's folders to pick from | `accept` (file endings, without the dot), `folder: true` to pick a folder | See "Files" |
| `toggle` | A switch | | On or off; default off |

A name the manifest does not list is refused, not ignored.

### Files

A file input is picked from a list, never typed. The list starts at the yard's folders:

- each project's folder,
- the library's folders,
- the folders under `folders` in `config/tools.json`,
- the results of earlier runs, so one tool's result can be the next one's input.

Botyard resolves what was picked (links followed) and takes it only if it is inside one of those folders,
is not a hidden file or folder (a name starting with a dot), is not in the yard's `keys/` or `config/`, is
the right thing (a file, or a folder for `folder: true`) and has an ending from `accept`.

## What a run is held to

- Only a listed tool starts, with the argument list its manifest builds from checked inputs.
- One run of a tool at a time unless it says `many`; six runs in all.
- It is stopped at its time limit. **Stop** stops it sooner. Stopping Botyard stops it too.
- A `heavy` tool goes through the heavy-job wrapper, so the computer is not swamped.
- The program gets the service's environment without its keys: any variable whose name looks like a
  token, secret, password or key is left out. It also gets `BOTYARD_HOME`, `BOTYARD_TOOL` (the tool's
  folder), `BOTYARD_TOOL_RUN` (the run's id), `BOTYARD_TOOL_OUT` (the run's folder) and `BOTYARD_SET_BY`.
- Every run is recorded in `$BOTYARD_HOME/tool-runs/<run>/`: `run.json` (who started it, when, the
  inputs, the argument list, how it ended, where the results are), `output.log` (what it printed, up
  to 4 MB) and `out/`. The last 100 runs are kept.
- A tool marked `outside` (it sends, publishes, deletes or spends) is on the page with what it does and
  the reason it is not started there. Run it from a terminal, or have a bot do it through a card. This
  version has no way to start one from the page.
- The sample yard (`--demo`) lists its tools and runs none.

## Who may ask

Running a program is the owner's alone, so the paths are held as tightly as the service's own settings.

| Path | Who it answers |
|---|---|
| `GET /api/studio/tools` | The list: tools, the last runs, files that could not be read |
| `POST /api/studio/tools` | `{ "action": "run", "tool", "inputs" }` gives `{ "run" }`; `{ "action": "stop", "run" }` |
| `GET /api/studio/tools/run?id=&from=` | A run: its state, what it printed from byte `from`, its results |
| `GET /api/studio/tools/files?dir=&accept=&folder=1` | One folder of the picker |
| `GET /api/studio/tools/file?run=&n=` | Result number `n` of a run (`&download=1` to save it) |

All of them answer only the map's own page on this computer: a call that came through a proxy or a
tunnel gets the sign-in page instead, a call with another site's `Origin` or another host name is
refused, a `POST` with no `Origin` is refused, and so is any call that carries a bot's pass or a script's
key, or that a bot's process made. A signed-in device on the home network reads the map and does not run
tools from the browser.

Away from the computer the owner uses the phone app. Its door has the same five paths under `/v1/tools`,
answered only for a paired phone's key and never for a bot. The run's record says which it was:
`owner (page)` or `owner (phone)`.

**A manifest is code you trust.** It names a program that runs as you, like a line in a shell profile or
a page of your own. Put a `tool.json` only where you would put a script you run yourself.

## Writing one

1. Make the folder: `$BOTYARD_HOME/tools/my-tool/`.
2. Write `tool.json`. Start from one in `crew/tools/`.
3. Open **Tools**. The card is there; nothing needs restarting. If the file is wrong, the page says what
   is wrong with it.
4. Run it once with the form.

A script kept in the tool's folder is started as `["{node}", "{tool}/script.mjs", ...]`, or with any
other program: `["python3", "{tool}/script.py", ...]`.

Code: `studio/server/lib/tool-manifest.mjs` (the manifest and the input checks),
`studio/server/lib/tools.mjs` (the runner and the paths), `studio/src/ui/studio-tools.js` (the page),
`src/screens/Tools.tsx` (the phone), tests in `studio/test/tools.test.mjs` and `tools/tools-test.mjs`.
