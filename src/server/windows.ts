import path from 'node:path';
import fs from 'node:fs/promises';
import { failure } from '../shared/errors.js';
import type { ToolContext } from '../shared/types.js';
import { artifactHashes } from './integrity.js';
import { consumePlatformElevation } from './platformElevation.js';
import {
  combinedLog,
  commandFailure,
  createPlatformProgress,
  desktopValue,
  fileExists,
  findFilesWithExtension,
  requireAppName,
  writeIfMissing,
  xmlEscape
} from './platformUtils.js';
import { assertFile, ensureDirectory, resolveWorkspacePath } from './paths.js';
import { commandWithNetworkIsolation, runCommand } from './process.js';
import type { ToolServices } from './tools.js';

export interface ScaffoldWindowsInput {
  sourceDir: string;
  appName: string;
}

export interface BuildWindowsInput {
  sourceDir: string;
  outputDir: string;
  appName: string;
  entryPoint?: string;
}

export interface RunWindowsInput {
  exePath: string;
  winePrefix?: string;
  confirmToken: string;
}

export interface InstallWindowsInput {
  exePath: string;
  appName: string;
  winePrefix?: string;
  confirmToken: string;
}

export interface UninstallWindowsInput {
  appName: string;
  winePrefix?: string;
  confirmToken: string;
}

function iconSvg(appName: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">\n  <rect width="48" height="48" rx="8" fill="#2457a6"/>\n  <text x="24" y="31" text-anchor="middle" font-family="sans-serif" font-size="20" fill="white">${xmlEscape(appName.slice(0, 2).toUpperCase())}</text>\n</svg>\n`;
}

export async function scaffoldWindowsProject(input: ScaffoldWindowsInput, context: ToolContext): Promise<Record<string, unknown>> {
  const appName = requireAppName(input.appName);
  const sourceDir = resolveWorkspacePath(context.workspaceRoot, input.sourceDir);
  await ensureDirectory(sourceDir);
  const files: Array<[string, string]> = [
    ['src/main.c', `#include <stdio.h>\n\nint main(void) {\n    printf("Hello from ${appName}\\n");\n    return 0;\n}\n`],
    ['README.md', `# ${appName}\n\nPortable Windows C application.\n\nBuild with build_windows_executable. Run or deploy it with the Windows/Wine tools. MSI installer support is intentionally not implied.\n`],
    ['assets/icon.svg', iconSvg(appName)]
  ];
  const generatedFiles: string[] = [];
  for (const [relative, content] of files) {
    if (await writeIfMissing(path.join(sourceDir, relative), content)) {
      generatedFiles.push(relative);
    }
  }
  return { sourceDir, generatedFiles, successMessage: `Windows portable project ${appName} is ready.` };
}

async function findEntryPoint(sourceDir: string, entryPoint: string | undefined): Promise<string> {
  if (entryPoint) {
    const selected = resolveWorkspacePath(sourceDir, entryPoint);
    await assertFile(selected, 'Windows C entry point');
    return selected;
  }
  for (const relative of ['src/main.c', 'main.c']) {
    const candidate = path.join(sourceDir, relative);
    if (await fileExists(candidate)) {
      return candidate;
    }
  }
  const candidates = await findFilesWithExtension(sourceDir, '.c');
  if (!candidates[0]) {
    throw failure('No C entry point was found.', {
      suggestedFix: 'Provide src/main.c, main.c, or entryPoint.',
      nextActions: ['Run scaffold_windows_project', 'Retry build_windows_executable']
    });
  }
  return candidates[0];
}

export async function buildWindowsExecutable(input: BuildWindowsInput, context: ToolContext): Promise<Record<string, unknown>> {
  const appName = requireAppName(input.appName);
  const sourceDir = resolveWorkspacePath(context.workspaceRoot, input.sourceDir);
  const outputDir = resolveWorkspacePath(context.workspaceRoot, input.outputDir);
  await ensureDirectory(outputDir);
  const entryPoint = await findEntryPoint(sourceDir, input.entryPoint);
  const exePath = path.join(outputDir, `${appName}.exe`);
  const isolated = await commandWithNetworkIsolation(
    'x86_64-w64-mingw32-gcc',
    ['-std=c11', '-O2', '-Wall', '-Wextra', entryPoint, '-o', exePath],
    context.allowNetwork,
    sourceDir
  );
  const result = await runCommand(isolated.command, isolated.args, {
    cwd: sourceDir,
    env: isolated.env,
    timeoutMs: 5 * 60 * 1000,
    signal: context.signal
  }).catch((error) => {
    throw failure('Unable to run the MinGW Windows compiler.', {
      logExcerpt: error instanceof Error ? error.message : String(error),
      suggestedFix: 'Install gcc-mingw-w64-x86-64 and ensure x86_64-w64-mingw32-gcc is on PATH.',
      nextActions: ['Install the MinGW cross-compiler', 'Retry build_windows_executable']
    });
  });
  const log = combinedLog(result);
  if (result.exitCode !== 0 || result.timedOut || result.cancelled) {
    throw commandFailure(result.cancelled ? 'Windows build was cancelled.' : 'Windows cross-compilation failed.', result, 'Inspect the MinGW compiler output and C source.', ['Correct the C source', 'Retry build_windows_executable']);
  }
  await assertFile(exePath, 'Windows EXE');
  const sha256 = await artifactHashes({ exe: exePath });
  return { exePath, buildLog: log, sha256, successMessage: `Windows executable built successfully: ${appName}.exe` };
}

export async function runWindowsExecutable(input: RunWindowsInput, context: ToolContext, services: ToolServices): Promise<Record<string, unknown>> {
  const prepared = await consumePlatformElevation({
    operation: 'run_windows',
    target: input.exePath,
    context: input.winePrefix ? { winePrefix: input.winePrefix } : undefined,
    token: input.confirmToken
  }, context.workspaceRoot, services.elevation);
  const exePath = prepared.target;
  const winePrefix = prepared.context.winePrefix;
  await ensureDirectory(winePrefix);
  const progress = createPlatformProgress(context, 'wine', path.basename(exePath));
  await progress.push(0, 'Preparing', 'Preparing Wine execution');
  await progress.push(20, 'Initializing', 'Initializing the workspace Wine prefix');
  await progress.push(40, 'Running', `Running ${path.basename(exePath)} under Wine`);
  const isolated = await commandWithNetworkIsolation('wine', [exePath], context.allowNetwork, context.workspaceRoot);
  const result = await runCommand(isolated.command, isolated.args, {
    cwd: context.workspaceRoot,
    env: { ...isolated.env, WINEPREFIX: winePrefix, WINEDLLOVERRIDES: 'mscoree,mshtml=' },
    timeoutMs: 5 * 60 * 1000,
    signal: context.signal
  }).catch((error) => {
    throw failure('Unable to execute the Windows application with Wine.', {
      logExcerpt: error instanceof Error ? error.message : String(error),
      suggestedFix: 'Install Wine and ensure the wine command is on PATH.',
      nextActions: ['Install Wine', 'Retry run_windows_executable']
    });
  });
  await progress.push(80, 'Verifying', 'Wine process exited');
  const passed = result.exitCode === 0 && !result.timedOut && !result.cancelled;
  await progress.push(100, passed ? 'Completed' : 'Failed', passed ? 'Windows executable completed successfully' : 'Windows executable returned a failure');
  const output: Record<string, unknown> = {
    passed,
    exitCode: result.exitCode ?? 1,
    stdout: result.stdout,
    stderr: result.stderr,
    progressEvents: progress.collector.events
  };
  if (passed) {
    output.successMessage = `${path.basename(exePath)} completed successfully under Wine.`;
  } else {
    output.diagnosis = {
      rootCause: result.cancelled ? 'Wine execution was cancelled.' : result.timedOut ? 'Wine execution timed out.' : `Wine exited with code ${result.exitCode}.`,
      suggestedFix: 'Inspect the Wine stdout and stderr and correct the Windows application.',
      nextActions: ['Review the application output', 'Retry with a new confirmation token']
    };
  }
  return output;
}

function windowsInstallPaths(workspaceRoot: string, winePrefix: string, appName: string): { installedExePath: string; desktopFilePath: string; iconPath: string } {
  return {
    installedExePath: path.join(winePrefix, 'drive_c', 'Program Files', appName, `${appName}.exe`),
    desktopFilePath: path.join(workspaceRoot, '.local', 'share', 'applications', `${appName}.desktop`),
    iconPath: path.join(workspaceRoot, '.local', 'share', 'icons', 'hicolor', 'scalable', 'apps', `${appName}.svg`)
  };
}

export async function installWindowsApp(input: InstallWindowsInput, context: ToolContext, services: ToolServices): Promise<Record<string, unknown>> {
  const appName = requireAppName(input.appName);
  if (!input.exePath.toLowerCase().endsWith('.exe')) {
    throw failure('The portable Windows flow accepts EXE files only.', {
      suggestedFix: 'Provide a MinGW-built EXE or use a Windows VM for MSI installer requirements.',
      nextActions: ['Build a portable EXE', 'Retry install_windows_app']
    });
  }
  const prepared = await consumePlatformElevation({
    operation: 'install_windows',
    target: input.exePath,
    context: { appName, ...(input.winePrefix ? { winePrefix: input.winePrefix } : {}) },
    token: input.confirmToken
  }, context.workspaceRoot, services.elevation);
  const winePrefix = prepared.context.winePrefix;
  const paths = windowsInstallPaths(context.workspaceRoot, winePrefix, appName);
  await ensureDirectory(path.dirname(paths.installedExePath));
  await ensureDirectory(path.dirname(paths.desktopFilePath));
  await ensureDirectory(path.dirname(paths.iconPath));
  const progress = createPlatformProgress(context, 'wine', appName);
  await progress.push(0, 'Preparing', 'Preparing portable Windows installation');
  await progress.push(20, 'Deploying', 'Deploying the EXE into the Wine prefix');
  await fs.copyFile(prepared.target, paths.installedExePath);
  await progress.push(40, 'Launcher', 'Creating the Ubuntu launcher');
  const desktop = `[Desktop Entry]\nType=Application\nName=${desktopValue(appName)}\nComment=Portable Windows application\nExec=env WINEPREFIX=${desktopValue(winePrefix)} wine "${desktopValue(paths.installedExePath)}"\nIcon=${desktopValue(paths.iconPath)}\nTerminal=false\nCategories=Utility;\n`;
  await fs.writeFile(paths.desktopFilePath, desktop);
  await progress.push(60, 'Icon', 'Creating the Ubuntu application icon');
  await fs.writeFile(paths.iconPath, iconSvg(appName));
  await progress.push(80, 'Verifying', 'Verifying deployed files');
  await assertFile(paths.installedExePath, 'installed Windows EXE');
  await assertFile(paths.desktopFilePath, 'Ubuntu launcher');
  await assertFile(paths.iconPath, 'Ubuntu icon');
  await progress.push(100, 'Installed', `${appName} installed successfully`);
  return {
    installed: true,
    packageName: appName,
    installedExePath: paths.installedExePath,
    desktopFilePath: paths.desktopFilePath,
    iconPath: paths.iconPath,
    finalPercent: 100,
    installLog: `Portable EXE deployed to ${paths.installedExePath}; launcher and icon created in the workspace.`,
    progressEvents: progress.collector.events,
    successMessage: `${appName} installed successfully as a portable Wine app with an Ubuntu launcher and icon.`
  };
}

export async function uninstallWindowsApp(input: UninstallWindowsInput, context: ToolContext, services: ToolServices): Promise<Record<string, unknown>> {
  const appName = requireAppName(input.appName);
  const prepared = await consumePlatformElevation({
    operation: 'uninstall_windows',
    target: appName,
    context: input.winePrefix ? { winePrefix: input.winePrefix } : undefined,
    token: input.confirmToken
  }, context.workspaceRoot, services.elevation);
  const paths = windowsInstallPaths(context.workspaceRoot, prepared.context.winePrefix, appName);
  const progress = createPlatformProgress(context, 'wine', appName);
  await progress.push(0, 'Preparing', `Preparing to remove ${appName}`);
  await progress.push(20, 'Removing', 'Removing the portable EXE');
  await fs.rm(paths.installedExePath, { force: true });
  await progress.push(40, 'Launcher', 'Removing the Ubuntu launcher');
  await fs.rm(paths.desktopFilePath, { force: true });
  await progress.push(60, 'Icon', 'Removing the Ubuntu icon');
  await fs.rm(paths.iconPath, { force: true });
  await progress.push(80, 'Verifying', 'Verifying portable app removal');
  const remaining = await Promise.all([fileExists(paths.installedExePath), fileExists(paths.desktopFilePath), fileExists(paths.iconPath)]);
  if (remaining.some(Boolean)) {
    throw failure('Portable Windows app files remain after removal.', {
      suggestedFix: 'Inspect the workspace Wine prefix and launcher paths.',
      nextActions: ['Check the reported paths', 'Retry with a new confirmation token']
    });
  }
  await progress.push(100, 'Removed', `${appName} removed successfully`);
  return { removed: true, log: `Removed ${paths.installedExePath}, ${paths.desktopFilePath}, and ${paths.iconPath}.`, progressEvents: progress.collector.events, successMessage: `${appName} removed successfully.` };
}
