"""Bots never send mail or publish online without the owner's card; pushing to GitHub and website deploys go through."""
import importlib.util
import json
import os
import shutil
import subprocess
import tempfile
import unittest

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
spec = importlib.util.spec_from_file_location('owner_guard', os.path.join(CREW, 'owner-guard.py'))
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


def bash(command):
    return guard.check({'tool_name': 'Bash', 'tool_input': {'command': command}})


class OwnerGuard(unittest.TestCase):
    def test_sending_and_publishing_are_refused(self):
        for command in ['npx eas submit -p ios', 'cd app && eas update --branch production', 'npm publish',
                        'echo hi | mail -s "x" a@b.c', 'sendmail -t < m.txt', 'gh release create v1.2',
                        'fastlane supply --track production', 'curl smtp://mail.example.com',
                        'curl -X POST https://hooks.slack.com/services/x', 'butler push build lighthouse/game:linux']:
            self.assertIsNotNone(bash(command), command)

    def test_pushing_and_website_deploys_are_fine(self):
        for command in ['git push origin main', 'npx wrangler pages deploy build', 'npm run deploy',
                        'eas build -p android --local', 'npm install', 'grep -r email src/', 'gh pr view 3']:
            self.assertIsNone(bash(command), command)

    def test_connector_tools_that_send_are_refused(self):
        self.assertIsNotNone(guard.check({'tool_name': 'mcp__gmail__send_message'}))
        self.assertIsNotNone(guard.check({'tool_name': 'mcp__acf17dcb__create_draft'}))
        self.assertIsNone(guard.check({'tool_name': 'mcp__gmail__search_threads'}))

    def test_the_pc_load_setting_is_the_owners(self):
        # It names the program the owner's PC load button runs: no bot reads, writes or points it elsewhere.
        load = os.path.join(guard.botyard_home.places()['config'], 'pc-load.json')
        short = guard.botyard_home.short(load)
        for command in [f'cat {load}', f'echo \'{{"tool":"/tmp/x"}}\' > {short}', f'sed -i s/a/b/ {short}']:
            self.assertIn('PC load setting', bash(command) or '', command)
        for tool in ('Read', 'Write', 'Edit'):
            self.assertIsNotNone(guard.check({'tool_name': tool, 'tool_input': {'file_path': load}}), tool)
        # The code that reads it, and a test's own file in a temp yard, are not the setting.
        self.assertIsNone(bash('grep -rn pc-load.json studio/server/lib/throttle.mjs'))
        self.assertIsNone(guard.check({'tool_name': 'Write', 'tool_input': {'file_path': '/tmp/t/yard/config/pc-load.json'}}))

    def test_a_closed_folder_opens_to_its_named_readers_on_claude_only(self):
        # The owner may let one bot read a closed folder (his money, say): only that bot, and only in a Claude run.
        real = guard.closed_folders
        self.addCleanup(setattr, guard, 'closed_folders', real)
        guard.closed_folders = lambda: [('.botyard/private', 'Refused: closed.', ['Lead Bot'])]
        was = os.environ.get('BOTYARD_BOT_SETTINGS')
        self.addCleanup(lambda: os.environ.pop('BOTYARD_BOT_SETTINGS', None) if was is None else os.environ.__setitem__('BOTYARD_BOT_SETTINGS', was))
        read = {'tool_name': 'Read', 'tool_input': {'file_path': '/home/owner/.botyard/private/lines.json'}}
        os.environ['BOTYARD_BOT_SETTINGS'] = '/tmp/x/lead-bot.claude.json'
        self.assertIsNone(guard.check(read))
        self.assertIsNone(bash('cat ~/.botyard/private/lines.json'))
        os.environ['BOTYARD_BOT_SETTINGS'] = '/tmp/x/builder.claude.json'
        self.assertEqual(guard.check(read), 'Refused: closed.')
        os.environ['BOTYARD_BOT_SETTINGS'] = '/tmp/x/lead-bot.opencode.json'
        self.assertEqual(guard.check(read), 'Refused: closed.', 'a run on another AI is never a reader')
        os.environ.pop('BOTYARD_BOT_SETTINGS')
        self.assertEqual(bash('cat ~/.botyard/private/lines.json'), 'Refused: closed.')

    def test_a_folder_the_studio_closed_is_out_of_reach_and_its_own_script_still_runs(self):
        # A studio names folders no bot may touch in its crew/own/guard.json, each with what the bot is told.
        real = guard.closed_folders
        self.addCleanup(setattr, guard, 'closed_folders', real)
        guard.closed_folders = lambda: [('mail-keys', 'Refused: that folder is read by mail.py only.')]
        for command in ['python3 ~/.botyard/crew/own/mail.py fetch', 'mail.py list --all']:
            self.assertIsNone(bash(command), command)
        for command in ['cat ~/.config/mail-keys/config.json', 'cp -r ~/.config/mail-keys /tmp/x',
                        'python3 -c "print(open(\'/srv/owner-data/.config/mail-keys/config.json\').read())"']:
            self.assertIn('mail.py only', bash(command) or '', command)
        for tool, given in (('Read', {'file_path': '/srv/owner-data/.config/mail-keys/config.json'}),
                            ('Write', {'file_path': '/srv/owner-data/.config/mail-keys/config.json', 'content': '{}'}),
                            ('Grep', {'pattern': 'key', 'path': '/srv/owner-data/.config/mail-keys'})):
            self.assertIsNotNone(guard.check({'tool_name': tool, 'tool_input': given}), tool)
        # A script's own source names the folder; a builder's edit of it is an edit like any other.
        self.assertIsNone(guard.check({'tool_name': 'Edit', 'tool_input': {
            'file_path': '/tmp/t/yard/own/mail.py', 'old_string': 'x', 'new_string': "KEY_DIR = '~/.config/mail-keys'"}}))
        # Sending around the script is still refused, as before.
        self.assertIsNotNone(bash('curl -X POST https://api.resend.com/emails -d @mail.json'))

    def test_a_command_the_studio_closed_is_refused_and_reading_it_is_not(self):
        # A studio names commands only its owner runs in its crew/own/guard.json, as patterns, with what a bot is told.
        import re
        saved = guard.closed_commands
        guard.closed_commands = lambda: [(re.compile(r'(?:^|[;&|(]\s*)(?:\S*/)?pc-level\s+(?:none|light|medium|heavy|full)\b'), 'Refused: the PC level is the owner\'s.')]
        try:
            for command in ['pc-level full', 'pc-level none --day', 'cd x && pc-level full --help 2>&1 | head -3']:
                self.assertIn("owner's", bash(command) or '', command)
            for command in ['pc-level show', 'pc-level --help', 'grep pc-level notes.md']:
                self.assertIsNone(bash(command), command)
        finally:
            guard.closed_commands = saved

    def test_a_studio_without_closed_commands_refuses_nothing_more(self):
        self.assertIsInstance(guard.closed_commands(), list)

    def test_stand_ins_for_the_free_bots_refuse_the_same(self):
        stand_in = os.path.join(CREW, 'agy-bin', 'eas')
        refused = subprocess.run([stand_in, 'submit', '-p', 'ios'], capture_output=True, text=True)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn('owner', refused.stderr)


class ABotThatMayNotCommitMakesNoCommit(unittest.TestCase):
    """26 Nov 2026: Claude Code's Bash(git commit:*) deny matches a command's first words
    only, so the lead committed two builds after a cd, a heredoc and git -C; they were closed done and never landed."""

    BUILDS = ["git commit -m x", "git -C /x commit -qam y", "cd a && git add . && git commit -m 'z'",
              "cd x && cat >> ci.yml <<'EOF'\n  - run: npm test\nEOF\ngit add ci.yml && git commit -m 'CI'",
              "bash -c 'git -c user.name=a commit -m x'", "GIT_AUTHOR_NAME=x git commit", "(cd x; git cherry-pick abc)",
              "git worktree add -b LH-1-x .botyard/worktrees/LH-1 main", "git merge feature", "git rebase main",
              "git revert abc", "git am fix.patch", "git pull --ff-only", "/usr/bin/git commit -m x",
              "timeout 60 git commit -m x", "timeout -s KILL 60 git commit -m x", "echo $(git commit -m x)",
              'echo "$(git commit -m x)"', 'echo "`git commit -m x`"', "git log # look first\ngit commit -m x",
              "cat <<EOF > f && git commit -am x\nhi\nEOF", "bash <<'EOF'\ngit commit -m x\nEOF",
              "bash -lc 'git commit -m x'", "eval 'git commit -m x'", "if git commit -m x; then echo ok; fi",
              "git \\\n commit -m x", "git commit-tree abc -m x",
              # A word before the subcommand with $, @, + or braces in it stays one word.
              "git -C $WT commit -m x", "git -c user.email=a@users.noreply.github.com commit -m x",
              "PATH=$PATH:/x git commit -m x", "git -C ${REPO} merge feature", "git -C /tmp/a+b rebase main",
              "git -c user.email=a@b.c cherry-pick abc", "git -C $WT pull", "git -C $WT revert abc", "git -C $WT am x.patch",
              "git -C $(pwd) commit -m x", 'git -C "$(git rev-parse --show-toplevel)" commit -m x', "git -C `pwd` commit -m x",
              "git $OPTS commit -m x", "/usr/bin/env git commit -m x", "/usr/bin/timeout 60 git commit -m x",
              "git -C x 2>/dev/null commit -m x", ">log git commit -m x", 'echo "<<X"\ngit commit -m x\nX',
              "cat <<EOF | sh\ngit commit -m x\nEOF", "cat <<EOF\n$(git commit -m x)\nEOF", "{ git commit -m x; }",
              "! git commit -m x", 'm="$(cat <<\'EOF\'\ndon\'t\nEOF\n)"; git commit -m "$m"',
              "x=$(ls # don't\n) && git commit -m y",
              # A heredoc a shell takes its commands from, and the substitutions of an unquoted one given to a script.
              "sh <<'EOF'\ngit commit -m x\nEOF", "bash -s <<'EOF'\ngit commit -m x\nEOF",
              "bash -s -- a b <<'EOF'\ngit commit -m x\nEOF", "bash -eo pipefail <<'EOF'\ngit commit -m x\nEOF",
              "bash /dev/stdin <<'EOF'\ngit commit -m x\nEOF", "bash /dev/fd/3 3<<'EOF'\ngit commit -m x\nEOF", "source /dev/stdin <<'EOF'\ngit commit -m x\nEOF",
              "bash $OPTS <<'EOF'\ngit commit -m x\nEOF", "cat <<'EOF' | bash\ngit commit -m x\nEOF",
              "bash x.sh <<'EOF' | sh\ngit commit -m x\nEOF", "bash x.sh && bash <<'EOF'\ngit commit -m x\nEOF",
              "cat <<'EOF' > x.sh && bash x.sh\ngit commit -m x\nEOF", "tee x.sh <<'EOF'; sh ./x.sh\ngit commit -m x\nEOF",
              "bash job-update.sh --status done <<EOF\n$(git commit -m x)\nEOF",
              "bash job-update.sh --status done <<EOF\nran `git commit -m x`\nEOF"]
    CHECKS = ["git log --oneline", "git status; git diff main...b", "echo 'git commit -m x'", "grep -n 'git commit' f",
              "cat > brief.md <<'EOF'\nThen git commit -m 'x' on the branch.\nEOF", "python3 own/crew-land.py abc --job LH-1",
              "git worktree add --detach /tmp/chk abc", "git merge --ff-only abc", "git merge --no-commit --no-ff abc; git merge --abort",
              "git cherry-pick -n abc", "git merge-tree --write-tree main b", "git worktree list",
              "git log # then git commit", "git log --grep='# git commit'", "cat <<<'git commit'",
              "git -C $WT log --oneline", "git -C $(pwd) worktree add --detach $TMP/chk abc", "git -C $WT merge --ff-only abc",
              "echo '$(git commit -m x)'", "cat <<'EOF'\n$(git commit -m x)\nEOF", "git log 2>&1 | grep commit",
              "git diff > merge.txt", "echo ${X} a@b.c +1",
              # A shell running a script file: the heredoc is that script's text (a report that closes a job).
              "bash p/job-update.sh --status done <<'MD'\nThe build runs `git commit` next.\nMD",
              "bash p/job-update.sh --issue-id \"$JOB\" --status done <<'MD'\ngit commit and\ngit merge main come next.\nMD",
              "bash -eu -o pipefail \"$SKILLS/job-update.sh\" --status done <<'MD' 2>&1 | tail -1\ngit commit\nMD",
              "bash x.sh && cat > brief.md <<'EOF'\ngit commit -m x\nEOF",
              "bash p/job-update.sh --status done <<EOF\ngit commit is the builder's.\nEOF"]

    def setUp(self):
        saved = {k: os.environ.pop(k, None) for k in ('BOTYARD_MAY_NOT', 'BOTYARD_BOT_SETTINGS')}
        for k, v in saved.items():
            self.addCleanup(lambda k=k, v=v: os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v))

    def yard(self):
        crew = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, crew)
        os.makedirs(os.path.join(crew, 'bots'))
        for slug, spec in {'lead': {'ai': 'claude', 'mayNot': ['push', 'commit']}, 'reviewer': {'ai': 'claude', 'mayNot': ['push', 'edit']},
                           'builder': {'ai': 'claude', 'mayNot': ['push']},
                           'checker': {'ai': 'free', 'mayNot': ['push', 'commit'], 'fallbacks': {'claude': {'mayNot': ['push', 'edit']}}},
                           'scout': {'ai': 'free', 'mayNot': ['push', 'commit'], 'fallbacks': {'claude': {'mayNot': ['push']}}}}.items():
            with open(os.path.join(crew, 'bots', slug + '.json'), 'w') as f:
                json.dump(spec, f)
        return crew

    def test_the_commands_that_make_work_are_found_wherever_git_sits(self):
        for command in self.BUILDS:
            self.assertTrue(guard.git_makes_work(command), command)

    def test_what_a_check_runs_is_not_work(self):
        for command in self.CHECKS:
            self.assertEqual(guard.git_makes_work(command), '', command)

    def test_who_may_not_commit_comes_from_the_bots_own_file_and_its_lane(self):
        crew = self.yard()
        for slug, told in (('lead', True), ('reviewer', True), ('builder', False), ('checker-on-claude', True),
                           ('scout-on-claude', False), ('nobody', False), ('', False)):
            self.assertEqual(guard.may_not_commit(slug, crew), told, slug)

    def test_the_hook_refuses_the_lead_and_the_judges_and_leaves_builders_alone(self):
        real = guard.botyard_home.places
        self.addCleanup(setattr, guard.botyard_home, 'places', real)
        crew = self.yard()
        guard.botyard_home.places = lambda: {**real(), 'crew': crew}
        for bot in ('lead', 'reviewer'):
            os.environ['BOTYARD_BOT_SETTINGS'] = f'/tmp/x/{bot}.claude.json'
            self.assertIn('your git makes no commits', bash("cd /tmp/x && git -C . commit -qm 'fix'") or '', bot)
            self.assertIsNone(bash('git worktree add --detach /tmp/chk abc'), bot)
        os.environ['BOTYARD_BOT_SETTINGS'] = '/tmp/x/builder.claude.json'
        os.environ['BOTYARD_MAY_NOT'] = 'push'
        for command in ("cd /tmp/x && git -C . commit -qm 'fix'", 'git merge main', 'git rebase main', 'git pull'):
            self.assertIsNone(bash(command), command)

    def test_a_run_the_engine_keeps_from_commits_is_refused_without_a_bot_file(self):
        os.environ['BOTYARD_MAY_NOT'] = 'push,commit'
        self.assertIn('your git makes no commits', bash('cd x && git merge feature') or '')


if __name__ == '__main__':
    unittest.main()
