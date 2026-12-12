# Botyard as an MCP server

Any AI tool that speaks [MCP](https://modelcontextprotocol.io) can read your yard and give the crew work, without
the map open: Claude Code, Codex, a chat app. You ask it "what is the crew doing?" or "give the crew a job to fix the
login page", and it asks Botyard.

It is a small program beside Botyard (`studio/tools/mcp.mjs`) that talks to the Botyard running on this computer.
Nothing is sent anywhere else, and it needs no account.

## Switching it on

Botyard must be running. Then tell your tool about the program, with the path of your own copy:

```bash
claude mcp add botyard -- node /path/to/botyard/studio/tools/mcp.mjs
```

For Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.botyard]
command = "node"
args = ["/path/to/botyard/studio/tools/mcp.mjs"]
```

Any other tool takes the same command: `node /path/to/botyard/studio/tools/mcp.mjs`, over stdin and stdout.

The Setup page has all three with the path of your copy filled in and a button that copies it, under "Use Botyard
from another AI tool". The same part says whether a tool has used the server: how often, when last, and which tools.

`BOTYARD_HOME` names another data folder and `BOTYARD_API_URL` another engine address, as everywhere in Botyard.

## What it can do

| Tool | What it does |
|---|---|
| `yard_status` | Jobs by state, what is running and on which bot, what is blocked, how many jobs wait for you |
| `list_work` | Jobs, newest first, by state, project or words |
| `get_job` | One job by its code: its brief, bot, state, what it waits on, its place in line, last comments, last runs, and its cost: what its tokens would cost at list price, with any model that has no price named ([prices.md](prices.md)) |
| `list_projects` | The projects, with their open jobs |
| `list_bots` | The crew: each bot, what it runs on, what it is doing |
| `needs_owner` | The cards that wait for your answer, with their choices. Read only |
| `add_job` | Gives the crew a job. It goes to the lead unless a bot is named |
| `comment_on_job` | Adds a comment to a job; its bot is woken and reads it |

## What it cannot do

It calls Botyard as a crew script named `mcp`, with the scripts key (`keys/engine-scripts.key` in Botyard's data
folder, readable by you alone). A script may read the yard, add jobs and comment. The engine refuses a script
everything that is the owner's: answering a card, changing a setting, changing a bot. So a tool connected here
cannot approve money, a release or a merge for you, whatever it is told. Jobs and comments it makes are shown as
made by `mcp`, not by you and not by a bot.

A bot's run is never given this server. It is for the tools you use yourself.

## When it does not answer

| It says | Why | What to do |
|---|---|---|
| Botyard is not running on this computer | Nothing answers at the engine's address | Start Botyard |
| Botyard has not been started on this computer yet | There is no scripts key | Start Botyard once: it makes its keys on the first start |
| That key is not one of this engine's keys | The data folder is another yard's | Set `BOTYARD_HOME` to the yard that is running |
