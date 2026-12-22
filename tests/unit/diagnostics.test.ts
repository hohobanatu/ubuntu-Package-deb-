import { describe, expect, it } from 'vitest';
import { diagnoseFailure } from '../../src/server/diagnostics.js';

describe('diagnose_failure', () => {
  it('turns lintian errors into actionable next actions', () => {
    const diagnosis = diagnoseFailure('E: hello: missing-description (No description)', 'lint');
    expect(diagnosis.rootCause).toContain('missing-description');
    expect(diagnosis.suggestedFix.length).toBeGreaterThan(0);
    expect(diagnosis.nextActions.length).toBeGreaterThan(0);
  });

  it('recognizes missing dependencies', () => {
    const diagnosis = diagnoseFailure('dpkg: dependency problems prevent configuration of hello:\n hello depends on missing-lib; however:', 'install');
    expect(diagnosis.rootCause).toMatch(/dependency/i);
    expect(diagnosis.nextActions).toContain('Install the named dependency');
  });

  it('recognizes autopkgtest stderr contract failures', () => {
    const diagnosis = diagnoseFailure('autopkgtest: test exited with stderr output', 'test');
    expect(diagnosis.rootCause).toMatch(/autopkgtest/i);
    expect(diagnosis.suggestedFix).toMatch(/stderr/i);
  });

  it('always returns a non-empty fallback diagnosis', () => {
    const diagnosis = diagnoseFailure('unknown failure', 'build');
    expect(diagnosis.rootCause.length).toBeGreaterThan(0);
    expect(diagnosis.suggestedFix.length).toBeGreaterThan(0);
    expect(diagnosis.nextActions.length).toBeGreaterThan(0);
  });
});
