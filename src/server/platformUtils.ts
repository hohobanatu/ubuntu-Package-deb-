import fs from 'node:fs/promises';
import path from 'node:path';
import { failure } from '../shared/errors.js';
import type { ProgressEvent, ToolContext } from '../shared/types.js';
import { createProgressCollector } from './parsers.js';
import { commandExcerpt } from './process.js';
import type { CommandResult } from '../shared/types.js';

export const appNamePattern = /^[A-Za-z0-9][A-Za-z0-9+.-]*$/;
export const androidPackagePattern = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function assertDirectory(directory: string, label: string): Promise<void> {
  try {
    const stat = await fs.stat(directory);
    if (!stat.isDirectory()) {
      throw new Error('not a directory');
    }
  } catch (error) {
    throw failure(`${label} does not exist or is not a directory: ${directory}`, {
      logExcerpt: error instanceof Error ? error.message : String(error),
      suggestedFix: `Provide an existing ${label}.`,
      nextActions: [`Create or select the ${label}`, 'Retry the tool']
    });
  }
}

export async function writeIfMissing(filePath: string, content: string, mode?: number): Promise<boolean> {
  try {
    await fs.access(filePath);
    return false;
  } catch {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, { mode });
    return true;
  }
}

export function xmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

export function javaString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
}

export function desktopValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\r?\n/g, ' ').replace(/"/g, '\\"');
}

export function combinedLog(result: CommandResult): string {
  return commandExcerpt(result);
}

export function commandFailure(
  message: string,
  result: CommandResult,
  suggestedFix: string,
  nextActions: string[] = []
): ReturnType<typeof failure> {
  return failure(message, {
    logExcerpt: combinedLog(result),
    suggestedFix,
    nextActions
  });
}

export interface PlatformProgress {
  collector: ReturnType<typeof createProgressCollector>;
  push: (percent: number, stage: string, message: string) => Promise<void>;
  flush: () => Promise<void>;
}

export function createPlatformProgress(
  context: ToolContext,
  source: ProgressEvent['source'],
  packageName?: string
): PlatformProgress {
  const collector = createProgressCollector(context.emitProgress);
  let chain = Promise.resolve();
  const push = (percent: number, stage: string, message: string): Promise<void> => {
    chain = chain.then(() => collector.push({ percent, stage, message, packageName, source }));
    return chain;
  };
  return { collector, push, flush: () => chain };
}

export async function findFilesWithExtension(root: string, extension: string, maxDepth = 8): Promise<string[]> {
  const found: string[] = [];
  const visit = async (directory: string, depth: number): Promise<void> => {
    if (depth > maxDepth) {
      return;
    }
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name === '.git') {
        continue;
      }
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(entryPath, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(extension)) {
        found.push(entryPath);
      }
    }
  };
  await visit(root, 0);
  const stats = await Promise.all(found.map(async (filePath) => ({ filePath, mtimeMs: (await fs.stat(filePath)).mtimeMs })));
  return stats.sort((left, right) => right.mtimeMs - left.mtimeMs).map((entry) => entry.filePath);
}

export function requireAppName(value: string): string {
  if (!appNamePattern.test(value)) {
    throw failure('Application name is not valid.', {
      suggestedFix: 'Use letters, digits, plus, dot, or hyphen, starting with a letter or digit.',
      nextActions: ['Correct appName', 'Retry the tool']
    });
  }
  return value;
}

export function requireAndroidPackage(value: string): string {
  if (!androidPackagePattern.test(value)) {
    throw failure('Android package name is not valid.', {
      suggestedFix: 'Use a reverse-domain package name such as com.example.hello.',
      nextActions: ['Correct packageName', 'Retry the tool']
    });
  }
  return value;
}

export function requireDarwin(): void {
  if (process.platform !== 'darwin') {
    throw failure('This operation requires macOS.', {
      suggestedFix: 'Run the macOS build or installation step on a macOS 13+ host with Xcode or Swift installed.',
      nextActions: ['Use a macOS runner', 'Do not substitute a Linux binary for a macOS app', 'Retry on macOS']
    });
  }
}
