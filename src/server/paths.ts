import path from 'node:path';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import { failure } from '../shared/errors.js';

function realPathWithMissing(inputPath: string): string {
  const missing: string[] = [];
  let current = inputPath;
  while (true) {
    try {
      const real = fsSync.realpathSync(current);
      return path.join(real, ...missing);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return inputPath;
      }
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}

function escapesRoot(root: string, resolved: string): boolean {
  const relative = path.relative(root, resolved);
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

function pathEscapeFailure(inputPath: string) {
  return failure('Path escapes the workspace root.', {
    logExcerpt: inputPath,
    suggestedFix: 'Choose a path below the configured workspace root.',
    nextActions: ['Update the workspace root setting', 'Retry with a workspace-relative path']
  });
}

export function resolveWorkspacePath(workspaceRoot: string, inputPath: string): string {
  if (typeof inputPath !== 'string' || inputPath.trim().length === 0) {
    throw failure('A non-empty workspace path is required.', {
      suggestedFix: 'Provide a path relative to the configured workspace root.',
      nextActions: ['Set the workspace root in the IDE settings', 'Retry with a valid path']
    });
  }
  if (inputPath.includes('\0')) {
    throw failure('Path contains a null byte.', {
      suggestedFix: 'Remove the null byte and retry.',
      nextActions: ['Provide a plain filesystem path']
    });
  }
  if (inputPath.split(/[\\/]/).includes('..')) {
    throw failure('Path traversal segments are not allowed.', {
      logExcerpt: inputPath,
      suggestedFix: 'Use a path inside the workspace without .. segments.',
      nextActions: ['Choose a path below the workspace root']
    });
  }
  const root = path.resolve(workspaceRoot);
  const resolved = path.isAbsolute(inputPath) ? path.resolve(inputPath) : path.resolve(root, inputPath);
  if (escapesRoot(root, resolved)) {
    throw pathEscapeFailure(inputPath);
  }
  const realRoot = realPathWithMissing(root);
  const realResolved = realPathWithMissing(resolved);
  if (escapesRoot(realRoot, realResolved)) {
    throw pathEscapeFailure(inputPath);
  }
  return resolved;
}

export async function ensureDirectory(directory: string): Promise<void> {
  try {
    await fs.mkdir(directory, { recursive: true });
  } catch (error) {
    throw failure(`Unable to create directory ${directory}.`, {
      logExcerpt: error instanceof Error ? error.message : String(error),
      suggestedFix: 'Check directory permissions and available disk space.',
      nextActions: ['Correct the directory permissions', 'Retry scaffolding']
    });
  }
}

export async function assertFile(filePath: string, label: string): Promise<void> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      throw new Error('not a regular file');
    }
  } catch (error) {
    throw failure(`${label} does not exist or is not a regular file: ${filePath}`, {
      logExcerpt: error instanceof Error ? error.message : String(error),
      suggestedFix: `Provide an existing ${label}.`,
      nextActions: [`Create or select the ${label}`, 'Retry the tool']
    });
  }
}

export async function latestFileWithExtension(directory: string, extension: string): Promise<string | undefined> {
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const candidates = await Promise.all(
      entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(extension))
        .map(async (entry) => {
          const filePath = path.join(directory, entry.name);
          const stat = await fs.stat(filePath);
          return { filePath, mtimeMs: stat.mtimeMs };
        })
    );
    candidates.sort((left, right) => right.mtimeMs - left.mtimeMs);
    return candidates[0]?.filePath;
  } catch {
    return undefined;
  }
}
