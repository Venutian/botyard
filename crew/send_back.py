"""Sends failed work back to the bot that owns it. No AI.

When a check fails, the tests fail or a merge conflicts, the work goes back to the job it was built on: the
same job, the same bot, the same branch and folder, with what failed written on the job. The engine then
wakes that bot on that job, and a bot whose tool keeps sessions carries on in the session it built the work
in, so it keeps everything it learned. No new job is opened for a fix.

Each send-back is a comment that carries a mark, so the number of round trips is read from the job itself:

    <!-- botyard-send-back: 2 check -->

After MOST round trips the work is not sent back again: the caller raises it to the lead instead. A failed check
goes back at most CHECK_ROUNDS times: then it goes to the lead with the checker's reason, never to a third round.

    send_back.rounds(comments)                     -> how many times this job was sent back
    send_back.send(call, job, kind, why, ...)      -> 'sent', or 'over' when the round trips are used
"""
import re

MOST = 3
CHECK_ROUNDS = 2
KINDS = {'check': 'its check failed', 'tests': 'its tests failed', 'merge': 'merging it into main conflicted'}
MARK = re.compile(r'<!-- botyard-send-back: (\d+) (\w+) -->')
FINDINGS_CHARS = 6000


def marks(comments):
    """(round, kind) for each send-back on a job, oldest first."""
    out = []
    for comment in sorted(comments or [], key=lambda c: c.get('createdAt') or ''):
        for n, kind in MARK.findall(comment.get('body') or ''):
            out.append((int(n), kind))
    return out


def rounds(comments):
    """How many times the job was sent back."""
    return max((n for n, _ in marks(comments)), default=0)


def last_sent_at(comments):
    """When the job was last sent back ('' when never): a report or check older than this is of the round before."""
    sent = [c.get('createdAt') or '' for c in comments or [] if MARK.search(c.get('body') or '')]
    return max(sent, default='')


def text(kind, why, n, most, commit='', checked_by=''):
    """The words a send-back leaves on the job."""
    said = KINDS.get(kind, kind)
    return (f"Sent back to you, round {n} of {most}: {said}"
            + (f" ({checked_by})" if checked_by else '') + '.\n\n'
            + f"Carry on in this same job, on this same branch and folder{f', from commit {commit}' if commit else ''}. "
            "Fix each blocking item below and prove each one fixed (the test or the command and what it printed); keep what "
            "already works. If an item is wrong (the code already does it, or it asks for something outside the brief), do "
            "not change code for it: write NO CHANGE NEEDED: <item> and the evidence. Close the job again with your closing "
            "lines (OUTCOME, CHANGE, COMMIT).\n\n"
            + f"What failed:\n\n{(why or '').strip()[:FINDINGS_CHARS]}\n\n<!-- botyard-send-back: {n} {kind} -->")


def send(call, job, kind, why, comments=None, most=MOST, commit='', checked_by='', sign=''):
    """Put the failure on the job and give it back to its bot. 'sent', or 'over' when it was sent back `most`
    times already (nothing is written then: the caller raises it). The engine wakes the job's bot when the job
    goes back to todo, in the job's own folder, resuming its session where the bot's tool keeps one."""
    if comments is None:
        comments = call('GET', f"/issues/{job['id']}/comments")
    done = rounds(comments)
    if done >= most:
        return 'over'
    call('PATCH', f"/issues/{job['id']}", {'status': 'todo', 'comment': text(kind, why, done + 1, most, commit, checked_by) + sign})
    return 'sent'
