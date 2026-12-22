import path from 'node:path';
import fs from 'node:fs/promises';
import { failure } from '../shared/errors.js';
import {
  elevationCommand,
  ElevationManager,
  type ElevationContext,
  type ElevationOperation
} from './elevation.js';
import { assertFile, resolveWorkspacePath } from './paths.js';
import { assertDirectory, requireAppName, requireAndroidPackage } from './platformUtils.js';

export type PlatformElevationOperation = Exclude<ElevationOperation, 'install' | 'uninstall' | 'piuparts'>;

export interface PlatformElevationInput {
  operation: PlatformElevationOperation;
  target: string;
  context?: ElevationContext;
}

export interface PreparedPlatformElevation {
  target: string;
  context: ElevationContext;
}

const platformOperations = new Set<PlatformElevationOperation>([
  'install_apk',
  'uninstall_apk',
  'run_windows',
  'install_windows',
  'uninstall_windows',
  'install_macos',
  'uninstall_macos',
  'install_script',
  'uninstall_script',
  'install_desktop',
  'uninstall_desktop'
]);

export function isPlatformElevationOperation(operation: ElevationOperation): operation is PlatformElevationOperation {
  return platformOperations.has(operation as PlatformElevationOperation);
}

function iconDestination(iconPath: string): string {
  const name = path.basename(iconPath);
  if (!/^[A-Za-z0-9][A-Za-z0-9+.-]*\.(svg|png)$/.test(name)) {
    throw failure('Icon must be a SVG or PNG file with a safe filename.', {
      suggestedFix: 'Use a workspace icon named like icon.svg or icon.png.',
      nextActions: ['Rename the icon', 'Retry elevation']
    });
  }
  const directory = name.endsWith('.svg') ? 'scalable' : '512x512';
  return `/usr/share/icons/hicolor/${directory}/apps/${name}`;
}

function macAppDestination(appName: string): string {
  const filename = appName.endsWith('.app') ? appName : `${appName}.app`;
  if (!/^[A-Za-z0-9][A-Za-z0-9+.-]*\.app$/.test(filename)) {
    throw failure('macOS application name is not valid.', {
      suggestedFix: 'Provide an app name without path separators.',
      nextActions: ['Correct appName', 'Retry elevation']
    });
  }
  return `/Applications/${filename}`;
}

export async function preparePlatformElevation(
  input: PlatformElevationInput,
  workspaceRoot: string
): Promise<PreparedPlatformElevation> {
  const supplied = input.context ?? {};
  switch (input.operation) {
    case 'install_apk': {
      const target = resolveWorkspacePath(workspaceRoot, input.target);
      await assertFile(target, 'APK file');
      return { target, context: {} };
    }
    case 'uninstall_apk':
      return { target: requireAndroidPackage(input.target), context: {} };
    case 'run_windows': {
      const target = resolveWorkspacePath(workspaceRoot, input.target);
      await assertFile(target, 'Windows executable');
      const winePrefix = resolveWorkspacePath(workspaceRoot, supplied.winePrefix ?? '.wine');
      return { target, context: { winePrefix } };
    }
    case 'install_windows': {
      const target = resolveWorkspacePath(workspaceRoot, input.target);
      await assertFile(target, 'Windows executable');
      const appName = requireAppName(supplied.appName ?? path.basename(target).replace(/\.exe$/i, ''));
      const winePrefix = resolveWorkspacePath(workspaceRoot, supplied.winePrefix ?? '.wine');
      return { target, context: { appName, winePrefix } };
    }
    case 'uninstall_windows': {
      const appName = requireAppName(input.target);
      const winePrefix = resolveWorkspacePath(workspaceRoot, supplied.winePrefix ?? '.wine');
      return { target: appName, context: { winePrefix } };
    }
    case 'install_macos': {
      if (process.platform !== 'darwin') {
        throw failure('macOS installation requires a macOS host.', {
          suggestedFix: 'Run this operation on macOS 13+ after building the app there.',
          nextActions: ['Use a macOS runner', 'Retry install_macos_app']
        });
      }
      const target = resolveWorkspacePath(workspaceRoot, input.target);
      await assertDirectory(target, '.app bundle');
      if (!target.endsWith('.app')) {
        throw failure('The macOS install target must be an .app bundle.', {
          suggestedFix: 'Provide the path to a validated .app directory.',
          nextActions: ['Inspect the app bundle', 'Retry elevation']
        });
      }
      const destination = supplied.destination ?? macAppDestination(path.basename(target));
      if (destination !== macAppDestination(path.basename(target))) {
        throw failure('macOS install destination is not allowed.', {
          suggestedFix: 'Use the fixed /Applications destination for this app bundle.',
          nextActions: ['Request elevation again without a custom destination']
        });
      }
      return { target, context: { destination } };
    }
    case 'uninstall_macos': {
      if (process.platform !== 'darwin') {
        throw failure('macOS removal requires a macOS host.', {
          suggestedFix: 'Run this operation on the macOS host where the app is installed.',
          nextActions: ['Use a macOS runner', 'Retry uninstall_macos_app']
        });
      }
      const appName = requireAppName(input.target);
      const destination = supplied.destination ?? macAppDestination(appName);
      if (destination !== macAppDestination(appName)) {
        throw failure('macOS removal destination is not allowed.', {
          suggestedFix: 'Use the fixed /Applications destination for this app.',
          nextActions: ['Request elevation again without a custom destination']
        });
      }
      return { target: appName, context: { destination } };
    }
    case 'install_script': {
      const target = resolveWorkspacePath(workspaceRoot, input.target);
      await assertFile(target, 'Ubuntu script');
      const scriptName = requireAppName(supplied.scriptName ?? path.basename(target).replace(/\.[^.]+$/, ''));
      const destination = `/usr/local/bin/${scriptName}`;
      if (supplied.destination && supplied.destination !== destination) {
        throw failure('Ubuntu script destination is not allowed.', {
          suggestedFix: 'Use the fixed /usr/local/bin destination derived from scriptName.',
          nextActions: ['Request elevation again with the derived destination']
        });
      }
      return { target, context: { scriptName, destination } };
    }
    case 'uninstall_script': {
      const scriptName = requireAppName(input.target);
      const destination = `/usr/local/bin/${scriptName}`;
      if (supplied.destination && supplied.destination !== destination) {
        throw failure('Ubuntu script destination is not allowed.', {
          suggestedFix: 'Use the fixed /usr/local/bin destination derived from scriptName.',
          nextActions: ['Request elevation again with the derived destination']
        });
      }
      return { target: scriptName, context: { scriptName, destination } };
    }
    case 'install_desktop': {
      const target = resolveWorkspacePath(workspaceRoot, input.target);
      await assertFile(target, '.desktop launcher');
      const desktopName = path.basename(target);
      if (!/^[A-Za-z0-9][A-Za-z0-9+.-]*\.desktop$/.test(desktopName)) {
        throw failure('.desktop filename is not valid.', {
          suggestedFix: 'Use a safe .desktop filename without path separators.',
          nextActions: ['Rename the launcher', 'Retry elevation']
        });
      }
      const content = await fs.readFile(target, 'utf8');
      if (!/^\[Desktop Entry\]$/m.test(content) || !/^Type=Application$/m.test(content) || !/^Name=.+$/m.test(content) || !/^Exec=.+$/m.test(content)) {
        throw failure('.desktop launcher is missing required desktop-entry fields.', {
          logExcerpt: content.slice(0, 1000),
          suggestedFix: 'Add [Desktop Entry], Type=Application, Name, and Exec fields.',
          nextActions: ['Correct the desktop file', 'Retry elevation']
        });
      }
      const destination = `/usr/share/applications/${desktopName}`;
      const context: ElevationContext = { destination };
      if (supplied.iconPath) {
        const iconPath = resolveWorkspacePath(workspaceRoot, supplied.iconPath);
        await assertFile(iconPath, 'launcher icon');
        const iconTarget = iconDestination(iconPath);
        if (supplied.iconDestination && supplied.iconDestination !== iconTarget) {
          throw failure('Icon destination is not allowed.', {
            suggestedFix: 'Use the fixed hicolor icon destination derived from the icon filename.',
            nextActions: ['Request elevation again with the derived icon destination']
          });
        }
        context.iconPath = iconPath;
        context.iconDestination = iconTarget;
      }
      return { target, context };
    }
    case 'uninstall_desktop': {
      if (!/^[A-Za-z0-9][A-Za-z0-9+.-]*\.desktop$/.test(input.target)) {
        throw failure('Desktop launcher name is not valid.', {
          suggestedFix: 'Provide a safe .desktop filename.',
          nextActions: ['Correct desktopName', 'Retry elevation']
        });
      }
      const destination = `/usr/share/applications/${input.target}`;
      const context: ElevationContext = { destination };
      if (supplied.iconName) {
        if (!/^[A-Za-z0-9][A-Za-z0-9+.-]*\.(svg|png)$/.test(supplied.iconName)) {
          throw failure('Icon name is not valid.', {
            suggestedFix: 'Provide a safe SVG or PNG icon filename.',
            nextActions: ['Correct iconName', 'Retry elevation']
          });
        }
        const iconTarget = iconDestination(path.join(workspaceRoot, supplied.iconName));
        if (supplied.iconDestination && supplied.iconDestination !== iconTarget) {
          throw failure('Icon destination is not allowed.', {
            suggestedFix: 'Use the fixed hicolor icon destination derived from iconName.',
            nextActions: ['Request elevation again with the derived icon destination']
          });
        }
        context.iconName = supplied.iconName;
        context.iconDestination = iconTarget;
      }
      return { target: input.target, context };
    }
  }
}

export async function requestPlatformElevation(
  input: PlatformElevationInput,
  workspaceRoot: string,
  elevation: ElevationManager
): Promise<Record<string, unknown>> {
  const prepared = await preparePlatformElevation(input, workspaceRoot);
  const issued = elevation.request({
    operation: input.operation,
    target: prepared.target,
    context: prepared.context,
    workspaceRoot
  });
  return {
    confirmationToken: issued.token,
    expiresAt: issued.expiresAt,
    operation: input.operation,
    target: prepared.target,
    context: prepared.context,
    command: elevationCommand(input.operation, prepared.target, undefined, prepared.context)
  };
}

export async function consumePlatformElevation(
  input: PlatformElevationInput & { token: string },
  workspaceRoot: string,
  elevation: ElevationManager
): Promise<PreparedPlatformElevation> {
  const prepared = await preparePlatformElevation(input, workspaceRoot);
  elevation.consume({
    token: input.token,
    operation: input.operation,
    target: prepared.target,
    context: prepared.context,
    workspaceRoot
  });
  return prepared;
}

