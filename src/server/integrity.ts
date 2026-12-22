import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export async function sha256File(filePath: string): Promise<string> {
  const content = await fs.readFile(filePath);
  return createHash('sha256').update(content).digest('hex');
}

export async function artifactHashes(paths: Record<string, string | undefined>): Promise<Record<string, string>> {
  const entries = await Promise.all(
    Object.entries(paths)
      .filter((entry): entry is [string, string] => Boolean(entry[1]))
      .map(async ([name, filePath]) => [name, await sha256File(filePath)] as const)
  );
  return Object.fromEntries(entries);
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
