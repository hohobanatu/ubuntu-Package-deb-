import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ElevationManager } from '../../src/server/elevation.js';
import { requestPlatformElevation } from '../../src/server/platformElevation.js';
import type { ToolContext } from '../../src/shared/types.js';
import { installDesktopEntry, installUbuntuScript, uninstallDesktopEntry, uninstallUbuntuScript } from '../../src/server/ubuntuScripts.js';

let workspace = '';
let binDir = '';
let previousPath: string | undefined;
let context: ToolContext;
let elevation: ElevationManager;

beforeEach(async () => {
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'ubuntu-scripts-'));
  binDir = path.join(workspace, 'bin');
  await fs.mkdir(binDir, { recursive: true });
  previousPath = process.env.PATH;
  process.env.PATH = `${binDir}:${previousPath ?? ''}`;
  context = { workspaceRoot: workspace, allowNetwork: false };
  elevation = new ElevationManager();
  const sudo = path.join(binDir, 'sudo');
  await fs.writeFile(sudo, `#!/bin/sh\nif [ "$1" = "-n" ]; then shift; fi\nprintf '%s\\n' "$@" >> '${path.join(workspace, 'sudo.log')}'\nexit 0\n`, { mode: 0o755 });
  await fs.chmod(sudo, 0o755);
});

afterEach(async () => {
  process.env.PATH = previousPath;
  await fs.rm(workspace, { recursive: true, force: true });
});

describe('Ubuntu script and desktop integration', () => {
  it('installs and removes a script using its fixed destination and confirmation context', async () => {
    const scriptPath = path.join(workspace, 'hello.sh');
    await fs.writeFile(scriptPath, '#!/bin/sh\necho hello\n', { mode: 0o755 });
    const installToken = await requestPlatformElevation({ operation: 'install_script', target: scriptPath }, workspace, elevation) as { confirmationToken: string };
    const installed = await installUbuntuScript({ scriptPath, confirmToken: installToken.confirmationToken }, context, { elevation });
    expect(installed).toMatchObject({ installed: true, packageName: 'hello', installedPath: '/usr/local/bin/hello', finalPercent: 100 });
    expect((installed.progressEvents as Array<{ percent: number }>).length).toBeGreaterThanOrEqual(5);
    const removeToken = await requestPlatformElevation({ operation: 'uninstall_script', target: 'hello' }, workspace, elevation) as { confirmationToken: string };
    const removed = await uninstallUbuntuScript({ scriptName: 'hello', confirmToken: removeToken.confirmationToken }, context, { elevation });
    expect(removed.removed).toBe(true);
    const log = await fs.readFile(path.join(workspace, 'sudo.log'), 'utf8');
    expect(log).toContain('/usr/local/bin/hello');
  });

  it('validates and installs a desktop launcher with an icon', async () => {
    const desktopPath = path.join(workspace, 'hello.desktop');
    const iconPath = path.join(workspace, 'hello.svg');
    await fs.writeFile(desktopPath, '[Desktop Entry]\nType=Application\nName=Hello\nExec=/usr/bin/hello\n');
    await fs.writeFile(iconPath, '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
    const token = await requestPlatformElevation({ operation: 'install_desktop', target: desktopPath, context: { iconPath } }, workspace, elevation) as { confirmationToken: string };
    const installed = await installDesktopEntry({ desktopFilePath: desktopPath, iconPath, confirmToken: token.confirmationToken }, context, { elevation });
    expect(installed).toMatchObject({ installed: true, desktopPath: '/usr/share/applications/hello.desktop', iconPath: '/usr/share/icons/hicolor/scalable/apps/hello.svg' });
    const removeToken = await requestPlatformElevation({ operation: 'uninstall_desktop', target: 'hello.desktop', context: { iconName: 'hello.svg' } }, workspace, elevation) as { confirmationToken: string };
    const removed = await uninstallDesktopEntry({ desktopName: 'hello.desktop', iconName: 'hello.svg', confirmToken: removeToken.confirmationToken }, context, { elevation });
    expect(removed.removed).toBe(true);
  });

  it('rejects a desktop entry without a Name field before running sudo', async () => {
    const desktopPath = path.join(workspace, 'bad.desktop');
    await fs.writeFile(desktopPath, '[Desktop Entry]\nType=Application\nExec=/usr/bin/hello\n');
    await expect(requestPlatformElevation({ operation: 'install_desktop', target: desktopPath }, workspace, elevation)).rejects.toThrow(/missing required/);
    await expect(fs.access(path.join(workspace, 'sudo.log'))).rejects.toThrow();
  });

  it('rejects invalid desktop metadata before running sudo', async () => {
    const desktopPath = path.join(workspace, 'bad.desktop');
    await fs.writeFile(desktopPath, 'not a desktop entry\n');
    await expect(requestPlatformElevation({ operation: 'install_desktop', target: desktopPath }, workspace, elevation)).rejects.toThrow(/missing required/);
    await expect(fs.access(path.join(workspace, 'sudo.log'))).rejects.toThrow();
  });
});
