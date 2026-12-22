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
  fileExists,
  requireAppName,
  requireDarwin,
  writeIfMissing,
  xmlEscape
} from './platformUtils.js';
import { ensureDirectory, resolveWorkspacePath } from './paths.js';
import { assertDirectory } from './platformUtils.js';
import { commandWithNetworkIsolation, runCommand } from './process.js';
import type { ToolServices } from './tools.js';

export interface ScaffoldMacosInput {
  projectDir: string;
  appName: string;
  bundleIdentifier?: string;
}

export interface BuildMacosInput {
  projectDir: string;
  outputDir: string;
  appName: string;
  scheme?: string;
}

export interface InspectMacosInput {
  appPath: string;
}

export interface InstallMacosInput {
  appPath: string;
  confirmToken: string;
}

export interface UninstallMacosInput {
  appName: string;
  confirmToken: string;
}

function targetName(appName: string): string {
  const normalized = appName.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[A-Za-z_]/.test(normalized) ? normalized : `App${normalized}`;
}

function defaultBundleIdentifier(appName: string): string {
  const normalized = appName.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^[^a-z]+/, '');
  return `com.example.${normalized || 'app'}`;
}

function swiftPackage(appName: string, target: string): string {
  return `// swift-tools-version: 5.9\nimport PackageDescription\n\nlet package = Package(\n    name: "${appName}",\n    platforms: [.macOS(.v13)],\n    products: [\n        .executable(name: "${appName}", targets: ["${target}"])\n    ],\n    targets: [\n        .executableTarget(name: "${target}", path: "Sources/${target}")\n    ]\n)\n`;
}

function swiftMain(appName: string): string {
  return `import SwiftUI\n\n@main\nstruct ${targetName(appName)}App: App {\n    var body: some Scene {\n        WindowGroup {\n            Text("${appName.replace(/"/g, '\\"')}")\n                .frame(maxWidth: .infinity, maxHeight: .infinity)\n        }\n    }\n}\n`;
}

export async function scaffoldMacosProject(input: ScaffoldMacosInput, context: ToolContext): Promise<Record<string, unknown>> {
  const appName = requireAppName(input.appName);
  const bundleIdentifier = input.bundleIdentifier ?? defaultBundleIdentifier(appName);
  if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(bundleIdentifier)) {
    throw failure('macOS bundle identifier is not valid.', {
      suggestedFix: 'Use a reverse-domain identifier such as com.example.hello.',
      nextActions: ['Correct bundleIdentifier', 'Retry scaffolding']
    });
  }
  const projectDir = resolveWorkspacePath(context.workspaceRoot, input.projectDir);
  await ensureDirectory(projectDir);
  const target = targetName(appName);
  const files: Array<[string, string]> = [
    ['Package.swift', swiftPackage(appName, target)],
    [`Sources/${target}/main.swift`, swiftMain(appName)],
    ['README.md', `# ${appName}\n\nNative macOS 13+ Swift app source.\n\nBuild on macOS with build_macos_app. The build reports codesign verification; notarization is never performed automatically.\nBundle identifier: ${bundleIdentifier}\n`]
  ];
  const generatedFiles: string[] = [];
  for (const [relative, content] of files) {
    if (await writeIfMissing(path.join(projectDir, relative), content)) {
      generatedFiles.push(relative);
    }
  }
  return { projectDir, generatedFiles, successMessage: `macOS project ${appName} scaffolded; native build requires macOS.` };
}

async function findAppBundles(root: string, maxDepth = 8): Promise<string[]> {
  const bundles: string[] = [];
  const visit = async (directory: string, depth: number): Promise<void> => {
    if (depth > maxDepth) {
      return;
    }
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) {
        continue;
      }
      const entryPath = path.join(directory, entry.name);
      if (entry.name.endsWith('.app')) {
        bundles.push(entryPath);
      } else {
        await visit(entryPath, depth + 1);
      }
    }
  };
  await visit(root, 0);
  return bundles;
}

async function xcodeProject(projectDir: string): Promise<{ kind: 'project' | 'workspace'; path: string } | undefined> {
  const entries = await fs.readdir(projectDir, { withFileTypes: true }).catch(() => []);
  const workspace = entries.find((entry) => entry.isDirectory() && entry.name.endsWith('.xcworkspace'));
  if (workspace) {
    return { kind: 'workspace', path: path.join(projectDir, workspace.name) };
  }
  const project = entries.find((entry) => entry.isDirectory() && entry.name.endsWith('.xcodeproj'));
  return project ? { kind: 'project', path: path.join(projectDir, project.name) } : undefined;
}

function plistValue(plist: string, key: string): string {
  return plist.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1] ?? '';
}

export async function inspectMacosApp(input: InspectMacosInput, context: ToolContext): Promise<Record<string, unknown>> {
  const appPath = resolveWorkspacePath(context.workspaceRoot, input.appPath);
  await assertDirectory(appPath, '.app bundle');
  const result: Record<string, unknown> = {
    passed: false,
    appPath,
    bundleIdentifier: '',
    executablePath: '',
    signingStatus: 'invalid'
  };
  if (!appPath.endsWith('.app')) {
    result.diagnosis = { rootCause: 'The bundle path does not end in .app.', suggestedFix: 'Provide a macOS .app bundle.', nextActions: ['Select a valid app bundle'] };
    return result;
  }
  const plistPath = path.join(appPath, 'Contents', 'Info.plist');
  if (!(await fileExists(plistPath))) {
    result.diagnosis = { rootCause: 'Contents/Info.plist is missing.', suggestedFix: 'Provide a complete macOS app bundle.', nextActions: ['Restore the bundle metadata'] };
    return result;
  }
  const plist = await fs.readFile(plistPath, 'utf8');
  const bundleIdentifier = plistValue(plist, 'CFBundleIdentifier');
  const executableName = plistValue(plist, 'CFBundleExecutable');
  const executablePath = executableName ? path.join(appPath, 'Contents', 'MacOS', executableName) : '';
  result.bundleIdentifier = bundleIdentifier;
  result.executablePath = executablePath;
  if (!bundleIdentifier || !executableName || !(await fileExists(executablePath))) {
    result.diagnosis = { rootCause: 'The bundle identifier or executable is missing.', suggestedFix: 'Check Info.plist and Contents/MacOS.', nextActions: ['Repair the app bundle', 'Retry inspect_macos_app'] };
    return result;
  }
  let signingStatus = (await fileExists(path.join(appPath, 'Contents', '_CodeSignature'))) ? 'not-checked' : 'unsigned';
  if (process.platform === 'darwin') {
    const verification = await runCommand('codesign', ['--verify', '--strict', appPath], { cwd: path.dirname(appPath), timeoutMs: 60000, signal: context.signal }).catch(() => undefined);
    signingStatus = verification?.exitCode === 0 ? 'verified' : 'invalid';
  }
  result.passed = true;
  result.signingStatus = signingStatus;
  return result;
}

export async function buildMacosApp(input: BuildMacosInput, context: ToolContext): Promise<Record<string, unknown>> {
  requireDarwin();
  const appName = requireAppName(input.appName);
  const projectDir = resolveWorkspacePath(context.workspaceRoot, input.projectDir);
  const outputDir = resolveWorkspacePath(context.workspaceRoot, input.outputDir);
  await assertDirectory(projectDir, 'macOS project directory');
  await ensureDirectory(outputDir);
  const xcode = await xcodeProject(projectDir);
  const scheme = input.scheme ?? (xcode ? path.basename(xcode.path).replace(/\.(xcodeproj|xcworkspace)$/, '') : appName);
  let buildCommand = 'swift';
  let buildArgs = ['build', '-c', 'release', '--package-path', projectDir];
  const derivedDataPath = path.join(projectDir, '.build', 'xcode');
  if (xcode) {
    buildCommand = 'xcodebuild';
    buildArgs = [`-${xcode.kind}`, xcode.path, '-scheme', scheme, '-configuration', 'Release', '-destination', 'generic/platform=macOS', '-derivedDataPath', derivedDataPath, 'build'];
  } else if (!(await fileExists(path.join(projectDir, 'Package.swift')))) {
    throw failure('No Xcode project or Swift package was found.', {
      suggestedFix: 'Run scaffold_macos_project or select an Xcode/Swift project.',
      nextActions: ['Create a macOS project', 'Retry build_macos_app']
    });
  }
  const isolated = await commandWithNetworkIsolation(buildCommand, buildArgs, context.allowNetwork, projectDir);
  const result = await runCommand(isolated.command, isolated.args, {
    cwd: projectDir,
    env: isolated.env,
    timeoutMs: 20 * 60 * 1000,
    signal: context.signal
  }).catch((error) => {
    throw failure('Unable to run the macOS build tool.', {
      logExcerpt: error instanceof Error ? error.message : String(error),
      suggestedFix: 'Install Xcode or Swift on a macOS 13+ host.',
      nextActions: ['Use a macOS runner with Xcode or Swift', 'Retry build_macos_app']
    });
  });
  const log = combinedLog(result);
  if (result.exitCode !== 0 || result.timedOut || result.cancelled) {
    throw commandFailure(result.cancelled ? 'macOS build was cancelled.' : 'macOS build failed.', result, 'Inspect the Xcode or Swift build output.', ['Correct the macOS project', 'Retry on macOS']);
  }
  let appPath: string | undefined;
  let executablePath: string | undefined;
  if (xcode) {
    const bundles = await findAppBundles(derivedDataPath);
    appPath = bundles.find((bundle) => path.basename(bundle) === `${scheme}.app`) ?? (bundles.length === 1 ? bundles[0] : undefined);
    if (appPath) {
      const plist = await fs.readFile(path.join(appPath, 'Contents', 'Info.plist'), 'utf8').catch(() => '');
      const executableName = plistValue(plist, 'CFBundleExecutable');
      executablePath = executableName ? path.join(appPath, 'Contents', 'MacOS', executableName) : undefined;
    }
  } else {
    const target = targetName(appName);
    const candidates = [
      path.join(projectDir, '.build', 'release', target),
      path.join(projectDir, '.build', 'debug', target),
      path.join(projectDir, '.build', 'release', appName),
      path.join(projectDir, '.build', 'debug', appName)
    ];
    for (const candidate of candidates) {
      if (await fileExists(candidate)) {
        executablePath = candidate;
        break;
      }
    }
    if (executablePath) {
      appPath = path.join(outputDir, `${appName}.app`);
      const contents = path.join(appPath, 'Contents');
      await ensureDirectory(path.join(contents, 'MacOS'));
      await ensureDirectory(path.join(contents, 'Resources'));
      const executableName = path.basename(executablePath);
      const bundledExecutable = path.join(contents, 'MacOS', executableName);
      await fs.copyFile(executablePath, bundledExecutable);
      await fs.chmod(bundledExecutable, 0o755);
      const bundleIdentifier = defaultBundleIdentifier(appName);
      const plist = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n  <key>CFBundleIdentifier</key><string>${xmlEscape(bundleIdentifier)}</string>\n  <key>CFBundleName</key><string>${xmlEscape(appName)}</string>\n  <key>CFBundleExecutable</key><string>${xmlEscape(executableName)}</string>\n  <key>CFBundlePackageType</key><string>APPL</string>\n  <key>CFBundleShortVersionString</key><string>1.0</string>\n  <key>CFBundleVersion</key><string>1</string>\n  <key>LSMinimumSystemVersion</key><string>13.0</string>\n</dict>\n</plist>\n`;
      await fs.writeFile(path.join(contents, 'Info.plist'), plist);
      executablePath = bundledExecutable;
    }
  }
  if (!appPath || !executablePath || !(await fileExists(executablePath))) {
    throw failure('The macOS build completed but no usable .app bundle was found.', {
      logExcerpt: log,
      suggestedFix: 'Check the Xcode scheme or Swift executable target.',
      nextActions: ['Inspect the build products', 'Retry build_macos_app']
    });
  }
  const inspection = await inspectMacosApp({ appPath }, context);
  const signed = inspection.signingStatus === 'verified';
  const sha256 = await artifactHashes({ executable: executablePath });
  return {
    appPath,
    buildLog: log,
    sha256,
    signed,
    notarized: false,
    successMessage: signed
      ? `macOS app bundle created at ${appPath}; its signature was verified and notarization was not performed.`
      : `macOS app bundle created at ${appPath}; signing and notarization were not performed.`
  };
}

export async function installMacosApp(input: InstallMacosInput, context: ToolContext, services: ToolServices): Promise<Record<string, unknown>> {
  requireDarwin();
  const inspection = await inspectMacosApp(input, context);
  if (!inspection.passed) {
    throw failure('The macOS app bundle must pass inspection before installation.', {
      suggestedFix: 'Repair the bundle and retry inspect_macos_app.',
      nextActions: ['Inspect the app bundle', 'Request a new confirmation token']
    });
  }
  const prepared = await consumePlatformElevation({ operation: 'install_macos', target: input.appPath, token: input.confirmToken }, context.workspaceRoot, services.elevation);
  const destination = prepared.context.destination;
  if (!destination || !destination.startsWith('/Applications/') || destination.endsWith('/')) {
    throw failure('macOS installation destination is not valid.', { suggestedFix: 'Request elevation for a fixed /Applications destination.' });
  }
  if (await fileExists(destination)) {
    throw failure('The macOS application is already installed at the destination.', {
      suggestedFix: 'Uninstall the existing app or choose a different app name.',
      nextActions: ['Inspect /Applications', 'Retry with a new confirmation token']
    });
  }
  const progress = createPlatformProgress(context, 'system', path.basename(destination));
  await progress.push(0, 'Preparing', 'Preparing macOS application installation');
  await progress.push(20, 'Copying', 'Copying the app bundle to /Applications');
  const result = await runCommand('sudo', ['-n', 'cp', '-R', prepared.target, destination], {
    cwd: context.workspaceRoot,
    timeoutMs: 2 * 60 * 1000,
    signal: context.signal
  });
  await progress.push(40, 'Copying', 'App bundle copied to /Applications');
  await progress.push(60, 'Verifying', 'Verifying the installed app bundle');
  const log = combinedLog(result);
  if (result.exitCode !== 0 || result.timedOut || result.cancelled || !(await fileExists(destination))) {
    throw commandFailure('macOS application installation failed.', result, 'Inspect sudo and /Applications permissions.', ['Check macOS administrator access', 'Retry with a new confirmation token']);
  }
  await progress.push(80, 'Finalizing', 'macOS application verified');
  await progress.push(100, 'Installed', `${path.basename(destination)} installed successfully`);
  return { installed: true, appPath: destination, finalPercent: 100, installLog: log, progressEvents: progress.collector.events, successMessage: `${path.basename(destination)} installed successfully in /Applications.` };
}

export async function uninstallMacosApp(input: UninstallMacosInput, context: ToolContext, services: ToolServices): Promise<Record<string, unknown>> {
  requireDarwin();
  const appName = requireAppName(input.appName);
  const prepared = await consumePlatformElevation({ operation: 'uninstall_macos', target: appName, token: input.confirmToken }, context.workspaceRoot, services.elevation);
  const destination = prepared.context.destination;
  if (!destination || !destination.startsWith('/Applications/') || !destination.endsWith('.app')) {
    throw failure('macOS removal destination is not valid.', { suggestedFix: 'Request elevation for a fixed /Applications app path.' });
  }
  const progress = createPlatformProgress(context, 'system', path.basename(destination));
  await progress.push(0, 'Preparing', `Preparing to remove ${path.basename(destination)}`);
  await progress.push(20, 'Removing', 'Removing the app from /Applications');
  const existed = await fileExists(destination);
  const result = existed ? await runCommand('sudo', ['-n', 'rm', '-R', '--', destination], {
    cwd: context.workspaceRoot,
    timeoutMs: 2 * 60 * 1000,
    signal: context.signal
  }) : undefined;
  await progress.push(40, 'Removing', 'macOS app removal requested');
  await progress.push(60, 'Verifying', 'Verifying app removal');
  const log = result ? combinedLog(result) : 'Application was already absent.';
  if (result && (result.exitCode !== 0 || result.timedOut || result.cancelled)) {
    throw commandFailure('macOS application removal failed.', result, 'Inspect sudo and /Applications permissions.', ['Check macOS administrator access', 'Retry with a new confirmation token']);
  }
  if (await fileExists(destination)) {
    throw failure('macOS application removal failed.', {
      logExcerpt: log,
      suggestedFix: 'Inspect sudo and /Applications permissions.',
      nextActions: ['Check macOS administrator access', 'Retry with a new confirmation token']
    });
  }
  await progress.push(80, 'Finalizing', 'macOS application removal verified');
  await progress.push(100, 'Removed', `${path.basename(destination)} removed successfully`);
  return { removed: true, log, progressEvents: progress.collector.events, successMessage: `${path.basename(destination)} removed successfully.` };
}
