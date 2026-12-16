# Botyard and other tools that run AI coding agents

Botyard is not the only open tool that runs several AI coding agents for you. This page puts it beside the five a
newcomer is most likely weighing, so you can pick the one that fits. What it says about each other tool comes from
that tool's own site, docs or repository, linked under [Sources](#sources), read on 16 December 2026. Tools change
quickly: check their pages for anything that decides your choice.

## Side by side

| | Where it runs | Model paid by | Work approved by | Phone app | Licence |
|---|---|---|---|---|---|
| **Botyard** | One computer of yours | You | A second bot's check, then your yes on a card | Android | MIT |
| **Nuphos** | Your computer or server, or its cloud | You; its cloud computers cost extra | Cards before risky actions | iPhone, Android | Apache-2.0 |
| **OpenHands** | Your computer, Docker, or its cloud | You | Not described in its overview | Not stated | MIT |
| **Vibe Kanban** | Your own computer | You | You, in its diff view, then a pull request | Not stated | Apache-2.0 |
| **Claude Squad** | Your own computer, in a terminal | You | You, in its diff view | Not stated | AGPL-3.0 |
| **Emdash** | Your computers, locally or over SSH | You | You, with pull requests and CI in the app | Not stated | Apache-2.0 |

What each is best at, and the detail behind the table:

- **Botyard**: a crew that keeps working by itself on one computer (Linux, macOS, Windows), which you follow and steer
  from a phone. Bots run on your Claude, ChatGPT or Google plan through their own tools, or on free models through
  OpenCode; Botyard has no account and no charge. Each job is built, then checked by a second bot on another model,
  with a final check when they disagree. Bots cannot push. Merging and anything that leaves the computer waits for
  your yes on a card.
- **Nuphos**: always-on bots that a team shares in group chats, with Kubernetes clusters and cloud resources among
  what they reach. A desktop app (macOS, Windows, Linux) on your laptop or your own server, or a cloud computer rented
  from Nuphos; it can be self-hosted. Bots run on your own Claude or ChatGPT sign-in; Nuphos charges for the cloud
  computers it rents. A bot asks on decision cards before actions that delete, cost money or send something out; code
  edits and pull requests need no approval unless you ask for a review. The managed cloud's own parts are not in the
  repository.
- **OpenHands**: many agent conversations side by side, started on schedules or by events from Slack, GitHub or
  Linear. It runs on your computer, a virtual machine or Docker, and there is also a hosted OpenHands Cloud and
  OpenHands Enterprise on your own infrastructure. It takes any model key you bring, or a coding agent you already use
  (Claude Code, Codex, Gemini CLI, OpenCode).
- **Vibe Kanban**: planning work on a kanban board and reviewing agents' diffs. It starts on your computer with
  `npx vibe-kanban` and runs the coding agent you are signed in to (Claude Code, Codex, Gemini CLI and others). You
  comment on lines of each diff, then open a pull request and merge it on GitHub. Its README says it is sunsetting:
  the company behind it closed in April 2026, its hosted services ended 30 days later, and the project goes on as open
  source kept by its community. Team features need a server you host.
- **Claude Squad**: several terminal agents side by side, each on its own branch, in tmux. It starts the agent tool
  you already have (Claude Code by default; Codex, Gemini, Aider). You read the diff in the app, then commit and push
  the branch yourself. Its AGPL-3.0 asks that you offer your changed source to anyone who uses your changed copy over
  a network.
- **Emdash**: agents side by side, each on its own branch, with diff, pull request and CI in one desktop app (macOS,
  Windows, Linux). It runs the agent tools it finds on your computer (Claude Code, Codex, OpenCode and others), and
  reaches your other machines over SSH.

## When Botyard is the right choice

- You want the agents to work as a crew. Botyard has roles (a lead that hands out work, builders, a checker on another
  model, a reviewer), and helper scripts that move each job from build to check by themselves and ask you only where
  your yes is needed.
- You want to leave it running. Jobs start on a timetable or from outside events, wait for memory and the network
  instead of failing, and a job that keeps running without changing anything is stopped and says why.
- You want to answer it from your phone. The Android app shows the crew, its cards and its jobs, and answers cards,
  through a locked door on your own computer, with no account in between.
- You want to pay nothing extra. It runs on the AI plans you already have, and on free models with no account at all.
- You want everything on one computer: the store, the logs, the keys and the code stay there. Nothing leaves it except
  what an AI tool sends to its own provider.

## When another tool is the better choice

- **You work as a team.** Botyard has one owner. It has no user accounts, no roles for teammates and no shared chats.
  Nuphos is built around teams; OpenHands Enterprise adds access control and governance for an organization.
- **You want the agents on more than one computer, or in a cloud.** Botyard runs on the one computer it is installed
  on and has no hosted service. Nuphos rents cloud computers and runs on your own servers; OpenHands has a hosted
  cloud and runs in Docker; Emdash reaches other machines over SSH.
- **You use an iPhone.** Botyard's phone app is Android only. Nuphos has an iPhone app.
- **You want to drive each agent by hand.** If you would rather sit with three agents and read every diff yourself,
  Claude Squad in a terminal or Emdash in a desktop app is simpler, with no steps of its own.
- **You plan on a board.** Vibe Kanban starts from a kanban board of tasks.
- **You review in pull requests.** Botyard's work ends as commits on a branch and is merged on your yes, on your own
  computer. Emdash and Vibe Kanban build around pull requests and CI on GitHub.

Some of Botyard's parts work best on Linux: the sandbox that hides your home folder from a bot (bubblewrap) and the
per-run memory limits need Linux with systemd. On macOS and Windows a run starts without them, and Setup says so.
The desktop installers are not signed with a paid certificate, so each system warns once
([getting-started.md](getting-started.md#opening-an-unsigned-app)).

## Sources

Read on 16 December 2026.

- Nuphos: [repository](https://github.com/nuphos/nuphos), [introduction](https://docs.nuphos.ai/introduction),
  [plans and billing](https://docs.nuphos.ai/billing), [approvals](https://docs.nuphos.ai/use/approvals),
  [mobile app](https://docs.nuphos.ai/use/mobile),
  [Kubernetes clusters](https://docs.nuphos.ai/infrastructure/clusters),
  [cloud resources](https://docs.nuphos.ai/infrastructure/resources), [licence](https://github.com/nuphos/nuphos/blob/main/LICENSE).
- OpenHands: [repository](https://github.com/OpenHands/OpenHands),
  [overview](https://docs.openhands.dev/overview/introduction),
  [licence](https://github.com/OpenHands/OpenHands/blob/main/LICENSE).
- Vibe Kanban: [repository](https://github.com/BloopAI/vibe-kanban), [docs](https://vibekanban.com/docs),
  [self-hosting](https://vibekanban.com/docs/self-hosting/deploy-docker),
  [the closing notice](https://www.vibekanban.com/blog/shutdown),
  [licence](https://github.com/BloopAI/vibe-kanban/blob/main/LICENSE).
- Claude Squad: [repository](https://github.com/smtg-ai/claude-squad),
  [licence](https://github.com/smtg-ai/claude-squad/blob/main/LICENSE.md).
- Emdash: [repository](https://github.com/generalaction/emdash),
  [licence](https://github.com/generalaction/emdash/blob/main/LICENSE.md).
- Botyard: this repository's [README](../README.md) and [How Botyard works](../studio/docs/how-botyard-works.md).

Something here out of date or wrong about another tool? Open an issue with the page that says otherwise, and it is
put right.
