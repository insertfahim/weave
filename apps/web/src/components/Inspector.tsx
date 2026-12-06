import type { DocStats, StateVector } from '@weave/crdt';
import type { AwarenessState } from '@weave/protocol';
import type { ActivityEntry } from '../hooks/useCollaboration';

interface InspectorProps {
  readonly clientId: string;
  readonly stats: DocStats;
  readonly stateVector: StateVector;
  readonly peers: ReadonlyMap<string, AwarenessState>;
  readonly selfColor: string;
  readonly activity: readonly ActivityEntry[];
}

const STAT_LABELS: ReadonlyArray<[keyof DocStats, string, string]> = [
  ['visible', 'Characters', 'Visible elements in the sequence'],
  ['tombstones', 'Tombstones', 'Deleted elements kept so concurrent ops can still reference them'],
  ['ops', 'Operations', 'Total operations applied from all replicas'],
  ['lamport', 'Lamport clock', 'Logical clock used to order concurrent inserts'],
  ['clients', 'Replicas seen', 'Distinct editing sessions in the state vector'],
  ['pending', 'Buffered', 'Ops waiting for causal dependencies'],
];

const time = (date: Date): string =>
  date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

export function Inspector({
  clientId,
  stats,
  stateVector,
  peers,
  selfColor,
  activity,
}: InspectorProps) {
  const colorOf = (id: string): string | undefined =>
    id === clientId ? selfColor : peers.get(id)?.user.color;
  const entries = Object.entries(stateVector).sort(([, a], [, b]) => b - a);
  return (
    <aside className="inspector" aria-label="CRDT inspector">
      <section className="panel">
        <h2 className="panel-title">CRDT state</h2>
        <dl className="stats">
          {STAT_LABELS.map(([key, label, help]) => (
            <div key={key} className="stat" title={help}>
              <dt>{label}</dt>
              <dd data-testid={`stat-${key}`}>{stats[key].toLocaleString()}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section className="panel">
        <h2 className="panel-title">State vector</h2>
        <ul className="vector">
          {entries.length === 0 && <li className="muted">No operations yet</li>}
          {entries.map(([id, seq]) => (
            <li key={id}>
              <span
                className="vector-dot"
                style={{ background: colorOf(id) ?? 'var(--text-faint)' }}
              />
              <code>{id}</code>
              {id === clientId && <span className="you">you</span>}
              <span className="vector-seq">{seq}</span>
            </li>
          ))}
        </ul>
      </section>
      <section className="panel panel-grow">
        <h2 className="panel-title">Activity</h2>
        <ol className="activity">
          {activity.map((entry) => (
            <li key={entry.id} className={`activity-${entry.kind}`}>
              <time>{time(entry.at)}</time>
              <span>{entry.message}</span>
            </li>
          ))}
        </ol>
      </section>
    </aside>
  );
}
