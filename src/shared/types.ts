export type LintSeverity = 'E' | 'W' | 'I' | 'P';

export interface LintTag {
  tag: string;
  severity: LintSeverity;
  message: string;
  packageName?: string;
}

export interface ErrorContract {
  error: string;
  log_excerpt: string;
  suggested_fix: string;
  next_actions: string[];
}

export interface ProgressEvent {
  percent: number;
  stage: string;
  message: string;
  packageName?: string;
  source: 'apt' | 'dpkg' | 'system' | 'adb' | 'wine';
}

export interface ToolContext {
  workspaceRoot: string;
  allowNetwork: boolean;
  signal?: AbortSignal;
  progressToken?: string | number;
  emitProgress?: (event: ProgressEvent) => Promise<void> | void;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
}

export interface CommandResult {
  command: string;
  args: string[];
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
}

export interface GateResult {
  gate: string;
  passed: boolean;
  skipped?: boolean;
  details?: unknown;
  diagnosis?: ErrorContract;
}

export interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: unknown;
  isError?: boolean;
}
