import { failure } from '../shared/errors.js';

export class OperationLimiter {
  private activeUnprivileged = 0;
  private activePrivileged = 0;

  constructor(
    private readonly unprivilegedLimit = 2,
    private readonly privilegedLimit = 1
  ) {}

  async run<T>(privileged: boolean, task: () => Promise<T>): Promise<T> {
    const limit = privileged ? this.privilegedLimit : this.unprivilegedLimit;
    const active = privileged ? this.activePrivileged : this.activeUnprivileged;
    if (active >= limit) {
      throw failure('Too many concurrent operations are already running.', {
        suggestedFix: 'Wait for the active operation to finish before retrying.',
        nextActions: ['Check the IDE progress panel', 'Retry after the current operation completes']
      });
    }
    if (privileged) {
      this.activePrivileged += 1;
    } else {
      this.activeUnprivileged += 1;
    }
    try {
      return await task();
    } finally {
      if (privileged) {
        this.activePrivileged -= 1;
      } else {
        this.activeUnprivileged -= 1;
      }
    }
  }
}
