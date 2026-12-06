type Kind = 'counter' | 'gauge';

interface Metric {
  readonly kind: Kind;
  readonly help: string;
  value: number;
}

/** Tiny Prometheus-compatible registry; exposition format v0.0.4. */
export class Metrics {
  private readonly metrics = new Map<string, Metric>();

  constructor() {
    this.define('weave_connections', 'gauge', 'Open WebSocket connections');
    this.define('weave_rooms', 'gauge', 'Documents loaded in memory');
    this.define('weave_messages_received_total', 'counter', 'Messages received from clients');
    this.define('weave_messages_rejected_total', 'counter', 'Messages rejected by validation');
    this.define('weave_rate_limited_total', 'counter', 'Messages dropped by the rate limiter');
    this.define('weave_updates_applied_total', 'counter', 'Document updates applied');
    this.define('weave_update_bytes_total', 'counter', 'Bytes of binary updates applied');
    this.define('weave_snapshots_total', 'counter', 'Snapshots written (log compactions)');
    this.define(
      'weave_backpressure_dropped_total',
      'counter',
      'Awareness messages skipped for slow clients',
    );
    this.define(
      'weave_backpressure_disconnects_total',
      'counter',
      'Clients disconnected for exceeding the send buffer',
    );
  }

  inc(name: string, by = 1): void {
    this.get(name).value += by;
  }

  set(name: string, value: number): void {
    this.get(name).value = value;
  }

  value(name: string): number {
    return this.get(name).value;
  }

  render(): string {
    const lines: string[] = [];
    for (const [name, metric] of this.metrics) {
      lines.push(
        `# HELP ${name} ${metric.help}`,
        `# TYPE ${name} ${metric.kind}`,
        `${name} ${metric.value}`,
      );
    }
    return `${lines.join('\n')}\n`;
  }

  private define(name: string, kind: Kind, help: string): void {
    this.metrics.set(name, { kind, help, value: 0 });
  }

  private get(name: string): Metric {
    const metric = this.metrics.get(name);
    if (!metric) throw new Error(`unknown metric ${name}`);
    return metric;
  }
}
