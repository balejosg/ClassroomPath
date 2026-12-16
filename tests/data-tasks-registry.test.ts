import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';

import { DATA_TASKS } from '../api/scripts/data-tasks.ts';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const apiScriptsDir = resolve(projectRoot, 'api/scripts');

describe('data task registry', () => {
  test('every api/scripts/backfill-*.ts data script is registered', () => {
    const dataScripts = readdirSync(apiScriptsDir)
      .filter((name) => /^backfill-.*\.ts$/u.test(name))
      .sort();
    const registeredScripts = DATA_TASKS.map((task) => task.script).sort();

    assert.deepEqual(
      registeredScripts,
      dataScripts,
      'register every data task script in DATA_TASKS (api/scripts/data-tasks.ts)'
    );
  });

  test('registered data tasks have unique stable names and runnable scripts', () => {
    const names = DATA_TASKS.map((task) => task.name);
    assert.equal(new Set(names).size, names.length, 'data task names must be unique');

    for (const task of DATA_TASKS) {
      assert.ok(task.name.trim().length > 0, 'data task name must not be empty');
      assert.ok(
        /^backfill-.*\.ts$/u.test(task.script),
        `${task.name} must reference a backfill-*.ts data script`
      );
      assert.ok(
        existsSync(resolve(apiScriptsDir, task.script)),
        `${task.name} references missing script api/scripts/${task.script}`
      );
      assert.equal(typeof task.run, 'function', `${task.name} must expose run(client, options)`);
    }
  });
});
