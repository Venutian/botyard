# Run tracing

Every bot run and every trip is kept as timed spans in the store (`spans`, `engine/trace.mjs`), so you can
see where a run's time went and where the week went: cost, tokens and time per bot and per step.

## What is traced

| Span | Name | What it carries |
|---|---|---|
| trip | `trip <track>` | one trip of a track; its steps hang under it |
| step | `step <step>` | one try of one step: kind, round, attempt, outcome, cost and tokens of its runs |
| run | `invoke_agent <bot>` | one bot run, under its step when its job is a track's: model, tokens in and out, cached tokens, cost, time, outcome |
| model | `chat <model>` | one model call inside a run, where the tool's log says them |
| tool | `execute_tool <tool>` | one tool call inside a run, with its time and whether it failed |

The spans use the attribute names of the OpenTelemetry semantic conventions for generative AI
(`gen_ai.operation.name`, `gen_ai.provider.name`, `gen_ai.agent.name`, `gen_ai.request.model`,
`gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.usage.cost`, `gen_ai.tool.name`, ...),
and Botyard's own under `botyard.*`.

A run is traced when it ends, from its log: Claude Code's messages and tool calls, Codex's turns and items,
OpenCode's steps and tools, and the Gemini client's results. The cost of a run is its own share
(`run-usage.mjs`); the tool gives cost only for the whole run, so each model call's share is by its tokens.
Cost here is at list price, not money spent: the tool's own figure, or the price table's where the tool gave
none ([prices.md](prices.md)).
A step is traced each time its try changes. Runs and steps of the last eight days that have no trace yet
are traced a few a minute.

## Where to see it

- **The map:** a run's sheet ends with its trace (each model call and tool call in time order, time in
  tools); a trip's sheet ends with its steps and runs; **Runs → Where the week went** shows the week by bot,
  by step and kind of step, by model and by tool, and the costliest runs.
- **The phone:** the same views, from a run (Trace), a trip (Trace) and Runs (Where the week went).
- **The API:** `GET /api/runs/<id>/trace`, `GET /api/trips/<id>/trace`,
  `GET /api/companies/<id>/trace/week?back=<weeks before this one>`.

## Sending traces to a collector

Off unless you name an endpoint. Put `config/trace.json` in Botyard's home folder (`~/.botyard`):

```json
{ "endpoint": "http://localhost:3000/api/public/otel", "headers": { "Authorization": "Basic <key>" }, "serviceName": "botyard" }
```

The spans are sent over OTLP/HTTP as JSON to `<endpoint>/v1/traces` (or to the endpoint as it is when it
already ends in `/v1/traces`), each once, after it has ended. That reaches a self-hosted Langfuse or any
OpenTelemetry collector. A collector that does not answer is asked again later, waiting longer each time.
