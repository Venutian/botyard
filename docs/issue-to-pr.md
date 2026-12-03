# Issue to pull request

A GitHub issue with a label becomes a Botyard job. The job runs on the crew's track and ends as a pull request
with GitHub's checks, linked back to the issue. The bot's progress is posted on the issue as comments. Only free
tools are used: git, the `gh` CLI and GitHub's API through it. Your sign-in stays inside `gh`.

## Switching it on

Each project has two switches on its page (PC: the project's page, under GitHub issues; phone: the project's
Name, folder, archive screen). Both are **off** until you turn them on.

| Switch | What it does |
|---|---|
| **Issues** | Open issues labelled `botyard` on the project's repo become requests on `build-check-land`. A comment goes on the issue at each milestone. |
| **Pull requests** | The work ends as a pull request instead of being merged into main on this computer. |

The repo is the project folder's `origin` remote on github.com. The label can be changed per project
(`POST /api/studio/github-issues {project, label}`). The switches are kept in the settings folder's
`github-issues.json`. The timetable's `github-issues` timer reads the issues every five minutes, and it does nothing
until a project's issues switch is on.

## What happens

1. **Intake.** A labelled open issue on a switched-on project becomes a request. Its title is `#<n> <issue title>`
   and its words are the issue body with a link back. Each issue is taken once. If the engine refuses it (for
   example, the track has no builder named), the issue gets one comment that says why.
2. **Acknowledge.** The first comment says which job took it and how it will end: a pull request, or a merge here.
3. **Progress.** One comment per milestone: the build starts, the work goes back for another round, it waits for a
   look before landing, the pull request is ready, it is finished, stopped, or stuck. The checks between milestones
   are not posted one by one. Every comment ends with `<!-- botyard -->`.
4. **Pull request** (pull requests switch on). The land step (`track-tools/land.mjs`, with `deliver=pr`) works as usual:
   - It runs the same guard as a merge (checks passed, ruling, scored review), the same clean-merge test, and the
     repo's release check and test command on a trial tree.
   - It does not touch the project's folder. It pushes the commit to the bot's own branch `botyard/issue-<n>`. On a
     later round the branch is moved with a lease, never anyone else's branch.
   - It opens a pull request with `Closes #<n>`, or reuses the one that is open.
   - It waits for GitHub's checks with `gh pr checks`. A failed check is a finding, and the work goes back to the
     builder. A repo with no checks passes on what Botyard already checked.
5. **Finished.** Botyard never merges the pull request. The request shows *done, not in main* until you merge it on
   GitHub. The engine asks GitHub every five minutes whether it was merged, so a squash merge also counts. Merging
   closes the issue.

## Compared with GitHub's Copilot coding agent and Linear's agent API

GitHub now calls its coding agent the Copilot cloud agent. Both are hosted services: Copilot runs on GitHub Actions or
in a cloud sandbox, and Linear sends webhooks to an agent you host. Botyard runs on
your own computer, with the bots and models you choose. The steps line up like this:

| Step | Copilot coding agent | Linear agent API | Botyard before | Botyard now |
|---|---|---|---|---|
| Hand over the work | Assign the issue to Copilot (site, `gh`, API). It reads the issue as it was then, not later comments | Delegate the issue to the agent (it becomes the delegate, not the assignee), or @mention it; a session starts and a webhook is sent | The owner, the lead or a routine asks for a request | **A label on the issue** (`botyard`), per project, off by default |
| Say it was picked up | The task shows as a session you can follow | The agent must post an activity (or a link) within 10 seconds, or the session is marked unresponsive | Seen only in Botyard | **A first comment on the issue** with the job code and how it will end |
| Plan and progress | Session logs of the work and the tools used | Activities (thought, action, elicitation, response, error); a plan checklist is in preview | The trip view in Botyard | **Milestone comments on the issue**; the trip view still has every step |
| Ask a person | Not in the loop: follow-ups go on its pull request | An elicitation activity; the session waits for input | Cards and gates in Needs you, with card rules | The same: cards and gates (unchanged) |
| Where the work runs | A GitHub Actions runner or a cloud sandbox | Wherever the agent runs | A worktree per job, with the boundary | The same |
| Checks | The repo's CI on the pull request, after a person presses "Approve and run workflows" | Up to the agent | Tests, a checker bot and a scored review, then the release check on the merged tree | Same, **plus GitHub's own checks** on the pull request |
| Review and iterate | Comments mentioning @copilot on the pull request, or "Fix with Copilot" on review comments, start another round. The asker's own approval does not count toward required approvals | A new message in the session (a `prompted` webhook) | Send back from a gate with a note, or marks | **The diff review before landing** ([diff review](diff-review.md)): line comments become the builder's next brief |
| Deliver | A pull request; it asks you for a review when finished | Up to the agent; it links its pull request on the session (`externalUrls`) | Merged into main locally, never pushed | Merged locally **or a pull request that closes the issue**, per project |
| Done | When a person merges | When the agent's last activity is a response (session complete) | When the commit is in main | Same, or **when the pull request is merged** (squash included) |

### The gaps this filled

- **GitHub intake.** Issues on a linked repo were not read before. Now a label hands one over.
- **Acknowledge and progress where the asker looks.** Progress lived only in Botyard. Now it is also posted on the issue.
- **A pull request as the end.** The work could only be merged locally. It can now end as a pull request with
  GitHub's checks, which closes the issue. The repo's own CI counts as a check.
- **Done for a squash merge.** "In main" was only a git ancestry check. A merged pull request now counts too.

### Left out for now

- **Reading pull request review comments back into the job.** Copilot does this when a comment mentions it. Here, review happens in Botyard's
  diff review before the pull request opens. Comments left on GitHub after that are not read yet.
- **Assigning an issue to a bot by name.** A label picks the work and the track picks the bot, as for any request.
- **Updating the comment in place.** Each milestone is a new comment, which keeps the history readable on GitHub.
- **A pull request before the work passed.** Botyard opens the pull request only when its own checks passed, so a
  pull request here always means the work is ready to merge.

Sources, read on 2 December 2026:
[Using Copilot in the cloud on GitHub](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-on-github),
[About the Copilot coding agent](https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent),
[Linear: Agents](https://linear.app/developers/agents),
[Linear: Agent interaction](https://linear.app/developers/agent-interaction).
