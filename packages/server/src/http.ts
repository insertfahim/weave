import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import type { Metrics } from './metrics.js';

export interface HttpDeps {
  readonly metrics: Metrics;
  readonly staticDir: string;
  readonly isShuttingDown: () => boolean;
  readonly startedAt: number;
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

/** Resolves a URL path inside `root`, refusing anything that escapes it. */
const resolveStatic = (root: string, urlPath: string): string | null => {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const target = resolve(root, `.${normalize(`/${decoded}`)}`);
  return target === root || target.startsWith(root + sep) ? target : null;
};

const serveStatic = async (root: string, urlPath: string, res: ServerResponse): Promise<void> => {
  const absoluteRoot = resolve(root);
  const candidate = resolveStatic(absoluteRoot, urlPath);
  if (!candidate) return json(res, 400, { error: 'bad path' });
  // Single-page app: unknown extension-less paths fall back to index.html.
  const fallback = extname(urlPath) === '' ? join(absoluteRoot, 'index.html') : null;
  for (const file of [candidate, fallback]) {
    if (!file) continue;
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) continue;
    const type = CONTENT_TYPES[extname(file)] ?? 'application/octet-stream';
    const immutable = file.includes(`${sep}assets${sep}`);
    res.writeHead(200, {
      'content-type': type,
      'content-length': info.size,
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    createReadStream(file).pipe(res);
    return;
  }
  json(res, 404, { error: 'not found' });
};

/** Health, metrics and (optionally) the static web client. */
export const createHttpHandler =
  (deps: HttpDeps) =>
  (req: IncomingMessage, res: ServerResponse): void => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method !== 'GET' && req.method !== 'HEAD')
      return json(res, 405, { error: 'method not allowed' });
    if (url.pathname === '/healthz') {
      const shuttingDown = deps.isShuttingDown();
      return json(res, shuttingDown ? 503 : 200, {
        status: shuttingDown ? 'shutting_down' : 'ok',
        uptimeSeconds: Math.round((Date.now() - deps.startedAt) / 1000),
        connections: deps.metrics.value('weave_connections'),
        rooms: deps.metrics.value('weave_rooms'),
      });
    }
    if (url.pathname === '/metrics') {
      res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' });
      res.end(deps.metrics.render());
      return;
    }
    if (!deps.staticDir) return json(res, 404, { error: 'not found' });
    serveStatic(deps.staticDir, url.pathname, res).catch(() => {
      if (!res.headersSent) json(res, 500, { error: 'internal error' });
      else res.destroy();
    });
  };
