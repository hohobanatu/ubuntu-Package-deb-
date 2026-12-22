import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { latestFileWithExtension } from '../../src/server/paths.js';
import { runCommand } from '../../src/server/process.js';
import { lintDeb } from '../../src/server/tools.js';
import type { ToolContext } from '../../src/shared/types.js';

const enabled = process.env.RUN_DEBIAN_INTEGRATION === '1' && ['dpkg-buildpackage', 'lintian'].every((command) => spawnSync(command, ['--version']).error === undefined);
let workspace = '';
let context: ToolContext;
let result: Record<string, unknown>;

beforeAll(async () => {
  if (!enabled) {
    return;
  }
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'deb-lint-failure-'));
  const sourceDir = path.join(workspace, 'src');
  await fs.cp(path.resolve(process.cwd(), 'examples', 'hello-native'), sourceDir, { recursive: true });
  const controlPath = path.join(sourceDir, 'debian', 'control');
  const control = await fs.readFile(controlPath, 'utf8');
  await fs.writeFile(controlPath, control.replace(/^Description:.*\n(?: .*\n)?/m, ''));
  await fs.chmod(path.join(sourceDir, 'debian', 'rules'), 0o755);
  context = { workspaceRoot: workspace, allowNetwork: false };
  const build = await runCommand('dpkg-buildpackage', ['-us', '-uc', '-b'], {
    cwd: sourceDir,
    timeoutMs: 120000
  });
  expect(build.exitCode).toBe(0);
  const changesPath = await latestFileWithExtension(workspace, '.changes');
  expect(changesPath).toBeDefined();
  result = await lintDeb({ changesPath: changesPath! }, context);
}, 120000);

afterAll(async () => {
  if (workspace) {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

describe.skipIf(!enabled)('lint failure integration', () => {
  it('returns passed false and an error tag for a missing Description', () => {
    expect(result.passed).toBe(false);
    expect(result.tags).toEqual(expect.arrayContaining([
      expect.objectContaining({ severity: 'E' })
    ]));
    expect(result.diagnosis).toBeDefined();
  });
});
