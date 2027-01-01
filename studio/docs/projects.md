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

## Who may shape projects

You can, on the map, the phone and through the API, and so can the crew's scripts. A bot can only when
its settings say **May shape projects** (Crew, the bot, Projects). The bot made to lead the crew starts
with it; every other bot starts without and is told who to ask:

    Builder may not make or change projects or their folders. Ask Lead, who may, in a comment on your
    job, or ask the owner on a card, saying what should change and why. The owner can allow it in your
    settings, under "May shape projects"

This covers making a project, changing or archiving it, and adding, changing or removing a folder
(`POST /api/companies/:id/projects`, `PATCH` and `DELETE /api/projects/:id`, and the same three on
`/api/projects/:id/workspaces`). A yard from before the setting keeps working: on the first start
after the update the lead and each bot that had already changed projects keep it, and Status says
who for a week.

No bot may give a project Botyard's own data folder, its keys folder, a folder inside either or a
folder that holds either. The `projects` folder inside the data folder is the exception: that is
where Botyard puts a project it copied from GitHub.

## Whose repository a folder has

Git starts the programs a repository's settings name, so Botyard runs git only in a repository that is yours: one that
was there when you added the folder, one you had Botyard start, or one you accepted. A bot can make a repository in a
project folder that had none. Botyard then runs no git there and says so on the project's page, in Needs you and on the
Health page ("Whose repositories the projects use"). Meanwhile jobs go on in the folder itself; making job folders,
landing, fetch and push wait. A bot woken there is told to change no file in that folder and commit nothing in it
or in a copy, and to close a job that needs a change as blocked when it cannot make a job folder of its own.

**Look at the repository**, on the project's page on the PC or the phone, shows where it is, where it fetches from, every
program its settings name, its hooks and its other settings, none cut short. Nothing is started for that, and a sign-in in
the settings is not shown. When there is more than the page can show, or a file it cannot follow, it says so and cannot be
accepted like that: tidy the settings up on the computer, then look again. **Accept this repository** is yours alone, once per repository. It waits while a run works in the folder,
and asks you to look again when a file changed since you looked.

These wait for the same yes: a repository in a folder that a bot or **Find projects** added; one in a folder that jobs
worked in directly before it was added or before Botyard kept this record; and one that was damaged or gone while a job
worked in the folder. A repository deeper in a project folder that is not that folder's own gets no git either: add it as
a project of its own. If a repository
is not yours, move it away: the project goes on without git.

The paths are `GET` and `POST /api/projects/:id/workspaces/:folder/repository` on the engine and
`/v1/projects/:id/repositories/:folder` on the phone's door. Why it works this way is in [DECISIONS.md](../DECISIONS.md).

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
  acted on at once, from the map or the phone. Each added repository then waits for your yes (above); its jobs start
  in the folder itself until then.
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
