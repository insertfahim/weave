import { useState } from 'react';
import { Editor } from './components/Editor';
import { Header } from './components/Header';
import { Inspector } from './components/Inspector';
import { useCollaboration } from './hooks/useCollaboration';
import { loadUser } from './lib/identity';
import { resolveRoom, serverUrl } from './lib/room';

export function App() {
  const [room] = useState(resolveRoom);
  const [url] = useState(serverUrl);
  const [user] = useState(loadUser);
  const [offline, setOffline] = useState(false);
  const { doc, client, status, peers, stats, stateVector, activity } = useCollaboration(
    room,
    url,
    user,
  );

  const changeOffline = (next: boolean): void => {
    setOffline(next);
    client?.setOffline(next);
  };

  return (
    <div className="app">
      <Header
        room={room}
        user={user}
        peers={peers}
        status={status}
        offline={offline}
        onOfflineChange={changeOffline}
      />
      <main className="layout">
        <section className="document" aria-label="Editor">
          <div className="document-meta">
            <span>
              Editing as <strong style={{ color: user.color }}>{user.name}</strong>
            </span>
            <span className="muted">
              {stats.visible.toLocaleString()} chars · {peers.size + 1} online
            </span>
          </div>
          <Editor doc={doc} client={client} peers={peers} />
          <p className="hint">
            Try it: open this URL in a second window, flip <em>Offline</em> in one, type in both,
            then reconnect. Both copies converge to the same text — no server-side conflict
            resolution.
          </p>
        </section>
        <Inspector
          clientId={doc.clientId}
          stats={stats}
          stateVector={stateVector}
          peers={peers}
          selfColor={user.color}
          activity={activity}
        />
      </main>
    </div>
  );
}
