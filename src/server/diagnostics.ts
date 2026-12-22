import { parseLintianOutput } from './parsers.js';

export type Diagnosis = {
  rootCause: string;
  suggestedFix: string;
  nextActions: string[];
  log_excerpt: string;
};

interface PatternRule {
  pattern: RegExp;
  tool: Array<'build' | 'lint' | 'install' | 'test'>;
  rootCause: string;
  suggestedFix: string;
  nextActions: string[];
}

const rules: PatternRule[] = [
  {
    pattern: /depends on .*but it is not installable|unable to locate package|dependency problems|unmet dependencies/i,
    tool: ['build', 'install'],
    rootCause: 'A required package dependency is missing or cannot be resolved.',
    suggestedFix: 'Add the missing dependency to debian/control and install it before retrying.',
    nextActions: ['Inspect the Depends field', 'Install the named dependency', 'Rebuild the package']
  },
  {
    pattern: /post-installation script subprocess returned error|pre-removal script subprocess returned error|maintainer script/i,
    tool: ['install'],
    rootCause: 'A Debian maintainer script failed during dpkg processing.',
    suggestedFix: 'Inspect the failing maintainer script and make it idempotent with explicit error handling.',
    nextActions: ['Review debian/postinst and related maintainer scripts', 'Run the script manually in a disposable environment', 'Retry installation after correction']
  },
  {
    pattern: /permission denied|sudo:.*not in sudoers|must be root|effective uid is not 0/i,
    tool: ['install'],
    rootCause: 'The privileged operation did not have sufficient permissions.',
    suggestedFix: 'Confirm the operation in the IDE and ensure passwordless sudo is available for the non-interactive command.',
    nextActions: ['Request elevation again', 'Check sudo configuration', 'Retry the operation']
  },
  {
    pattern: /could not resolve|temporary failure in name resolution|network is unreachable|connection timed out/i,
    tool: ['build', 'install', 'test'],
    rootCause: 'A dependency or test tried to access the network while network access was disabled or unavailable.',
    suggestedFix: 'Enable network only for dependency resolution or provide the dependency locally.',
    nextActions: ['Review allowNetwork settings', 'Install dependencies before building', 'Retry the operation']
  },
  {
    pattern: /debian\/control|debian\/changelog|dpkg-buildpackage|no package files found/i,
    tool: ['build'],
    rootCause: 'The Debian source metadata or build toolchain is incomplete.',
    suggestedFix: 'Repair debian/control and debian/changelog, then install the Debian build prerequisites.',
    nextActions: ['Run static inspection', 'Install dh-make and debhelper', 'Rebuild the package']
  },
  {
    pattern: /autopkgtest|test .*failed|exit code [1-9]|stderr/i,
    tool: ['test'],
    rootCause: 'An autopkgtest contract violation occurred: non-zero exit or unexpected stderr output.',
    suggestedFix: 'Make the test exit 0 and keep stderr empty on success.',
    nextActions: ['Inspect debian/tests', 'Remove diagnostic stderr output', 'Rerun the test']
  }
];

export function diagnoseFailure(log: string, tool: 'build' | 'lint' | 'install' | 'test'): Diagnosis {
  const lintTags = parseLintianOutput(log).filter((tag) => tag.severity === 'E' || tag.severity === 'W');
  if (lintTags.length > 0) {
    const errorTags = lintTags.filter((tag) => tag.severity === 'E');
    return {
      rootCause: `Lintian reported ${errorTags.length > 0 ? 'error' : 'warning'} tags: ${lintTags.map((tag) => tag.tag).join(', ')}.`,
      suggestedFix: errorTags.length > 0
        ? `Correct the lintian errors before packaging: ${errorTags.map((tag) => tag.tag).join(', ')}.`
        : `Review lintian warnings: ${lintTags.map((tag) => tag.tag).join(', ')}.`,
      nextActions: [
        'Apply the suggested packaging fixes',
        'Rerun lint_deb',
        errorTags.length > 0 ? 'Do not proceed until all E tags are resolved' : 'Proceed only after reviewing W and P tags'
      ],
      log_excerpt: log.slice(-4000)
    };
  }

  for (const rule of rules) {
    if (rule.tool.includes(tool) && rule.pattern.test(log)) {
      return {
        rootCause: rule.rootCause,
        suggestedFix: rule.suggestedFix,
        nextActions: rule.nextActions,
        log_excerpt: log.slice(-4000)
      };
    }
  }

  return {
    rootCause: `The ${tool} operation failed without a recognized signature.`,
    suggestedFix: 'Inspect the log excerpt, correct the reported condition, and rerun the failed gate.',
    nextActions: ['Read the log excerpt', 'Check the relevant debian/ metadata or test script', 'Retry the failed gate'],
    log_excerpt: log.slice(-4000)
  };
}
