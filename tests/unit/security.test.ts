import { describe, expect, it } from 'vitest';
import { AuditLog } from '../../src/server/audit.js';
import { OperationLimiter } from '../../src/server/limiter.js';
import { runCommand, safeEnvironment } from '../../src/server/process.js';

describe('secret-safe execution', () => {
  it('filters sensitive environment keys while preserving required values', () => {
    const environment = safeEnvironment({
      PATH: '/usr/bin',
      DEB_TEST_SECRET: 'dummy-secret',
      GH_TOKEN: 'dummy-token',
      NORMAL_VALUE: 'visible'
    });
    expect(environment.PATH).toBe('/usr/bin');
    expect(environment.NORMAL_VALUE).toBe('visible');
    expect(environment.DEB_TEST_SECRET).toBeUndefined();
    expect(environment.GH_TOKEN).toBeUndefined();
  });

  it('escalates a timeout when a child ignores SIGTERM', async () => {
    const result = await runCommand(
      process.execPath,
      ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'],
      { cwd: process.cwd(), timeoutMs: 500 }
    );
    expect(result.timedOut).toBe(true);
    expect(result.cancelled).toBe(false);
  }, 10000);

  it('does not pass sensitive values to child processes', async () => {
    const result = await runCommand(
      process.execPath,
      ['-e', 'console.log(process.env.DEB_TEST_SECRET ?? "filtered")'],
      { cwd: process.cwd(), env: { DEB_TEST_SECRET: 'dummy-secret' } }
    );
    expect(result.stdout.trim()).toBe('filtered');
  });
});

describe('audit log', () => {
  it('bounds events and stores no arguments or tokens', () => {
    const audit = new AuditLog(2, () => new Date('2026-01-01T00:00:00Z'));
    audit.record({ tool: 'install_deb', status: 'success', durationMs: 1 });
    audit.record({ tool: 'build_deb', status: 'error', durationMs: 2 });
    audit.record({ tool: 'lint_deb', status: 'success', durationMs: 3 });
    const events = audit.list();
    expect(events).toHaveLength(2);
    expect(events[0].tool).toBe('build_deb');
    expect(JSON.stringify(events)).not.toMatch(/token|secret|argument/i);
    expect(audit.list(0)).toEqual([]);
  });
});

describe('operation limiter', () => {
  it('rejects excess concurrency and releases capacity', async () => {
    const limiter = new OperationLimiter(1, 1);
    let release: (() => void) | undefined;
    const first = limiter.run(false, () => new Promise<void>((resolve) => {
      release = resolve;
    }));
    await expect(limiter.run(false, async () => 'second')).rejects.toThrow(/Too many concurrent/);
    release?.();
    await first;
    await expect(limiter.run(false, async () => 'available')).resolves.toBe('available');
  });
});
