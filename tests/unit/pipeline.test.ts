import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ElevationManager } from '../../src/server/elevation.js';
import { validatePackage } from '../../src/server/tools.js';
import type { ToolContext } from '../../src/shared/types.js';

let workspace = '';
let context: ToolContext;

beforeEach(async () => {
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'deb-pipeline-unit-'));
  context = { workspaceRoot: workspace, allowNetwork: false };
});

afterEach(async () => {
  await fs.rm(workspace, { recursive: true, force: true });
});

describe('validate_package', () => {
  it('stops at static inspection with a structured diagnosis', async () => {
    await fs.mkdir(path.join(workspace, 'bad', 'debian'), { recursive: true });
    await fs.writeFile(path.join(workspace, 'bad', 'debian', 'control'), 'Source: bad\n');
    const result = await validatePackage({
      sourceDir: 'bad',
      outputDir: 'dist',
      basetgz: 'base.tgz',
      testName: 'smoke'
    }, context, { elevation: new ElevationManager() });
    expect(result.ready).toBe(false);
    expect(result.gates).toEqual(expect.arrayContaining([
      expect.objectContaining({ gate: 'static-inspection', passed: false })
    ]));
    expect((result.gates as Array<Record<string, unknown>>)[0].diagnosis).toBeDefined();
  });
});
