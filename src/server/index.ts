#!/usr/bin/env node
import path from 'node:path';
import { Ajv } from 'ajv';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { failure, toolFailure, toolSuccess } from '../shared/errors.js';
import { toolDefinitionByName, toolDefinitions } from '../shared/schemas.js';
import type { ProgressEvent, ToolContext } from '../shared/types.js';
import { ElevationManager } from './elevation.js';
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

export function createMcpServer(services: ToolServices = { elevation: new ElevationManager() }): Server {
  const server = new Server(
    { name: 'ubuntu-deb-builder', version: '0.1.0' },
    { capabilities: { tools: {} } }
  );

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

    try {
      let output: Record<string, unknown>;
      switch (name) {
        case 'scaffold_debian_package':
          output = await scaffoldDebianPackage(input as never, context);
          break;
        case 'build_deb':
          output = await buildDeb(input as never, context);
          break;
        case 'lint_deb':
          output = await lintDeb(input as never, context);
          break;
        case 'install_deb':
          output = await installDeb(input as never, context, services);
          break;
        case 'uninstall_deb':
          output = await uninstallDeb(input as never, context, services);
          break;
        case 'run_autopkgtest':
          output = await runAutopkgtest(input as never, context);
          break;
        case 'piuparts_validate':
          output = await piupartsValidate(input as never, context, services);
          break;
        case 'diagnose_failure':
          output = await executeDiagnoseFailure(String(input.log), input.tool as 'build' | 'lint' | 'install' | 'test');
          break;
        case 'request_elevation':
          output = await requestElevation(input as never, context, services);
          break;
        case 'validate_package':
          output = await validatePackage(input as never, context, services);
          break;
        default:
          throw failure(`Unsupported tool: ${name}`);
      }
      return toolSuccess(output);
    } catch (error) {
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
