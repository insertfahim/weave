import type { AwarenessState, User } from '@weave/protocol';

const initials = (name: string): string =>
  name
    .split(/\s+/)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

const MAX_VISIBLE = 4;

export function Presence({
  user,
  peers,
}: {
  user: User;
  peers: ReadonlyMap<string, AwarenessState>;
}) {
  const others = [...peers.values()].map((p) => p.user);
  const visible = others.slice(0, MAX_VISIBLE);
  const hidden = others.length - visible.length;
  return (
    <div className="presence" aria-label={`${others.length + 1} people in this room`}>
      <span
        className="avatar avatar-self"
        style={{ ['--peer' as string]: user.color }}
        title={`${user.name} (you)`}
      >
        {initials(user.name)}
      </span>
      {visible.map((peer, i) => (
        <span
          key={`${peer.name}-${i}`}
          className="avatar"
          style={{ ['--peer' as string]: peer.color }}
          title={peer.name}
          data-testid="peer-avatar"
        >
          {initials(peer.name)}
        </span>
      ))}
      {hidden > 0 && <span className="avatar avatar-more">+{hidden}</span>}
    </div>
  );
}
