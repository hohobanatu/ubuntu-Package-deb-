import type { LintSeverity, LintTag, ProgressEvent } from '../shared/types.js';

const actionStages: Array<{ pattern: RegExp; percent: number; stage: string }> = [
  { pattern: /preparing to configure/i, percent: 60, stage: 'Preparing to configure' },
  { pattern: /installed/i, percent: 100, stage: 'Installed' },
  { pattern: /configur|trigger/i, percent: 80, stage: 'Configuring' },
  { pattern: /unpack/i, percent: 40, stage: 'Unpacking' },
  { pattern: /prepar/i, percent: 20, stage: 'Preparing' }
];

export function stageForAction(action: string): { percent: number; stage: string } {
  for (const candidate of actionStages) {
    if (candidate.pattern.test(action)) {
      return { percent: candidate.percent, stage: candidate.stage };
    }
  }
  return { percent: 0, stage: action || 'Working' };
}

export function parsePmstatus(line: string): { packageName: string; percent: number; action: string } | undefined {
  const match = line.match(/^pmstatus:([^:]+):(\d{1,3}):(.+)$/);
  if (!match) {
    return undefined;
  }
  const percent = Math.max(0, Math.min(100, Number(match[2])));
  return { packageName: match[1], percent, action: match[3] };
}

export function parseDpkgProgress(line: string): { percent: number; stage: string } | undefined {
  if (/Reading database/i.test(line)) {
    return { percent: 10, stage: 'Preparing' };
  }
  if (/Preparing to unpack/i.test(line)) {
    return { percent: 20, stage: 'Preparing' };
  }
  if (/Unpacking/i.test(line)) {
    return { percent: 40, stage: 'Unpacking' };
  }
  if (/Preparing to configure/i.test(line)) {
    return { percent: 60, stage: 'Preparing to configure' };
  }
  if (/Setting up/i.test(line)) {
    return { percent: 80, stage: 'Configuring' };
  }
  if (/Processing triggers/i.test(line)) {
    return { percent: 90, stage: 'Configuring' };
  }
  return undefined;
}

export function createProgressCollector(
  emit: ((event: ProgressEvent) => Promise<void> | void) | undefined
): { events: ProgressEvent[]; push: (event: ProgressEvent) => Promise<void> } {
  const events: ProgressEvent[] = [];
  let lastPercent = -1;
  const push = async (event: ProgressEvent): Promise<void> => {
    const requested = Number.isFinite(event.percent) ? Math.round(event.percent) : lastPercent + 1;
    const percent = Math.max(0, Math.min(100, requested));
    if (percent <= lastPercent) {
      return;
    }
    const normalized: ProgressEvent = { ...event, percent };
    lastPercent = percent;
    events.push(normalized);
    await emit?.(normalized);
  };
  return { events, push };
}

export function parseLintianOutput(output: string): LintTag[] {
  const tags: LintTag[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^([EWIP]):\s+([^:]+):\s+([a-z0-9][a-z0-9-]*)(?:\s+\((.*)\))?/i);
    if (!match) {
      continue;
    }
    tags.push({
      severity: match[1].toUpperCase() as LintSeverity,
      packageName: match[2],
      tag: match[3],
      message: match[4] ?? line
    });
  }
  return tags;
}

export function parsePiupartsResult(output: string, exitCode: number | null): boolean {
  if (exitCode !== 0) {
    return false;
  }
  if (/FAIL:\s*All tests/i.test(output)) {
    return false;
  }
  if (/PASS:\s*All tests/i.test(output)) {
    return true;
  }
  if (/\bFAIL(?:ED|URE)?\b|\bERROR\b/i.test(output)) {
    return false;
  }
  return /\bOK\b| successfully |end of test/i.test(output);
}
