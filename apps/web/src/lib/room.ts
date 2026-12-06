const WORDS = ['maple', 'cedar', 'delta', 'harbor', 'summit', 'meadow', 'lagoon', 'canyon'];
const VALID = /^[A-Za-z0-9_-]{1,64}$/;

/** Room from `?room=`; otherwise a fresh random room written back into the URL. */
export const resolveRoom = (): string => {
  const url = new URL(window.location.href);
  const requested = url.searchParams.get('room');
  if (requested && VALID.test(requested)) return requested;
  const word = WORDS[Math.floor(Math.random() * WORDS.length)] ?? 'room';
  const room = `${word}-${Math.random().toString(36).slice(2, 6)}`;
  url.searchParams.set('room', room);
  window.history.replaceState(null, '', url);
  return room;
};

export const serverUrl = (): string => {
  const configured = import.meta.env.VITE_WS_URL as string | undefined;
  if (configured) return configured;
  const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${protocol}://${window.location.host}/ws`;
};
