import { spawn } from 'node:child_process';
import { failure } from '../shared/errors.js';
import type { CommandResult } from '../shared/types.js';

const outputLimit = 250000;
const sensitiveEnvironmentPattern = /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_KEY|API_KEY|ACCESS_KEY|AUTH_SOCK)/i;

export function safeEnvironment(environment: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(environment).filter(([key, value]) => value !== undefined && !sensitiveEnvironmentPattern.test(key))
  ) as NodeJS.ProcessEnv;
}

export interface RunCommandOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
}

function boundedAppend(current: string, chunk: string): string {
  const combined = current + chunk;
  return combined.length > outputLimit ? combined.slice(combined.length - outputLimit) : combined;
}

function lineReader(chunk: string, onLine: ((line: string) => void) | undefined, carry: { value: string }): void {
  if (!onLine) {
    return;
  }
  carry.value += chunk;
  const lines = carry.value.split(/\r?\n/);
  carry.value = lines.pop() ?? '';
  for (const line of lines) {
    onLine(line);
  }
}

export function runCommand(
  command: string,
  args: string[],
  options: RunCommandOptions
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: safeEnvironment({ ...process.env, ...options.env }),
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (error) {
      reject(failure(`Unable to start ${command}.`, {
        logExcerpt: error instanceof Error ? error.message : String(error),
        suggestedFix: `Install ${command} and ensure it is on PATH.`,
        nextActions: [`Install the ${command} prerequisite`, 'Retry the tool']
      }));
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;
    const stdoutCarry = { value: '' };
    const stderrCarry = { value: '' };
    const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000;
    const terminate = (): void => {
      if (settled) {
        return;
      }
      child.kill('SIGTERM');
      if (killTimer) {
        clearTimeout(killTimer);
      }
      killTimer = setTimeout(() => {
        if (!settled) {
          child.kill('SIGKILL');
        }
      }, 2000);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    const abort = (): void => {
      if (settled) {
        return;
      }
      cancelled = true;
      terminate();
    };
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) {
      abort();
    }

    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stdout = boundedAppend(stdout, text);
      lineReader(text, options.onStdoutLine, stdoutCarry);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderr = boundedAppend(stderr, text);
      lineReader(text, options.onStderrLine, stderrCarry);
    });
    child.on('error', (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (killTimer) {
        clearTimeout(killTimer);
      }
      options.signal?.removeEventListener('abort', abort);
      reject(failure(`Unable to execute ${command}: ${error.message}`, {
        logExcerpt: error.message,
        suggestedFix: `Install ${command} and ensure it is available on PATH.`,
        nextActions: [`Install the ${command} prerequisite`, 'Retry the tool']
      }));
    });
    child.on('close', (exitCode) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (killTimer) {
        clearTimeout(killTimer);
      }
      options.signal?.removeEventListener('abort', abort);
      if (stdoutCarry.value && options.onStdoutLine) {
        options.onStdoutLine(stdoutCarry.value);
      }
      if (stderrCarry.value && options.onStderrLine) {
        options.onStderrLine(stderrCarry.value);
      }
      resolve({
        command,
        args,
        exitCode,
        stdout,
        stderr,
        timedOut,
        cancelled
      });
    });
  });
}

export function isolatedEnvironment(allowNetwork: boolean): NodeJS.ProcessEnv {
  if (allowNetwork) {
    return {};
  }
  const blackhole = 'http://127.0.0.1:9';
  return {
    http_proxy: blackhole,
    https_proxy: blackhole,
    HTTP_PROXY: blackhole,
    HTTPS_PROXY: blackhole,
    all_proxy: blackhole,
    ALL_PROXY: blackhole,
    no_proxy: '',
    NO_PROXY: ''
  };
}

export function commandExcerpt(result: CommandResult): string {
  return [result.stdout, result.stderr].filter(Boolean).join('\n').slice(-12000);
}

let networkNamespaceSupport: boolean | undefined;

export async function commandWithNetworkIsolation(
  command: string,
  args: string[],
  allowNetwork: boolean,
  cwd: string
): Promise<{ command: string; args: string[]; env: NodeJS.ProcessEnv }> {
  if (allowNetwork) {
    return { command, args, env: {} };
  }
  if (process.env.UBUNTU_DEB_NETWORK_ISOLATION === 'proxy') {
    return { command, args, env: isolatedEnvironment(false) };
  }
  if (networkNamespaceSupport === undefined) {
    const probe = await runCommand('unshare', ['--net', 'true'], { cwd, timeoutMs: 5000 }).catch(() => undefined);
    networkNamespaceSupport = probe?.exitCode === 0;
  }
  if (networkNamespaceSupport) {
    return { command: 'unshare', args: ['--net', command, ...args], env: {} };
  }
  return { command, args, env: isolatedEnvironment(false) };
}
