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
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import safe_git  # noqa: E402

MOST = 3
CHECK_ROUNDS = 2
KINDS = {'check': 'its check failed', 'tests': 'its tests failed', 'merge': 'merging it into main conflicted'}
MARK = re.compile(r'<!-- botyard-send-back: (\d+) (\w+) -->')
FINDINGS_CHARS = 6000
# A report's last line, "COMMIT: <hash> <branch>": the branch its folder was on.
COMMIT_LINE = re.compile(r'^\W*COMMIT:\W*([0-9a-f]{7,40})\b[ \t]+(?:on[ \t]+)?`?([\w][\w./-]{0,199})', re.I | re.M)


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


def branch_of(comments, commit):
    """The branch the newest report on the job names beside `commit` on its COMMIT line, else ''."""
    for comment in sorted(comments or [], key=lambda c: c.get('createdAt') or '', reverse=True):
        for sha, branch in reversed(COMMIT_LINE.findall(comment.get('body') or '')):
            if commit and (sha.startswith(commit) or commit.startswith(sha)):
                return branch
    return ''


def _git(repo, *args):
    return subprocess.run(safe_git.command('-C', repo, *args), capture_output=True, text=True, timeout=60)


def project_repos():
    """The git repositories in the studio's projects folder (each project's own, and the crew's)."""
    try:
        import botyard_home
        top = botyard_home.projects()
    except Exception:  # noqa: BLE001 - no projects folder: nothing to keep
        return []
    try:
        names = sorted(os.listdir(top))
    except OSError:
        return []
    return [os.path.join(top, n) for n in names if os.path.exists(os.path.join(top, n, '.git'))]


def keep_branch(commit, branch, repos=None, git=_git):
    """Make the job's branch again at `commit` when it is gone: 'made', 'there' (it still exists), or '' (no branch
    named, or no repository has the commit).

    A landing deletes a job's branch and folder once its commit is in main. A check that fails after that sends the job
    back, and the engine makes its folder again: with the branch gone it cut a new one from the job's first start
    commit, so the bot found none of its own work and stopped (NGE-11534, 22 Dec 2026: landed 15:44, sent back 16:29
    "from commit 4b71695d", folder cut at 3cca246a, the job stood blocked). A branch that is there is left as it is."""
    if not commit or not branch:
        return ''
    for repo in (project_repos() if repos is None else repos):
        if git(repo, 'cat-file', '-e', f'{commit}^{{commit}}').returncode != 0:
            continue
        if git(repo, 'rev-parse', '--verify', '--quiet', f'refs/heads/{branch}').returncode == 0:
            return 'there'
        return 'made' if git(repo, 'branch', branch, commit).returncode == 0 else ''
    return ''


def send(call, job, kind, why, comments=None, most=MOST, commit='', checked_by='', sign='', repos=None):
    """Put the failure on the job and give it back to its bot. 'sent', or 'over' when it was sent back `most`
    times already (nothing is written then: the caller raises it). The engine wakes the job's bot when the job
    goes back to todo, in the job's own folder, resuming its session where the bot's tool keeps one. A branch a landing
    deleted is made again at `commit` first (keep_branch), so that folder holds the work it continues."""
    if comments is None:
        comments = call('GET', f"/issues/{job['id']}/comments")
    done = rounds(comments)
    if done >= most:
        return 'over'
    try:
        keep_branch(commit, branch_of(comments, commit), repos)
    except Exception:  # noqa: BLE001 - the send-back itself must still go out
        pass
    call('PATCH', f"/issues/{job['id']}", {'status': 'todo', 'comment': text(kind, why, done + 1, most, commit, checked_by) + sign})
    return 'sent'
