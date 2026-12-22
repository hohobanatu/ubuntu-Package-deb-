import path from 'node:path';
import fs from 'node:fs/promises';
import { failure } from '../shared/errors.js';

export interface DebianControl {
  source: Record<string, string>;
  binary: Record<string, string>;
}

export interface StaticInspection {
  passed: boolean;
  errors: string[];
  packageName?: string;
  version?: string;
}

function parseStanza(stanza: string): Record<string, string> {
  const fields: Record<string, string> = {};
  let currentField: string | undefined;
  for (const line of stanza.split(/\r?\n/)) {
    const field = line.match(/^([A-Za-z0-9-]+):\s?(.*)$/);
    if (field) {
      currentField = field[1];
      fields[currentField] = field[2];
      continue;
    }
    if (currentField && /^\s+\S/.test(line)) {
      fields[currentField] += `\n${line.trim()}`;
    }
  }
  return fields;
}

export function parseDebianControl(content: string): DebianControl {
  const stanzas = content.split(/\r?\n\s*\r?\n/).map((stanza) => stanza.trim()).filter(Boolean);
  const source = parseStanza(stanzas[0] ?? '');
  const binary = parseStanza(stanzas[1] ?? '');
  return { source, binary };
}

function validVersion(version: string | undefined): boolean {
  return Boolean(version && /^[A-Za-z0-9][A-Za-z0-9.+:~_-]*$/.test(version) && !/\s/.test(version));
}

export async function inspectDebianSource(sourceDir: string): Promise<StaticInspection> {
  const errors: string[] = [];
  let control: DebianControl = { source: {}, binary: {} };
  let changelog = '';
  try {
    control = parseDebianControl(await fs.readFile(path.join(sourceDir, 'debian', 'control'), 'utf8'));
  } catch (error) {
    errors.push(`debian/control is missing or unreadable: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    changelog = await fs.readFile(path.join(sourceDir, 'debian', 'changelog'), 'utf8');
  } catch (error) {
    errors.push(`debian/changelog is missing or unreadable: ${error instanceof Error ? error.message : String(error)}`);
  }

  const packageName = control.binary.Package ?? control.source.Package;
  const maintainer = control.source.Maintainer;
  const architecture = control.binary.Architecture;
  const description = control.binary.Description;
  const depends = control.binary.Depends;
  if (!packageName) {
    errors.push('Binary control stanza is missing Package.');
  }
  if (!maintainer) {
    errors.push('Source control stanza is missing Maintainer.');
  }
  if (!architecture) {
    errors.push('Binary control stanza is missing Architecture.');
  }
  if (!description) {
    errors.push('Binary control stanza is missing Description.');
  }
  if (depends === undefined) {
    errors.push('Binary control stanza is missing Depends; use an empty or misc dependency field explicitly.');
  }

  const firstChangelogLine = changelog.split(/\r?\n/).find((line) => line.trim().length > 0) ?? '';
  const changelogMatch = firstChangelogLine.match(/^(\S+)\s+\(([^)]+)\)\s+([^;]+);/);
  const version = changelogMatch?.[2];
  if (!changelogMatch) {
    errors.push('debian/changelog first entry is malformed.');
  } else if (packageName && changelogMatch[1] !== packageName) {
    errors.push(`debian/changelog package ${changelogMatch[1]} does not match control package ${packageName}.`);
  }
  if (!validVersion(version)) {
    errors.push('debian/changelog Version is missing or malformed.');
  }

  return {
    passed: errors.length === 0,
    errors,
    packageName,
    version
  };
}

export async function requireValidDebianSource(sourceDir: string): Promise<StaticInspection> {
  const inspection = await inspectDebianSource(sourceDir);
  if (!inspection.passed) {
    throw failure('Static Debian packaging inspection failed.', {
      logExcerpt: inspection.errors.join('\n'),
      suggestedFix: 'Add the required control and changelog fields with valid values.',
      nextActions: [
        'Run scaffold_debian_package or edit debian/control and debian/changelog',
        'Ensure Package, Version, Architecture, Maintainer, Description, and Depends are present',
        'Retry build_deb'
      ]
    });
  }
  return inspection;
}
