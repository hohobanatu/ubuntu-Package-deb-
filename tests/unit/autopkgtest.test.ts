import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runAutopkgtest } from '../../src/server/tools.js';
import type { ToolContext } from '../../src/shared/types.js';

let workspace = '';
let context: ToolContext;

beforeEach(async () => {
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'deb-autopkgtest-'));
  await fs.mkdir(path.join(workspace, 'debian', 'tests'), { recursive: true });
  context = { workspaceRoot: workspace, allowNetwork: false };
});

afterEach(async () => {
  await fs.rm(workspace, { recursive: true, force: true });
});

async function writeTest(name: string, content: string): Promise<void> {
  const script = path.join(workspace, 'debian', 'tests', name);
  await fs.writeFile(script, content, { mode: 0o755 });
  await fs.chmod(script, 0o755);
}

describe('run_autopkgtest contract', () => {
  it('passes only when the script exits 0 with empty stderr', async () => {
    await writeTest('pass', '#!/bin/sh\nexit 0\n');
    const result = await runAutopkgtest({ sourceDir: '.', testName: 'pass' }, context);
    expect(result).toMatchObject({ passed: true, exitCode: 0, stderr: '' });
  });

  it('fails when the script exits non-zero', async () => {
    await writeTest('fail', '#!/bin/sh\nexit 1\n');
    const result = await runAutopkgtest({ sourceDir: '.', testName: 'fail' }, context);
    expect(result.passed).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(result.diagnosis).toBeDefined();
  });

  it('fails when the script writes to stderr even with exit 0', async () => {
    await writeTest('stderr', '#!/bin/sh\necho diagnostic >&2\nexit 0\n');
    const result = await runAutopkgtest({ sourceDir: '.', testName: 'stderr' }, context);
    expect(result.passed).toBe(false);
    expect(result.stderr).toContain('diagnostic');
  });

  it('rejects path traversal in test names', async () => {
    await expect(runAutopkgtest({ sourceDir: '.', testName: '../control' }, context)).rejects.toThrow(/traversal/);
  });
});
