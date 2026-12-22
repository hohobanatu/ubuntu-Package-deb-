#!/usr/bin/env node
import path from 'node:path';
import { Ajv } from 'ajv';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { failure, toolFailure, toolSuccess } from '../shared/errors.js';
import { toolDefinitionByName, toolDefinitions } from '../shared/schemas.js';
import type { ProgressEvent, ToolContext } from '../shared/types.js';
import { AuditLog } from './audit.js';
import { ElevationManager } from './elevation.js';
import { OperationLimiter } from './limiter.js';
import {
  buildDeb,
  executeDiagnoseFailure,
  installDeb,
  lintDeb,
  piupartsValidate,
  requestElevation,
  runAutopkgtest,
  scaffoldDebianPackage,
  uninstallDeb,
  validatePackage,
  type ToolServices
} from './tools.js';

const ajv = new Ajv({ allErrors: true, strict: false });
const validators = new Map<string, ReturnType<Ajv['compile']>>();
const privilegedTools = new Set(['install_deb', 'uninstall_deb', 'piuparts_validate', 'validate_package']);

function validatorFor(name: string) {
  const existing = validators.get(name);
  if (existing) {
    return existing;
  }
  const definition = toolDefinitionByName.get(name);
  if (!definition) {
    throw failure(`Unknown tool: ${name}`, {
      suggestedFix: 'List the available tools and retry with a supported name.',
      nextActions: ['Call tools/list', 'Choose a valid tool']
    });
  }
  const validator = ajv.compile(definition.inputSchema);
  validators.set(name, validator);
  return validator;
}

function workspaceRoot(): string {
  return path.resolve(process.env.UBUNTU_DEB_WORKSPACE || process.cwd());
}

function allowNetwork(): boolean {
  return process.env.UBUNTU_DEB_ALLOW_NETWORK === '1' || process.env.UBUNTU_DEB_ALLOW_NETWORK === 'true';
}

export function createMcpServer(
  services: ToolServices = { elevation: new ElevationManager(), audit: new AuditLog() }
): Server {
  const server = new Server(
    { name: 'ubuntu-deb-builder', version: '0.2.0' },
    { capabilities: { tools: {} } }
  );
  const limiter = new OperationLimiter();

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: toolDefinitions.map((definition) => ({
      name: definition.name,
      description: definition.description,
      inputSchema: definition.inputSchema,
      outputSchema: definition.outputSchema
    }))
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const name = request.params.name;
    const definition = toolDefinitionByName.get(name);
    if (!definition) {
      return toolFailure(failure(`Unknown tool: ${name}`, {
        suggestedFix: 'Call tools/list and choose a supported tool.',
        nextActions: ['List available tools', 'Retry with a valid name']
      }));
    }
    const validate = validatorFor(name);
    const args = request.params.arguments ?? {};
    if (!validate(args)) {
      return toolFailure(failure('Tool input does not match its JSON Schema.', {
        logExcerpt: ajv.errorsText(validate.errors, { separator: '\n' }),
        suggestedFix: 'Correct the reported input fields and retry.',
        nextActions: ['Inspect the tool input schema', 'Correct invalid fields', 'Retry the tool']
      }));
    }

    const progressToken = request.params._meta?.progressToken ?? extra._meta?.progressToken;
    const context: ToolContext = {
      workspaceRoot: workspaceRoot(),
      allowNetwork: allowNetwork(),
      signal: extra.signal,
      progressToken,
      emitProgress: async (event: ProgressEvent) => {
        if (progressToken === undefined) {
          return;
        }
        await extra.sendNotification({
          method: 'notifications/progress',
          params: {
            progressToken,
            progress: event.percent,
            total: 100,
            message: `${event.stage}: ${event.message}`
          }
        });
      }
    };
    const input = args as Record<string, unknown>;
    const startedAt = Date.now();

    try {
      const output = await limiter.run(privilegedTools.has(name), async () => {
        switch (name) {
          case 'scaffold_debian_package':
            return scaffoldDebianPackage(input as never, context);
          case 'build_deb':
            return buildDeb(input as never, context);
          case 'lint_deb':
            return lintDeb(input as never, context);
          case 'install_deb':
            return installDeb(input as never, context, services);
          case 'uninstall_deb':
            return uninstallDeb(input as never, context, services);
          case 'run_autopkgtest':
            return runAutopkgtest(input as never, context);
          case 'piuparts_validate':
            return piupartsValidate(input as never, context, services);
          case 'diagnose_failure':
            return executeDiagnoseFailure(String(input.log), input.tool as 'build' | 'lint' | 'install' | 'test');
          case 'request_elevation':
            return requestElevation(input as never, context, services);
          case 'validate_package':
            return validatePackage(input as never, context, services);
          case 'audit_log': {
            const events = services.audit?.list(typeof input.limit === 'number' ? input.limit : 50) ?? [];
            return { events, count: events.length };
          }
          default:
            throw failure(`Unsupported tool: ${name}`);
        }
      });
      services.audit?.record({
        tool: name,
        status: extra.signal.aborted ? 'cancelled' : 'success',
        durationMs: Date.now() - startedAt
      });
      return toolSuccess(output);
    } catch (error) {
      services.audit?.record({
        tool: name,
        status: extra.signal.aborted ? 'cancelled' : 'error',
        durationMs: Date.now() - startedAt
      });
      return toolFailure(error);
    }
  });

  return server;
}

async function main(): Promise<void> {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'MCP server failed to start');
  process.exitCode = 1;
});
