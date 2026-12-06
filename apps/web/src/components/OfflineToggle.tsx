interface OfflineToggleProps {
  readonly offline: boolean;
  readonly onChange: (offline: boolean) => void;
}

/** Simulates a network partition so concurrent edits can be merged on demand. */
export function OfflineToggle({ offline, onChange }: OfflineToggleProps) {
  return (
    <label
      className="toggle"
      title="Disconnect to edit offline, then reconnect to merge"
      data-testid="offline-toggle"
    >
      <input
        type="checkbox"
        role="switch"
        checked={offline}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="toggle-track">
        <span className="toggle-thumb" />
      </span>
      <span className="toggle-label">Offline</span>
    </label>
  );
}
