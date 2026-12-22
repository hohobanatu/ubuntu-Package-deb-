import path from 'node:path';
import { failure } from '../shared/errors.js';
import type { ToolContext } from '../shared/types.js';
import { consumePlatformElevation } from './platformElevation.js';
import { combinedLog, commandFailure, createPlatformProgress, requireAppName } from './platformUtils.js';
import { runCommand } from './process.js';
import type { ToolServices } from './tools.js';

export interface InstallScriptInput {
  scriptPath: string;
  scriptName?: string;
  confirmToken: string;
}

export interface UninstallScriptInput {
  scriptName: string;
  confirmToken: string;
}

export interface InstallDesktopInput {
  desktopFilePath: string;
  iconPath?: string;
  confirmToken: string;
}

export interface UninstallDesktopInput {
  desktopName: string;
  iconName?: string;
  confirmToken: string;
}

export async function installUbuntuScript(input: InstallScriptInput, context: ToolContext, services: ToolServices): Promise<Record<string, unknown>> {
  const prepared = await consumePlatformElevation({
    operation: 'install_script',
    target: input.scriptPath,
    context: input.scriptName ? { scriptName: input.scriptName } : undefined,
    token: input.confirmToken
  }, context.workspaceRoot, services.elevation);
  const scriptName = prepared.context.scriptName;
  const destination = prepared.context.destination;
  if (!scriptName || !destination || destination !== `/usr/local/bin/${scriptName}`) {
    throw failure('Ubuntu script destination is not valid.', { suggestedFix: 'Request elevation for the fixed /usr/local/bin destination.' });
  }
  const progress = createPlatformProgress(context, 'system', scriptName);
  await progress.push(0, 'Preparing', 'Preparing Ubuntu script installation');
  await progress.push(20, 'Installing', `Installing ${scriptName} into /usr/local/bin`);
  const result = await runCommand('sudo', ['-n', 'install', '-m', '0755', prepared.target, destination], {
    cwd: context.workspaceRoot,
    timeoutMs: 2 * 60 * 1000,
    signal: context.signal
  });
  await progress.push(60, 'Verifying', 'Verifying the installed script');
  await progress.push(40, 'Installing', 'Script copied into /usr/local/bin');
  const log = combinedLog(result);
  const verification = result.exitCode === 0 ? await runCommand('sudo', ['-n', 'test', '-x', destination], { cwd: context.workspaceRoot, timeoutMs: 30000, signal: context.signal }) : undefined;
  if (result.exitCode !== 0 || result.timedOut || result.cancelled || verification?.exitCode !== 0) {
    throw commandFailure('Ubuntu script installation failed.', result, 'Inspect sudo permissions and the script source.', ['Check administrator access', 'Retry with a new confirmation token']);
  }
  await progress.push(80, 'Finalizing', 'Script installation verified');
  await progress.push(100, 'Installed', `${scriptName} installed successfully`);
  return {
    installed: true,
    packageName: scriptName,
    installedPath: destination,
    finalPercent: 100,
    installLog: [log, combinedLog(verification!)].filter(Boolean).join('\n'),
    progressEvents: progress.collector.events,
    successMessage: `Ubuntu script ${scriptName} installed successfully at ${destination}.`
  };
}

export async function uninstallUbuntuScript(input: UninstallScriptInput, context: ToolContext, services: ToolServices): Promise<Record<string, unknown>> {
  const scriptName = requireAppName(input.scriptName);
  const prepared = await consumePlatformElevation({ operation: 'uninstall_script', target: scriptName, token: input.confirmToken }, context.workspaceRoot, services.elevation);
  const destination = prepared.context.destination;
  if (!destination || destination !== `/usr/local/bin/${scriptName}`) {
    throw failure('Ubuntu script removal destination is not valid.', { suggestedFix: 'Request elevation for the fixed /usr/local/bin destination.' });
  }
  const progress = createPlatformProgress(context, 'system', scriptName);
  await progress.push(0, 'Preparing', `Preparing to remove ${scriptName}`);
  await progress.push(20, 'Removing', `Removing ${destination}`);
  const result = await runCommand('sudo', ['-n', 'rm', '-f', '--', destination], {
    cwd: context.workspaceRoot,
    timeoutMs: 2 * 60 * 1000,
    signal: context.signal
  });
  await progress.push(40, 'Removing', 'Script removal requested');
  await progress.push(60, 'Verifying', 'Verifying script removal');
  const log = combinedLog(result);
  const verification = result.exitCode === 0 ? await runCommand('sudo', ['-n', 'test', '!', '-e', destination], { cwd: context.workspaceRoot, timeoutMs: 30000, signal: context.signal }) : undefined;
  if (result.exitCode !== 0 || result.timedOut || result.cancelled || verification?.exitCode !== 0) {
    throw commandFailure('Ubuntu script removal failed.', result, 'Inspect sudo permissions and the installed script.', ['Check administrator access', 'Retry with a new confirmation token']);
  }
  await progress.push(80, 'Finalizing', 'Script removal verified');
  await progress.push(100, 'Removed', `${scriptName} removed successfully`);
  return { removed: true, log: [log, combinedLog(verification!)].filter(Boolean).join('\n'), progressEvents: progress.collector.events, successMessage: `Ubuntu script ${scriptName} removed successfully.` };
}

export async function installDesktopEntry(input: InstallDesktopInput, context: ToolContext, services: ToolServices): Promise<Record<string, unknown>> {
  const prepared = await consumePlatformElevation({
    operation: 'install_desktop',
    target: input.desktopFilePath,
    context: input.iconPath ? { iconPath: input.iconPath } : undefined,
    token: input.confirmToken
  }, context.workspaceRoot, services.elevation);
  const destination = prepared.context.destination;
  const iconDestination = prepared.context.iconDestination;
  if (!destination || !destination.startsWith('/usr/share/applications/') || (iconDestination && !iconDestination.startsWith('/usr/share/icons/hicolor/'))) {
    throw failure('Desktop entry destination is not valid.', { suggestedFix: 'Request elevation for fixed Ubuntu desktop and icon directories.' });
  }
  const progress = createPlatformProgress(context, 'system', path.basename(destination));
  await progress.push(0, 'Preparing', 'Preparing desktop launcher installation');
  await progress.push(20, 'Installing', 'Installing the Ubuntu desktop launcher');
  const commands: Array<{ result: Awaited<ReturnType<typeof runCommand>>; label: string }> = [];
  const desktopResult = await runCommand('sudo', ['-n', 'install', '-D', '-m', '0644', prepared.target, destination], {
    cwd: context.workspaceRoot,
    timeoutMs: 2 * 60 * 1000,
    signal: context.signal
  });
  commands.push({ result: desktopResult, label: 'desktop launcher' });
  let iconResult: Awaited<ReturnType<typeof runCommand>> | undefined;
  if (prepared.context.iconPath && iconDestination) {
    await progress.push(40, 'Icon', 'Installing the Ubuntu application icon');
    iconResult = await runCommand('sudo', ['-n', 'install', '-D', '-m', '0644', prepared.context.iconPath, iconDestination], {
      cwd: context.workspaceRoot,
      timeoutMs: 2 * 60 * 1000,
      signal: context.signal
    });
    commands.push({ result: iconResult, label: 'application icon' });
  }
  await progress.push(60, 'Verifying', 'Verifying installed desktop files');
  const verificationResults: Array<Awaited<ReturnType<typeof runCommand>>> = [];
  if (desktopResult.exitCode === 0) {
    verificationResults.push(await runCommand('sudo', ['-n', 'test', '-f', destination], { cwd: context.workspaceRoot, timeoutMs: 30000, signal: context.signal }));
  }
  if (iconResult && iconDestination && iconResult.exitCode === 0) {
    verificationResults.push(await runCommand('sudo', ['-n', 'test', '-f', iconDestination], { cwd: context.workspaceRoot, timeoutMs: 30000, signal: context.signal }));
  }
  const log = commands.map((entry) => combinedLog(entry.result)).filter(Boolean).join('\n');
  const failed = commands.some((entry) => entry.result.exitCode !== 0 || entry.result.timedOut || entry.result.cancelled) || verificationResults.some((result) => result.exitCode !== 0);
  if (failed || verificationResults.length !== commands.length) {
    throw commandFailure('Desktop launcher installation failed.', commands[0].result, 'Inspect sudo permissions and desktop-file validation.', ['Check administrator access', 'Retry with a new confirmation token']);
  }
  await progress.push(80, 'Finalizing', 'Desktop launcher verified');
  await progress.push(100, 'Installed', 'Desktop launcher installed successfully');
  return {
    installed: true,
    desktopPath: destination,
    ...(iconDestination ? { iconPath: iconDestination } : {}),
    finalPercent: 100,
    installLog: log,
    progressEvents: progress.collector.events,
    successMessage: `Ubuntu desktop launcher installed successfully${iconDestination ? ' with its icon' : ''}.`
  };
}

export async function uninstallDesktopEntry(input: UninstallDesktopInput, context: ToolContext, services: ToolServices): Promise<Record<string, unknown>> {
  if (!/^[A-Za-z0-9][A-Za-z0-9+.-]*\.desktop$/.test(input.desktopName)) {
    throw failure('Desktop launcher name is not valid.', { suggestedFix: 'Provide a safe .desktop filename.' });
  }
  const prepared = await consumePlatformElevation({
    operation: 'uninstall_desktop',
    target: input.desktopName,
    context: input.iconName ? { iconName: input.iconName } : undefined,
    token: input.confirmToken
  }, context.workspaceRoot, services.elevation);
  const destination = prepared.context.destination;
  const iconDestination = prepared.context.iconDestination;
  if (!destination || destination !== `/usr/share/applications/${input.desktopName}` || (iconDestination && !iconDestination.startsWith('/usr/share/icons/hicolor/'))) {
    throw failure('Desktop entry removal destination is not valid.', { suggestedFix: 'Request elevation for fixed Ubuntu desktop and icon directories.' });
  }
  const progress = createPlatformProgress(context, 'system', input.desktopName);
  await progress.push(0, 'Preparing', 'Preparing desktop launcher removal');
  await progress.push(20, 'Removing', 'Removing the Ubuntu desktop launcher');
  const results: Array<Awaited<ReturnType<typeof runCommand>>> = [];
  results.push(await runCommand('sudo', ['-n', 'rm', '-f', '--', destination], { cwd: context.workspaceRoot, timeoutMs: 2 * 60 * 1000, signal: context.signal }));
  if (iconDestination) {
    await progress.push(40, 'Icon', 'Removing the Ubuntu application icon');
    results.push(await runCommand('sudo', ['-n', 'rm', '-f', '--', iconDestination], { cwd: context.workspaceRoot, timeoutMs: 2 * 60 * 1000, signal: context.signal }));
  }
  await progress.push(60, 'Verifying', 'Verifying desktop file removal');
  const verificationResults: Array<Awaited<ReturnType<typeof runCommand>>> = [];
  if (results.every((result) => result.exitCode === 0)) {
    verificationResults.push(await runCommand('sudo', ['-n', 'test', '!', '-e', destination], { cwd: context.workspaceRoot, timeoutMs: 30000, signal: context.signal }));
    if (iconDestination) {
      verificationResults.push(await runCommand('sudo', ['-n', 'test', '!', '-e', iconDestination], { cwd: context.workspaceRoot, timeoutMs: 30000, signal: context.signal }));
    }
  }
  const log = results.map(combinedLog).filter(Boolean).join('\n');
  if (results.some((result) => result.exitCode !== 0 || result.timedOut || result.cancelled) || verificationResults.some((result) => result.exitCode !== 0) || verificationResults.length !== results.length) {
    throw commandFailure('Desktop launcher removal failed.', results[0], 'Inspect sudo permissions and installed desktop files.', ['Check administrator access', 'Retry with a new confirmation token']);
  }
  await progress.push(80, 'Finalizing', 'Desktop launcher removal verified');
  await progress.push(100, 'Removed', 'Desktop launcher removed successfully');
  return { removed: true, log, progressEvents: progress.collector.events, successMessage: 'Ubuntu desktop launcher and icon removed successfully.' };
}
