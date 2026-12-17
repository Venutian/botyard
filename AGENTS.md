# Botyard

Botyard runs a crew of AI coding bots on one computer and shows the owner what they do, on the PC and on a phone. It is open source (MIT) and this repository is public.

- `studio/`: the service. `studio/server/engine/` is the engine (jobs, runs, the wake queue, how a bot's tool is started); `studio/server/` and `studio/src/` are the map and its pages; `studio/server/phone.mjs` is what a phone may ask.
- `App.tsx`, `src/`, `modules/`: the phone app (Expo). `desktop/`: the desktop shell. `edge/`: the relay for reaching a yard from outside.
- `crew/`: the starter crew (`crew/bots/`), the helper scripts (`crew/*.py`) and when they run (`crew/timetable.json`).

This file is the one set of project rules. `CLAUDE.md` and `GEMINI.md` only import it. `CONTRIBUTING.md` is the same rules written for a person.

## Done

- `npm test` passes in `studio/`, the crew's tests pass if `crew/` was touched, and `node tools/release-check.mjs` passes from the top folder.
- Every page has a phone view. A page added to the map is also built for the phone in the same change, or carries a note that says to open it on the PC.
- A fix is tested by the thing that was broken, not by a stand-in that could not have failed. Tests come with the change.
- Finished means merged into main.

## Read first

- `studio/docs/how-botyard-works.md`: how the parts fit (23 KB).
- `studio/DECISIONS.md`: what is settled and why. A change that argues with one of those argues with its reason, in that file.
- `docs/` holds one page per feature (`status.md`, `tracks.md`, `retention.md`, `mcp.md` and others); update the page when the feature changes.

## Rules of this project

- **Nothing of one person's set-up goes in the tree:** no names of real bots or products, no paths of one computer, no domains, ids or keys. A yard's own bots and helpers live in its home folder. Tests and examples use made-up names: project "Lighthouse", jobs `LH-12`, bots "Lead", "Builder", "Checker", "Reviewer". `node tools/release-check.mjs` fails on anything else.
- **One home folder:** a folder's name comes from `studio/server/lib/home.mjs` or `crew/botyard_home.py`. New code never writes a folder name by hand, and nothing is written outside `$BOTYARD_HOME` and the project a job belongs to.
- **Variables are `BOTYARD_<NAME>`.**
- **The engine answers this computer only.** A new path for the map goes under `/api/studio/`; a new thing a phone may ask is written out in `studio/server/phone.mjs`. Nothing is passed on raw.
- **No secret is read, printed, logged or stored**, beyond a key a person pastes on purpose, which goes to a file only they can read.
- **No new dependency without a strong reason.** The service runs on Node's own modules and three.js.
- **No test needs an AI tool, a key or an account.** Tests use a stand-in for the bot's tool and an empty home folder in a temp directory. Never point a test at a real yard.
- **Own pages reload fully:** a page in `$BOTYARD_HOME/pages/` is loaded from a copy of its folder; never import a page's files straight from its folder.
- **Plain words** on every page and in every message a person reads: say what happened and what to do next. No em-dashes.

## Commands

Node 22.13 or newer, Python 3.

- In `studio/`: `npm install` once, then `npm test` (node:test, `test/**/*.test.mjs`). One file: `node --test test/<name>.test.mjs`. `npm run check-clone` proves a fresh clone's first five minutes.
- In `crew/`: `python3 -m unittest discover -s tests`. One file: `python3 -m unittest discover -s tests -p 'test_<name>.py'`.
- At the top: `npm test` (the phone app's logic tests), `npm run typecheck`, `node tools/release-check.mjs`.
- `node tools/test-floor.mjs` counts both suites against `tools/test-floor.json`. After adding tests raise the floor to a little under the new count; lower it only when tests were removed on purpose, and say why in the commit.
- `npm run demo` in `studio/` starts a demo yard with made-up data. To try a change by hand use the demo or a temp `BOTYARD_HOME`, never a running yard.
- CI (`.github/workflows/`) runs the release check, both suites and the builds.

## Do not touch without a job that names it

- A running yard: do not stop, restart or reinstall the service, and do not edit a real home folder or its store file from a job.
- Releases: version numbers, `docs/releases/`, `eas.json`, `app.json`, the desktop packaging and anything that publishes. A release is its own job.
- `tools/hooks/` (the commit and push checks) and the lists inside `tools/release-check.mjs`.
- `LICENSE`, `SECURITY.md`.

## What a newcomer gets wrong

- A real name slips in: a product, a bot, a home path or a job number from the yard the bot runs in. Use the made-up names above, also in tests, comments and commit messages.
- `studio/server/engine/api.mjs` and `studio/server/studio.mjs` are changed by many jobs at once. Keep the change there small and merge main before closing.
- A page that reads right on the PC and was never opened at phone width.
- A timing test that passes alone and fails under load: give it a generous bound or a fake clock, not a retry.
- A test that passes on Linux and fails on macOS or Windows: a temp path compared as written (on macOS the temp folder is a link, so compare `fs.realpathSync` of both), a child stopped with a signal Windows does not have, a line end. CI runs the studio's tests on both systems; `studio/tools/other-os-tests.json` names each file left out there, with the reason.

## Commits

One sentence saying what is now true, in plain words: `Off the network, runs wait instead of failing: a failed one starts again by itself, and a health row says so`. No job numbers from a private yard, no attribution or co-author lines, and a GitHub no-reply author (the commit hook checks both).
