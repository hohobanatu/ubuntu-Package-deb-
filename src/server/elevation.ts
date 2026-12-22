import { randomBytes } from 'node:crypto';
import { failure } from '../shared/errors.js';

export type ElevationOperation = 'install' | 'uninstall' | 'piuparts';

interface ElevationRecord {
  token: string;
  operation: ElevationOperation;
  target: string;
  basetgz?: string;
  workspaceRoot: string;
  expiresAt: number;
  used: boolean;
}

export interface ElevationRequest {
  operation: ElevationOperation;
  target: string;
  workspaceRoot: string;
  basetgz?: string;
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

export function elevationCommand(operation: ElevationOperation, target: string, basetgz?: string): string {
  if (operation === 'install') {
    return `sudo -n apt-get install -y -o APT::Status-Fd=2 ${target}`;
  }
  if (operation === 'uninstall') {
    return `sudo -n apt-get purge -y ${target}`;
  }
  return `sudo -n piuparts --log-level info --keep-sources-list --basetgz ${basetgz ?? '<basetgz>'} ${target}`;
}
