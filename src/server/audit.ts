export type AuditStatus = 'success' | 'error' | 'cancelled';

export interface AuditEvent {
  timestamp: string;
  tool: string;
  status: AuditStatus;
  durationMs: number;
}

export class AuditLog {
  private readonly events: AuditEvent[] = [];

  constructor(
    private readonly limit = 200,
    private readonly now: () => Date = () => new Date()
  ) {}

  record(event: Omit<AuditEvent, 'timestamp'>): void {
    this.events.push({ ...event, timestamp: this.now().toISOString() });
    if (this.events.length > this.limit) {
      this.events.splice(0, this.events.length - this.limit);
    }
  }

  list(limit = this.limit): AuditEvent[] {
    const bounded = Math.max(0, Math.min(this.limit, Math.floor(limit)));
    if (bounded === 0 || !Number.isFinite(bounded)) {
      return [];
    }
    return this.events.slice(-bounded).map((event) => ({ ...event }));
  }
}
