import fs from 'node:fs/promises';
import path from 'node:path';

export interface ArtifactState {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
}

export type ArtifactSnapshot = ReadonlyMap<string, ArtifactState>;

export async function snapshotFiles(files: Iterable<string>): Promise<Map<string, ArtifactState>> {
  const snapshot = new Map<string, ArtifactState>();
  const states = await Promise.all([...files].map(async (filePath) => {
    try {
      const stat = await fs.stat(filePath);
      return { filePath, state: { mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, size: stat.size } };
    } catch {
      return undefined;
    }
  }));
  for (const entry of states) {
    if (entry) {
      snapshot.set(entry.filePath, entry.state);
    }
  }
  return snapshot;
}

export async function snapshotDirectory(directory: string): Promise<Map<string, ArtifactState>> {
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    return snapshotFiles(entries.filter((entry) => entry.isFile()).map((entry) => path.join(directory, entry.name)));
  } catch {
    return new Map();
  }
}

export function artifactChanged(snapshot: ArtifactSnapshot, filePath: string, state: ArtifactState): boolean {
  const previous = snapshot.get(filePath);
  return !previous || previous.mtimeMs !== state.mtimeMs || previous.ctimeMs !== state.ctimeMs || previous.size !== state.size;
}

export async function changedFiles(files: Iterable<string>, snapshot: ArtifactSnapshot): Promise<string[]> {
  const after = await snapshotFiles(files);
  return [...after.entries()]
    .filter(([filePath, state]) => artifactChanged(snapshot, filePath, state))
    .map(([filePath]) => filePath);
}
