import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Simulate the gitGuard function from runner.mjs
function gitGuard(scratch, mayNot) {
  const dir = path.join(scratch, 'guard');
  fs.mkdirSync(dir, { recursive: true });
  const refused = ['push', ...(mayNot.includes('commit') || mayNot.includes('edit') ? ['commit'] : [])];
  const next = (tool) => `self="${dir}"
real=""
old_ifs=$IFS; IFS=:
for d in \$PATH; do
  if [ "\$d" != "\$self" ] && [ -x "\$d/\${tool}" ]; then real="\$d/\${tool}"; break; fi
done
IFS=\$old_ifs`;
  fs.writeFileSync(path.join(dir, 'git'), `#!/bin/sh
# Written by Botyard's engine for this run: this bot may not ${refused.join(' or ')}.
sub=""; skip=0
for a in "\$@"; do
  if [ "\$skip" = 1 ]; then skip=0; continue; fi
  case "\$a" in
    -C|-c|--git-dir|--work-tree|--namespace|--exec-path|--config-env|--super-prefix) skip=1;;
    -*) ;;
    *) sub="\$a"; break;;
  esac
done
case " ${refused.join(' ')} " in
  *" \$sub "*) echo "Botyard: this bot may not run git \$sub. Leave it to the owner and say so in your report." >&2; exit 1;;
esac
${next('git')}
[ -n "\$real" ] || { echo "git is not installed" >&2; exit 127; }
exec "\$real" "\$@"
`, { mode: 0o755 });
  return dir;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'debug-guard2-'));
const work = path.join(dir, 'work');
fs.mkdirSync(work);

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'botyard-run-'));
const guardDir = gitGuard(scratch, ['push']);

const toolScript = `#!/bin/sh
cat > /dev/null
cd "${work}"
try() { "$@" > /dev/null 2>> "${dir}/guard-said.txt"; echo "$* -> $?" >> "${dir}/guard.txt"; }
try git init -q .
try git -C "${work}" -c user.name=t status
try git -c user.email=t@example.invalid -c user.name=t commit -q --allow-empty -m first
try git push origin main
try git -C "${work}" push
try gh pr create --fill
echo "may not: [push]" >> "${dir}/guard.txt"
`;

const toolPath = path.join(dir, 'tool.sh');
fs.writeFileSync(toolPath, toolScript);
fs.chmodSync(toolPath, 0o755);

process.env.BOTYARD_GIT_ALLOW = 'commit,push,merge,rebase,clean,worktree';

const testPath = `${guardDir}${path.delimiter}/usr/local/bin:/usr/bin:/bin`;
console.log('Test PATH:', testPath);

const result = spawnSync(toolPath, [], { 
  env: { ...process.env, PATH: testPath },
  encoding: 'utf8',
  timeout: 30000
});

console.log('Exit code:', result.status);
console.log('Stdout:', result.stdout);
console.log('Stderr:', result.stderr);
console.log('guard.txt:', fs.readFileSync(path.join(dir, 'guard.txt'), 'utf8'));
console.log('guard-said.txt:', fs.readFileSync(path.join(dir, 'guard-said.txt'), 'utf8'));

// Also print the guard script
console.log('Guard script:', fs.readFileSync(path.join(guardDir, 'git'), 'utf8'));