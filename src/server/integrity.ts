import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { failure } from '../shared/errors.js';

export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

export async function artifactHashes(paths: Record<string, string | undefined>): Promise<Record<string, string>> {
  const entries = await Promise.all(
    Object.entries(paths)
      .filter((entry): entry is [string, string] => Boolean(entry[1]))
      .map(async ([name, filePath]) => [name, await sha256File(filePath)] as const)
  );
  return Object.fromEntries(entries);
}

export interface ChangesArtifacts {
  files: Array<{ path: string; sha256: string }>;
  debPath?: string;
  buildinfoPath?: string;
}

export async function readChangesArtifacts(changesPath: string): Promise<ChangesArtifacts> {
  const content = await fs.readFile(changesPath, 'utf8');
  const files: ChangesArtifacts['files'] = [];
  let inChecksums = false;
  for (const line of content.split(/\r?\n/)) {
    if (/^Checksums-Sha256:\s*$/.test(line)) {
      inChecksums = true;
      continue;
    }
    if (!inChecksums) {
      continue;
    }
    if (/^\S/.test(line)) {
      break;
    }
    if (!line.trim()) {
      continue;
    }
    const match = line.match(/^\s+([a-f0-9]{64})\s+\d+\s+(.+?)\s*$/);
    if (!match) {
      throw failure('The .changes file contains a malformed SHA-256 entry.', {
        suggestedFix: 'Rebuild the package with a current dpkg-buildpackage.',
        nextActions: ['Inspect the .changes checksum section', 'Retry build_deb']
      });
    }
    const fileName = match[2];
    if (path.isAbsolute(fileName) || path.basename(fileName) !== fileName || fileName.includes('\\')) {
      throw failure('The .changes file contains an unsafe artifact path.', {
        suggestedFix: 'Use a package build that emits artifacts beside the .changes file.',
        nextActions: ['Inspect the generated .changes file', 'Retry build_deb']
      });
    }
    files.push({ path: path.join(path.dirname(changesPath), fileName), sha256: match[1] });
  }
  return {
    files,
    debPath: files.find((entry) => entry.path.endsWith('.deb'))?.path,
    buildinfoPath: files.find((entry) => entry.path.endsWith('.buildinfo'))?.path
  };
}

export async function sourceDateEpochFromChangelog(sourceDir: string): Promise<string | undefined> {
  try {
    const changelog = await fs.readFile(path.join(sourceDir, 'debian', 'changelog'), 'utf8');
    const match = changelog.match(/\b([A-Z][a-z]{2}, \d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} [+-]\d{4})\s*$/m);
    if (!match) {
      return undefined;
    }
    const timestamp = Date.parse(match[1]);
    return Number.isFinite(timestamp) ? String(Math.floor(timestamp / 1000)) : undefined;
  } catch {
    return undefined;
  }
}
