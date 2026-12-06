import { describe, expect, it } from 'vitest';
import { clientMessageSchema, fromBase64, serverMessageSchema, toBase64 } from '@weave/protocol';

const awareness = { user: { name: 'Ada', color: '#ff8800' }, selection: null };

describe('base64', () => {
  it('round-trips arbitrary bytes, including large buffers', () => {
    const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => (i * 31) % 256);
    expect(fromBase64(toBase64(bytes))).toEqual(bytes);
  });
});

describe('client message schema', () => {
  it('accepts a well-formed hello', () => {
    const hello = {
      type: 'hello',
      version: 1,
      room: 'demo-room',
      clientId: 'abc123',
      stateVector: { abc123: 4 },
      awareness,
    };
    expect(clientMessageSchema.parse(hello)).toEqual(hello);
  });

  it.each([
    ['unknown type', { type: 'nope' }],
    [
      'bad room name',
      { type: 'hello', version: 1, room: '../etc', clientId: 'a', stateVector: {}, awareness },
    ],
    [
      'wrong version',
      { type: 'hello', version: 2, room: 'r', clientId: 'a', stateVector: {}, awareness },
    ],
    [
      'negative seq',
      { type: 'hello', version: 1, room: 'r', clientId: 'a', stateVector: { a: -1 }, awareness },
    ],
    ['non-base64 update', { type: 'update', update: 'not base64!' }],
    [
      'bad color',
      { type: 'awareness', state: { user: { name: 'x', color: 'red' }, selection: null } },
    ],
    [
      'blank name',
      { type: 'awareness', state: { user: { name: '   ', color: '#000000' }, selection: null } },
    ],
  ])('rejects %s', (_, message) => {
    expect(clientMessageSchema.safeParse(message).success).toBe(false);
  });
});

describe('server message schema', () => {
  it('accepts a welcome with peers', () => {
    const welcome = {
      type: 'welcome',
      update: null,
      stateVector: {},
      peers: [{ clientId: 'p1', state: awareness }],
    };
    expect(serverMessageSchema.parse(welcome)).toEqual(welcome);
  });
});
