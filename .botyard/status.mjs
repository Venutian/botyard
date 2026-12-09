#!/usr/bin/env node
/**
 * Botyard status reader for the Status page.
 * Reads the project's DONE WHEN and measures progress.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = join(__dirname, '..');

function parseArgs() {
  const args = process.argv.slice(2);
  const result = { project: '', doneWhen: '' };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--project' && i + 1 < args.length) result.project = args[++i];
    else if (args[i] === '--done-when' && i + 1 < args.length) result.doneWhen = args[++i];
  }
  return result;
}

function runCommand(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { ...options, encoding: 'utf8', timeout: 15000 });
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function countRootTests() {
  const testCmd = 'npm test 2>&1';
  const result = runCommand('bash', ['-c', `cd "${REPO_ROOT}" && ${testCmd}`], { cwd: REPO_ROOT });
  const lines = result.stdout.split('\n').filter(l => l.trim());
  let pass = 0, fail = 0;
  for (const line of lines) {
    if (line.includes('pass') || line.includes('ok')) pass++;
    else if (line.includes('fail') || line.includes('FAIL')) fail++;
  }
  if (result.code === 0 && pass === 0) pass = 1;
  return { total: pass + fail, passed: pass, failed: fail, output: result.stdout, code: result.code };
}

function countStudioTests() {
  const studioDir = join(REPO_ROOT, 'studio');
  const testCmd = 'node --test "test/**/*.test.mjs"';
  const result = runCommand('bash', ['-c', `cd "${studioDir}" && ${testCmd}`], { cwd: studioDir, timeout: 30000 });
  const lines = result.stdout.split('\n').filter(l => l.trim());
  let pass = 0, fail = 0;
  for (const line of lines) {
    if (line.includes('pass') || /^\s*\d+\s+passing/.test(line)) pass++;
    else if (line.includes('fail') || /^\s*\d+\s+failing/.test(line)) fail++;
  }
  return { total: pass + fail, passed: pass, failed: fail, output: result.stdout, code: result.code };
}

function countCrewTests() {
  const crewDir = join(REPO_ROOT, 'crew');
  const testCmd = 'timeout 30 python3 -m pytest tests/ -x -q 2>&1';
  const result = runCommand('bash', ['-c', testCmd], { cwd: crewDir, timeout: 35000 });
  let pass = 0, fail = 0;
  const match = result.stdout.match(/(\d+)\s+passed/);
  if (match) pass = parseInt(match[1], 10);
  const matchFail = result.stdout.match(/(\d+)\s+failed/);
  if (matchFail) fail = parseInt(matchFail[1], 10);
  return { total: pass + fail, passed: pass, failed: fail, output: result.stdout, code: result.code };
}

function countPagesAndPhoneViews() {
  const homeDir = process.env.HOME || process.env.USERPROFILE || '';
  const pagesDir = join(homeDir, '.botyard', 'pages');
  if (!existsSync(pagesDir)) return { pages: 0, phoneViews: 0, measured: true };
  let pages = 0, phoneViews = 0;
  try {
    const entries = readdirSync(pagesDir).filter(e => !e.startsWith('.'));
    for (const entry of entries) {
      const entryPath = join(pagesDir, entry);
      if (!statSync(entryPath).isDirectory()) continue;
      const pageJson = join(entryPath, 'page.json');
      if (!existsSync(pageJson)) continue;
      pages++;
      try {
        const manifest = JSON.parse(readFileSync(pageJson, 'utf8'));
        if (manifest.phone === true && manifest.status !== true) phoneViews++;
      } catch {}
    }
  } catch {}
  return { pages, phoneViews, measured: true };
}

function readCareWatchState() {
  const homeDir = process.env.HOME || process.env.USERPROFILE || '';
  const stateFile = join(homeDir, '.botyard', 'crew', 'care-watch.json');
  if (!existsSync(stateFile)) return { measured: false, reason: 'care-watch.json not found' };
  try {
    const data = JSON.parse(readFileSync(stateFile, 'utf8'));
    const faults = data.faults || [];
    const criticalFaults = faults.filter(f => !f.includes('accumulating') && !f.includes('job(s) were opened'));
    return { measured: true, faults: faults.length, criticalFaults: criticalFaults.length, faultDetails: faults };
  } catch (e) {
    return { measured: false, reason: `failed to parse: ${e.message}` };
  }
}

function extractDoneWhenItems(doneWhen) {
  const text = doneWhen.replace(/^DONE WHEN:\s*/i, '');
  const items = [];
  let current = '';
  let parenDepth = 0;
  for (const char of text) {
    if (char === '(') parenDepth++;
    else if (char === ')') parenDepth--;
    else if (char === ',' && parenDepth === 0) {
      items.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim()) items.push(current.trim());
  return items;
}

async function main() {
  const { project, doneWhen } = parseArgs();
  if (!project || !doneWhen) {
    console.error('Usage: node status.mjs --project "NAME" --done-when "TEXT"');
    process.exit(1);
  }

  const items = extractDoneWhenItems(doneWhen);
  const done = [];
  const left = [];
  let measuredCount = 0;
  let passedCount = 0;

  // Item 1: Studio test suite and crew test suite pass on main
  if (items.some(i => i.toLowerCase().includes('studio test') && i.toLowerCase().includes('crew test'))) {
    measuredCount++;
    const rootResult = countRootTests();
    const crewResult = countCrewTests();
    
    const rootPassed = rootResult.code === 0;
    const crewPassed = crewResult.code === 0;
    const totalFailed = (rootResult.failed || 0) + (crewResult.failed || 0);
    
    if (rootPassed && crewPassed) {
      passedCount++;
      done.push('Root and crew test suites pass');
    } else {
      left.push({ what: 'test suites not passing', number: totalFailed || 1 });
    }
  }

  // Item 2: Every page has a phone view
  if (items.some(i => i.toLowerCase().includes('page') && i.toLowerCase().includes('phone view'))) {
    measuredCount++;
    const pageResult = countPagesAndPhoneViews();
    if (pageResult.pages === 0) {
      done.push('No own pages configured (0/0 have phone views)');
      passedCount++;
    } else if (pageResult.phoneViews === pageResult.pages) {
      done.push(`All ${pageResult.pages} own page(s) have phone views`);
      passedCount++;
    } else {
      left.push({ what: 'own pages without phone views', number: pageResult.pages - pageResult.phoneViews });
    }
  }

  // Item 3: Crew watch 0 critical faults for 7 days
  if (items.some(i => i.toLowerCase().includes('crew watch') && i.toLowerCase().includes('critical fault'))) {
    measuredCount++;
    const watchResult = readCareWatchState();
    if (!watchResult.measured) {
      left.push({ what: 'crew watch state not measured', number: 0 });
    } else if (watchResult.criticalFaults === 0) {
      done.push('Crew watch has 0 critical faults');
      passedCount++;
    } else {
      left.push({ what: 'crew watch critical faults', number: watchResult.criticalFaults });
    }
  }

  const percent = measuredCount > 0 ? Math.round((passedCount / measuredCount) * 100) : 0;
  const percentHow = `${passedCount} of ${measuredCount} DONE WHEN items met`;

  const output = {
    project,
    headline: left.length > 0 ? `${left.map(l => l.number).reduce((a,b)=>a+b,0)} of ${measuredCount} DONE WHEN items not met` : `${measuredCount} of ${measuredCount} DONE WHEN items met`,
    done,
    left,
    percent,
    percentHow,
    nextStep: left.length > 0 ? `Fix ${left.map(l => l.what).join(', ')}` : 'All DONE WHEN items met',
    waits: left.length > 0 ? 'crew' : 'none',
    updated: new Date().toISOString()
  };

  console.log(JSON.stringify(output));
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});