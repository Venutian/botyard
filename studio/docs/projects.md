# Projects

A project is a short name, what it is for (its goal, in the description: see [care.md](../../docs/care.md) for the
marks), and one or more folders on this computer. Its jobs are cut from those folders.

## A name is short

One or two words, 14 characters at most: `Plant Care`, not `Plant Care Reminders For Busy People`. The name is
what every page, the phone, the crew's messages and the crew's own scripts show, so it is one name
everywhere. The engine refuses a longer one when a project is made or renamed, and says what to try:

    Keep a project's name short: 1 or 2 words, 14 characters at most. "Plant Care Reminders For Busy People"
    has 6 words and 35 characters. Try "Plant Care".

A project added from a folder or a repository with no name given gets a short one made from it
(`tide_tables` → `Tide Tables`). The numbers are in `server/engine/project-name-rule.json`, read by the
engine and by the crew's scripts alike. A folder keeps its own name: renaming a project never moves it.

## Two folders, one project

A project can have a second folder (a product and its private tooling, say). The first one, the
primary, is where a job is cut from unless the job names another:

    POST /api/companies/:id/issues  { "title": "...", "projectId": "...", "workspace": "tools" }

`workspace` is the folder's name or path (or `projectWorkspaceId`, its id). A job made under a parent
works where its parent does. Moving a job to another project, or to another of its folders, cuts a fresh
worktree; a move that lands on the same folder (two projects merged into one) keeps the job's worktree.

## Finding projects

`crew/find-projects.py` keeps the list whole by itself:

- It looks at each git folder one level under your project folders, and at the repos of the GitHub
  account `gh` is signed in to. A folder whose remote is one of those repos is one candidate, not two.
- It matches each one to the projects there are by folder or by remote, never by name. One already a
  project is left alone (its remote is written on the project's folder when that is missing); one whose
  project you archived is never offered again.
- It leaves out what is not a project, with the reason: forks, repos archived on GitHub, the account's
  pages repo, hidden folders, backups, archives, mirrors, worktree copies, coursework and samples, a
  clone of another account's repo, anything with no README (or manifest), and anything with no commit
  in `staleMonths` months (6).
- Daily (the `find-projects` timer), the new ones go to you on one card: "Found 2 new projects: add?".
  Yes adds them all as backlog projects with their folders; no keeps them out for good. The answer is
  acted on at once, from the map or the phone.
- On the Projects page, **Find projects** lists the new ones with **Add** and **Not a project** beside
  each, what was left out and why, and what is already a project.

The rules are `crew/find-project-rules.json`. Your own go in `~/.botyard/config/find-projects.json`,
merged over them, and are never in the repo:

```json
{
  "owner": "your-github-login",
  "localRoots": ["~/code"],
  "deny": [{ "name": "old-course", "reason": "coursework" }],
  "allow": ["kept-anyway"],
  "ignoreFolders": ["scratch"],
  "staleMonths": 6,
  "autoAdd": false
}
```

`autoAdd: true` adds new projects at once instead of asking. `find-projects.py` on its own is a dry
run that changes nothing; `--add`, `--ignore`, `--card` and `--settle` are what the page and the timers use.
