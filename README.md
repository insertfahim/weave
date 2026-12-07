# weave

**A real-time collaborative text editor on a sequence CRDT written from scratch in
TypeScript: no Yjs, no Automerge, zero runtime dependencies in the core.**

[![CI](https://github.com/insertfahim/weave/actions/workflows/ci.yml/badge.svg)](https://github.com/insertfahim/weave/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
![Node](https://img.shields.io/badge/Node-24-339933?logo=node.js&logoColor=white)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

<p align="center">
  <a href="https://weave-wh19.onrender.com/?room=demo"><strong>▶ Live demo</strong></a> — open it in two windows and type in both
  <br><sub>Hosted on Render's free tier: the first load after idle can take ~50s to wake up.</sub>
</p>

<p align="center"><img src="docs/screenshot.jpg" alt="weave editor with live presence and the CRDT state inspector" width="900"></p>

Open the same room in two windows, type in both, flip one **Offline**, keep typing, flip it
back. Both copies converge to the same text with no server-side conflict resolution. A live
inspector shows the CRDT internals: tombstones, Lamport clock, state vector and buffered
operations.

## Features

**CRDT (`packages/crdt`)**, zero dependencies

- RGA sequence CRDT: Lamport-ordered siblings, tombstones, per-client sequence numbers
- State vectors (version vectors) for **delta sync**: only send what the peer lacks
- **Causal delivery buffer**: operations arriving before their dependencies wait, then apply
  automatically; duplicates are ignored
- Compact **binary update format**: LEB128 varints, a client-id table, run-length encoding of
  typed runs and delete runs; deleted content is never transmitted
- Relative positions (cursors anchored to characters, not indices)
- Blocked item list with cached counts: O(n/B + B) index lookups (~47x faster loads than the
  naive version; numbers below)

**Sync server (`packages/server`)**

- WebSocket rooms (`ws`) with presence/awareness: names, colours, cursors, selections
- One-round-trip reconnect handshake for offline edits, network drops and server restarts
- SQLite persistence (`better-sqlite3`, WAL): snapshot + update log with periodic compaction
- zod validation of every message, bounded binary decoding, CRDT-level semantic checks
- Authorship enforcement: a client can only author its own operations
- Per-connection token-bucket rate limiting (presence dropped, updates never dropped silently)
- Backpressure on `bufferedAmount`: shed presence, then disconnect slow consumers
- `/healthz`, Prometheus `/metrics`, heartbeats, graceful shutdown on SIGTERM

**Web client (`apps/web`)**

- React + Vite editor bound to the CRDT with caret-aware diffing
- Live multi-cursor and selection rendering, presence avatars, connection status
- Simulated offline toggle to demo merging; CRDT inspector and activity feed

## Quickstart

```bash
npm install
npm run dev        # server on :8787, web client on http://localhost:5173
```

Or run the production build in Docker:

```bash
docker compose up --build   # http://localhost:8787
```

Other scripts: `npm test`, `npm run test:e2e`, `npm run build`, `npm run typecheck`,
`npm run lint`, `npm run bench`.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser (apps/web)"]
    UI["React editor<br/>textarea + cursor mirror"] -->|diff to insert/delete| DocA["Doc (CRDT replica)"]
    DocA -->|TextChange events| UI
    DocA <--> Client["SyncClient<br/>handshake · backoff · presence"]
  end

  Client <-->|"WebSocket /ws<br/>JSON envelope + binary updates"| Conn

  subgraph Server["Node server (packages/server)"]
    Conn["Connection<br/>zod · rate limit · backpressure"] --> Room["Room<br/>authoritative Doc · members · awareness"]
    Room --> Store[("SQLite<br/>snapshot + update log")]
    HTTP["/healthz · /metrics · static"]
  end

  CRDT["packages/crdt<br/>RGA · Lamport · state vectors · causal buffer · codec"] -.-> DocA
  CRDT -.-> Room
  Proto["packages/protocol<br/>zod schemas"] -.-> Client
  Proto -.-> Conn
```

| Package                                  | What it is                                   |
| ---------------------------------------- | -------------------------------------------- |
| [`packages/crdt`](packages/crdt)         | The CRDT and binary codec (no runtime deps)  |
| [`packages/protocol`](packages/protocol) | Wire schemas and limits shared by both sides |
| [`packages/client`](packages/client)     | Reconnecting sync client (browser and Node)  |
| [`packages/server`](packages/server)     | Sync server                                  |
| [`apps/web`](apps/web)                   | React demo client                            |

## Protocol

Every frame is JSON validated with zod. CRDT updates travel as base64-encoded binary inside
the envelope.

```jsonc
// client → server: join with what I already have
{ "type": "hello", "version": 1, "room": "maple-x1y2", "clientId": "k3j9a0c1zq",
  "stateVector": { "k3j9a0c1zq": 42, "p0w8e7r6t5": 17 },
  "awareness": { "user": { "name": "Calm Otter", "color": "#60a5fa" }, "selection": null } }

// server → client: exactly what I'm missing, plus the server's vector and who's here
{ "type": "welcome", "update": "VwEC...", "stateVector": { "k3j9a0c1zq": 40, "p0w8e7r6t5": 25 },
  "peers": [{ "clientId": "p0w8e7r6t5", "state": { "user": { ... }, "selection": { ... } } }] }

// client → server: the ops the server lacks (here seq 41–42), then live edits
{ "type": "update", "update": "VwEBCms..." }

// presence, with cursors as CRDT-relative positions
{ "type": "awareness", "state": { "user": { ... },
  "selection": { "anchor": { "after": { "client": "k3j9a0c1zq", "seq": 12 } },
                 "head":   { "after": { "client": "k3j9a0c1zq", "seq": 12 } } } } }

// errors: bad_request | not_joined | already_joined | invalid_update | forbidden | rate_limited | room_full
{ "type": "error", "code": "forbidden", "message": "cannot author ops for client p0w8e7r6t5" }
```

Using the CRDT directly:

```ts
import { Doc } from '@weave/crdt';

const alice = new Doc({ clientId: 'alice' });
const bob = new Doc({ clientId: 'bob' });

alice.insert(0, 'Hello');
bob.applyUpdate(alice.encodeStateAsUpdate()); // full state

alice.insert(5, ' world'); // concurrent edits...
bob.insert(5, '!');

bob.applyUpdate(alice.encodeStateAsUpdate(bob.stateVector())); // ...exchange only deltas
alice.applyUpdate(bob.encodeStateAsUpdate(alice.stateVector()));
alice.toString() === bob.toString(); // true
```

HTTP: `GET /healthz` returns `{ status, uptimeSeconds, connections, rooms }` (503 while
shutting down). `GET /metrics` serves Prometheus text with connections, rooms, messages,
rejections, rate limiting, updates and bytes applied, snapshots and backpressure events.

## Design decisions and tradeoffs

- **CRDT instead of OT.** OT needs a central sequencer and transformation functions that are
  hard to prove correct, and long offline periods are painful. A CRDT merges in any order
  with no coordination, so "offline" and "reconnect" are the same code path. The cost is
  per-character metadata and tombstones.
- **From scratch instead of Yjs.** Yjs is faster and battle-tested. This project exists to own
  and defend every decision. The protocol mirrors Yjs's structure (state-vector sync plus a
  separate awareness channel), so swapping it in would be a contained change.
- **RGA instead of YATA/Fugue.** RGA has the simplest placement rule to prove correct. Its
  known weakness is backward interleaving of concurrent typing at the same position; forward
  typing never interleaves. Fugue is the planned upgrade.
- **Lamport for order, per-client seq for identity.** The two clocks have separate jobs:
  gap-free sequence numbers make state vectors exact, and Lamport values order concurrent
  siblings.
- **Updates are never silently dropped.** A gap in a client's sequence would stall all of its
  later operations, so overload closes the socket and the reconnect handshake heals it.
- **JSON envelope with binary payloads.** Easy to debug and validate. The cost is base64's 33%
  overhead on updates.
- **SQLite with synchronous writes.** One process owns all rooms; a single indexed insert is
  cheaper than an async round trip.

The full reasoning, failure-mode table and scaling sketch are in
[`docs/DESIGN.md`](docs/DESIGN.md). Talking points are in
[`docs/INTERVIEW_NOTES.md`](docs/INTERVIEW_NOTES.md).

## Benchmarks

Measured with tinybench (`npm run bench`) on an Apple M4 (16 GB), Node 24.22.2, macOS.
Each row is a fixed workload. "ops/s" is workload size divided by mean time.

| Workload                                       | Mean    | p99     | Throughput     |
| ---------------------------------------------- | ------- | ------- | -------------- |
| Append 10,000 chars, one `insert` call each    | 25.2 ms | 30.4 ms | 396k inserts/s |
| 1,000 random-position inserts, 10k-char doc    | 1.61 ms | 2.01 ms | 621k inserts/s |
| 1,000 random-position inserts, 100k-char doc   | 3.44 ms | 9.88 ms | 290k inserts/s |
| Merge 1,000 concurrent remote inserts, 10k doc | 1.21 ms | 2.27 ms | 826k ops/s     |
| Load 100k-char doc from a full-state update    | 216 ms  | 230 ms  | 464k ops/s     |
| Encode 100k-char doc as a full-state update    | 20.6 ms | 33.5 ms | 4.86M ops/s    |

Encoded sizes: 10,000 typed chars = **10,015 bytes**, 100,000 chars = **100,017 bytes**
(run-length encoding brings metadata to a constant ~17 bytes per run). A delta of 1,000
scattered single-char inserts = 11,851 bytes.

**Before and after the blocked list.** The same suite ran against the first, flat-array
version (commit `44cf870`), with 3 samples per task because it was slow:

| Workload                            | Flat array | Blocked list | Speedup |
| ----------------------------------- | ---------- | ------------ | ------- |
| Load 100k-char doc                  | 10,140 ms  | 216 ms       | ~47x    |
| 1,000 random inserts, 100k-char doc | 274.5 ms   | 3.44 ms      | ~80x    |
| Append 10,000 chars                 | 201.5 ms   | 25.2 ms      | ~8x     |

## Testing strategy

| Layer          | What                                                                                                                                                                                                                                                                                                                   | Where                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Property-based | fast-check: 2–5 replicas, random edits and partial out-of-order deliveries, then full delivery in random order with duplicates must converge (text, state vectors, empty buffer). Also delta-gossip convergence, full-state round-trip, single-replica vs `String` oracle, change-event replay. Multi-block documents. | `packages/crdt/test/*.property.test.ts`, `large-doc.test.ts` |
| Unit           | CRDT editing, events, causal buffering, invalid ops; codec round-trip, sizes, malformed input; rate limiter, backpressure, editor diff/transform                                                                                                                                                                       | `packages/*/test`, `apps/web/src/editor`                     |
| Integration    | Real server on an ephemeral port with real WebSocket clients: live sync, 3-way concurrency, late join, room isolation, offline merge, restart recovery, presence, SQLite persistence and compaction, validation, forged ops, oversized frames, rate limits, health, metrics, static serving, graceful shutdown         | `packages/server/test`                                       |
| End-to-end     | Playwright with two browser contexts against the production build: live edits and cursors, concurrent typing convergence, offline edits on both sides merging                                                                                                                                                          | `e2e/`                                                       |

The property tests have been checked by breaking the tie-break on purpose: three properties
fail and shrink to a two-operation counterexample. `FC_RUNS` raises the run count (CI uses
500).

## Roadmap and known limitations

Known limitations:

- **Backward interleaving.** Two users typing concurrently at the same position _backwards_
  can see their characters interleave (an RGA property). Forward typing does not interleave.
- **Tombstones are never removed**, only their content (on the wire and in snapshots). Memory
  grows with total characters ever inserted.
- **The state vector grows with every session**, because each page load gets a new client id.
- **No authentication or authorization.** Room names act as capabilities.
- **Single server process.** No sharding or replication. `docs/DESIGN.md` §7 sketches how.
- **No client-side persistence.** Offline edits survive reconnects but not a page reload.
- **IME:** remote edits that arrive during an active IME composition are applied immediately
  and can interrupt the composition.
- The textarea binding is plain text only; there is no rich text or undo across users.
- If the server loses its database, operations by clients that never reconnect are lost.
  Clients only resend their own operations, by design (authorship check).

Roadmap:

- [ ] Fugue/FugueMax placement for maximal non-interleaving
- [ ] Binary WebSocket envelope (drop base64)
- [ ] Run-length items in memory (Yjs-style), not just on the wire
- [ ] IndexedDB persistence and per-device client ids
- [ ] Auth tokens with per-room permissions
- [ ] Room sharding with snapshot storage in object storage

## License

[MIT](LICENSE) © Tasnimul Mohammad Fahim
