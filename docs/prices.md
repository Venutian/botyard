# What a run would cost at list price

Every run, job, bot and project in Botyard carries a cost: what its tokens would cost at the vendors' list
prices. Most crews run on subscriptions and free models, so this is not money spent. It is an equivalent
cost: a way to compare a job with another job, a bot with another bot, and a week with the week before.

It is kept apart from money billed. A usage row's billed amount (`costCents`) is what a provider charged for
that run; on a subscription or a free model it is 0 and stays 0. The list price sits beside it and never
changes it.

## Where it shows

| Place | What it shows |
| --- | --- |
| A run | its own cost, on the run's page and in the list of runs |
| A job | the job, the jobs under it (checks, fixes) and every round, added up |
| A request on Tracks | every step, round and rerun; each step with its own cost |
| A bot | the last 7 days, on its tile, its page and the money page |
| A project | the last 7 days, on its page and the money page |
| The trace | per run, per step, by bot and by model |
| The MCP server | `get_job` answers with `cost` (see [mcp.md](mcp.md)) |

The words are always "at list price", for example `$12.34 at list price`. The phone app and the page at a
phone's width show the same figures.

A model that is given away shows as free. A model the price table does not have shows as
`not priced: <the model's name>`, with its runs, and is never counted as 0. A sum that holds both says both:
`$12.34 at list price; not priced: some-model (2 runs)`.

## How a run is priced

When a run ends, Botyard books its tokens and prices them in the same step:

1. **The tool's own figure, when it printed one.** Claude Code ends a run with the run's cost at list price,
   and it knows what Botyard's token counts do not: which input tokens were written to the cache, at which
   price, and what its helper models used. That figure is used as it is (`listBasis: "tool"`).
2. **Otherwise, the price table.** Input, cached input and output tokens, each at its price per million
   (`listBasis: "table"`), at the price that held on the day of the run.

The result is kept on the usage row: `listStatus` (`priced`, `free` or `unpriced`), `listCents` (US cents,
to a hundredth of a cent), `listBasis`, and `listChecked` (the date the table's price was checked). Sums
are added from those rows when a page asks, so a cost on a page is never typed by hand.

## The price table

The table is data, in `studio/server/engine/prices.json`. One row is one model or one family of models:

```json
{
  "name": "Example Large", "vendor": "Example AI",
  "match": ["example-large*"],
  "input": 3, "cachedInput": 0.3, "output": 15,
  "then": [{ "from": "2027-03-01", "input": 2, "cachedInput": 0.2, "output": 10 }],
  "checked": "2026-12-11", "source": "https://example.com/pricing"
}
```

- `match`: model ids as the usage rows name them. `*` stands for any run of letters. When two rows fit, the
  one with the most fixed letters wins.
- `input`, `cachedInput`, `output`: US dollars per 1,000,000 tokens, the vendor's standard tier.
- `then`: a price change the vendor has announced, from its date on. Runs before that date keep the old
  price.
- `free: true` instead of prices: a model the provider gives away.
- `checked` and `source`: the day the price was read and the vendor's page it was read from.

### Your own prices

Put your own rows in `config/prices.json` in Botyard's home folder (`~/.botyard` unless `BOTYARD_HOME` says
otherwise), in the same shape:

```json
{ "models": [
  { "name": "My local model", "match": ["ollama/*"], "free": true },
  { "name": "Some Model", "match": ["provider/some-model"], "input": 1, "cachedInput": 0.1, "output": 4, "checked": "2026-12-11" }
] }
```

A row there wins over a shipped row, so it both adds models and corrects prices. The file is read each time
a run is booked: no restart. A row that cannot be read is left out and the rest of the table still works;
the script below names such rows.

Vendors change prices. The shipped table says when each price was checked; when a price is out of date,
correct it in your own file, or in `prices.json` with a new `checked` date.

## Pricing the runs already in a store

Runs booked before prices existed have none, and show as `N runs not priced yet`. One script prices them:

```bash
node studio/tools/price-usage.mjs
```

That is a dry run: the store is opened read-only and nothing is changed. It prints how many rows would be
written, how many by the tool's figure and how many by the table, the total, the cost by model with every
model that is not priced, the last 7 days by bot and by project, and the dearest jobs. `--days 30` changes
the window, `--json` prints the same as JSON, `--home` names another home folder.

```bash
node studio/tools/price-usage.mjs --write
```

`--write` writes the list price onto each usage row that has none. It changes nothing else: not the tokens,
not the billed amount. Run it when the crew is quiet. After you correct a price, `--write --all` prices
every row again; a run the tool priced itself keeps the tool's figure.

## Limits

- **Cache writes on a cut run.** Botyard's token counts put Claude's cache writes in with its input tokens.
  A Claude run that was cut before its closing line has no figure from the tool, so the table prices its
  cache writes at the input price, which is below what the vendor would charge. Such runs are rare, and
  their cost is a floor.
- **Long-prompt tiers.** Some vendors charge more for a prompt above a certain size. The table holds the
  standard tier only.
- **Old runs that two models shared.** A run imported with two usage rows carries one figure from the tool;
  it is counted once, on the run's first row.
- **Prices are list prices on the day they were checked.** A discount, a batch price or a negotiated price is
  not in the table unless you put it in your own file.
