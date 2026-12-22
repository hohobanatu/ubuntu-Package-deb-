import { describe, expect, it } from 'vitest';
import {
  createProgressCollector,
  parseDpkgProgress,
  parseLintianOutput,
  parsePmstatus,
  parsePiupartsResult,
  stageForAction
} from '../../src/server/parsers.js';

describe('APT and dpkg progress parsing', () => {
  it('parses pmstatus lines exactly', () => {
    expect(parsePmstatus('pmstatus:3dchess:100:Installed')).toEqual({
      packageName: '3dchess',
      percent: 100,
      action: 'Installed'
    });
    expect(parsePmstatus('ordinary output')).toBeUndefined();
  });

  it('maps actions to the required stages', () => {
    expect(stageForAction('Preparing')).toMatchObject({ percent: 20, stage: 'Preparing' });
    expect(stageForAction('Unpacking')).toMatchObject({ percent: 40, stage: 'Unpacking' });
    expect(stageForAction('Preparing to configure')).toMatchObject({ percent: 60, stage: 'Preparing to configure' });
    expect(stageForAction('Configuring')).toMatchObject({ percent: 80, stage: 'Configuring' });
    expect(stageForAction('Installed')).toMatchObject({ percent: 100, stage: 'Installed' });
  });

  it('parses dpkg fallback progress', () => {
    expect(parseDpkgProgress('Unpacking hello (1.0) ...')).toMatchObject({ percent: 40 });
    expect(parseDpkgProgress('Setting up hello (1.0) ...')).toMatchObject({ percent: 80 });
  });

  it('keeps collected percentages strictly increasing', async () => {
    const collector = createProgressCollector();
    await collector.push({ percent: 40, stage: 'Unpacking', message: 'one', source: 'apt' });
    await collector.push({ percent: 20, stage: 'Preparing', message: 'two', source: 'apt' });
    await collector.push({ percent: 40, stage: 'Unpacking', message: 'duplicate', source: 'dpkg' });
    await collector.push({ percent: 100, stage: 'Installed', message: 'three', source: 'system' });
    expect(collector.events.map((event) => event.percent)).toEqual([40, 100]);
  });
});

describe('lintian and piuparts parsing', () => {
  it('parses lintian tags and severities', () => {
    const tags = parseLintianOutput('E: hello: missing-description (Hello package has no description)\nW: hello: bad-status (warning)');
    expect(tags).toHaveLength(2);
    expect(tags[0]).toMatchObject({ severity: 'E', tag: 'missing-description', packageName: 'hello' });
    expect(tags[1].severity).toBe('W');
  });

  it('requires a clean piuparts result', () => {
    expect(parsePiupartsResult('Installation OK', 0)).toBe(true);
    expect(parsePiupartsResult('FAIL: leftover files', 0)).toBe(false);
    expect(parsePiupartsResult('Installation OK', 1)).toBe(false);
    expect(parsePiupartsResult('ERROR: WARN: Broken symlinks\nINFO: PASS: All tests', 0)).toBe(true);
    expect(parsePiupartsResult('ERROR: WARN: Broken symlinks\nFAIL: All tests', 0)).toBe(false);
  });
});
