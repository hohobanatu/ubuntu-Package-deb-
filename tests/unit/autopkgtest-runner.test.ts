import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runAutopkgtest } from '../../src/server/tools.js';
import type { ToolContext } from '../../src/shared/types.js';

let workspace = '';
let binDir = '';
let previousPath: string | undefined;
let context: ToolContext;

beforeEach(async () => {
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'deb-runner-'));
  binDir = path.join(workspace, 'bin');
  await fs.mkdir(path.join(workspace, 'debian', 'tests'), { recursive: true });
  await fs.mkdir(binDir, { recursive: true });
  const argsFile = path.join(workspace, 'args.txt');
  const runner = path.join(binDir, 'autopkgtest');
  await fs.writeFile(runner, `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsFile}"\nprintf 'autopkgtest ok\\n'\nexit 0\n`, { mode: 0o755 });
  await fs.chmod(runner, 0o755);
  previousPath = process.env.PATH;
  process.env.PATH = `${binDir}:${previousPath ?? ''}`;
  context = { workspaceRoot: workspace, allowNetwork: false };
});

afterEach(async () => {
  process.env.PATH = previousPath;
  await fs.rm(workspace, { recursive: true, force: true });
});

describe('opt-in autopkgtest runner', () => {
  it('invokes autopkgtest with the requested test name', async () => {
    const result = await runAutopkgtest({ sourceDir: '.', testName: 'smoke', runner: 'autopkgtest' }, context);
    expect(result).toMatchObject({ passed: true, exitCode: 0, stderr: '' });
    const args = await fs.readFile(path.join(workspace, 'args.txt'), 'utf8');
    expect(args).toContain('--no-built-binaries');
    expect(args).toContain('--test-name');
    expect(args).toContain('smoke');
    expect(args).toContain('--\nnull');
  });

  it('forwards the requested virt server', async () => {
    await runAutopkgtest({ sourceDir: '.', testName: 'smoke', runner: 'autopkgtest', virtServer: 'custom' }, context);
    const args = await fs.readFile(path.join(workspace, 'args.txt'), 'utf8');
    expect(args).toContain('--\ncustom');
  });

  it('keeps direct execution as the default', async () => {
    const script = path.join(workspace, 'debian', 'tests', 'smoke');
    await fs.writeFile(script, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await fs.chmod(script, 0o755);
    const result = await runAutopkgtest({ sourceDir: '.', testName: 'smoke' }, context);
    expect(result.passed).toBe(true);
  });
});
