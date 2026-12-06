import type { ConnectionStatus } from '@weave/client';
import type { AwarenessState, User } from '@weave/protocol';
import { OfflineToggle } from './OfflineToggle';
import { Presence } from './Presence';
import { ShareButton } from './ShareButton';
import { StatusPill } from './StatusPill';

interface HeaderProps {
  readonly room: string;
  readonly user: User;
  readonly peers: ReadonlyMap<string, AwarenessState>;
  readonly status: ConnectionStatus;
  readonly offline: boolean;
  readonly onOfflineChange: (offline: boolean) => void;
}

export function Header({ room, user, peers, status, offline, onOfflineChange }: HeaderProps) {
  return (
    <header className="header">
      <div className="brand">
        <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden="true">
          <path d="M5 11c5.5 0 5.5 10 11 10s5.5-10 11-10" className="brand-a" />
          <path d="M5 21c5.5 0 5.5-10 11-10s5.5 10 11 10" className="brand-b" />
        </svg>
        <span className="brand-name">weave</span>
        <span className="room-chip" title="Room name">
          <span className="room-hash">#</span>
          {room}
        </span>
      </div>
      <div className="header-actions">
        <Presence user={user} peers={peers} />
        <ShareButton />
        <StatusPill status={status} />
        <OfflineToggle offline={offline} onChange={onOfflineChange} />
      </div>
    </header>
  );
}
