# The decision digest: one short list instead of a stream of cards

A bot that needs the owner leaves a card. Left alone, cards pile up: the same question three times, a
yes that could have been assumed, and the two that really matter somewhere in between. The digest is
what the owner sees instead.

## Two kinds of card

Every card gets a kind when it is made (`studio/server/engine/card-kind.mjs`):

- **must** — only the owner answers it, however long it waits:
  - it spends money;
  - it deletes work that is not merged;
  - it is a store release;
  - it is final art;
  - it needs the owner's sign-in;
  - the engine could not take its answer back (a gate whose yes starts a script, such as a landing);
  - it names no default answer;
  - the bot, or the owner by taking a default back, said so.
- **default** — everything else. It carries the answer the bot would choose.

## What a card is about: its stated kind

Whoever opens a card says what it is about, as `"decisionKind"` on the card (`ask-owner.sh --kind`):

| Kind | What it is | Who answers |
|---|---|---|
| `money` | Spending money | The owner, always |
| `release` | A store release | The owner, always |
| `delete` | Deleting work that is not merged | The owner, always |
| `art` | Final art | The owner, always |
| `signin` | A sign-in | The owner, always |
| `merge` | Merging finished work | A default or a rule may |
| `send` | Sending or publishing | A default or a rule may |
| `access` | A tool, folder or command a bot may use | A default or a rule may |
| `choice` | A choice between ways to do the work | A default or a rule may |
| `gate` | A step of a track that waits for a yes (the engine states this one) | A default or a rule may |
| `other` | Anything else, and every card that states no kind | A default or a rule may |

A kind that is not on the list is refused when the card is opened, so a slip is seen by the bot that
made it. The stated kind is the one used. The card's own words (title, question, options) are still
read, but only as a safety net: they can raise a card to one of the first five (a `merge` card that
talks about paying for something is a `money` card), and they never lower a card that states one of
the five. When in doubt a card is `must`. The card keeps what it came to as `owner.decision`.

A card that holds a call on the owner's own account (a mail, a post) states `send` and is kept for the
owner's own answer each time.

## The default answer

- A question card names it per question: `"default": "<option id>"` on the question, `"recommended":
  true` on an option, or `(recommended)` in an option's label (what `ask-owner.sh` already asks for).
- A yes-or-no card names it as `"default": "accept"` or `"default": "reject"` in its payload, with
  `defaultReason` for a no.
- A bot may send `"ownerKind": "must"` (with `mustWhy`) in the payload to keep a card for the owner.

A `default` card that has waited **24 hours** is answered by the engine with its default. The card says
so (`result.appliedByDefault`, `resolvedBy: "default"`), the activity log has
`issue.interaction_applied_by_default`, and the bot is woken as it would be by the owner's answer.

For **seven days** the owner can take that answer back from the digest: the card is open again, is now
`must` (it is never applied by default twice), and the bot is told to stop acting on it and wait. At a
gate, the trip goes back to the gate and asks again. Once the job is finished or the request has landed,
the engine cannot undo it and the digest says so.

A card made before cards had kinds starts its 24 hours when the engine first sees it, not when it was
made, so nothing is applied the moment this is switched on.

## Standing rules: "Always for this kind"

The owner can answer a card "Always for this kind". That answers the card and saves a rule
(`studio/server/engine/card-rules.mjs`): the card's kind, the bot that asked or any bot, the project or
any project, and the answer to give. The answer is one of:

- a yes or a no, for a yes-or-no card (a no keeps its reason);
- "what the bot recommends": the card's own default, whatever it is on that card (saved when the owner
  picked the recommended choice);
- the choice with a given label, on a card that asks one thing (saved when the owner picked another
  choice). A card that does not offer that choice is not answered by the rule.

A card made later that matches a live rule is answered at once, on the same path the owner's own
answer takes: the same result, the bot is woken, a track's gate goes on. The only difference is the
mark: `answeredByRule: { id, kind, line }` and `resolvedBy: "rule"` on the card, and
`issue.interaction_answered_by_rule` in the activity log. When several rules match, the narrowest
answers (this bot in this project before any). The rule counts its uses and keeps when it was last used.

For seven days the owner can take the answer back, exactly as a default is taken back; the card is then
the owner's alone and the rule does not answer it again.

What a rule never does, refused by the engine and not only left off the pages:

- answer a card whose kind is `money`, `release`, `delete`, `art` or `signin` (stated, or raised to by
  its words), or a card kept for the owner's own answer (`ownerKind: "must"`, a gate whose yes cannot
  be undone, a card whose answer was taken back);
- be made for one of those: answering such a card "always" is refused with 403 and the card is left
  waiting.

Before a rule is saved the pages show what it would have answered: the cards of the last 30 days that
match the draft, how many and the newest five. That try writes nothing.

Removing a rule stops it at once. The cards it answered stay answered and still say which rule it was.

On the engine:

- `POST /api/issues/<job>/interactions/<card>/(respond|accept|reject)` with
  `"always": {"bot": "this" | "any", "project": "this" | "any"}` beside the answer: the card as
  answered, with `madeRule`.
- `POST /api/companies/<id>/card-rules/preview` with the same fields plus `jobId`, `cardId` and `verb`
  (or a whole draft: `kind`, `botId`, `projectId`, `answer`): `{ rule, days, count, cards }`.
- `GET /api/companies/<id>/card-rules`: `{ rules, kinds }`.
- `DELETE /api/card-rules/<id>`.

For the PC page: `GET /api/studio/card-rules`, `POST /api/studio/card-rules` with
`{"action": "try", ...}` or `{"action": "remove", "id"}`, and `POST /api/studio/card` with `always`.
For the phone: `GET /v1/card-rules`, `POST /v1/card-rules` with the same two actions, and
`POST /v1/jobs/<job>/questions/<card>/(respond|accept|reject)` with `always`. Only the owner can make,
try or remove a rule.

The PC lists the rules under the digest in Needs you; the phone under Style, App, Standing rules. On
both, a waiting card that may get a rule has "Always for this kind".

## What the owner agrees to

A card may say four things above its answer, as the bot said them: the steps (`what`, in order), the
`cost`, the `risk`, and how to `undo` it. They are `payload.facts` on the card (`ask-owner.sh --step
--cost --risk --undo`). A card only the owner may answer that does not say how to undo shows "The bot
did not say" in amber, so a careless card is visible. They are shown on the PC, on the phone, in the
tray and in the digest.

## Later

The owner can set a waiting card aside for an hour, until tomorrow at 9:00 or until Monday at 9:00, on
the PC or the phone. It leaves Needs you, the count and the digest's `cards` until then, and is listed
under "Set aside" with "Bring it back". Its default answer waits: it applies four hours after the card
comes back at the earliest. At most a week ahead. Engine:
`POST /api/issues/<job>/interactions/<card>/snooze {"until": "<time>" | null}`; the map:
`POST /api/studio/card {"verb": "snooze", "choice"}`; the phone:
`POST /v1/jobs/<job>/questions/<card>/snooze {"choice"}` with `hour`, `tomorrow`, `monday` or `back`.

## Key cards

A bot that needs a key asks on a key card (`kind: request_secret`, `payload: {name, prompt, url?}`,
`ask-owner.sh --asks-key NAME`). It is always the owner's alone. The owner pastes the key into a hidden
field; the map's server writes it to `keys/<name>.key` in the home folder (mode 600) and then tells the
engine only that it did (`POST .../stored {"replaced"}`); the key never goes to the engine, the job, a
chat or a run. A key is refused when the request came through the outside link (Cloudflare can read
it), on the phone's Setup screen too; the phone app also refuses to send one when its way to the PC is
the outside link. The answer tray never holds a key: it is saved at once from the card.

## Folding

- The same question asked again on a job while the first still waits is that card, with a count
  (`asked`), not a second card. Its 24 hours are not started again.
- A request has one open gate card at a time; a new round updates it and counts.
- In the digest, every card of one job is one entry, and so is the same question asked from several
  jobs of one request. The entry shows the count.

## The digest

`GET /api/companies/<id>/digest` on the engine; `GET /api/studio/digest` for the PC page and
`GET /v1/digest` for the phone, which add the words a screen prints.

- `cards`: at most five. `must` first (longest waiting first), then `default` (soonest to apply first).
  Each has `kind`, `why` (must) or `default` and `appliesAt`, `count`, and `line`, one sentence.
- `folded`: how many repeats are folded into the cards; `more`: how many cards wait behind the five.
- `snoozed`: cards set aside, each with `until` and a `line` ("Comes back in 5 h.").
- Each card also carries `facts` when the bot said them, and `answers: "secret"` for a key card.
- `applied`: answers applied by default, or given by a standing rule, in the last seven days, each with
  `canReverse`, `by` (`"default"` or `"rule"`) and, for a rule, `rule` (which one). Nothing is answered
  unseen: `line` says "Answered by your rule (…)" for those.

Taking one back: `POST /api/issues/<job>/interactions/<card>/reverse` on the engine, or
`POST /api/studio/digest` / `POST /v1/digest` with `{"action": "take-back", "jobId", "cardId"}`. Only
the owner can.

The PC shows the digest at the top of Needs you; the phone at the top of its home screen. A card opens
where it is answered: its job, or the chat it was asked in.
