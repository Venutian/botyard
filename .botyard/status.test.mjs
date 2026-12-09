/**
 * Test for .botyard/status.mjs
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const STATUS_SCRIPT = join(__dirname, 'status.mjs');

function runStatusScript(project, doneWhen) {
  const result = spawnSync('node', [STATUS_SCRIPT, '--project', project, '--done-when', doneWhen], {
    encoding: 'utf8',
    timeout: 25000,
  });
  return result;
}

function parseOutput(stdout) {
  try {
    return JSON.parse(stdout.trim());
  } catch {
    return null;
  }
}

const DONE_WHEN_TEXT = 'DONE WHEN: studio test suite and crew test suite pass on main (run their documented test commands, count), every page has a phone view (count pages versus phone views from the repo), crew watch 0 critical faults for 7 days (read the watch state file; not measured if absent)';

describe('Botyard status reader', () => {
  it('exits with code 0', () => {
    const result = runStatusScript('Botyard', DONE_WHEN_TEXT);
    assert.strictEqual(result.status, 0, `Expected exit code 0, got ${result.status}. stderr: ${result.stderr}`);
  });

  it('outputs valid JSON', () => {
    const result = runStatusScript('Botyard', DONE_WHEN_TEXT);
    const parsed = parseOutput(result.stdout);
    assert.ok(parsed, 'Output should be valid JSON');
  });

  it('has all required fields', () => {
    const result = runStatusScript('Botyard', DONE_WHEN_TEXT);
    const parsed = parseOutput(result.stdout);
    assert.ok(parsed.project, 'Should have project field');
    assert.ok(parsed.headline, 'Should have headline field');
    assert.ok(Array.isArray(parsed.done), 'Should have done array');
    assert.ok(Array.isArray(parsed.left), 'Should have left array');
    assert.ok(typeof parsed.percent === 'number', 'Should have percent number');
    assert.ok(parsed.percentHow, 'Should have percentHow string');
    assert.ok(parsed.nextStep, 'Should have nextStep string');
    assert.ok(parsed.waits, 'Should have waits string');
    assert.ok(parsed.updated, 'Should have updated string');
  });

  it('percent is between 0 and 100', () => {
    const result = runStatusScript('Botyard', DONE_WHEN_TEXT);
    const parsed = parseOutput(result.stdout);
    assert.ok(parsed.percent >= 0 && parsed.percent <= 100, `Percent should be 0-100, got ${parsed.percent}`);
  });

  it('project name matches input', () => {
    const result = runStatusScript('Botyard', DONE_WHEN_TEXT);
    const parsed = parseOutput(result.stdout);
    assert.strictEqual(parsed.project, 'Botyard');
  });

  it('runs consistently (two runs produce same percent)', () => {
    const result1 = runStatusScript('Botyard', DONE_WHEN_TEXT);
    const result2 = runStatusScript('Botyard', DONE_WHEN_TEXT);
    const parsed1 = parseOutput(result1.stdout);
    const parsed2 = parseOutput(result2.stdout);
    assert.strictEqual(parsed1.percent, parsed2.percent, 'Percent should be consistent between runs');
  });
});