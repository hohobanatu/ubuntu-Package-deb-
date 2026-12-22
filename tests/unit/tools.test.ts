import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inspectDebianSource } from '../../src/server/debian.js';
import { scaffoldDebianPackage } from '../../src/server/tools.js';
import type { ToolContext } from '../../src/shared/types.js';

let workspace = '';
let context: ToolContext;
let previousDisableDhMake: string | undefined;

beforeEach(async () => {
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'deb-scaffold-'));
  context = { workspaceRoot: workspace, allowNetwork: false };
  previousDisableDhMake = process.env.UBUNTU_DEB_DISABLE_DH_MAKE;
  process.env.UBUNTU_DEB_DISABLE_DH_MAKE = '1';
});

afterEach(async () => {
  if (previousDisableDhMake === undefined) {
    delete process.env.UBUNTU_DEB_DISABLE_DH_MAKE;
  } else {
    process.env.UBUNTU_DEB_DISABLE_DH_MAKE = previousDisableDhMake;
  }
  await fs.rm(workspace, { recursive: true, force: true });
});

describe('scaffold_debian_package', () => {
  it('creates a complete minimal native packaging tree', async () => {
    const result = await scaffoldDebianPackage({
      sourceDir: 'pkg',
      packageName: 'hello',
      version: '1.0',
      maintainer: 'Example <example@example.com>',
      description: 'Hello package',
      depends: []
    }, context);
    expect(result.debianDir).toBe(path.join(workspace, 'pkg', 'debian'));
    expect(result.generatedFiles).toEqual(expect.arrayContaining([
      'debian/control',
      'debian/changelog',
      'debian/rules',
      'debian/copyright'
    ]));
    expect(result.generatedFiles).not.toContain('debian/compat');
    const control = await fs.readFile(path.join(workspace, 'pkg', 'debian', 'control'), 'utf8');
    expect(control).toContain('Package: hello');
    expect(control).toContain('Build-Depends: debhelper-compat (= 13)');
    expect(control).toContain('Depends: ${misc:Depends}');
    const inspection = await inspectDebianSource(path.join(workspace, 'pkg'));
    expect(inspection.passed).toBe(true);
  });

  it('does not overwrite an existing control file', async () => {
    const sourceDir = path.join(workspace, 'pkg');
    await fs.mkdir(path.join(sourceDir, 'debian'), { recursive: true });
    const controlPath = path.join(sourceDir, 'debian', 'control');
    await fs.writeFile(controlPath, 'custom\n');
    await scaffoldDebianPackage({
      sourceDir: 'pkg',
      packageName: 'hello',
      version: '1.0',
      maintainer: 'Example <example@example.com>',
      description: 'Hello package',
      depends: []
    }, context);
    expect(await fs.readFile(controlPath, 'utf8')).toBe('custom\n');
  });
});
