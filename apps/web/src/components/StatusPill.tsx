import type { ConnectionStatus } from '@weave/client';

const LABELS: Record<ConnectionStatus, string> = {
  connected: 'Live',
  connecting: 'Connecting',
  disconnected: 'Reconnecting',
  offline: 'Offline',
};

export function StatusPill({ status }: { status: ConnectionStatus }) {
  return (
    <span className={`status status-${status}`} role="status" data-testid="status">
      <span className="status-dot" />
      {LABELS[status]}
    </span>
  );
}
