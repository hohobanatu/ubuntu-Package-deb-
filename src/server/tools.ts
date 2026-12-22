import path from 'node:path';
import fs from 'node:fs/promises';
import { failure, toErrorContract } from '../shared/errors.js';
import type { CommandResult, ErrorContract, GateResult, ProgressEvent, ToolContext } from '../shared/types.js';
import type { AuditLog } from './audit.js';
import { diagnoseFailure } from './diagnostics.js';
import { inspectDebianSource, requireValidDebianSource } from './debian.js';
import { elevationCommand, ElevationManager, type ElevationContext, type ElevationOperation } from './elevation.js';
import { isPlatformElevationOperation, requestPlatformElevation } from './platformElevation.js';
import {
  createProgressCollector,
  parseDpkgProgress,
  parseLintianOutput,
  parsePmstatus,
  parsePiupartsResult,
  stageForAction
} from './parsers.js';
import { snapshotDirectory } from './artifacts.js';
import { artifactHashes, readChangesArtifacts, sourceDateEpochFromChangelog } from './integrity.js';
import { assertFile, ensureDirectory, latestFileWithExtension, resolveWorkspacePath } from './paths.js';
import { commandExcerpt, commandWithNetworkIsolation, runCommand } from './process.js';

export interface ToolServices {
  elevation: ElevationManager;
  audit?: AuditLog;
}

export interface ScaffoldInput {
  sourceDir: string;
  packageName: string;
  version: string;
  maintainer: string;
  description: string;
  depends: string[];
}

export interface BuildInput {
  sourceDir: string;
  outputDir: string;
  allowNetwork?: boolean;
}

export interface LintInput {
  changesPath: string;
  pedantic?: boolean;
  allowNetwork?: boolean;
}

export interface InstallInput {
  debPath: string;
  confirmToken: string;
}

export interface UninstallInput {
  packageName: string;
  confirmToken: string;
}

export interface AutopkgtestInput {
  sourceDir: string;
  testName: string;
  runner?: 'direct' | 'autopkgtest';
  virtServer?: string;
}

export interface PiupartsInput {
  debPath: string;
  basetgz: string;
  confirmToken: string;
}

export interface ElevationInput {
  operation: ElevationOperation;
  target: string;
  basetgz?: string;
  context?: ElevationContext;
  reason?: string;
}

export interface ValidationInput {
  sourceDir: string;
  outputDir: string;
  basetgz: string;
  testName: string;
  pedantic?: boolean;
  confirmToken?: string;
  installConfirmToken?: string;
  uninstallConfirmToken?: string;
  allowNetwork?: boolean;
  installSmokeTest?: boolean;
  runner?: 'direct' | 'autopkgtest';
  virtServer?: string;
}

const packageNamePattern = /^[a-z0-9][a-z0-9+.-]+$/;

function combinedLog(result: CommandResult): string {
  return commandExcerpt(result);
}

function thrownDiagnosis(error: unknown, log: string, tool: 'build' | 'lint' | 'install' | 'test'): ErrorContract {
  const diagnosis = diagnoseFailure(log, tool);
  if (error instanceof Error && error.message) {
    return {
      ...toErrorContract(error),
      suggested_fix: diagnosis.suggestedFix || toErrorContract(error).suggested_fix,
      next_actions: diagnosis.nextActions.length > 0 ? diagnosis.nextActions : toErrorContract(error).next_actions
    };
  }
  return toErrorContract(error);
}

async function writeIfMissing(filePath: string, content: string, mode?: number): Promise<boolean> {
  try {
    await fs.access(filePath);
    return false;
  } catch {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, { mode });
    return true;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function changelogDate(): string {
  return new Date().toUTCString().replace('GMT', '+0000');
}

function copyrightText(packageName: string, maintainer: string): string {
  return `Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/\nUpstream-Name: ${packageName}\nSource: local\n\nFiles: *\nCopyright: 2026 ${maintainer}\nLicense: MIT\n Permission is hereby granted, free of charge, to any person obtaining a copy\n of this software and associated documentation files (the "Software"), to deal\n in the Software without restriction, including without limitation the rights\n to use, copy, modify, merge, publish, distribute, sublicense, and/or sell\n copies of the Software, and to permit persons to whom the Software is\n furnished to do so, subject to the following conditions:\n\n The above copyright notice and this permission notice shall be included in all\n copies or substantial portions of the Software.\n\n THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\n IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\n FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\n AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\n LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\n OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\n SOFTWARE.\n`;
}

function controlDescription(description: string): string {
  return description.split(/\r?\n/).map((line, index) => index === 0 ? line : ` ${line}`).join('\n');
}

export async function scaffoldDebianPackage(input: ScaffoldInput, context: ToolContext): Promise<Record<string, unknown>> {
  if (!packageNamePattern.test(input.packageName)) {
    throw failure('Package name is not a valid Debian package name.', {
      suggestedFix: 'Use lowercase letters, digits, plus, dot, and hyphen; start with a letter or digit.',
      nextActions: ['Correct packageName', 'Retry scaffolding']
    });
  }
  if (/[\r\n]/.test(input.maintainer) || input.depends.some((dependency) => /[\r\n]/.test(dependency))) {
    throw failure('Maintainer and dependencies must not contain newlines.', {
      suggestedFix: 'Provide single-line maintainer and dependency values.',
      nextActions: ['Correct the scaffold input']
    });
  }
  const sourceDir = resolveWorkspacePath(context.workspaceRoot, input.sourceDir);
  await ensureDirectory(sourceDir);
  const debianDir = path.join(sourceDir, 'debian');
  const controlPath = path.join(debianDir, 'control');
  const maintainerName = input.maintainer.match(/^\s*([^<]+?)\s*(?:<([^>]+)>\s*)?$/)?.[1]?.trim() || input.maintainer;
  const maintainerEmail = input.maintainer.match(/<([^>]+)>/)?.[1] || 'unknown@example.com';

  if (!process.env.UBUNTU_DEB_DISABLE_DH_MAKE && !(await fileExists(controlPath))) {
    try {
      const result = await runCommand(
        'dh_make',
        ['--native', '-s', '-y', '-p', `${input.packageName}_${input.version}`],
        {
          cwd: sourceDir,
          env: { DEBFULLNAME: maintainerName, DEBEMAIL: maintainerEmail },
          timeoutMs: 30000,
          signal: context.signal
        }
      );
      if (result.exitCode !== 0 && !result.cancelled) {
        throw new Error(combinedLog(result) || `dh_make exited with ${result.exitCode}`);
      }
    } catch (error) {
      if (context.signal?.aborted) {
        throw failure('Scaffolding was cancelled.', { suggestedFix: 'Retry scaffolding when ready.' });
      }
    }
  }

  const depends = [...input.depends, '${misc:Depends}'].join(', ');
  const control = `Source: ${input.packageName}\nSection: misc\nPriority: optional\nMaintainer: ${input.maintainer}\nBuild-Depends: debhelper-compat (= 13)\nStandards-Version: 4.6.2\n\nPackage: ${input.packageName}\nArchitecture: any\nDepends: ${depends}\nDescription: ${controlDescription(input.description)}\n`;
  const changelog = `${input.packageName} (${input.version}) unstable; urgency=medium\n\n  * Initial release.\n\n -- ${input.maintainer}  ${changelogDate()}\n`;
  const rules = '#!/usr/bin/make -f\n%:\n\tdh $@\n';
  const expectedFiles = [
    'debian/control',
    'debian/changelog',
    'debian/rules',
    'debian/copyright',
    'debian/source/format',
    'debian/tests/control',
    'debian/tests/smoke'
  ];

  await writeIfMissing(controlPath, control);
  await writeIfMissing(path.join(debianDir, 'changelog'), changelog);
  await writeIfMissing(path.join(debianDir, 'rules'), rules, 0o755);
  await writeIfMissing(path.join(debianDir, 'copyright'), copyrightText(input.packageName, input.maintainer));
  await writeIfMissing(path.join(debianDir, 'source', 'format'), '3.0 (native)\n');
  await writeIfMissing(
    path.join(debianDir, 'tests', 'control'),
    'Test-Command: smoke\nFeatures: test-name=smoke\n'
  );
  await writeIfMissing(path.join(debianDir, 'tests', 'smoke'), '#!/bin/sh\nexit 0\n', 0o755);
  await fs.chmod(path.join(debianDir, 'rules'), 0o755);
  await fs.chmod(path.join(debianDir, 'tests', 'smoke'), 0o755);

  const generatedFiles: string[] = [];
  for (const relative of expectedFiles) {
    if (await fileExists(path.join(sourceDir, relative))) {
      generatedFiles.push(relative);
    }
  }
  return { debianDir, generatedFiles };
}

export async function buildDeb(input: BuildInput, context: ToolContext): Promise<Record<string, unknown>> {
  const sourceDir = resolveWorkspacePath(context.workspaceRoot, input.sourceDir);
  const outputDir = resolveWorkspacePath(context.workspaceRoot, input.outputDir);
  const parentDir = path.dirname(sourceDir);
  await assertFile(path.join(sourceDir, 'debian', 'control'), 'debian/control');
  await ensureDirectory(outputDir);
  const staticInspection = await requireValidDebianSource(sourceDir);
  const parentSnapshot = await snapshotDirectory(parentDir);
  const outputSnapshot = await snapshotDirectory(outputDir);
  const allowNetwork = input.allowNetwork ?? context.allowNetwork;
  const isolated = await commandWithNetworkIsolation('dpkg-buildpackage', ['-us', '-uc', '-b'], allowNetwork, sourceDir);
  const sourceDateEpoch = await sourceDateEpochFromChangelog(sourceDir);
  const existingBuildOptions = process.env.DEB_BUILD_OPTIONS?.split(/\s+/).filter(Boolean) ?? [];
  const buildEnvironment = {
    ...isolated.env,
    ...(sourceDateEpoch ? { SOURCE_DATE_EPOCH: sourceDateEpoch } : {}),
    DEB_BUILD_OPTIONS: [...new Set([...existingBuildOptions, 'reproducible'])].join(' ')
  };
  const result = await runCommand(isolated.command, isolated.args, {
    cwd: sourceDir,
    env: buildEnvironment,
    timeoutMs: 10 * 60 * 1000,
    signal: context.signal
  });
  const log = combinedLog(result);
  if (result.exitCode !== 0 || result.timedOut || result.cancelled) {
    const diagnosis = diagnoseFailure(log, 'build');
    throw failure(result.cancelled ? 'Build was cancelled.' : 'dpkg-buildpackage failed.', {
      logExcerpt: log,
      suggestedFix: diagnosis.suggestedFix,
      nextActions: diagnosis.nextActions
    });
  }

  let changesPath = (await latestFileWithExtension(parentDir, '.changes', parentSnapshot)) ?? (await latestFileWithExtension(outputDir, '.changes', outputSnapshot));
  if (!changesPath) {
    throw failure('Build completed but no new or updated .changes file was produced.', {
      logExcerpt: log,
      suggestedFix: 'Check debian/rules and remove stale build outputs before retrying.',
      nextActions: ['Inspect the build log', 'Clean stale artifacts', 'Retry build_deb']
    });
  }
  const listed = await readChangesArtifacts(changesPath);
  const hasManifest = listed.files.length > 0;
  let debPath = hasManifest
    ? listed.debPath
    : (await latestFileWithExtension(parentDir, '.deb', parentSnapshot)) ?? (await latestFileWithExtension(outputDir, '.deb', outputSnapshot));
  let buildinfoPath = hasManifest
    ? listed.buildinfoPath
    : (await latestFileWithExtension(parentDir, '.buildinfo', parentSnapshot)) ?? (await latestFileWithExtension(outputDir, '.buildinfo', outputSnapshot));
  if (!debPath) {
    throw failure('Build completed but no .deb file was produced.', {
      logExcerpt: log,
      suggestedFix: 'Check debian/rules and the package build output.',
      nextActions: ['Inspect the build log', 'Correct debian/rules', 'Retry build_deb']
    });
  }
  await assertFile(debPath, 'built .deb file');
  if (buildinfoPath) {
    await assertFile(buildinfoPath, 'built .buildinfo file');
  }
  const sha256 = await artifactHashes({ deb: debPath, changes: changesPath, buildinfo: buildinfoPath });
  const actualByPath = new Map<string, string>([
    [debPath, sha256.deb],
    [changesPath, sha256.changes],
    ...(buildinfoPath ? [[buildinfoPath, sha256.buildinfo] as const] : [])
  ]);
  for (const artifact of listed.files) {
    const actual = actualByPath.get(artifact.path);
    if (actual && actual !== artifact.sha256) {
      throw failure('A build artifact does not match the .changes SHA-256 manifest.', {
        logExcerpt: log,
        suggestedFix: 'Rebuild from a clean output directory and verify the package toolchain.',
        nextActions: ['Inspect artifact timestamps and hashes', 'Clean stale artifacts', 'Retry build_deb']
      });
    }
  }
  if (path.resolve(outputDir) !== path.resolve(parentDir)) {
    const targetDeb = path.join(outputDir, path.basename(debPath));
    const targetChanges = path.join(outputDir, path.basename(changesPath));
    if (path.resolve(targetDeb) !== path.resolve(debPath)) {
      await fs.copyFile(debPath, targetDeb);
    }
    if (path.resolve(targetChanges) !== path.resolve(changesPath)) {
      await fs.copyFile(changesPath, targetChanges);
    }
    if (buildinfoPath) {
      const targetBuildinfo = path.join(outputDir, path.basename(buildinfoPath));
      if (path.resolve(targetBuildinfo) !== path.resolve(buildinfoPath)) {
        await fs.copyFile(buildinfoPath, targetBuildinfo);
      }
      buildinfoPath = targetBuildinfo;
    }
    debPath = targetDeb;
    changesPath = targetChanges;
  }
  return { debPath, changesPath, buildinfoPath, sha256, sourceDateEpoch, buildLog: log, staticInspection };
}

export async function lintDeb(input: LintInput, context: ToolContext): Promise<Record<string, unknown>> {
  const changesPath = resolveWorkspacePath(context.workspaceRoot, input.changesPath);
  await assertFile(changesPath, '.changes file');
  const args = ['--info', '--display-info'];
  if (input.pedantic) {
    args.push('--pedantic');
  }
  const changesContent = await fs.readFile(changesPath, 'utf8');
  if (/^Distribution:\s*unstable\s*$/m.test(changesContent)) {
    args.push('--profile', 'debian');
  }
  args.push(changesPath);
  const isolated = await commandWithNetworkIsolation('lintian', args, input.allowNetwork ?? context.allowNetwork, context.workspaceRoot);
  const result = await runCommand(isolated.command, isolated.args, {
    cwd: context.workspaceRoot,
    env: isolated.env,
    timeoutMs: 5 * 60 * 1000,
    signal: context.signal
  });
  const fullOutput = [result.stdout, result.stderr].filter(Boolean).join('\n');
  const rawOutput = fullOutput.slice(-12000);
  const tags = parseLintianOutput(fullOutput);
  const passed = !tags.some((tag) => tag.severity === 'E') && result.exitCode === 0;
  if (result.exitCode !== 0 && !tags.some((tag) => tag.severity === 'E')) {
    const diagnosis = diagnoseFailure(fullOutput, 'lint');
    throw failure('lintian failed without producing an error tag.', {
      logExcerpt: rawOutput,
      suggestedFix: diagnosis.suggestedFix,
      nextActions: diagnosis.nextActions
    });
  }
  const output: Record<string, unknown> = { passed, tags, rawOutput };
  if (!passed) {
    output.diagnosis = diagnoseFailure(fullOutput, 'lint');
  }
  return output;
}

async function packageNameFromDeb(debPath: string): Promise<string> {
  try {
    const result = await runCommand('dpkg-deb', ['-f', debPath, 'Package'], {
      cwd: path.dirname(debPath),
      timeoutMs: 30000
    });
    if (result.exitCode === 0 && result.stdout.trim()) {
      return result.stdout.trim().split(/\r?\n/)[0];
    }
  } catch {
  }
  return path.basename(debPath).split('_')[0] || 'unknown';
}

function aptProgressHandler(
  packageName: string,
  schedule: (event: ProgressEvent) => void
): (line: string) => void {
  return (line: string) => {
    const parsed = parsePmstatus(line);
    if (!parsed) {
      return;
    }
    const stage = stageForAction(parsed.action);
    const reportedPercent = stage.percent > 0 ? stage.percent : parsed.percent;
    schedule({
      percent: Math.min(reportedPercent, 90),
      stage: reportedPercent >= 100 ? 'Verifying' : stage.stage,
      message: `${parsed.packageName}: ${parsed.action}`,
      packageName: parsed.packageName || packageName,
      source: 'apt'
    });
  };
}

function dpkgProgressHandler(schedule: (event: ProgressEvent) => void): (line: string) => void {
  return (line: string) => {
    const parsed = parseDpkgProgress(line);
    if (!parsed) {
      return;
    }
    schedule({ ...parsed, message: line, source: 'dpkg' });
  };
}

export async function installDeb(input: InstallInput, context: ToolContext, services: ToolServices): Promise<Record<string, unknown>> {
  const debPath = resolveWorkspacePath(context.workspaceRoot, input.debPath);
  await assertFile(debPath, '.deb file');
  const packageName = await packageNameFromDeb(debPath);
  services.elevation.consume({
    token: input.confirmToken,
    operation: 'install',
    target: debPath,
    workspaceRoot: context.workspaceRoot
  });
  const collector = createProgressCollector(context.emitProgress);
  let progressChain = Promise.resolve();
  const schedule = (event: ProgressEvent): void => {
    progressChain = progressChain.then(() => collector.push(event));
  };
  await collector.push({ percent: 0, stage: 'Preparing', message: 'Starting installation', packageName, source: 'system' });
  await collector.push({ percent: 20, stage: 'Preparing', message: 'APT installation started', packageName, source: 'system' });
  await collector.push({ percent: 40, stage: 'Unpacking', message: 'Preparing the APT unpacking phase', packageName, source: 'system' });
  const aptHandler = aptProgressHandler(packageName, schedule);
  const dpkgHandler = dpkgProgressHandler(schedule);
  const progressHandler = (line: string): void => {
    aptHandler(line);
    dpkgHandler(line);
  };
  const result = await runCommand('sudo', ['-n', 'apt-get', 'install', '-y', '-o', 'APT::Status-Fd=2', debPath], {
    cwd: context.workspaceRoot,
    timeoutMs: 10 * 60 * 1000,
    signal: context.signal,
    onStderrLine: progressHandler,
    onStdoutLine: progressHandler
  });
  await progressChain;
  const log = combinedLog(result);
  if (result.exitCode !== 0 || result.timedOut || result.cancelled) {
    const diagnosis = diagnoseFailure(log, 'install');
    throw failure(result.cancelled ? 'Installation was cancelled.' : 'Package installation failed.', {
      logExcerpt: log,
      suggestedFix: diagnosis.suggestedFix,
      nextActions: diagnosis.nextActions
    });
  }
  await collector.push({ percent: 80, stage: 'Configuring', message: 'Completing the APT configuration phase', packageName, source: 'system' });
  await collector.push({ percent: 100, stage: 'Installed', message: `${packageName} installed`, packageName, source: 'system' });
  return {
    installed: true,
    packageName,
    finalPercent: 100,
    installLog: log,
    progressEvents: collector.events
  };
}

export async function uninstallDeb(input: UninstallInput, context: ToolContext, services: ToolServices): Promise<Record<string, unknown>> {
  if (!packageNamePattern.test(input.packageName)) {
    throw failure('Package name is not valid.', { suggestedFix: 'Provide a valid Debian package name.' });
  }
  services.elevation.consume({
    token: input.confirmToken,
    operation: 'uninstall',
    target: input.packageName,
    workspaceRoot: context.workspaceRoot
  });
  const collector = createProgressCollector(context.emitProgress);
  let progressChain = Promise.resolve();
  const schedule = (event: ProgressEvent): void => {
    progressChain = progressChain.then(() => collector.push(event));
  };
  await collector.push({ percent: 0, stage: 'Preparing', message: `Starting removal of ${input.packageName}`, packageName: input.packageName, source: 'system' });
  await collector.push({ percent: 20, stage: 'Preparing', message: 'APT removal started', packageName: input.packageName, source: 'system' });
  await collector.push({ percent: 40, stage: 'Removing', message: 'Removing the package with APT', packageName: input.packageName, source: 'system' });
  const aptHandler = aptProgressHandler(input.packageName, schedule);
  const dpkgHandler = dpkgProgressHandler(schedule);
  const progressHandler = (line: string): void => {
    aptHandler(line);
    dpkgHandler(line);
  };
  const result = await runCommand('sudo', ['-n', 'apt-get', 'purge', '-y', '-o', 'APT::Status-Fd=2', input.packageName], {
    cwd: context.workspaceRoot,
    timeoutMs: 10 * 60 * 1000,
    signal: context.signal,
    onStderrLine: progressHandler,
    onStdoutLine: progressHandler
  });
  await progressChain;
  const log = combinedLog(result);
  if (result.exitCode !== 0 || result.timedOut || result.cancelled) {
    const diagnosis = diagnoseFailure(log, 'install');
    throw failure(result.cancelled ? 'Package removal was cancelled.' : 'Package removal failed.', {
      logExcerpt: log,
      suggestedFix: diagnosis.suggestedFix,
      nextActions: diagnosis.nextActions
    });
  }
  const status = await runCommand('dpkg-query', ['-W', '-f=${Status}', input.packageName], {
    cwd: context.workspaceRoot,
    timeoutMs: 30000,
    signal: context.signal
  }).catch(() => undefined);
  if (status?.exitCode === 0 && /install ok installed/.test(status.stdout)) {
    throw failure('Package is still installed after the purge command.', {
      logExcerpt: log,
      suggestedFix: 'Inspect dpkg state and retry the purge with a new confirmation token.',
      nextActions: ['Run dpkg --audit', 'Request elevation again', 'Retry uninstall_deb']
    });
  }
  await collector.push({ percent: 80, stage: 'Verifying', message: 'Verifying package removal', packageName: input.packageName, source: 'system' });
  await collector.push({ percent: 100, stage: 'Removed', message: `${input.packageName} removed`, packageName: input.packageName, source: 'system' });
  return { removed: true, log, progressEvents: collector.events };
}

async function runTestScript(scriptPath: string, sourceDir: string, context: ToolContext): Promise<CommandResult> {
  const stat = await fs.stat(scriptPath);
  if ((stat.mode & 0o111) === 0) {
    throw failure(`Autopkgtest script is not executable: ${scriptPath}`, {
      suggestedFix: 'Mark the test script executable with chmod +x.',
      nextActions: ['Set the executable bit on debian/tests scripts', 'Retry run_autopkgtest']
    });
  }
  return runCommand(scriptPath, [], {
    cwd: sourceDir,
    timeoutMs: 5 * 60 * 1000,
    signal: context.signal
  });
}

function autopkgtestResult(results: CommandResult[], testName: string): Record<string, unknown> {
  const passed = results.length > 0 && results.every((result) => result.exitCode === 0 && result.stderr.trim().length === 0 && !result.timedOut && !result.cancelled);
  const exitCode = results.find((result) => result.exitCode !== 0)?.exitCode ?? (passed ? 0 : 1);
  const stdout = results.map((result) => result.stdout).filter(Boolean).join('\n');
  const stderr = results.map((result) => result.stderr).filter(Boolean).join('\n');
  const output: Record<string, unknown> = { passed, exitCode: exitCode ?? 1, stdout, stderr, testName };
  if (!passed) {
    output.diagnosis = diagnoseFailure(`${stdout}\n${stderr}`, 'test');
  }
  return output;
}

export async function runAutopkgtest(input: AutopkgtestInput, context: ToolContext): Promise<Record<string, unknown>> {
  const sourceDir = resolveWorkspacePath(context.workspaceRoot, input.sourceDir);
  await ensureDirectory(sourceDir);
  if (input.runner === 'autopkgtest') {
    const args = ['--no-built-binaries'];
    if (input.testName !== 'all') {
      args.push('--test-name', input.testName);
    }
    args.push(sourceDir, '--', input.virtServer ?? 'null');
    const result = await runCommand('autopkgtest', args, {
      cwd: sourceDir,
      timeoutMs: 15 * 60 * 1000,
      signal: context.signal
    });
    return autopkgtestResult([result], input.testName);
  }
  if (input.testName !== 'all') {
    const scriptPath = resolveWorkspacePath(sourceDir, `debian/tests/${input.testName}`);
    await assertFile(scriptPath, 'autopkgtest script');
    const result = await runTestScript(scriptPath, sourceDir, context);
    return autopkgtestResult([result], input.testName);
  }
  const testsDir = path.join(sourceDir, 'debian', 'tests');
  const entries = await fs.readdir(testsDir, { withFileTypes: true }).catch(() => []);
  const scripts = entries
    .filter((entry) => entry.isFile() && entry.name !== 'control' && !entry.name.startsWith('.'))
    .map((entry) => path.join(testsDir, entry.name))
    .sort();
  if (scripts.length === 0) {
    throw failure('No autopkgtest scripts were found in debian/tests.', {
      suggestedFix: 'Add at least one executable test and a debian/tests/control entry.',
      nextActions: ['Create debian/tests/control', 'Add an executable test script', 'Retry run_autopkgtest']
    });
  }
  const results: CommandResult[] = [];
  for (const script of scripts) {
    results.push(await runTestScript(script, sourceDir, context));
    if (context.signal?.aborted) {
      break;
    }
  }
  return autopkgtestResult(results, 'all');
}

export async function piupartsValidate(input: PiupartsInput, context: ToolContext, services: ToolServices): Promise<Record<string, unknown>> {
  const debPath = resolveWorkspacePath(context.workspaceRoot, input.debPath);
  const basetgz = resolveWorkspacePath(context.workspaceRoot, input.basetgz);
  await assertFile(debPath, '.deb file');
  await assertFile(basetgz, 'piuparts base tarball');
  services.elevation.consume({
    token: input.confirmToken,
    operation: 'piuparts',
    target: debPath,
    basetgz,
    workspaceRoot: context.workspaceRoot
  });
  const result = await runCommand('sudo', ['-n', 'piuparts', '--log-level', 'info', '--keep-sources-list', '--basetgz', basetgz, debPath], {
    cwd: context.workspaceRoot,
    timeoutMs: 15 * 60 * 1000,
    signal: context.signal
  });
  const log = combinedLog(result);
  const passed = parsePiupartsResult(log, result.exitCode) && !result.timedOut && !result.cancelled;
  const output: Record<string, unknown> = { passed, logExcerpt: log.slice(-12000) };
  if (!passed) {
    output.diagnosis = diagnoseFailure(log, 'install');
  }
  return output;
}

export async function requestElevation(input: ElevationInput, context: ToolContext, services: ToolServices): Promise<Record<string, unknown>> {
  if (isPlatformElevationOperation(input.operation)) {
    return requestPlatformElevation({ operation: input.operation, target: input.target, context: input.context }, context.workspaceRoot, services.elevation);
  }
  let target = input.target;
  let basetgz: string | undefined;
  if (input.operation === 'uninstall') {
    if (!packageNamePattern.test(input.target)) {
      throw failure('A valid package name is required for uninstall elevation.', {
        suggestedFix: 'Provide the exact package name to purge.',
        nextActions: ['Correct the package name', 'Request elevation again']
      });
    }
  } else {
    target = resolveWorkspacePath(context.workspaceRoot, input.target);
    await assertFile(target, input.operation === 'install' ? '.deb file' : 'piuparts input');
    if (input.operation === 'piuparts') {
      if (!input.basetgz) {
        throw failure('A base tarball is required for piuparts elevation.', {
          suggestedFix: 'Provide basetgz so the token is bound to the exact piuparts command.',
          nextActions: ['Request elevation with basetgz']
        });
      }
      basetgz = resolveWorkspacePath(context.workspaceRoot, input.basetgz);
      await assertFile(basetgz, 'piuparts base tarball');
    }
  }
  const issued = services.elevation.request({
    operation: input.operation,
    target,
    basetgz,
    workspaceRoot: context.workspaceRoot
  });
  return {
    confirmationToken: issued.token,
    expiresAt: issued.expiresAt,
    operation: input.operation,
    target,
    basetgz,
    command: elevationCommand(input.operation, target, basetgz),
    reason: input.reason
  };
}

export async function validatePackage(input: ValidationInput, context: ToolContext, services: ToolServices): Promise<Record<string, unknown>> {
  const gates: GateResult[] = [];
  const sourceDir = resolveWorkspacePath(context.workspaceRoot, input.sourceDir);
  const outputDir = resolveWorkspacePath(context.workspaceRoot, input.outputDir);
  const basetgz = resolveWorkspacePath(context.workspaceRoot, input.basetgz);
  const inspection = await inspectDebianSource(sourceDir);
  gates.push({
    gate: 'static-inspection',
    passed: inspection.passed,
    details: inspection,
    diagnosis: inspection.passed ? undefined : toErrorContract(failure('Static Debian packaging inspection failed.', {
      logExcerpt: inspection.errors.join('\n'),
      suggestedFix: 'Correct debian/control and debian/changelog.',
      nextActions: ['Add all required fields', 'Retry validate_package']
    }))
  });
  if (!inspection.passed) {
    return { ready: false, gates };
  }

  let build: Record<string, unknown>;
  try {
    build = await buildDeb({ sourceDir, outputDir, allowNetwork: input.allowNetwork }, context);
    gates.push({ gate: 'build', passed: true, details: { debPath: build.debPath, changesPath: build.changesPath } });
  } catch (error) {
    gates.push({ gate: 'build', passed: false, diagnosis: toErrorContract(error) });
    return { ready: false, gates };
  }

  let lint: Record<string, unknown>;
  try {
    lint = await lintDeb({ changesPath: String(build.changesPath), pedantic: input.pedantic, allowNetwork: input.allowNetwork }, context);
    gates.push({ gate: 'lintian', passed: Boolean(lint.passed), details: { tags: lint.tags }, diagnosis: lint.passed ? undefined : toErrorContract(failure('Lintian reported errors.', { logExcerpt: String(lint.rawOutput), suggestedFix: 'Fix all E tags before proceeding.', nextActions: ['Review lint tags', 'Rerun lint_deb'] })) });
    if (!lint.passed) {
      return { ready: false, gates, debPath: build.debPath, changesPath: build.changesPath };
    }
  } catch (error) {
    gates.push({ gate: 'lintian', passed: false, diagnosis: toErrorContract(error) });
    return { ready: false, gates, debPath: build.debPath, changesPath: build.changesPath };
  }

  if (!input.confirmToken) {
    gates.push({
      gate: 'piuparts',
      passed: false,
      skipped: true,
      details: { confirmationRequired: true, operation: 'piuparts', target: build.debPath, basetgz },
      diagnosis: toErrorContract(failure('Piuparts requires IDE confirmation.', {
        suggestedFix: 'Call request_elevation for piuparts and retry validate_package with the token.',
        nextActions: ['Request elevation', 'Allow the operation in the IDE', 'Retry validate_package']
      }))
    });
    return { ready: false, gates, debPath: build.debPath, changesPath: build.changesPath };
  }
  try {
    const piuparts = await piupartsValidate({ debPath: String(build.debPath), basetgz, confirmToken: input.confirmToken }, context, services);
    gates.push({ gate: 'piuparts', passed: Boolean(piuparts.passed), details: { logExcerpt: piuparts.logExcerpt }, diagnosis: piuparts.passed ? undefined : toErrorContract(failure('Piuparts validation failed.', { logExcerpt: String(piuparts.logExcerpt), suggestedFix: 'Correct install, upgrade, and purge behavior.', nextActions: ['Inspect piuparts log', 'Fix maintainer scripts', 'Retry validate_package'] })) });
    if (!piuparts.passed) {
      return { ready: false, gates, debPath: build.debPath, changesPath: build.changesPath };
    }
  } catch (error) {
    gates.push({ gate: 'piuparts', passed: false, diagnosis: toErrorContract(error) });
    return { ready: false, gates, debPath: build.debPath, changesPath: build.changesPath };
  }

  let autopkgtest: Record<string, unknown>;
  try {
    autopkgtest = await runAutopkgtest({ sourceDir, testName: input.testName, runner: input.runner, virtServer: input.virtServer }, context);
  } catch (error) {
    gates.push({ gate: 'autopkgtest', passed: false, diagnosis: toErrorContract(error) });
    return { ready: false, gates, debPath: build.debPath, changesPath: build.changesPath };
  }
  gates.push({ gate: 'autopkgtest', passed: Boolean(autopkgtest.passed), details: { exitCode: autopkgtest.exitCode, stderr: autopkgtest.stderr }, diagnosis: autopkgtest.passed ? undefined : toErrorContract(failure('Autopkgtest contract failed.', { logExcerpt: `${autopkgtest.stdout}\n${autopkgtest.stderr}`, suggestedFix: 'Make tests exit 0 with empty stderr.', nextActions: ['Inspect debian/tests', 'Correct the failing test', 'Retry validate_package'] })) });
  if (!autopkgtest.passed) {
    return { ready: false, gates, debPath: build.debPath, changesPath: build.changesPath };
  }

  if (input.installSmokeTest) {
    if (!input.installConfirmToken || !input.uninstallConfirmToken) {
      gates.push({
        gate: 'install-smoke-test',
        passed: false,
        skipped: true,
        details: { confirmationRequired: true, operations: ['install', 'uninstall'] },
        diagnosis: toErrorContract(failure('Install smoke test requires separate install and uninstall confirmation tokens.', {
          suggestedFix: 'Request both elevation tokens and retry validate_package.',
          nextActions: ['Request install elevation', 'Request uninstall elevation', 'Retry validate_package']
        }))
      });
      return { ready: false, gates, debPath: build.debPath, changesPath: build.changesPath };
    }
    try {
      await installDeb({ debPath: String(build.debPath), confirmToken: input.installConfirmToken }, context, services);
      await uninstallDeb({ packageName: String(inspection.packageName), confirmToken: input.uninstallConfirmToken }, context, services);
      gates.push({ gate: 'install-smoke-test', passed: true });
    } catch (error) {
      gates.push({ gate: 'install-smoke-test', passed: false, diagnosis: toErrorContract(error) });
      return { ready: false, gates, debPath: build.debPath, changesPath: build.changesPath };
    }
  }

  return { ready: true, gates, debPath: build.debPath, changesPath: build.changesPath };
}

export async function executeDiagnoseFailure(log: string, tool: 'build' | 'lint' | 'install' | 'test'): Promise<Record<string, unknown>> {
  return diagnoseFailure(log, tool);
}

export { thrownDiagnosis };
