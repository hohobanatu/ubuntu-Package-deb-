import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lintDeb } from '../../src/server/tools.js';
import type { ToolContext } from '../../src/shared/types.js';

let workspace = '';
let binDir = '';
let previousPath: string | undefined;
let context: ToolContext;

beforeEach(async () => {
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'deb-lint-'));
  binDir = path.join(workspace, 'bin');
  await fs.mkdir(binDir, { recursive: true });
  const argsFile = path.join(workspace, 'args.txt');
  const lintian = path.join(binDir, 'lintian');
  await fs.writeFile(lintian, `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsFile}"\nexit 0\n`, { mode: 0o755 });
  await fs.chmod(lintian, 0o755);
  previousPath = process.env.PATH;
  process.env.PATH = `${binDir}:${previousPath ?? ''}`;
  context = { workspaceRoot: workspace, allowNetwork: false };
});

afterEach(async () => {
  process.env.PATH = previousPath;
  await fs.rm(workspace, { recursive: true, force: true });
});

describe('lintian distribution profiles', () => {
  it('uses the Debian profile for unstable changes files', async () => {
    await fs.writeFile(path.join(workspace, 'unstable.changes'), 'Distribution: unstable\n');
    const result = await lintDeb({ changesPath: 'unstable.changes' }, context);
    expect(result.passed).toBe(true);
    const args = await fs.readFile(path.join(workspace, 'args.txt'), 'utf8');
    expect(args).toContain('--profile');
    expect(args).toContain('debian');
  });

  it('keeps the vendor profile for Ubuntu distributions', async () => {
    await fs.writeFile(path.join(workspace, 'noble.changes'), 'Distribution: noble\n');
    await lintDeb({ changesPath: 'noble.changes' }, context);
    const args = await fs.readFile(path.join(workspace, 'args.txt'), 'utf8');
    expect(args).not.toContain('--profile');
  });
});
