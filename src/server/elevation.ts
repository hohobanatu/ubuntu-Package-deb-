import { randomBytes } from 'node:crypto';
import { failure } from '../shared/errors.js';

export type ElevationOperation =
  | 'install'
  | 'uninstall'
  | 'piuparts'
  | 'install_apk'
  | 'uninstall_apk'
  | 'run_windows'
  | 'install_windows'
  | 'uninstall_windows'
  | 'install_macos'
  | 'uninstall_macos'
  | 'install_script'
  | 'uninstall_script'
  | 'install_desktop'
  | 'uninstall_desktop';

export type ElevationContext = Record<string, string>;

interface ElevationRecord {
  token: string;
  operation: ElevationOperation;
  target: string;
  basetgz?: string;
  contextKey: string;
  workspaceRoot: string;
  expiresAt: number;
  used: boolean;
}

export interface ElevationRequest {
  operation: ElevationOperation;
  target: string;
  workspaceRoot: string;
  basetgz?: string;
  context?: ElevationContext;
}

function contextKey(context: ElevationContext | undefined): string {
  return JSON.stringify(Object.entries(context ?? {}).sort(([left], [right]) => left.localeCompare(right)));
}

export class ElevationManager {
  private readonly records = new Map<string, ElevationRecord>();

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly ttlMs = 5 * 60 * 1000
  ) {}

  request(input: ElevationRequest): { token: string; expiresAt: string } {
    const token = randomBytes(32).toString('hex');
    const expiresAt = this.now() + this.ttlMs;
    this.records.set(token, {
      token,
      operation: input.operation,
      target: input.target,
      basetgz: input.basetgz,
      contextKey: contextKey(input.context),
      workspaceRoot: input.workspaceRoot,
      expiresAt,
      used: false
    });
    for (const [key, record] of this.records) {
      if (record.expiresAt <= this.now() || record.used) {
        this.records.delete(key);
      }
    }
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }

  consume(input: ElevationRequest & { token: string }): void {
    const record = this.records.get(input.token);
    if (!record) {
      throw failure('Confirmation token is unknown or has already been used.', {
        suggestedFix: 'Request a new elevation token from the IDE.',
        nextActions: ['Show the confirmation dialog again', 'Retry the privileged operation']
      });
    }
    if (record.used || record.expiresAt <= this.now()) {
      this.records.delete(input.token);
      throw failure('Confirmation token is expired or has already been used.', {
        suggestedFix: 'Request a new elevation token from the IDE.',
        nextActions: ['Show the confirmation dialog again', 'Retry the privileged operation']
      });
    }
    if (
      record.operation !== input.operation ||
      record.target !== input.target ||
      record.basetgz !== input.basetgz ||
      record.contextKey !== contextKey(input.context) ||
      record.workspaceRoot !== input.workspaceRoot
    ) {
      throw failure('Confirmation token does not match the requested operation.', {
        suggestedFix: 'Request a token for the exact operation and target.',
        nextActions: ['Cancel the current request', 'Request elevation again']
      });
    }
    record.used = true;
    this.records.delete(input.token);
  }
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:+,@%=-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, `'\"'\"'`)}'`;
}

export function elevationCommand(
  operation: ElevationOperation,
  target: string,
  basetgz?: string,
  context: ElevationContext = {}
): string {
  if (operation === 'install') {
    return `sudo -n apt-get install -y -o APT::Status-Fd=2 ${shellQuote(target)}`;
  }
  if (operation === 'uninstall') {
    return `sudo -n apt-get purge -y ${shellQuote(target)}`;
  }
  if (operation === 'piuparts') {
    return `sudo -n piuparts --log-level info --keep-sources-list --basetgz ${shellQuote(basetgz ?? '<basetgz>')} ${shellQuote(target)}`;
  }
  if (operation === 'install_apk') {
    return `adb install -r ${shellQuote(target)}`;
  }
  if (operation === 'uninstall_apk') {
    return `adb uninstall ${shellQuote(target)}`;
  }
  if (operation === 'run_windows') {
    return `WINEPREFIX=${shellQuote(context.winePrefix ?? '<winePrefix>')} wine ${shellQuote(target)}`;
  }
  if (operation === 'install_windows') {
    return `Deploy portable EXE ${shellQuote(target)} into ${shellQuote(context.winePrefix ?? '<winePrefix>')}`;
  }
  if (operation === 'uninstall_windows') {
    return `Remove portable Windows app ${shellQuote(target)} from ${shellQuote(context.winePrefix ?? '<winePrefix>')}`;
  }
  if (operation === 'install_macos') {
    return `sudo -n cp -R ${shellQuote(target)} ${shellQuote(context.destination ?? '/Applications/<app>.app')}`;
  }
  if (operation === 'uninstall_macos') {
    return `sudo -n rm -R -- ${shellQuote(context.destination ?? '/Applications/<app>.app')}`;
  }
  if (operation === 'install_script') {
    return `sudo -n install -m 0755 ${shellQuote(target)} ${shellQuote(context.destination ?? '/usr/local/bin/<script>')}`;
  }
  if (operation === 'uninstall_script') {
    return `sudo -n rm -f -- ${shellQuote(context.destination ?? '/usr/local/bin/<script>')}`;
  }
  if (operation === 'install_desktop') {
    return `sudo -n install -D -m 0644 ${shellQuote(target)} ${shellQuote(context.destination ?? '/usr/share/applications/<launcher>.desktop')}`;
  }
  if (operation === 'uninstall_desktop') {
    return `sudo -n rm -f -- ${shellQuote(context.destination ?? '/usr/share/applications/<launcher>.desktop')}`;
  }
  throw failure(`Unsupported elevation operation: ${operation}`);
}
