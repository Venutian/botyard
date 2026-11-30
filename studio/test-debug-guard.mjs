import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'debug-guard-'));
const work = path.join(dir, 'work');
fs.mkdirSync(work);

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

const result = spawnSync(toolPath, [], { 
  env: { ...process.env, PATH: '/usr/local/bin:/usr/bin:/bin' },
  encoding: 'utf8',
  timeout: 30000
});

console.log('Exit code:', result.status);
console.log('Stdout:', result.stdout);
console.log('Stderr:', result.stderr);
console.log('guard.txt:', fs.readFileSync(path.join(dir, 'guard.txt'), 'utf8'));
console.log('guard-said.txt:', fs.readFileSync(path.join(dir, 'guard-said.txt'), 'utf8'));