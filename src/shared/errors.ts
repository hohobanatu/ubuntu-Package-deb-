import type { ErrorContract, ToolResult } from './types.js';

const excerptLimit = 4000;

export class ToolFailure extends Error {
  readonly logExcerpt: string;
  readonly suggestedFix: string;
  readonly nextActions: string[];

  constructor(
    message: string,
    options: {
      logExcerpt?: string;
      suggestedFix?: string;
      nextActions?: string[];
      cause?: unknown;
    } = {}
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ToolFailure';
    this.logExcerpt = options.logExcerpt ?? '';
    this.suggestedFix = options.suggestedFix ?? '';
    this.nextActions = options.nextActions ?? [];
  }
}

function asError(value: unknown): Error {
  if (value instanceof Error) {
    return value;
  }
  if (typeof value === 'string') {
    return new Error(value);
  }
  return new Error('Unknown tool failure');
}

export function toErrorContract(value: unknown): ErrorContract {
  const error = asError(value);
  const failure = error instanceof ToolFailure ? error : undefined;
  const message = error.message || 'Tool execution failed';
  const logExcerpt = (failure?.logExcerpt ?? '').slice(0, excerptLimit);
  const suggestedFix = failure?.suggestedFix || 'Inspect the log excerpt and correct the reported condition before retrying.';
  const nextActions = failure?.nextActions?.length
    ? failure.nextActions
    : ['Correct the reported condition', 'Retry the tool with valid inputs'];
  return {
    error: message,
    log_excerpt: logExcerpt,
    suggested_fix: suggestedFix,
    next_actions: nextActions
  };
}

export function toolSuccess(value: unknown): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    structuredContent: value
  };
}

export function toolFailure(value: unknown): ToolResult {
  const contract = toErrorContract(value);
  return {
    content: [{ type: 'text', text: JSON.stringify(contract, null, 2) }],
    structuredContent: contract,
    isError: true
  };
}

export function failure(
  message: string,
  options: {
    logExcerpt?: string;
    suggestedFix?: string;
    nextActions?: string[];
    cause?: unknown;
  } = {}
): ToolFailure {
  return new ToolFailure(message, options);
}
