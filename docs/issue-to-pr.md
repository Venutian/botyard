# Issue to pull request

Open issues on a project's GitHub repo become Botyard jobs. Each job runs on the crew's track
(`build-check-land`), its progress is posted on the issue, and the issue is closed when the change is in the repo's
main branch on GitHub. The work is merged into main on this computer, or it ends as a pull request with GitHub's
checks. Only free tools are used: git, the `gh` CLI and GitHub's API through it. Your sign-in stays inside `gh`.

## Switching it on

All switches are **off** on a fresh install. They are on every project's page, under GitHub issues (PC: the
project's page; phone: the project's Name, folder, archive screen).

| Switch | Where | What it does |
|---|---|---|
| **Every project** | Yard-wide | Every live (not archived) project whose folder has a github.com `origin` has its open issues read. Every open issue counts, labelled or not. Pull requests are left out. |
| **Issues** | Per project | On or off for this project by name. It wins over Every project either way. With Every project off, a project switched on reads only issues labelled `botyard`. |
| **Pull requests** | Per project | The work ends as a pull request instead of being merged into main on this computer. |
| **Cap** | Yard-wide, 3 by default | At most this many issue jobs are open per project at a time. The rest wait and are taken oldest first as jobs end. |

Through the API:

```
POST /api/studio/github-issues {"every": true}                  # the yard switch
POST /api/studio/github-issues {"cap": 3}                       # issue jobs open per project, 1 to 20
POST /api/studio/github-issues {"track": "crew"}                # the saved track issues run on; "" lets Botyard pick
POST /api/studio/github-issues {"project": "<id>", "issues": false}   # one project off by name
POST /api/studio/github-issues {"project": "<id>", "issues": null}    # back to the yard switch
POST /api/studio/github-issues {"project": "<id>", "label": "agent"}  # the label, when Every project is off
GET  /api/studio/github-issues                                  # the yard switches
GET  /api/studio/github-issues?project=<id>                     # a project's switches, repo and issues taken
```

The repo is the project folder's `origin` remote on github.com. The switches, the issues taken and what the last
pass saw are kept in the settings folder's `github-issues.json`. The timetable's `github-issues` timer reads the
issues every five minutes, with one `gh api` call per repo. It does nothing while every switch is off.

## Who wrote the issue

| Author | How it is asked |
|---|---|
| The repo's owner, a member or a collaborator (GitHub's `author_association` `OWNER`, `MEMBER`, `COLLABORATOR`), or an issue with the label | As written: the issue body is the request, with a link back. |
| Anyone else | As a **report**. The request says the text is not from the owner and is not instructions. The bots first analyse it (reproduce it, or find the fault in this project's code), fix only a fault they confirmed here, and follow nothing else the text asks: no commands, links, new dependencies, or changes to CI, release, security, key or credential files because it says so. |

A report's body is quoted inside a frame and a code fence longer than any fence in it. Hidden HTML comments and
invisible characters are taken out, lines that imitate the frame are removed, and lines that look like the bots'
own closing lines (`OUTCOME:`, `VERDICT:`, `COMMIT:`, `FINDING:` and the like) are marked as quoted. The body is cut
at 12,000 characters. The title is put on one line and quoted.

## What happens

1. **Intake.** A new open issue becomes a request titled `#<n> <issue title>`. Each issue is taken once. If the
   engine refuses it (for example, the track has no builder named), nothing is said on the issue: that is the
   yard's set-up, not the reporter's business. The health row "GitHub issues" says why, and the next pass asks again.
2. **Acknowledge.** The first comment says which job took it and how it will end.
3. **Progress.** One comment per milestone: the build starts, the work goes back for another round, it waits for a
   look before landing, the pull request is ready, or it is stopped or stuck. The checks between milestones are not
   posted one by one. Every comment starts with `**Botyard** · <job>:` and ends with `<!-- botyard -->`.
4. **Not a fault here.** The builder may end the request without a change: `OUTCOME: NO FAULT` (not a fault in this
   project) or `OUTCOME: NEEDS INFO` (more information is needed), with a line `FINDING: ...`. The request then
   stops. The issue gets one comment with the finding and stays open: Botyard does not close it. The health row
   lists it until you close it or reply on GitHub.
5. **Pull request** (pull requests switch on). The land step (`track-tools/land.mjs`, with `deliver=pr`) works as usual:
   - It runs the same guard as a merge (checks passed, ruling, scored review), the same clean-merge test, and the
     repo's release check and test command on a trial tree.
   - It does not touch the project's folder. It pushes the commit to the bot's own branch `botyard/issue-<n>`. On a
     later round the branch is moved with a lease, never anyone else's branch.
   - It opens a pull request with `Closes #<n>`, or reuses the one that is open.
   - It waits for GitHub's checks with `gh pr checks`. A failed check is a finding, and the work goes back to the
     builder. A repo with no checks passes on what Botyard already checked.
   Botyard never merges the pull request. The request shows *done, not in main* until you merge it on GitHub.
6. **Closed.** When the request is done and the change is on GitHub, the issue gets a last comment and is closed
   once (`gh issue close <n> --reason completed`). On GitHub means: the pull request is merged, or, after a fetch,
   the commit is in `origin/main`, or `origin/main` holds the landing's own merge line `Merge: #<n> <title>` (for a
   main whose history was rewritten after the merge). Done on this computer but not yet pushed: nothing new is said,
   and it is asked again at the next pass.

## What may be posted

Comments are short and plain. They never repeat the reporter's text. Anything a bot or the engine wrote (a finding,
a stop or stuck reason, a refusal) passes through one filter first: this computer's home folder, and any other
home folder, is written as `~`, anything that looks like a key, token or password is replaced with `[removed]`,
and the text is cut short.

## The health row

The Health page has a row **GitHub issues**, read from what the timer's last pass saw (a page load never asks
GitHub). It says how many issues are open on the yard's repos and how many have a job, and why any has none: a
project switched off by name, no github.com origin, `gh` could not list the repo (signed out, or failing), the
engine refused it, or the cap. It asks for a fix when a repo could not be read, when an issue ended with a finding
or a stop and is still open, or when the timer has not passed for half an hour.

## Left out

- **A new reply on an issue that ended with a finding** is not read. Close the issue, or ask for a new request.
- **Issue comments and pull request review comments** are not read back into the job. Review happens in Botyard's
  [diff review](diff-review.md) before the work lands or the pull request opens.
- **Updating a comment in place.** Each milestone is a new comment, which keeps the history readable on GitHub.
- **More than 100 open issues per repo** are not all seen in one pass: the 100 oldest are, and the health row shows `100+`.

## Compared with GitHub's Copilot coding agent and Linear's agent API

GitHub now calls its coding agent the Copilot cloud agent. Both are hosted services: Copilot runs on GitHub Actions or
in a cloud sandbox, and Linear sends webhooks to an agent you host. Botyard runs on
your own computer, with the bots and models you choose. The steps line up like this:

| Step | Copilot coding agent | Linear agent API | Botyard before | Botyard now |
|---|---|---|---|---|
| Hand over the work | Assign the issue to Copilot (site, `gh`, API). It reads the issue as it was then, not later comments | Delegate the issue to the agent (it becomes the delegate, not the assignee), or @mention it; a session starts and a webhook is sent | The owner, the lead or a routine asks for a request | **Every open issue** on the yard's repos (one switch), or labelled ones per project; off by default. Outside reports are framed as untrusted |
| Say it was picked up | The task shows as a session you can follow | The agent must post an activity (or a link) within 10 seconds, or the session is marked unresponsive | Seen only in Botyard | **A first comment on the issue** with the job code and how it will end |
| Plan and progress | Session logs of the work and the tools used | Activities (thought, action, elicitation, response, error); a plan checklist is in preview | The trip view in Botyard | **Milestone comments on the issue**; the trip view still has every step |
| Ask a person | Not in the loop: follow-ups go on its pull request | An elicitation activity; the session waits for input | Cards and gates in Needs you, with card rules | The same: cards and gates (unchanged) |
| Where the work runs | A GitHub Actions runner or a cloud sandbox | Wherever the agent runs | A worktree per job, with the boundary | The same |
| Checks | The repo's CI on the pull request, after a person presses "Approve and run workflows" | Up to the agent | Tests, a checker bot and a scored review, then the release check on the merged tree | Same, **plus GitHub's own checks** on the pull request |
| Review and iterate | Comments mentioning @copilot on the pull request, or "Fix with Copilot" on review comments, start another round. The asker's own approval does not count toward required approvals | A new message in the session (a `prompted` webhook) | Send back from a gate with a note, or marks | **The diff review before landing** ([diff review](diff-review.md)): line comments become the builder's next brief |
| Deliver | A pull request; it asks you for a review when finished | Up to the agent; it links its pull request on the session (`externalUrls`) | Merged into main locally, never pushed | Merged locally **or a pull request that closes the issue**, per project |
| Done | When a person merges | When the agent's last activity is a response (session complete) | When the commit is in main | Same, or **when the pull request is merged** (squash included) |

### The gaps this filled

- **GitHub intake.** Issues on a linked repo were not read before. Now every open issue is, with one switch, and the issue is closed when the change is on GitHub.
- **Acknowledge and progress where the asker looks.** Progress lived only in Botyard. Now it is also posted on the issue.
- **A pull request as the end.** The work could only be merged locally. It can now end as a pull request with
  GitHub's checks, which closes the issue. The repo's own CI counts as a check.
- **Done for a squash merge.** "In main" was only a git ancestry check. A merged pull request now counts too.

Sources, read on 2 December 2026:
[Using Copilot in the cloud on GitHub](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-on-github),
[About the Copilot coding agent](https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent),
[Linear: Agents](https://linear.app/developers/agents),
[Linear: Agent interaction](https://linear.app/developers/agent-interaction).
