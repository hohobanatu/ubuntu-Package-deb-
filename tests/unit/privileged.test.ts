import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ElevationManager } from '../../src/server/elevation.js';
import { installDeb, uninstallDeb } from '../../src/server/tools.js';
import type { ProgressEvent, ToolContext } from '../../src/shared/types.js';

let workspace = '';
let binDir = '';
let previousPath: string | undefined;
let context: ToolContext;
let services: { elevation: ElevationManager };
let progress: ProgressEvent[];

beforeEach(async () => {
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'deb-privileged-'));
  binDir = path.join(workspace, 'bin');
  await fs.mkdir(binDir, { recursive: true });
  await fs.writeFile(path.join(workspace, 'demo.deb'), 'fake package');
  const sudo = path.join(binDir, 'sudo');
  await fs.writeFile(sudo, '#!/bin/sh\nif [ "$1" = "-n" ]; then shift; fi\nexec "$@"\n', { mode: 0o755 });
  const aptGet = path.join(binDir, 'apt-get');
  await fs.writeFile(aptGet, `#!/bin/sh
printf '%s\n' 'pmstatus:demo:20:Preparing' >&2
printf '%s\n' 'pmstatus:demo:40:Unpacking' >&2
printf '%s\n' 'pmstatus:demo:60:Preparing to configure' >&2
printf '%s\n' 'pmstatus:demo:80:Configuring' >&2
printf '%s\n' 'pmstatus:demo:100:Installed' >&2
exit 0
`, { mode: 0o755 });
  await fs.chmod(sudo, 0o755);
  await fs.chmod(aptGet, 0o755);
  previousPath = process.env.PATH;
  process.env.PATH = `${binDir}:${previousPath ?? ''}`;
  progress = [];
  context = {
    workspaceRoot: workspace,
    allowNetwork: false,
    emitProgress: (event) => {
      progress.push(event);
    }
  };
  services = { elevation: new ElevationManager() };
});

afterEach(async () => {
  process.env.PATH = previousPath;
  await fs.rm(workspace, { recursive: true, force: true });
});

describe('privileged tool confirmation and progress', () => {
  it('requires a token and streams monotonic install progress', async () => {
    const debPath = path.join(workspace, 'demo.deb');
    await expect(installDeb({ debPath: 'demo.deb', confirmToken: 'invalid-token' }, context, services)).rejects.toThrow(/unknown|used/);
    const issued = services.elevation.request({ operation: 'install', target: debPath, workspaceRoot: workspace });
    const result = await installDeb({ debPath: 'demo.deb', confirmToken: issued.token }, context, services);
    expect(result.installed).toBe(true);
    expect(result.finalPercent).toBe(100);
    const events = result.progressEvents as ProgressEvent[];
    expect(events.length).toBeGreaterThanOrEqual(5);
    expect(events.map((event) => event.percent)).toEqual([...events.map((event) => event.percent)].sort((a, b) => a - b));
    expect(events.at(-1)).toMatchObject({ percent: 100, stage: 'Installed' });
    expect(progress.length).toBeGreaterThanOrEqual(5);
  });

  it('emits five monotonic stages when APT provides no status lines', async () => {
    await fs.writeFile(path.join(binDir, 'apt-get'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const issued = services.elevation.request({ operation: 'install', target: path.join(workspace, 'demo.deb'), workspaceRoot: workspace });
    const result = await installDeb({ debPath: 'demo.deb', confirmToken: issued.token }, context, services);
    const events = result.progressEvents as ProgressEvent[];
    expect(events.length).toBeGreaterThanOrEqual(5);
    expect(events.map((event) => event.percent)).toEqual([...events.map((event) => event.percent)].sort((a, b) => a - b));
    expect(events.at(-1)).toMatchObject({ percent: 100, stage: 'Installed' });
  });

  it('purges with a separate uninstall token', async () => {
    const issued = services.elevation.request({ operation: 'uninstall', target: 'demo', workspaceRoot: workspace });
    const result = await uninstallDeb({ packageName: 'demo', confirmToken: issued.token }, context, services);
    expect(result.removed).toBe(true);
    expect((result.progressEvents as ProgressEvent[]).at(-1)).toMatchObject({ percent: 100, stage: 'Removed' });
  });
});
