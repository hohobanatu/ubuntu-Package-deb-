import type { ErrorContract } from './types.js';
import { platformToolDefinitions } from './platformSchemas.js';

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
}

const errorContractSchema: Record<string, unknown> = {
  type: 'object',
  required: ['error', 'log_excerpt', 'suggested_fix', 'next_actions'],
  properties: {
    error: { type: 'string' },
    log_excerpt: { type: 'string' },
    suggested_fix: { type: 'string' },
    next_actions: { type: 'array', items: { type: 'string' }, minItems: 1 }
  },
  additionalProperties: true
};

const withErrorContract = (success: Record<string, unknown>): Record<string, unknown> => ({
  type: 'object',
  properties: {
    ...((success.properties ?? {}) as Record<string, unknown>),
    error: { type: 'string' },
    log_excerpt: { type: 'string' },
    suggested_fix: { type: 'string' },
    next_actions: { type: 'array', items: { type: 'string' } }
  },
  additionalProperties: true
});

const pathProperty = { type: 'string', minLength: 1 };
const tagSchema = {
  type: 'object',
  required: ['tag', 'severity', 'message'],
  properties: {
    tag: { type: 'string' },
    severity: { type: 'string', enum: ['E', 'W', 'I', 'P'] },
    message: { type: 'string' },
    packageName: { type: 'string' }
  },
  additionalProperties: false
};
const progressEventSchema = {
  type: 'object',
  required: ['percent', 'stage', 'message', 'source'],
  properties: {
    percent: { type: 'number', minimum: 0, maximum: 100 },
    stage: { type: 'string' },
    message: { type: 'string' },
    packageName: { type: 'string' },
    source: { type: 'string', enum: ['apt', 'dpkg', 'system'] }
  },
  additionalProperties: false
};
const gateSchema = {
  type: 'object',
  required: ['gate', 'passed'],
  properties: {
    gate: { type: 'string' },
    passed: { type: 'boolean' },
    skipped: { type: 'boolean' },
    details: {},
    diagnosis: errorContractSchema
  },
  additionalProperties: false
};

export const coreToolNames = [
  'scaffold_debian_package',
  'build_deb',
  'lint_deb',
  'install_deb',
  'uninstall_deb',
  'run_autopkgtest',
  'piuparts_validate',
  'diagnose_failure'
] as const;

export const toolDefinitions: ToolDefinition[] = [
  {
    name: 'scaffold_debian_package',
    description: 'Create or update a minimal Debian source packaging tree in a workspace directory.',
    inputSchema: {
      type: 'object',
      required: ['sourceDir', 'packageName', 'version', 'maintainer', 'description', 'depends'],
      properties: {
        sourceDir: pathProperty,
        packageName: { type: 'string', pattern: '^[a-z0-9][a-z0-9+.-]+$' },
        version: { type: 'string', pattern: '^[^\\s]+$' },
        maintainer: { type: 'string', minLength: 3 },
        description: { type: 'string', minLength: 3 },
        depends: { type: 'array', items: { type: 'string' }, default: [] }
      },
      additionalProperties: false
    },
    outputSchema: withErrorContract({
      type: 'object',
      required: ['debianDir', 'generatedFiles'],
      properties: {
        debianDir: { type: 'string' },
        generatedFiles: { type: 'array', items: { type: 'string' } }
      },
      additionalProperties: true
    })
  },
  {
    name: 'build_deb',
    description: 'Statically inspect and build a binary Debian package without root privileges.',
    inputSchema: {
      type: 'object',
      required: ['sourceDir', 'outputDir'],
      properties: {
        sourceDir: pathProperty,
        outputDir: pathProperty,
        allowNetwork: { type: 'boolean', default: false }
      },
      additionalProperties: false
    },
    outputSchema: withErrorContract({
      type: 'object',
      required: ['debPath', 'changesPath', 'buildLog'],
      properties: {
        debPath: { type: 'string' },
        changesPath: { type: 'string' },
        buildLog: { type: 'string' },
        staticInspection: { type: 'object' },
        sha256: { type: 'object', additionalProperties: { type: 'string' } },
        sourceDateEpoch: { type: 'string' }
      },
      additionalProperties: true
    })
  },
  {
    name: 'lint_deb',
    description: 'Run lintian against a .changes file and return parsed E, W, I, and P tags.',
    inputSchema: {
      type: 'object',
      required: ['changesPath'],
      properties: {
        changesPath: pathProperty,
        pedantic: { type: 'boolean', default: false },
        allowNetwork: { type: 'boolean', default: false }
      },
      additionalProperties: false
    },
    outputSchema: withErrorContract({
      type: 'object',
      required: ['passed', 'tags', 'rawOutput'],
      properties: {
        passed: { type: 'boolean' },
        tags: { type: 'array', items: tagSchema },
        rawOutput: { type: 'string' }
      },
      additionalProperties: true
    })
  },
  {
    name: 'install_deb',
    description: 'Install a local .deb with APT after consuming a single-use IDE confirmation token.',
    inputSchema: {
      type: 'object',
      required: ['debPath', 'confirmToken'],
      properties: {
        debPath: pathProperty,
        confirmToken: { type: 'string', minLength: 16 }
      },
      additionalProperties: false
    },
    outputSchema: withErrorContract({
      type: 'object',
      required: ['installed', 'packageName', 'finalPercent', 'installLog'],
      properties: {
        installed: { type: 'boolean' },
        packageName: { type: 'string' },
        finalPercent: { type: 'number', minimum: 0, maximum: 100 },
        installLog: { type: 'string' },
        progressEvents: { type: 'array', items: progressEventSchema }
      },
      additionalProperties: true
    })
  },
  {
    name: 'uninstall_deb',
    description: 'Purge an installed package after consuming a single-use IDE confirmation token.',
    inputSchema: {
      type: 'object',
      required: ['packageName', 'confirmToken'],
      properties: {
        packageName: { type: 'string', pattern: '^[a-z0-9][a-z0-9+.-]+$' },
        confirmToken: { type: 'string', minLength: 16 }
      },
      additionalProperties: false
    },
    outputSchema: withErrorContract({
      type: 'object',
      required: ['removed', 'log'],
      properties: {
        removed: { type: 'boolean' },
        log: { type: 'string' },
        progressEvents: { type: 'array', items: progressEventSchema }
      },
      additionalProperties: true
    })
  },
  {
    name: 'run_autopkgtest',
    description: 'Run an autopkgtest test and enforce exit code 0 with empty stderr.',
    inputSchema: {
      type: 'object',
      required: ['sourceDir', 'testName'],
      properties: {
        sourceDir: pathProperty,
        testName: { type: 'string', minLength: 1 },
        runner: { type: 'string', enum: ['direct', 'autopkgtest'], default: 'direct' },
        virtServer: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]*$', default: 'null' }
      },
      additionalProperties: false
    },
    outputSchema: withErrorContract({
      type: 'object',
      required: ['passed', 'exitCode', 'stdout', 'stderr'],
      properties: {
        passed: { type: 'boolean' },
        exitCode: { type: 'number' },
        stdout: { type: 'string' },
        stderr: { type: 'string' }
      },
      additionalProperties: true
    })
  },
  {
    name: 'piuparts_validate',
    description: 'Validate install, upgrade, and purge behavior with piuparts after explicit elevation.',
    inputSchema: {
      type: 'object',
      required: ['debPath', 'basetgz', 'confirmToken'],
      properties: {
        debPath: pathProperty,
        basetgz: pathProperty,
        confirmToken: { type: 'string', minLength: 16 }
      },
      additionalProperties: false
    },
    outputSchema: withErrorContract({
      type: 'object',
      required: ['passed', 'logExcerpt'],
      properties: {
        passed: { type: 'boolean' },
        logExcerpt: { type: 'string' }
      },
      additionalProperties: true
    })
  },
  {
    name: 'diagnose_failure',
    description: 'Convert build, lint, install, or test logs into an actionable structured diagnosis.',
    inputSchema: {
      type: 'object',
      required: ['log', 'tool'],
      properties: {
        log: { type: 'string' },
        tool: { type: 'string', enum: ['build', 'lint', 'install', 'test'] }
      },
      additionalProperties: false
    },
    outputSchema: withErrorContract({
      type: 'object',
      required: ['rootCause', 'suggestedFix', 'nextActions'],
      properties: {
        rootCause: { type: 'string' },
        suggestedFix: { type: 'string' },
        nextActions: { type: 'array', items: { type: 'string' }, minItems: 1 }
      },
      additionalProperties: true
    })
  },
  {
    name: 'audit_log',
    description: 'Return recent tool execution metadata without arguments, tokens, environment variables, or log contents.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', minimum: 0, maximum: 200, default: 50 }
      },
      additionalProperties: false
    },
    outputSchema: withErrorContract({
      type: 'object',
      required: ['events', 'count'],
      properties: {
        events: {
          type: 'array',
          items: {
            type: 'object',
            required: ['timestamp', 'tool', 'status', 'durationMs'],
            properties: {
              timestamp: { type: 'string' },
              tool: { type: 'string' },
              status: { type: 'string', enum: ['success', 'error', 'cancelled'] },
              durationMs: { type: 'number', minimum: 0 }
            },
            additionalProperties: false
          }
        },
        count: { type: 'number', minimum: 0 }
      },
      additionalProperties: true
    })
  },
  {
    name: 'request_elevation',
    description: 'Issue a single-use confirmation token for a privileged operation; the IDE must show a modal.',
    inputSchema: {
      type: 'object',
      required: ['operation', 'target'],
      properties: {
        operation: { type: 'string', enum: ['install', 'uninstall', 'piuparts', 'install_apk', 'uninstall_apk', 'run_windows', 'install_windows', 'uninstall_windows', 'install_macos', 'uninstall_macos', 'install_script', 'uninstall_script', 'install_desktop', 'uninstall_desktop'] },
        target: { type: 'string', minLength: 1 },
        basetgz: { type: 'string' },
        context: { type: 'object', additionalProperties: { type: 'string' } },
        reason: { type: 'string' }
      },
      additionalProperties: false
    },
    outputSchema: withErrorContract({
      type: 'object',
      required: ['confirmationToken', 'expiresAt', 'operation', 'target', 'command'],
      properties: {
        confirmationToken: { type: 'string' },
        expiresAt: { type: 'string' },
        operation: { type: 'string' },
        target: { type: 'string' },
        command: { type: 'string' }
      },
      additionalProperties: true
    })
  },
  {
    name: 'validate_package',
    description: 'Run the ordered static, lint, build, piuparts, and autopkgtest validation gates.',
    inputSchema: {
      type: 'object',
      required: ['sourceDir', 'outputDir', 'basetgz', 'testName'],
      properties: {
        sourceDir: pathProperty,
        outputDir: pathProperty,
        basetgz: pathProperty,
        testName: { type: 'string', minLength: 1 },
        pedantic: { type: 'boolean', default: false },
        confirmToken: { type: 'string' },
        installConfirmToken: { type: 'string' },
        uninstallConfirmToken: { type: 'string' },
        allowNetwork: { type: 'boolean', default: false },
        installSmokeTest: { type: 'boolean', default: false },
        runner: { type: 'string', enum: ['direct', 'autopkgtest'], default: 'direct' },
        virtServer: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]*$', default: 'null' }
      },
      additionalProperties: false
    },
    outputSchema: withErrorContract({
      type: 'object',
      required: ['ready', 'gates'],
      properties: {
        ready: { type: 'boolean' },
        gates: { type: 'array', items: gateSchema },
        debPath: { type: 'string' },
        changesPath: { type: 'string' }
      },
      additionalProperties: true
    })
  },
  ...platformToolDefinitions
];

export const toolDefinitionByName = new Map(toolDefinitions.map((definition) => [definition.name, definition]));

export const errorContractJsonSchema: Record<string, unknown> = errorContractSchema;

export type { ErrorContract };
