import { afterEach, describe, expect, it } from 'vitest';
import { Doc, encodeOps } from '@weave/crdt';
import { toBase64 } from '@weave/protocol';
import { hello, openRaw, startServer, waitFor, type RunningServer } from './helpers.js';

let running: RunningServer;

afterEach(async () => {
  await running.server.stop();
});

const lastMessage = (messages: unknown[]): Record<string, unknown> =>
  messages.at(-1) as Record<string, unknown>;

describe('sync server: input validation', () => {
  it('rejects invalid JSON, schema violations and messages before hello', async () => {
    running = await startServer();
    const raw = await openRaw(running.url);
    raw.send('{not json');
    await waitFor(() => raw.messages.length === 1);
    expect(lastMessage(raw.messages)).toMatchObject({ type: 'error', code: 'bad_request' });

    raw.send({ type: 'hello', version: 1, room: '../../etc', clientId: 'x', stateVector: {} });
    await waitFor(() => raw.messages.length === 2);
    expect(lastMessage(raw.messages)).toMatchObject({ code: 'bad_request' });

    raw.send({ type: 'update', update: 'AAAA' });
    await waitFor(() => raw.messages.length === 3);
    expect(lastMessage(raw.messages)).toMatchObject({ code: 'not_joined' });
    expect(running.server.metrics.value('weave_messages_rejected_total')).toBe(3);
    raw.socket.close();
  });

  it('rejects corrupt updates and ops forged for another client', async () => {
    running = await startServer();
    const raw = await openRaw(running.url);
    raw.send(hello('guarded', 'mallory'));
    await waitFor(() => raw.messages.length === 1);
    expect(lastMessage(raw.messages)).toMatchObject({ type: 'welcome' });

    raw.send({ type: 'update', update: toBase64(new Uint8Array([0x57, 1, 9, 9, 9])) });
    await waitFor(() => raw.messages.length === 2);
    expect(lastMessage(raw.messages)).toMatchObject({ code: 'invalid_update' });

    const victim = new Doc({ clientId: 'alice' });
    victim.insert(0, 'not mallory');
    raw.send({ type: 'update', update: toBase64(encodeOps(victim.opsSince())) });
    await waitFor(() => raw.messages.length === 3);
    expect(lastMessage(raw.messages)).toMatchObject({ code: 'forbidden' });

    raw.send(hello('guarded', 'mallory'));
    await waitFor(() => raw.messages.length === 4);
    expect(lastMessage(raw.messages)).toMatchObject({ code: 'already_joined' });
    raw.socket.close();
  });

  it('closes connections that send oversized frames', async () => {
    running = await startServer();
    const raw = await openRaw(running.url);
    raw.send('x'.repeat(3 * 1024 * 1024));
    const { code } = await raw.closed;
    expect(code).toBe(1009);
  });
});

describe('sync server: rate limiting', () => {
  it('drops excess presence messages and reports rate_limited', async () => {
    running = await startServer({ RATE_BURST: 3, RATE_MESSAGES_PER_SEC: 1 });
    const raw = await openRaw(running.url);
    raw.send(hello('limited', 'spammer'));
    for (let i = 0; i < 10; i++) {
      raw.send({
        type: 'awareness',
        state: { user: { name: 'spam', color: '#000000' }, selection: null },
      });
    }
    await waitFor(() => raw.messages.some((m) => (m as { code?: string }).code === 'rate_limited'));
    expect(running.server.metrics.value('weave_rate_limited_total')).toBeGreaterThanOrEqual(7);
    raw.socket.close();
  });

  it('closes (rather than silently dropping) when document updates exceed the limit', async () => {
    running = await startServer({ RATE_BURST: 2, RATE_MESSAGES_PER_SEC: 1 });
    const raw = await openRaw(running.url);
    raw.send(hello('limited', 'writer'));
    const doc = new Doc({ clientId: 'writer' });
    for (let i = 0; i < 5; i++) {
      raw.send({ type: 'update', update: toBase64(encodeOps(doc.insert(i, 'x'))) });
    }
    const { code } = await raw.closed;
    expect(code).toBe(1013);
  });
});
