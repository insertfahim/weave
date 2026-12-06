import type { User } from '@weave/protocol';

const ADJECTIVES = [
  'Amber',
  'Brisk',
  'Calm',
  'Deft',
  'Eager',
  'Fable',
  'Gentle',
  'Hazel',
  'Ivory',
  'Jade',
];
const ANIMALS = [
  'Otter',
  'Heron',
  'Lynx',
  'Finch',
  'Badger',
  'Koala',
  'Marten',
  'Orca',
  'Raven',
  'Wren',
];
/** Distinct, accessible-on-dark hues for peer cursors. */
export const PALETTE = [
  '#f472b6',
  '#60a5fa',
  '#34d399',
  '#fbbf24',
  '#a78bfa',
  '#f87171',
  '#22d3ee',
  '#fb923c',
];

const STORAGE_KEY = 'weave.user';
const pick = <T>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)] as T;

const isUser = (value: unknown): value is User =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as User).name === 'string' &&
  /^#[0-9a-f]{6}$/i.test((value as User).color);

/** A friendly random identity, remembered per browser (display name and color only). */
export const loadUser = (): User => {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (isUser(stored)) return stored;
  } catch {
    // Corrupt or unavailable storage: fall through to a fresh identity.
  }
  const user = { name: `${pick(ADJECTIVES)} ${pick(ANIMALS)}`, color: pick(PALETTE) };
  saveUser(user);
  return user;
};

export const saveUser = (user: User): void => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(user));
  } catch {
    // Storage may be disabled (private mode); identity just won't persist.
  }
};
