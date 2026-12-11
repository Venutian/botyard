# Launch: getting each product from built to live, and knowing where it stands

Botyard's **Launch** page answers two questions for every product: where is it on each store or channel right
now, and what is the next step, and who does it wait on. Releasing is a [track](tracks.md) like any other
work, with the owner's yes at a gate before anything goes to review, goes live or costs money.

## Words

| Word | Means |
|---|---|
| **channel** | One place a product is released: Google Play, the App Store, a web address, a Steam branch, an itch.io channel, a game portal, a GitHub release. |
| **plan** | Which channels a product has, with its ids there, and where its next release goes (`releaseTo`). One file, written once per product — and editable on the page. |
| **release to** | The owner's choice of where a release goes: a checkbox per channel the product has, **none ticked by default**. It is kept in the plan's data, and the page then shows only those channels' cells and next steps for that product. Choosing never submits or publishes anything. |
| **cell** | One product on one channel: a state, a version, when it was read, how it was read, the next step and who it waits on. |
| **check** | A small script that reads one cell's true state. Checks run on a timer and on the owner's "Check now". |
| **readiness** | A product's checklist for its next release: listing, build, signing, payments, monitoring, legal. |
| **release** | One trip along a release track for one product and version. |
| **worth it** | Whether what changed since the version that is live earns or earns more, shows players something new, or fixes a live break. Everything else is small, and ships with the next worthwhile release. |
| **notes** | One release's "what changed": a plain list built by script from the product's own repository (see "What changed"). |

## What the page shows

- **The board.** One row per product, one column per channel. Each cell shows one plain state ("Internal
  testing 2.0.1 (17)", "In review", "Live 2.0.0", "Halted at 20%", "Draft waits for you"), the time it was
  read, and a mark that says how it was known: **read** (from the store's own API or the live thing),
  **told** (typed by a person, with its age; it turns amber when old) or **not known** (no key, or no API).
  A cell never shows green for something that was not read.
- **Next step, and who it waits on.** The owner (a key to add, a yes to give, a form only a person may fill),
  the crew (a build, a fix), or the store (processing, review). One line per product on the board.
- **Readiness.** Per product, a checklist with pass, fail, not known and "yours" (only the owner can do it),
  grouped as below.
- **History.** Every change of a cell's state and every release step, with its time: built, uploaded,
  processed, sent for review, approved, released, halted, rolled back. "Nothing has moved for N hours"
  becomes a line under Needs you.
- **Drift.** The version the crew last released against what each channel holds now, in plain words
  ("Play is one version behind").
- **What changed.** Beside every release, a short plain list of what is different from the previous
  release, with its version and date (see below).
- **Release to.** A product's page has a picker: one checkbox per channel it has, nothing ticked until
  the owner ticks it. The choice is kept in the plan's data, and the board then shows only those
  channels' cells and next steps for that product. The same page edits the product's channel list:
  add a channel, take one off, set its ids (package name, bundle id, address, repository, itch
  user/game, Steam app id). Ids are checked, and the reason is shown when one fails. A channel with no
  API (the game portals, Steam's store page) stays told by a person.

## What changed

Every release on the page carries a short list of what is different from the release before it, with the
version number and the date: what a user sees first ("For users"), then what only a person maintaining it
cares about ("Behind the scenes"). No AI writes it: a script builds the list when a check runs, and the
page shows what the check found. Closed it shows at most five lines, the ones that matter most, still
in their two groups; "show all" opens the rest in place, and the product's page shows every line.

The list comes from the product's own repository, in this order:

1. a **CHANGELOG.md** with a section for that version (its own words are kept as they were written;
   "Added" and "Fixed" are for users, "Dependencies" and the like behind the scenes);
2. else the **git log** between the previous release's commit and this one. A conventional prefix says the
   group (`feat` and `fix` for users; `chore`, `docs`, `ci`, `perf`, `refactor` behind the scenes, and a
   type that is none of those behind the scenes too), merge commits, version bumps and job codes are
   dropped wherever they sit, and a line said twice is said once. The
   newest change comes first, so the work done last is what the owner reads first.
   The closed lines are picked by a fixed score (`weightOf` in `studio/server/lib/release-notes.mjs`):
   `feat`, `fix`, `perf` and a line with no type count more than `chore` or `docs`; a scope a person sees
   (`android`, `ios`, `widgets`, `store`, `brand`) counts more and a tooling scope (`eas`, `ci`, `deps`)
   less; words for what a user notices (screenshots, icon, widget, privacy, shrinking, faster, crash,
   accessibility) count most; bookkeeping words (README, gitignore, config, credentials, file names)
   push a line down. So a smaller Android app, new store screenshots and widget signing show before a
   README layout. From a CHANGELOG.md, the first three lines for users and two behind the scenes show,
   in the order people wrote them.

Each release record keeps the **previous release's commit**, so the range is exact and the next release's
notes start where this one ended. The version comes from the version file the product already has
(`app.json` or `package.json`). A product whose repository is not on this computer keeps the notes the last
check found: the page never guesses. `node studio/tools/launch-notes.mjs` fills in the notes of a state
written before this existed, run once. A record in an older shape (an older `form`) is read again at
the next check, even at the same commit.

A product repo gets better notes for free by keeping a `CHANGELOG.md` with one `## x.y.z` section per
release, written for its users: those words are shown exactly as the team wrote them.

## How each channel is read

| Channel | Read by | States it can show | Not readable (told by a person, or inferred and marked so) |
|---|---|---|---|
| Google Play | The store's publishing API with a service-account key: every track's releases, version codes, status and rollout share. An edit is opened only to read and is always discarded. | Not in the console, internal, closed or open testing, production draft, rolling out at N%, halted, complete. | Google's review: not exposed. "Probably in review" is shown as a guess after a production commit, with a one-tap "I see it live" for the owner. |
| App Store | The store's API with a team key (issuer, key id, private key; a short-lived token is made per read). | No record, build processing, build ready, in TestFlight, waiting for review, in review, rejected, pending release, phased release day N of 7, live. | Creating the first app record and accepting agreements (the owner, in the console). |
| Web | A request to the live address, and a version marker the build writes (`/version.json` or a meta tag). | Live with version, down, behind. | none |
| GitHub release | The repository's releases. | No release, draft waiting, published (with tag and assets). | none |
| itch.io | The public latest-build endpoint per channel, no key. | Latest version per channel, none. | Whether the page is public. |
| Steam | The publisher API with a publisher key: builds and branches. | Build on each branch, which build is live on the default branch. | Store page and build review, "coming soon", wishlists: told by the owner. |
| Game portals | No API. | Told: submitted, in QA, basic launch (day N, plays so far from our own counts), full launch. | All of it. The page keeps the portal's submission kit ready instead. |

## What Botyard automates, and what always waits for the owner

**Automated, with no question:** builds; tests; reading every store; uploads to a store's own testing lane
(Play internal testing as a draft release, TestFlight to the internal group); a web preview; a GitHub draft
release with its files; a push to a non-default Steam branch or an itch channel that is not public; dry runs
that validate a store edit without committing it.

**Always the owner's yes, on a card that names the product, version, channel and what will happen:** a store
release (one card for the whole of it: sending for review, Apple's release once approved, Play's staged rollout and
its raises; see "One card" below); publishing a GitHub release; making a web money
product live; setting the default Steam branch; making an itch page public; any price, payout, purchase or
spend; accepting terms. A "yes" is logged with who and when.

**Only the owner can do, so the page says so plainly and links to the right console page:** adding each store's
key once on its key row; creating the first app record where a store has no API for it; content rating,
privacy and data-safety forms; tax and bank details; agreements. Bots never type a key.

Safe defaults: uploads go to testing lanes; nothing goes to review or live without the release card's yes. After
that yes, Apple releases the version by itself once approved, phased over seven days, and Play's rollout is raised
step by step while crashes stay under Google's line. Going live is never a default; it is what the one yes asks for.

## One card

A store release asks the owner once. Every step before the card either passes or is fixed by the crew: a failure
goes back to the step that makes the change with its findings, and past its rounds to the ruler (the `ruler` input,
else the crew's lead), who decides in the owner's place. Only the ruler's ASK OWNER (a spend, a sign-in, a key, a
form only a person may fill) puts a second question to the owner. The card shows the store-rules result, the store
checks and what is on the testing lanes, and says everything its yes does:

- the listing goes onto each store and the release is sent for review;
- the App Store version is set to go live by itself once approved, as a phased release over seven days;
- Play's production release starts at 20% and is raised to 50% after a day and to everyone after three days, while
  the user-perceived crash rate stays under 1.09% and the ANR rate under 0.47% (Google's bad-behaviour lines);
  above a line the rollout halts by itself and the release goes to the ruler;
- it states what the store-rules register asks the owner to state, and confirms the console steps only the owner
  can fill (data safety, privacy and age-rating answers, agreements). The statements are kept per app in
  `config/store-statements.json` and are not asked again until a rule changes or a year passes.

## Store rules

Before the store checks, the release is scanned with Botyard's own store rules: what Apple and Google turn an app
away for, from purpose strings and privacy files to restricted permissions, payments, account deletion and target
levels. A **stop** or **fix** goes back to the builder with its fix; a proven-false **fix** may be waived by the crew
with evidence, a **stop** never. Every rule, the waivers and what the owner states are in
[store-rules.md](store-rules.md).

## Readiness checklist

- **Listing:** name, short and full descriptions, screenshots and icon at the store's sizes, release notes,
  support and marketing addresses answering, category set.
- **Build:** uploaded and processed; version and build number higher than the last release; target SDK at
  the store's minimum; the test phone's smoke test passed; the store's own validation passes.
- **Signing:** store keys work (the check button lists what each key may do); upload key and certificates
  present and not near expiry; export compliance answered.
- **Payments (test mode only):** every product in the app exists in the store and maps to an entitlement; a
  test purchase seen; for web payments, products and prices exist, the webhook answers, a test checkout passed,
  and no secret key ships in the build. Going live with payments is the owner's card.
- **Monitoring:** crash reporting and analytics keys in the build; the release name matches; after a rollout,
  crash-free sessions at or above the target and events arriving from the new version. A halt plan exists.
- **Legal:** privacy policy live and linked from the listing and the app; account deletion path when the app
  has accounts; subscription terms on the paywall; licences and rights for made assets.

## The release track

A built-in track, `release-app`, per product and version:

1. **Build** (bot, the `builder`): builds the app's next release for the stores in the plan (Play when
   it has a package, the App Store when it has a bundle id), raises the version and build number above
   what each store holds, and commits the raise on the job's branch. Builds the Android App Bundle (.aab)
   for release, signed with the app's upload key, and, when the app ships on iOS, the iOS build through the
   app's own cloud build, sending it to TestFlight; leaves in the last comment: AAB: <full path of the .aab on
   this computer>, VERSION: <version name>, BUILD: <build number / version code>, IOS_BUILD: <the iOS build
   number, or none>.
2. **Write the listing** (bot, the `writer`): the store listing as JSON, within each store's limits.
3. **Make the store images** (bot, the `artist`): screenshots from the real app on the test phone, at
   each store's sizes.
4. **Score them** (bot, the `reviewer`, or the `writer` when there is no reviewer): the listing and
   images against the store kit bar.
5. **Scan against the store rules** (script): what Apple and Google turn an app away for (see "Store
   rules" above); a block goes back to the builder with its fix.
6. **Check what a store would refuse** (script): the listing fields and limits, image sizes, the
   privacy and support pages, the bundle and its version code against Play, and the store products for
   an app that takes payments.
7. **Upload to testing** (script): Play internal testing as a draft release, TestFlight to the internal
   group.
8. **The owner decides** (gate): the release is built, its listing and images are scored, the store-rules
   scan and the checks pass and it is on the stores' testing lanes. Yes sends it for review, sets Apple's
   version to release itself once approved, and starts Play's staged rollout (see "One card").
9. **Send for review** (script): the listing onto each store, a staged Play rollout, the App Store
   version to Apple.
10. **Watch the review** (script): reads the state until approved or rejected; a rejection goes back to
    the crew with the store's words.
11. **Go live** (script): Play's rollout raised step by step while the crash and ANR rates hold, halted by
    itself when they do not; Apple's phased release runs by itself.

On a fail the track goes back with what failed: the score to the listing (two rounds), the store-rules
scan, the readiness check or the watch to the build (with its rounds); a failed build goes back to the
build once, and then to the ruler, who decides in the owner's place (only the ruler's ASK OWNER reaches
the owner, at the gate above).

Web products and Botyard's own GitHub releases use a short form: build, tests, preview or draft, the owner's
gate, publish, check the live version.

## What is worth a release

A release opens for a product only when what changed since the version that is live is **worth it**: it raises the
app's score or earns money. A change that is only small waits, and ships inside the next worthwhile release.

The rule is data in the launch plan, under `release.worth`, and the owner reads it and changes it there. Each clause
holds the paths, the words and the commit types it looks for:

| Clause | Worth it when the diff since the live version holds |
|---|---|
| `money` | a new or changed price, paywall, trial or in-app purchase: a path under payments or price words in the commit; |
| `goal` | store listing words or images **with a stated goal** (installs, conversion, retention, revenue): a path under the store pack and a goal word in the commit, or a `needs` line on the product; |
| `feature` | a user-facing feature: a commit's conventional type `feat`, or a changed screen list in the store notes; |
| `broken` | a fix for a crash or a store rejection: a `fix` that names a crash, a freeze, a blank screen or a rejection; |
| the owner asks | one line in the plan (`"ask": "why"` on the product) or the owner pressing **Release it anyway** on the board. |

Everything else is small: `chore`, `docs`, `ci`, `perf`, `refactor`, `style`, `test`, builds and dependency bumps, a
copy typo, and a change that only touches art or sound. A `feat` that only changes art is small for the same reason.

Where the rule reads from is data too: a product's `since` names its folder and the git range to the commit its live
version was built from (`"since": { "folder": "~/apps/game", "range": "v1.4" }`; a bare ref is read as `ref..HEAD`,
and no `since` means the page cannot say, so it says nothing instead of guessing). The verdict is read with `git log`
when the page checks, kept in `launch-state.json` beside each product, and shown on its row as **Waiting: 6 small
changes (chore: ...; docs: ...), ships with the next worthwhile release** or **Worth releasing: a user-facing feature**.

Starting a release refuses a range that is only small, saying what it counted, unless the owner asks (the product's
`ask` line, or **Release it anyway** on the board). The reason then goes onto the request's card, into its words and
its inputs (`worth`), so the crew building it says why it is worth a release. The check is a script, not a model, and
it is the same one on the page and at the gate.

## Starting a release

**Prepare release** on a product's row (page and phone) starts one trip on `release-app` for that product,
with the channels the owner chose under **Release to** and their ids from the plan. Nothing is pre-selected:
with no channel ticked the release is refused, and the page says to choose first. The choice is kept with the
release (its record and its words: "Release Lamp to Google Play and Web"), so the board and the trip say where
it went. The plan's `release.inputs` name the studio's own bots: `builder`, `writer`
(the listing), `artist` (the store images), `reviewer` (who scores them) and `ruler` (who decides a failure past its
rounds; the crew's lead when the plan names none). A product's `regions` and `features` go to the store-rules scan. One release runs at a time per product;
the board follows it to its trip and says when it waits for the owner.

What changed since the live version is read first, and a range that is only small is refused (see "What is worth a
release" above): the row shows **Release it anyway** instead of **Prepare release**, and pressing it is the owner
asking for the release. The reason for a worthwhile range goes onto the request's card.

The checks before any upload (`studio/server/lib/release-checks.mjs`): every listing field present and within each
store's limits, no placeholder text; Play icon 512 x 512, feature graphic 1024 x 500, 2 to 8 phone screenshots; at
least 3 App Store iPhone screenshots at a size Apple takes; privacy and support pages answering; the bundle built and
its version code above what Play holds; for an app that takes payments through a store, products in that store. What
only the owner can do (a test purchase with a tester account, the content rating, data safety and privacy forms) is
listed as theirs, never failed.

## Where the files are

- The plan: `launch-plan.json` in Botyard's data folder (`~/.botyard/`), one entry per product; a studio may
  keep its own copy elsewhere and link it there. Each product's `channels` hold its ids there, and
  `releaseTo` names where its next release goes (empty until the owner chooses). It also holds `release.worth` (what is worth a release) and each
  product's `since` (where its changes since the live version are read from). The Launch page reads and
  writes this file through the studio's own routes; nothing in it is in git.
- What the checks read: `launch-state.json` in the same folder, with the history and each product's
  "what changed" beside it.
- Keys: the key rows Botyard already has for each store; checks and release steps read them, bots do not.

## Left out on purpose

Prices, payouts and store agreements are never automated. Steam's and the portals' review states are told,
not guessed. The page does not depend on any build service to report store state: it reads the stores.
