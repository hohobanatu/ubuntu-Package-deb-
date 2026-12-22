import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { artifactHashes, readChangesArtifacts, sha256File, sourceDateEpochFromChangelog } from '../../src/server/integrity.js';

let workspace = '';

beforeEach(async () => {
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'deb-integrity-'));
});

afterEach(async () => {
  await fs.rm(workspace, { recursive: true, force: true });
});

describe('artifact integrity', () => {
  it('computes SHA-256 hashes', async () => {
    const file = path.join(workspace, 'artifact.deb');
    await fs.writeFile(file, 'abc');
    await expect(sha256File(file)).resolves.toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    await expect(artifactHashes({ deb: file, changes: undefined })).resolves.toEqual({
      deb: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    });
  });

  it('reads artifact paths and hashes from a changes manifest', async () => {
    const debPath = path.join(workspace, 'hello.deb');
    await fs.writeFile(debPath, 'abc');
    const changesPath = path.join(workspace, 'hello.changes');
    await fs.writeFile(changesPath, `Format: 1.8\nChecksums-Sha256:\n ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad 3 hello.deb\nFiles:\n md5 3 misc optional hello.deb\n`);
    const listed = await readChangesArtifacts(changesPath);
    expect(listed.debPath).toBe(debPath);
    expect(listed.files).toEqual([{ path: debPath, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }]);
  });

  it('derives SOURCE_DATE_EPOCH from the changelog', async () => {
    await fs.mkdir(path.join(workspace, 'debian'), { recursive: true });
    await fs.writeFile(
      path.join(workspace, 'debian', 'changelog'),
      'hello (1.0) unstable; urgency=medium\n\n  * Initial release.\n\n -- Example <example@example.com>  Thu, 01 Jan 2026 00:00:00 +0000\n'
    );
    await expect(sourceDateEpochFromChangelog(workspace)).resolves.toBe('1767225600');
  });
});
