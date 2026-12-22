import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApk, installApk, inspectApk, scaffoldAndroidProject, uninstallApk } from '../../src/server/android.js';
import { ElevationManager } from '../../src/server/elevation.js';
import { buildMacosApp, inspectMacosApp, scaffoldMacosProject } from '../../src/server/macos.js';
import { requestPlatformElevation } from '../../src/server/platformElevation.js';
import type { ProgressEvent, ToolContext } from '../../src/shared/types.js';
import { buildWindowsExecutable, installWindowsApp, runWindowsExecutable, scaffoldWindowsProject, uninstallWindowsApp } from '../../src/server/windows.js';

let workspace = '';
let binDir = '';
let previousPath: string | undefined;
let context: ToolContext;
let elevation: ElevationManager;
let progress: ProgressEvent[];

async function executable(name: string, content: string): Promise<void> {
  const filePath = path.join(binDir, name);
  await fs.writeFile(filePath, content, { mode: 0o755 });
  await fs.chmod(filePath, 0o755);
}

beforeEach(async () => {
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'platform-tools-'));
  binDir = path.join(workspace, 'bin');
  await fs.mkdir(binDir, { recursive: true });
  previousPath = process.env.PATH;
  process.env.PATH = `${binDir}:${previousPath ?? ''}`;
  progress = [];
  context = { workspaceRoot: workspace, allowNetwork: true, emitProgress: (event) => { progress.push(event); } };
  elevation = new ElevationManager();
});

afterEach(async () => {
  process.env.PATH = previousPath;
  await fs.rm(workspace, { recursive: true, force: true });
});

describe('Android platform adapter', () => {
  it('scaffolds an Android 13+ project without overwriting existing files', async () => {
    const result = await scaffoldAndroidProject({
      projectDir: 'android', packageName: 'com.example.hello', appName: 'Hello', version: '1.0', versionCode: 1
    }, context);
    expect(result.minSdk).toBe(33);
    expect(result.generatedFiles).toEqual(expect.arrayContaining(['app/src/main/AndroidManifest.xml', 'app/src/main/res/drawable/ic_launcher.xml']));
    const manifest = await fs.readFile(path.join(workspace, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
    expect(manifest).toContain('.MainActivity');
  });

  it('inspects badging and performs confirmed adb install and removal with progress', async () => {
    const apkPath = path.join(workspace, 'hello.apk');
    await fs.writeFile(apkPath, 'fake apk');
    await executable('aapt2', `#!/bin/sh\nprintf '%s\\n' "package: name='com.example.hello' versionCode='1' versionName='1.0'" "sdkVersion:'33'" "targetSdkVersion:'34'"\n`);
    const state = path.join(workspace, 'adb-state');
    await executable('adb', `#!/bin/sh\nif [ "$1" = "get-state" ]; then echo device; exit 0; fi\nif [ "$1" = "shell" ] && [ "$2" = "getprop" ]; then echo 33; exit 0; fi\nif [ "$1" = "install" ]; then echo 'Performing Streamed Install'; echo Success; touch '${state}'; exit 0; fi\nif [ "$1" = "shell" ] && [ "$2" = "pm" ] && [ "$3" = "path" ]; then if [ -f '${state}' ]; then echo 'package:/data/app/hello.apk'; exit 0; else echo 'Package not found'; exit 1; fi; fi\nif [ "$1" = "uninstall" ]; then rm -f '${state}'; echo Success; exit 0; fi\nexit 1\n`);
    const inspection = await inspectApk({ apkPath }, context);
    expect(inspection).toMatchObject({ passed: true, packageName: 'com.example.hello', minSdk: '33', supportsAndroid13: true });
    const issued = await requestPlatformElevation({ operation: 'install_apk', target: apkPath }, workspace, elevation) as { confirmationToken: string };
    const installed = await installApk({ apkPath, confirmToken: issued.confirmationToken }, context, { elevation });
    expect(installed).toMatchObject({ installed: true, packageName: 'com.example.hello', finalPercent: 100 });
    const events = installed.progressEvents as ProgressEvent[];
    expect(events.length).toBeGreaterThanOrEqual(5);
    expect(events.map((event) => event.percent)).toEqual([...events.map((event) => event.percent)].sort((a, b) => a - b));
    expect(events.at(-1)).toMatchObject({ percent: 100, stage: 'Installed' });
    const removeToken = await requestPlatformElevation({ operation: 'uninstall_apk', target: 'com.example.hello' }, workspace, elevation) as { confirmationToken: string };
    const removed = await uninstallApk({ packageName: 'com.example.hello', confirmToken: removeToken.confirmationToken }, context, { elevation });
    expect(removed.removed).toBe(true);
    expect((removed.progressEvents as ProgressEvent[]).at(-1)).toMatchObject({ percent: 100, stage: 'Removed' });
  });

  it('returns only a newly produced APK', async () => {
    await fs.mkdir(path.join(workspace, 'android'), { recursive: true });
    await fs.writeFile(path.join(workspace, 'android', 'build.gradle'), 'plugins {}\n');
    await executable('gradle', `#!/bin/sh\nmkdir -p app/build/outputs/apk/debug\nprintf 'new apk' > app/build/outputs/apk/debug/app-debug.apk\n`);
    const result = await buildApk({ projectDir: 'android', outputDir: 'dist' }, context);
    expect(result.apkPath).toBe(path.join(workspace, 'dist', 'app-debug.apk'));
    expect(await fs.readFile(result.apkPath as string, 'utf8')).toBe('new apk');
  });

  it('rejects a stale APK when Gradle produces no new output', async () => {
    await fs.mkdir(path.join(workspace, 'android'), { recursive: true });
    await fs.writeFile(path.join(workspace, 'android', 'build.gradle'), 'plugins {}\n');
    await fs.writeFile(path.join(workspace, 'android', 'old.apk'), 'old apk');
    await executable('gradle', '#!/bin/sh\nexit 0\n');
    await expect(buildApk({ projectDir: 'android', outputDir: 'dist' }, context)).rejects.toThrow(/no new or updated APK/);
  });

  it('rejects a token issued for a different APK', async () => {
    const first = path.join(workspace, 'first.apk');
    const second = path.join(workspace, 'second.apk');
    await fs.writeFile(first, 'first');
    await fs.writeFile(second, 'second');
    const issued = await requestPlatformElevation({ operation: 'install_apk', target: first }, workspace, elevation) as { confirmationToken: string };
    await expect(installApk({ apkPath: second, confirmToken: issued.confirmationToken }, context, { elevation })).rejects.toThrow(/does not match/);
  });
});

describe('Windows and Wine platform adapter', () => {
  it('builds, runs, deploys, and removes a portable EXE with fake toolchains', async () => {
    await scaffoldWindowsProject({ sourceDir: 'windows', appName: 'Demo' }, context);
    await executable('x86_64-w64-mingw32-gcc', `#!/bin/sh\nout=''\nwhile [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then shift; out="$1"; fi; shift; done\nprintf 'fake exe' > "$out"\n`);
    const built = await buildWindowsExecutable({ sourceDir: 'windows', outputDir: 'dist', appName: 'Demo' }, context);
    expect(built.exePath).toBe(path.join(workspace, 'dist', 'Demo.exe'));
    await executable('wine', `#!/bin/sh\necho 'wine ran'\n`);
    const runToken = await requestPlatformElevation({ operation: 'run_windows', target: built.exePath as string, context: { winePrefix: 'prefix' } }, workspace, elevation) as { confirmationToken: string };
    const run = await runWindowsExecutable({ exePath: built.exePath as string, winePrefix: 'prefix', confirmToken: runToken.confirmationToken }, context, { elevation });
    expect(run).toMatchObject({ passed: true, exitCode: 0 });
    expect(run.stdout).toContain('wine ran');
    const installToken = await requestPlatformElevation({ operation: 'install_windows', target: built.exePath as string, context: { appName: 'Demo', winePrefix: 'prefix' } }, workspace, elevation) as { confirmationToken: string };
    const installed = await installWindowsApp({ exePath: built.exePath as string, appName: 'Demo', winePrefix: 'prefix', confirmToken: installToken.confirmationToken }, context, { elevation });
    expect(installed.installed).toBe(true);
    expect(await fs.readFile(installed.desktopFilePath as string, 'utf8')).toContain('WINEPREFIX');
    const removeToken = await requestPlatformElevation({ operation: 'uninstall_windows', target: 'Demo', context: { winePrefix: 'prefix' } }, workspace, elevation) as { confirmationToken: string };
    const removed = await uninstallWindowsApp({ appName: 'Demo', winePrefix: 'prefix', confirmToken: removeToken.confirmationToken }, context, { elevation });
    expect(removed.removed).toBe(true);
    await expect(fs.access(installed.installedExePath as string)).rejects.toThrow();
  });
});

describe('macOS platform adapter', () => {
  it('scaffolds source and inspects an existing bundle without claiming a Linux build', async () => {
    const scaffold = await scaffoldMacosProject({ projectDir: 'mac', appName: 'Hello' }, context);
    expect(scaffold.generatedFiles).toContain('Package.swift');
    const appPath = path.join(workspace, 'Hello.app');
    await fs.mkdir(path.join(appPath, 'Contents', 'MacOS'), { recursive: true });
    await fs.writeFile(path.join(appPath, 'Contents', 'Info.plist'), '<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>com.example.hello</string><key>CFBundleExecutable</key><string>Hello</string></dict></plist>');
    await fs.writeFile(path.join(appPath, 'Contents', 'MacOS', 'Hello'), 'binary', { mode: 0o755 });
    const inspected = await inspectMacosApp({ appPath }, context);
    expect(inspected).toMatchObject({ passed: true, bundleIdentifier: 'com.example.hello' });
    if (process.platform !== 'darwin') {
      await expect(buildMacosApp({ projectDir: 'mac', outputDir: 'dist', appName: 'Hello' }, context)).rejects.toThrow(/requires macOS/);
    }
  });
});
