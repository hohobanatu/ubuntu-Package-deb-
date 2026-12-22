import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ElevationManager } from '../../src/server/elevation.js';
import { buildDeb, validatePackage } from '../../src/server/tools.js';
import type { ToolContext } from '../../src/shared/types.js';

let workspace = '';
let binDir = '';
let previousPath: string | undefined;
let context: ToolContext;

beforeEach(async () => {
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'deb-artifacts-'));
  binDir = path.join(workspace, 'bin');
  await fs.mkdir(binDir, { recursive: true });
  await fs.cp(path.resolve(process.cwd(), 'examples', 'hello-native'), path.join(workspace, 'src'), { recursive: true });
  previousPath = process.env.PATH;
  process.env.PATH = `${binDir}:${previousPath ?? ''}`;
  context = { workspaceRoot: workspace, allowNetwork: true };
});

afterEach(async () => {
  process.env.PATH = previousPath;
  await fs.rm(workspace, { recursive: true, force: true });
});

async function fakeBuild(content: string): Promise<void> {
  await fakeCommand('dpkg-buildpackage', content);
}

async function fakeCommand(name: string, content: string): Promise<void> {
  const command = path.join(binDir, name);
  await fs.writeFile(command, content, { mode: 0o755 });
  await fs.chmod(command, 0o755);
}

describe('build artifact freshness and integrity', () => {
  it('rejects stale changes files when the build produces no output', async () => {
    await fs.writeFile(path.join(workspace, 'stale.changes'), 'stale\n');
    await fs.writeFile(path.join(workspace, 'stale.deb'), 'stale\n');
    await fakeBuild('#!/bin/sh\nexit 0\n');
    await expect(buildDeb({ sourceDir: 'src', outputDir: 'dist' }, context)).rejects.toThrow(/no new or updated .changes/);
  });

  it('rejects an artifact that does not match the changes manifest', async () => {
    await fakeBuild(`#!/bin/sh\nprintf 'new deb' > '${workspace}/fresh.deb'\ncat > '${workspace}/fresh.changes' <<'EOF'\nFormat: 1.8\nChecksums-Sha256:\n 0000000000000000000000000000000000000000000000000000000000000000 7 fresh.deb\nFiles:\n md5 7 misc optional fresh.deb\nEOF\n`);
    await expect(buildDeb({ sourceDir: 'src', outputDir: 'dist' }, context)).rejects.toThrow(/does not match the .changes SHA-256/);
  });

  it('forwards virtServer through the complete validation pipeline', async () => {
    await fakeBuild(`#!/bin/sh\ndeb='${workspace}/hello.deb'\nprintf 'new deb' > "$deb"\nhash=$(sha256sum "$deb" | cut -d ' ' -f1)\ncat > '${workspace}/hello.changes' <<EOF\nFormat: 1.8\nDistribution: unstable\nChecksums-Sha256:\n $hash 7 hello.deb\nFiles:\n md5 7 misc optional hello.deb\nEOF\n`);
    await fakeCommand('lintian', '#!/bin/sh\nexit 0\n');
    await fakeCommand('sudo', '#!/bin/sh\nif [ "$1" = "-n" ]; then shift; fi\nexec "$@"\n');
    await fakeCommand('piuparts', '#!/bin/sh\necho "PASS: All tests"\n');
    await fakeCommand('autopkgtest', `#!/bin/sh\necho "$@" > '${workspace}/validate-args.txt'\n`);
    const debPath = path.join(workspace, 'dist', 'hello.deb');
    const basetgz = path.join(workspace, 'base.tgz');
    await fs.mkdir(path.dirname(debPath), { recursive: true });
    await fs.writeFile(debPath, 'placeholder');
    await fs.writeFile(basetgz, 'base');
    const elevation = new ElevationManager();
    const issued = elevation.request({ operation: 'piuparts', target: debPath, basetgz, workspaceRoot: workspace });
    const result = await validatePackage({
      sourceDir: 'src',
      outputDir: 'dist',
      basetgz: 'base.tgz',
      testName: 'smoke',
      runner: 'autopkgtest',
      virtServer: 'custom',
      confirmToken: issued.token
    }, context, { elevation });
    expect(result.ready).toBe(true);
    const args = await fs.readFile(path.join(workspace, 'validate-args.txt'), 'utf8');
    expect(args).toContain('--');
    expect(args).toContain('custom');
  });
});
