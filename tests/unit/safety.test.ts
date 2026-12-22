import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { failure, toolFailure } from '../../src/shared/errors.js';
import { ElevationManager, elevationCommand } from '../../src/server/elevation.js';
import { resolveWorkspacePath } from '../../src/server/paths.js';

describe('workspace path safety', () => {
  it('accepts workspace-relative and absolute paths inside the root', () => {
    const root = path.resolve('/workspace/example');
    expect(resolveWorkspacePath(root, 'pkg')).toBe(path.join(root, 'pkg'));
    expect(resolveWorkspacePath(root, path.join(root, 'pkg'))).toBe(path.join(root, 'pkg'));
  });

  it('rejects traversal and paths outside the root', () => {
    const root = path.resolve('/workspace/example');
    expect(() => resolveWorkspacePath(root, '../outside')).toThrow(/traversal|escapes/);
    expect(() => resolveWorkspacePath(root, '/tmp/outside')).toThrow(/escapes/);
    expect(() => resolveWorkspacePath(root, 'pkg/../../outside')).toThrow(/traversal/);
  });

  it('rejects line breaks in paths', () => {
    const root = path.resolve('/workspace/example');
    expect(() => resolveWorkspacePath(root, 'pkg/bad\nname')).toThrow(/line break/);
  });

  it('shell-quotes approval commands without changing safe paths', () => {
    expect(elevationCommand('install', '/workspace/a.deb')).toBe('sudo -n apt-get install -y -o APT::Status-Fd=2 /workspace/a.deb');
    expect(elevationCommand('install', '/workspace/a b.deb')).toBe("sudo -n apt-get install -y -o APT::Status-Fd=2 '/workspace/a b.deb'");
    expect(elevationCommand('install', "/workspace/a'b.deb")).toContain(`'"'"'`);
  });

  it('rejects symlink escapes', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'deb-path-root-'));
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'deb-path-outside-'));
    try {
      await fs.symlink(outside, path.join(root, 'link'), 'dir');
      expect(() => resolveWorkspacePath(root, 'link/file')).toThrow(/escapes/);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
});

describe('elevation tokens', () => {
  it('binds tokens to operation and target and makes them single-use', () => {
    const manager = new ElevationManager();
    const issued = manager.request({ operation: 'install', target: '/workspace/a.deb', workspaceRoot: '/workspace' });
    manager.consume({
      token: issued.token,
      operation: 'install',
      target: '/workspace/a.deb',
      workspaceRoot: '/workspace'
    });
    expect(() => manager.consume({
      token: issued.token,
      operation: 'install',
      target: '/workspace/a.deb',
      workspaceRoot: '/workspace'
    })).toThrow(/unknown|used/);
  });

  it('rejects mismatched and expired tokens', () => {
    let now = 1000;
    const manager = new ElevationManager(() => now, 500);
    const issued = manager.request({ operation: 'uninstall', target: 'hello', workspaceRoot: '/workspace' });
    expect(() => manager.consume({
      token: issued.token,
      operation: 'install',
      target: 'hello',
      workspaceRoot: '/workspace'
    })).toThrow(/does not match/);
    now += 501;
    expect(() => manager.consume({
      token: issued.token,
      operation: 'uninstall',
      target: 'hello',
      workspaceRoot: '/workspace'
    })).toThrow(/expired|used/);
  });
});

describe('error contract', () => {
  it('formats failures with actionable fields', () => {
    const result = toolFailure(failure('Build failed', {
      logExcerpt: 'compiler output',
      suggestedFix: 'Fix the control file',
      nextActions: ['Edit debian/control', 'Retry build']
    }));
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: 'Build failed',
      log_excerpt: 'compiler output',
      suggested_fix: 'Fix the control file',
      next_actions: ['Edit debian/control', 'Retry build']
    });
  });
});
