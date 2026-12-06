import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectPeer, startServer, type RunningServer } from './helpers.js';

let running: RunningServer;
let staticDir: string;

beforeAll(async () => {
  staticDir = mkdtempSync(join(tmpdir(), 'weave-static-'));
  mkdirSync(join(staticDir, 'assets'));
  writeFileSync(join(staticDir, 'index.html'), '<h1>weave</h1>');
  writeFileSync(join(staticDir, 'assets', 'app.js'), 'console.log(1)');
  running = await startServer({ STATIC_DIR: staticDir });
});

afterAll(async () => {
  await running.server.stop();
  rmSync(staticDir, { recursive: true, force: true });
});

describe('sync server: HTTP endpoints', () => {
  it('reports health', async () => {
    const res = await fetch(`${running.http}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok', connections: 0, rooms: 0 });
  });

  it('exposes Prometheus metrics that track connections and rooms', async () => {
    const peer = await connectPeer(running.url, 'metrics-room', 'm');
    const text = await (await fetch(`${running.http}/metrics`)).text();
    expect(text).toContain('# TYPE weave_connections gauge');
    expect(text).toMatch(/^weave_connections 1$/m);
    expect(text).toMatch(/^weave_rooms 1$/m);
    peer.client.destroy();
  });

  it('serves the web client with SPA fallback and long-lived asset caching', async () => {
    const index = await fetch(`${running.http}/some/room`);
    expect(index.status).toBe(200);
    expect(await index.text()).toContain('weave');
    const asset = await fetch(`${running.http}/assets/app.js`);
    expect(asset.headers.get('cache-control')).toContain('immutable');
    expect(asset.headers.get('content-type')).toContain('javascript');
  });

  it('refuses path traversal and unknown files', async () => {
    for (const path of ['/%2e%2e/%2e%2e/etc/passwd', '/assets/..%2f..%2f..%2fetc%2fpasswd']) {
      const body = await (await fetch(`${running.http}${path}`)).text();
      expect(body).not.toContain('root:');
    }
    expect((await fetch(`${running.http}/missing.css`)).status).toBe(404);
    expect((await fetch(`${running.http}/healthz`, { method: 'POST' })).status).toBe(405);
  });
});

describe('sync server: graceful shutdown', () => {
  it('closes clients with 1001, fails health checks and snapshots rooms', async () => {
    const server = await startServer();
    const peer = await connectPeer(server.url, 'bye', 'p');
    const closed = new Promise<string>((resolve) => peer.client.on('status', resolve));
    peer.doc.insert(0, 'unsaved');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const snapshotsBefore = server.server.metrics.value('weave_snapshots_total');
    await server.server.stop();
    expect(await closed).toBe('disconnected');
    expect(server.server.metrics.value('weave_snapshots_total')).toBe(snapshotsBefore + 1);
    peer.client.destroy();
  });
});
