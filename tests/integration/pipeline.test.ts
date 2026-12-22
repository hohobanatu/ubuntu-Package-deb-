import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ElevationManager } from '../../src/server/elevation.js';
import { latestFileWithExtension } from '../../src/server/paths.js';
import { runCommand } from '../../src/server/process.js';
import {
  buildDeb,
  installDeb,
  lintDeb,
  piupartsValidate,
  runAutopkgtest,
  uninstallDeb
} from '../../src/server/tools.js';
import type { ProgressEvent, ToolContext } from '../../src/shared/types.js';

const toolsAvailable = ['dpkg-buildpackage', 'lintian'].every((command) => spawnSync(command, ['--version']).error === undefined);
const enabled = process.env.RUN_DEBIAN_INTEGRATION === '1' && toolsAvailable;

let workspace = '';
let context: ToolContext;
let services: { elevation: ElevationManager };
let built: Record<string, unknown>;
let lintResult: Record<string, unknown>;
let testResult: Record<string, unknown>;

beforeAll(async () => {
  if (!enabled) {
    return;
  }
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'deb-pipeline-'));
  const sourceDir = path.join(workspace, 'src');
  await fs.cp(path.resolve(process.cwd(), 'examples', 'hello-native'), sourceDir, { recursive: true });
  await fs.chmod(path.join(sourceDir, 'debian', 'rules'), 0o755);
  await fs.chmod(path.join(sourceDir, 'debian', 'tests', 'hello-smoke'), 0o755);
  await fs.chmod(path.join(sourceDir, 'hello.sh'), 0o755);
  context = { workspaceRoot: workspace, allowNetwork: false };
  services = { elevation: new ElevationManager() };
  built = await buildDeb({ sourceDir: 'src', outputDir: 'dist' }, context);
  lintResult = await lintDeb({ changesPath: String(built.changesPath) }, context);
  testResult = await runAutopkgtest({ sourceDir: 'src', testName: 'hello-smoke' }, context);
}, 120000);

afterAll(async () => {
  if (workspace) {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});

describe.skipIf(!enabled)('Ubuntu package pipeline', () => {
  it('builds a .deb and .changes file', async () => {
    await fs.access(String(built.debPath));
    await fs.access(String(built.changesPath));
    expect(String(built.debPath).endsWith('.deb')).toBe(true);
  });

  it('passes lintian on the clean example', () => {
    expect(lintResult.passed, JSON.stringify(lintResult)).toBe(true);
    expect(lintResult.tags).toEqual(expect.any(Array));
  });

  it('passes the autopkgtest contract', () => {
    expect(testResult).toMatchObject({ passed: true, exitCode: 0, stderr: '' });
  });

  it.skipIf(!process.env.PIUPARTS_BASETGZ)('passes piuparts with a base tarball', async () => {
    const originalBase = path.resolve(process.env.PIUPARTS_BASETGZ!);
    const base = path.join(workspace, 'piuparts-base.tgz');
    if (path.resolve(originalBase) !== path.resolve(base)) {
      await fs.copyFile(originalBase, base);
    }
    const debPath = String(built.debPath);
    const issued = services.elevation.request({ operation: 'piuparts', target: debPath, basetgz: base, workspaceRoot: workspace });
    const result = await piupartsValidate({ debPath, basetgz: base, confirmToken: issued.token }, context, services);
    expect(result.passed, JSON.stringify(result)).toBe(true);
  }, 120000);

  it.skipIf(process.env.RUN_ROOT_INTEGRATION !== '1')('installs with progress and purges cleanly', async () => {
    const debPath = String(built.debPath);
    let installResult: Record<string, unknown> | undefined;
    let installError: unknown;
    let removalResult: Record<string, unknown> | undefined;
    let removalError: unknown;
    try {
      const issued = services.elevation.request({ operation: 'install', target: debPath, workspaceRoot: workspace });
      installResult = await installDeb({ debPath, confirmToken: issued.token }, context, services);
    } catch (error) {
      installError = error;
    }
    try {
      const issued = services.elevation.request({ operation: 'uninstall', target: 'hello-native', workspaceRoot: workspace });
      removalResult = await uninstallDeb({ packageName: 'hello-native', confirmToken: issued.token }, context, services);
    } catch (error) {
      removalError = error;
    }
    expect(installError).toBeUndefined();
    expect(removalError).toBeUndefined();
    expect(installResult?.installed).toBe(true);
    const events = installResult?.progressEvents as ProgressEvent[];
    expect(events.length).toBeGreaterThanOrEqual(5);
    expect(events.map((event) => event.percent)).toEqual([...events.map((event) => event.percent)].sort((a, b) => a - b));
    expect(events.at(-1)).toMatchObject({ percent: 100, stage: 'Installed' });
    expect(removalResult?.removed).toBe(true);
    const status = await runCommand('dpkg-query', ['-W', 'hello-native'], { cwd: workspace, timeoutMs: 30000 }).catch(() => undefined);
    expect(status?.exitCode ?? 1).not.toBe(0);
    await expect(fs.access('/usr/share/doc/hello-native')).rejects.toThrow();
  }, 120000);
});
