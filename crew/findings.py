"""What a check found, and which of it blocks. No AI.

A checker lists its findings and never changes the work. A finding blocks only when it carries its proof:
a failing test, or a concrete reproduction (the command and what it printed). A finding with no proof is a
note: it goes into the next brief on the same code, and it stops nothing. So a check that ends
VERDICT: FAIL with no proven blocking item is read as NOTES, and the work goes on as if it had passed.

The rule holds whoever checks. Which way a check goes across AIs adds one thing (direction()):

- A Claude bot built and a checker on another AI (a free model, Codex, Gemini) checks: it blocks only on
  what it reproduced. Its unproven doubts are notes.
- A free model or Codex built and a Claude bot checks: that check comes before the merge wherever the crew
  is set up to have one (a yard says where; this module does not add checks).

What the blocks were worth is counted per pairing of builder family and checker family (Ledger): how many
checks, passes, blocks, fails read as notes for want of proof, and blocks later overturned (the builder
showed the item was wrong and the next check passed with no change, or the same commit passed later).
A pairing whose blocks are often overturned is one whose checker should be changed or taught.

    findings.read(text)                 -> Findings(verdict, effective, blocking, proven, unproven, notes)
    findings.effective(text)            -> 'pass', 'fail', 'notes' or None (no VERDICT line: unfinished)
    findings.family(adapter, model)     -> 'claude', 'codex', 'gemini' or the free model's family
    findings.direction(built, checked)  -> what the rule asks of this pairing, in words a script reads
    findings.Ledger(path)               -> per pairing counts, kept in a JSON file
"""
import json
import os
import re
import time

VERDICT = re.compile(r'^\W*VERDICT:\W*(PASS|FAIL)\b', re.I | re.M)
# A heading starts a section: "BLOCKING", "## Blocking:", "**NOTES**", "Notes (not blocking):".
# A heading is the word alone on its line, or the word and a colon ("Note that ..." is not a heading).
HEADING = re.compile(r'^\s*(?:#{1,6}\s*)?[*_]*\s*(BLOCKING|BLOCKERS?|NOTES?|NON[- ]BLOCKING|NITS?|VERDICT|CI|SUMMARY|PROOF RUN|WHAT I RAN)'
                     r'[*_]*\s*(?:\([^)\n]*\))?\s*[*_]*\s*(?::[*_]*([^\n]*))?$', re.I | re.M)
NONE_LISTED = re.compile(r'^\s*[-*]?\s*(?:none|nothing|n/?a|-)\.?\s*$', re.I)
# An item starts with a number ("1.", "2)") or a bullet; the lines under it belong to it.
ITEM = re.compile(r'^\s*(?:\d{1,2}[.)]|[-*•])\s+', re.M)

# A command: a fenced block, a shell prompt line, a labelled one, or a code span that reads as a command.
FENCE = re.compile(r'```[^\n]*\n(.*?)```', re.S)
PROMPT_LINE = re.compile(r'^\s*(?:\$|>|#|PS>)\s+\S', re.M)
LABELLED = re.compile(r'^\s*[*_]*(?:RUN|RAN|COMMAND|CMD|REPRO(?:DUCE|DUCTION)?|STEPS?|TEST)\s*[*_]*\s*:', re.I | re.M)
TOOLS = (r'python3?|node|npm|npx|pnpm|yarn|pytest|go|cargo|make|git|curl|bash|sh|godot\S*|deno|bun|java|gradle\S*|mvn|ruby|'
         r'rspec|php|dotnet|swift|xcodebuild|flutter|dart|jest|vitest|mocha|tsc|eslint|ruff|mypy|\./\S+|bin/\S+')
CODE_SPAN = re.compile(rf'`((?:{TOOLS})\s[^`]+)`')
# Any quoted command: a code span with a space in it, or one that starts a path ("`ui-check --touch`", "`./run.sh`").
ANY_SPAN = re.compile(r'`((?:[\w.-]+/)*[\w.:-]+\s[^`\n]+|\./[^`\n]+)`')
# A tool named with how it ended: "ui-check exits 1", "the build returned code 2", "exit status 3".
EXITED = re.compile(r'\b[\w./:-]+\s+(?:exits|exited|returns|returned|fails with|failed with)\s+(?:with\s+)?(?:code\s+|status\s+)?[1-9]\d*\b'
                    r'|\bexit(?:\s+code|\s+status|ed)\s*[:=]?\s*[1-9]\d*\b', re.I)
# A count measured against what was asked: "229 of 807 takes", "scores 4.5 (bar 6)".
MEASURED = re.compile(r'\b(?:measured|probed|counted|timed|ran a probe)\b[^\n]{0,80}?\d|\b\d+/\d+/\d+\b|\b\d+(?:\.\d+)?\s+of\s+\d+\b|\(bar\s+\d+(?:\.\d+)?|\b(?:over|under|below|above)\s+(?:its|the)\s+\d+(?:\.\d+)?\s*\w*\s+(?:bar|cap|limit)\b', re.I)
# A search named with what it found: "grep of docs/ finds no such section", "git log shows only 2 commits".
SEARCHED = re.compile(r'\b(?:grep|rg|find|ls|git (?:log|diff|show|status|branch)|diff|cat|jq|sqlite3|curl)\b[^\n]{0,80}?\b(?:finds|found|shows|showed|returns|returned|lists|listed|prints|printed|gives|gave)\s+(?:no|nothing|none|only|just|\d+)\b', re.I)
# Seen on the screen and pinned down: a frame, a screenshot or a capture by number or size ("frames 8 to 12", "at 375 px").
SEEN = re.compile(r'\b(?:screenshots?|frames?|captures?|shots?)\b[^\n]{0,40}?\b\d+\b|\b\d{3,4}\s*[x×]\s*\d{2,4}\b|\bat \d{3,4}\s*px\b', re.I)
# A fault in how the work stands, which needs no reproduction: nothing built, cancelled, conflicts, wrong or stale base,
# not rebased, nothing ahead of main, a file or build missing. A FAIL that names one is never read as notes.
STRUCTURAL = re.compile(
    r'\bno (?:new )?commits?\b|\bnothing (?:was |is )?(?:built|committed|merged|to land)\b|\bnever (?:got|ran|built|committed)\b'
    r'|\b(?:was |were )?cancell?ed\b|\bconflicts?\b|\bconflicted\b|\bcannot land\b|\bcan\'t land\b|\bdid not land\b|\bnot (?:be )?landed\b'
    r'|\b(?:wrong|stale|old) base\b|\bbase is wrong\b|\bcut from (?:main|[0-9a-f]{7,40})\b|\bwithout (?:round \d+\'s|its|the) work\b|\bnever measured\b|\bnot rebased\b|\bcommits? behind\b|\bbehind main\b|\bnot (?:contained )?in main\b'
    r'|\bno diff\b|\buncommitted\b|\b(?:file|build|commit|branch|bundle|zip|test|document)s? (?:is |are )?(?:missing|not found|does not exist|do not exist|gone)\b'
    r'|\bmissing (?:file|build|commit|branch|test|document)s?\b|\bleft no OUTCOME\b|\bno OUTCOME\b', re.I)
# Steps that judge against a bar or decide, not check a build: their FAIL is never read as notes.
NEVER_NOTES = ('review', 'score', 'ruling')
# What it printed: a label, an arrow after the command, or the lines of a fenced block after its first.
OUTPUT_LABEL = re.compile(r'\b(?:GOT|OUTPUT|OUT|PRINTS?|PRINTED|RESULT|RETURNS?|RETURNED|EXIT(?:S|ED)?(?: CODE| STATUS)?|SAYS|SAID|SHOWS|STDERR|STDOUT)\b\s*[:=]', re.I)
ARROW = re.compile(r'(?:->|=>|→)\s*\S')
EXIT_CODE = re.compile(r'\bexit(?:s|ed)?\s+(?:with\s+)?(?:code|status)?\s*[1-9]\d*\b', re.I)
# A failing test: the runner's own words for a failure, beside the test's name.
# Words alone ("the tests fail") are a claim, not proof: the runner's own words must be there, beside a test it names.
FAILED = re.compile(r'(?:\bFAILED\b|\bFAIL:|\bFAILURES?:|AssertionError|\bassert(?:ion)? failed|Traceback \(most recent|\bnot ok \d+|'
                    r'\b\d+ (?:failed|failing)\b|\bpanicked at\b|\bexpected\b.{1,80}\b(?:got|but got|received|actual)\b)', re.I)
TEST_NAME = re.compile(r'\btest_\w+|\w+\.(?:test|spec)\.\w+|::\w+|\bTest[A-Z]\w*|\btests?/\S+|\b\w+_test\.\w+|\bit\([\'"]', re.I)


class Findings:
    """A check's findings, read from its text. `effective` is the verdict the crew acts on."""

    def __init__(self, verdict, blocking, proven, notes, keep=''):
        self.verdict = verdict                  # 'pass', 'fail' or None, as the checker wrote it
        self.blocking = blocking                # every item listed as blocking
        self.proven = proven                    # those that carry a failing test or a reproduction
        self.unproven = [b for b in blocking if b not in proven]
        self.notes = notes                      # what it listed as notes
        self.keep = keep                        # why a FAIL with no proven item still blocks ('' when nothing does)
        if verdict == 'fail':
            self.effective = 'fail' if proven or keep else 'notes'
        else:
            self.effective = verdict

    @property
    def demoted(self):
        """True when the checker said FAIL and nothing it listed carried proof."""
        return self.verdict == 'fail' and self.effective == 'notes'

    def why(self):
        """One plain line on what this verdict became, for the job and the lead."""
        if self.effective == 'notes':
            return (f"The check said FAIL, but none of its {len(self.blocking) or 'listed'} blocking item(s) carried a failing test or a "
                    "reproduction (the command and what it printed), so they are notes: the work goes on, and the notes go into the next brief.")
        if self.effective == 'fail' and self.unproven:
            return (f"{len(self.proven)} blocking item(s) carried proof and block; {len(self.unproven)} did not and are notes.")
        return ''


def has_command(text):
    return bool(FENCE.search(text) or PROMPT_LINE.search(text) or LABELLED.search(text) or CODE_SPAN.search(text) or ANY_SPAN.search(text))


def has_output(text):
    if OUTPUT_LABEL.search(text) or EXIT_CODE.search(text):
        return True
    for block in FENCE.findall(text):
        lines = [line for line in block.splitlines() if line.strip()]
        if len(lines) >= 2:
            return True
    after = CODE_SPAN.split(text, maxsplit=1)
    return len(after) > 2 and bool(ARROW.search(after[-1]))


def has_failing_test(text):
    return bool(FAILED.search(text) and TEST_NAME.search(text))


def proven(item):
    """True when a finding carries its proof: a failing test, a command and what it printed, a tool named with the
    code it exited with, a search named with what it found, a count measured against what was asked, or a fault seen
    and pinned to a frame, a screenshot or a screen size."""
    return bool(has_failing_test(item) or (has_command(item) and has_output(item)) or EXITED.search(item) or MEASURED.search(item)
                or SEARCHED.search(item) or SEEN.search(item))


def structural(text):
    """The words that name a fault in how the work stands (nothing built, cancelled, conflicts, wrong base, not
    rebased, missing), or ''. Such a fault needs no reproduction."""
    found = STRUCTURAL.search(text or '')
    return found.group(0) if found else ''


def kind_of(title):
    """'ruling', 'score', 'review' or 'check', from a job's title."""
    t = (title or '').lower()
    if t.startswith('ruling') or '· ruling' in t:
        return 'ruling'
    if t.startswith(('score ', 'audit ')) or '· scored review' in t or 'scored round' in t:
        return 'score'
    if t.startswith('review ') or '· review' in t:
        return 'review'
    return 'check'


def _sections(text):
    """(heading word, body) for each section; text before the first heading is under ''."""
    out, at, name, rest = [], 0, '', ''
    for found in HEADING.finditer(text):
        out.append((name, rest + text[at:found.start()]))
        name, at, rest = found.group(1).upper(), found.end(), (found.group(2) or '').strip()
    out.append((name, rest + text[at:]))
    return out


def _items(body):
    """The findings listed in a section, each with the lines under it. A fenced block never starts an item."""
    hidden = FENCE.sub(lambda m: m.group(0).replace('\n', '\0'), body)
    starts = [m.start() for m in ITEM.finditer(hidden)]
    if not starts:
        one = body.strip()
        return [one] if one and not NONE_LISTED.match(one) else []
    items = [hidden[a:b].replace('\0', '\n').strip() for a, b in zip(starts, starts[1:] + [len(hidden)])]
    lead = hidden[:starts[0]].replace('\0', '\n').strip()
    if lead and not NONE_LISTED.match(lead) and items:
        items[0] = f'{lead}\n{items[0]}'
    return [i for i in items if i and not NONE_LISTED.match(ITEM.sub('', i, count=1))]


def read(text, kind='check'):
    """The findings of one check's last words. `kind` is the step that wrote them (kind_of): a scored review, a
    review or a ruling is never read as notes, since it judges against a bar or decides rather than reproduces."""
    text = text or ''
    said = VERDICT.findall(text)
    verdict = said[-1].lower() if said else None
    blocking, notes, listed = [], [], False
    for name, body in _sections(text):
        if name.startswith('BLOCK'):
            listed = True
            blocking += _items(body)
        elif name.startswith(('NOTE', 'NON', 'NIT')):
            notes += _items(body)
    if verdict == 'fail' and not listed:
        # A FAIL that lists nothing under BLOCKING: its whole text is the one finding (its proof may follow the verdict).
        whole = text.strip()
        blocking = [whole] if whole else []
    good = [b for b in blocking if proven(b)]
    keep = ''
    if verdict == 'fail' and not good:
        keep = f'a {kind} is never read as notes' if kind in NEVER_NOTES else structural(text)
    return Findings(verdict, blocking, good, notes, keep)


def effective(text, kind='check'):
    """'pass', 'fail', 'notes' (a check's FAIL with no proven item and no fault in how the work stands), or None
    when there is no VERDICT line."""
    return read(text, kind).effective


# ── families and the direction rule ──────────────────────────────────────────────────────────────

AI_OF = {'claude_local': 'claude', 'codex_local': 'codex', 'gemini_local': 'gemini', 'opencode_local': 'free', 'acp_local': 'free'}


def family(adapter='', model='', free_family=None):
    """The AI family a run belongs to: 'claude', 'codex', 'gemini', or for a free model its own family
    ('free:qwen'), so two free models of one family count as one. `free_family` maps a model to its family
    (setup-bots.free_family); without it the model's maker, the part before '/', stands for it."""
    ai = AI_OF.get(adapter, adapter or '')
    text = (model or '').lower()
    if ai in ('claude', 'codex', 'gemini'):
        return ai
    if not ai and any(w in text for w in ('claude', 'sonnet', 'opus', 'haiku')):
        return 'claude'
    if ai == 'free' or model:
        named = (free_family(model) if free_family and model else None) or (text.split('/')[0] if '/' in text else text.split('-')[0])
        return f'free:{named}' if named else 'free'
    return ai or 'unknown'


def is_claude(fam):
    return fam == 'claude'


def direction(built, checked):
    """What the rule asks of a check of work built by family `built`, checked by family `checked`:
    {'pair': 'claude>free:qwen', 'blocks_need_proof': True, 'claude_check_before_merge': bool, 'says': '...'}.
    Every block needs proof; the second key is true when a non-Claude AI built and a Claude check is the
    one that should come before the merge, where the yard has one."""
    pair = f'{built or "unknown"}>{checked or "unknown"}'
    claude_built, claude_checks = is_claude(built), is_claude(checked)
    if claude_built and not claude_checks:
        says = 'A Claude build checked on another AI: it blocks only on what it reproduced; the rest are notes.'
    elif not claude_built and claude_checks:
        says = 'A build on another AI checked by Claude: this check comes before the merge, and blocks only with proof.'
    else:
        says = 'Blocks only with proof: a failing test, or the command and what it printed.'
    return {'pair': pair, 'blocks_need_proof': True, 'claude_check_before_merge': (not claude_built) and claude_checks, 'says': says}


# The words a checker is given: the same in every check a script opens.
ASK = ("List what you find, numbered, under BLOCKING and NOTES. Do not change the work: no commits, no edits, no fixes. "
       "A BLOCKING item must carry its proof: a failing test (its name and the failure it printed), or the exact command "
       "you ran and what it printed (RUN: ... then GOT: ...). An item without proof is a NOTE, whatever you call it: a FAIL "
       "with no proven item is read as notes and the work goes on. End with one line: VERDICT: PASS or VERDICT: FAIL.")


# ── the ledger ───────────────────────────────────────────────────────────────────────────────────

FIELDS = ('checks', 'passes', 'blocks', 'demoted', 'overturned')
KEEP_KEYS = 5000


class Ledger:
    """Counts per pairing, in a JSON file: {"pairs": {"claude>free:qwen": {"checks": 3, ...}}, "seen": [...]}.
    Each event has a key, so a script that runs every minute counts it once."""

    def __init__(self, path):
        self.path = path

    def load(self):
        try:
            with open(self.path, encoding='utf8') as f:
                data = json.load(f)
            if isinstance(data, dict):
                data.setdefault('pairs', {})
                data.setdefault('seen', [])
                return data
        except (OSError, ValueError):
            pass
        return {'pairs': {}, 'seen': []}

    def save(self, data):
        data['seen'] = data['seen'][-KEEP_KEYS:]
        data['at'] = int(time.time())
        os.makedirs(os.path.dirname(self.path) or '.', exist_ok=True)
        with open(self.path + '.tmp', 'w', encoding='utf8') as f:
            json.dump(data, f, indent=1, sort_keys=True)
        os.replace(self.path + '.tmp', self.path)

    def add(self, pair, field, key):
        """Count one event for a pairing; False when this key was counted already."""
        if field not in FIELDS:
            raise ValueError(f'not a ledger field: {field}')
        data = self.load()
        tag = f'{field}:{key}'
        if tag in data['seen']:
            return False
        row = data['pairs'].setdefault(pair, {f: 0 for f in FIELDS})
        row[field] = row.get(field, 0) + 1
        data['seen'].append(tag)
        self.save(data)
        return True

    def verdict(self, pair, found, key):
        """Count a check's verdict for its pairing: a check, and a pass, a block or a demoted fail."""
        self.add(pair, 'checks', key)
        if found.effective == 'pass':
            self.add(pair, 'passes', key)
        elif found.effective == 'fail':
            self.add(pair, 'blocks', key)
        elif found.effective == 'notes':
            self.add(pair, 'demoted', key)
            self.add(pair, 'passes', key)

    def overturned(self, pair, key):
        return self.add(pair, 'overturned', key)

    def rows(self):
        """Each pairing with its counts and its false-block share (overturned of blocks), worst first."""
        out = []
        for pair, row in self.load()['pairs'].items():
            blocks = row.get('blocks', 0)
            out.append({'pair': pair, **{f: row.get(f, 0) for f in FIELDS},
                        'falseShare': round(row.get('overturned', 0) / blocks, 2) if blocks else 0.0})
        return sorted(out, key=lambda r: (-r['falseShare'], -r['blocks'], r['pair']))


def false_block(failed_commit, next_commit, next_effective):
    """True when a block was overturned: the next check passed the same commit the block was put on."""
    return bool(failed_commit and next_commit and next_effective in ('pass', 'notes')
                and (failed_commit.startswith(next_commit) or next_commit.startswith(failed_commit)))
