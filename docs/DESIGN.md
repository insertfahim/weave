# weave: design document

## 1. Goals

- **Convergence by construction.** Any set of replicas that has received the same set of
  operations shows the same text, whatever order the operations arrived in and however often
  they were duplicated. No server-side conflict resolution.
- **Offline first.** A client can edit with no connection for any length of time and merge on
  reconnect with one round trip.
- **A CRDT I can explain line by line.** The sequence CRDT, clocks, causal buffer and wire
  format are written from scratch with zero runtime dependencies, so every design choice can
  be defended in an interview.
- **Production-shaped server.** Validation, rate limiting, backpressure, persistence with
  compaction, health/metrics and graceful shutdown, each covered by tests.

## 2. Non-goals

- Rich text (marks, embeds) or structured documents (maps, trees). The CRDT is a plain
  sequence of UTF-16 code units.
- Authentication and authorization. Anyone who knows a room name can join it.
- Horizontal scaling of the sync server. One process owns all rooms. Section 7 explains how
  it would scale.
- End-to-end encryption. The server keeps a replica so it can serve deltas.
- Undo/redo across users.

## 3. Architecture

```
apps/web ─┐                       ┌─ packages/server ── SQLite (snapshot + update log)
          ├─ packages/client ─ws──┤
e2e tests ┘         │             └─ packages/protocol (zod)
                    └─ packages/crdt (zero deps)
```

| Package           | Responsibility                                                                   |
| ----------------- | -------------------------------------------------------------------------------- |
| `@weave/crdt`     | RGA sequence, Lamport clock, state vectors, causal buffer, binary update codec   |
| `@weave/protocol` | zod schemas for every wire message, plus the limits both sides share             |
| `@weave/client`   | Reconnecting WebSocket client: handshake, op streaming, presence, offline switch |
| `@weave/server`   | Rooms, persistence, validation, rate limiting, backpressure, HTTP endpoints      |
| `@weave/web`      | React editor binding, remote cursors, CRDT inspector                             |

### 3.1 The CRDT (RGA)

Each character is an **item** `{ id: (client, seq), lamport, origin, content, deleted }`.

- `origin` is the id of the item that was immediately to the left when the character was
  typed (null means the start of the document).
- **Placement rule.** To integrate an insert, start right after its origin and skip every
  item with higher priority `(lamport, client)`. Insert before the first item with lower
  priority. Any item that outranks the new one is either a concurrent sibling with a higher
  Lamport value or a descendant of one. Descendants always have even higher Lamport values,
  because an insert's Lamport value must exceed its origin's (a rule the server enforces). So
  a single forward scan finds the spot, and every replica computes the same position.
- **Deletes** set `deleted = true` and leave a tombstone. Later inserts can still use the
  deleted item as their origin.
- **Ids versus ordering.** `seq` counts every operation a client makes, inserts and deletes,
  and goes up by exactly one each time. That makes a **state vector** (`client → highest
contiguous seq`) a complete summary of what a replica has seen. `lamport` is used only to
  order concurrent siblings.

### 3.2 Causal delivery

An operation can be applied once (a) its client's previous `seq` has been applied and (b) its
dependency (an insert's origin, or a delete's target) exists. Operations that arrive early
are parked in a `CausalBuffer` under the key of the **first missing dependency**. When that
dependency is applied, only its waiters wake. The total work stays O(ops), with no rescanning.
Operations at or below the state vector are duplicates and are dropped.

### 3.3 Data structure

Items are stored in document order (tombstones included) in a **list of blocks** of at most
512 items. Each block caches its visible-character count, so index lookups skip whole blocks:
O(n/B + B) per operation instead of O(n). Each item points to its block, and blocks split
when they overflow. The first, naive version kept one flat array. The blocked version is
**~47x faster** at loading a 100k-character document and **~80x faster** at random inserts
into one (see the README benchmarks).

### 3.4 Wire format

The binary update format (version 1) uses LEB128 varints, a table of client ids (each client
string appears once per update) and **run-length encoding**:

- an _insert run_ packs n characters typed in sequence (consecutive seq and Lamport values,
  each one's origin being the previous character) into one header plus the content;
- a _delete run_ packs n deletes of consecutive ids;
- an _insert-GC run_ sends tombstones **without their content**: deleted text only needs its
  identity. Deleted text is therefore not sent to new replicas.

Strings are encoded as one varint per UTF-16 code unit rather than UTF-8. ASCII still costs
one byte, and lone surrogates (half of an emoji split by a concurrent edit) survive the round
trip. Measured: 100,000 typed characters encode to 100,017 bytes, about 1 byte per character
plus 17 bytes of header.

Updates are emitted in Lamport order, which is a linear extension of causality, so the
receiver can apply a full-state update in one pass without buffering.

### 3.5 Sync protocol

```
client                                   server
  │ hello {room, clientId, stateVector} ──▶│
  │◀── welcome {delta for client, server stateVector, peers}
  │ update {ops the server lacks} ────────▶│   (only if any)
  │ ...live: update / awareness ...        │
```

The same handshake covers first join, reconnect after a network blip, the offline toggle and
a server restart. A dropped connection never needs more than this one round trip, because
the CRDT tolerates duplicates and any delivery order.

### 3.6 Server

- **Room**: an authoritative `Doc` replica, the set of members and their presence. All handlers
  are synchronous, so each message is applied atomically with respect to every other message.
- **Authorship**: a connection may only send operations whose `id.client` is its own client
  id. Without this check a malicious client could take over another client's sequence numbers
  and stall that client forever.
- **Persistence**: each accepted update is re-encoded as the _delta that was actually new_
  (duplicates removed) and appended to an `updates` table. After `SNAPSHOT_EVERY` updates,
  when the last member leaves and on shutdown, the log is folded into a snapshot inside a
  single transaction.
- **Validation**: every inbound message goes through a zod schema. Updates then go through
  the binary decoder, which bounds string lengths, run lengths and the total number of
  decoded operations so that a small malicious update cannot expand into a huge one. Finally
  the CRDT itself rejects semantically invalid operations.
- **Rate limiting**: one token bucket per connection. Excess presence messages are dropped.
  Excess _document updates are never dropped silently_, because a gap in a client's sequence
  would stall all of its later operations. The connection is closed with 1013 instead, and the
  reconnect handshake resyncs what was lost.
- **Backpressure**: above a soft `bufferedAmount` threshold, presence fan-out to that client is
  skipped. Above a hard threshold the client is disconnected. That is safe because it will
  resync from its state vector.
- **Liveness**: ping/pong heartbeats terminate half-open TCP connections so ghost cursors do not
  linger.
- **Graceful shutdown**: `/healthz` returns 503, sockets close with 1001, rooms snapshot, the
  store closes. The Docker image runs Node directly so it receives SIGTERM.

### 3.7 Editor binding

The editor is a `<textarea>`. Each `input` event is diffed against the last synced text
(common prefix and suffix, using the caret to break ties between repeated characters) and
turned into CRDT inserts and deletes. Remote events carry exact `TextChange`s, which move the
local caret so it stays on the same character. Remote cursors are sent as **relative
positions** (CRDT ids, not indices), so they stay attached to the right character under
concurrent edits. A mirror `<div>` with identical typography draws the cursors and selections
over the textarea.

## 4. Failure modes

| Failure                                  | Behaviour                                                                                 |
| ---------------------------------------- | ----------------------------------------------------------------------------------------- |
| Network drop / laptop sleep              | Client backs off with jitter, reconnects, one-round-trip delta sync                       |
| Server restart                           | Rooms reload from snapshot + log; clients resend their own unseen ops                     |
| Server crash between append and snapshot | Log replay on load; SQLite WAL makes each append durable                                  |
| Message reordering / duplication         | Causal buffer + seq dedup; property-tested                                                |
| Slow consumer                            | Presence dropped, then disconnect; it resyncs on reconnect                                |
| Flooding client                          | Token bucket; updates cause a 1013 close, presence is dropped                             |
| Malformed / hostile update               | Rejected by schema, decoder bounds or CRDT validation; error code to client               |
| Forged ops for another client            | Rejected with `forbidden`                                                                 |
| Half-open TCP connection                 | Heartbeat terminates it within ~60s, presence removed                                     |
| Server loses its database                | Clients resend _their own_ ops. Ops by clients that never reconnect are lost (limitation) |

## 5. Alternatives considered

**Operational transformation (OT).** OT needs a central server to order operations and
transformation functions whose correctness (the TP1/TP2 properties) is notoriously hard to
get right. Offline editing for long periods is painful. A CRDT moves the complexity into the
data structure and lets any replica merge any other replica's operations with no server
coordination. That is what makes the offline toggle trivial. The cost is metadata: an id,
a Lamport value and an origin per character, plus tombstones.

**Yjs / Automerge.** Production-grade and much faster (Yjs uses YATA with run-length items
and an optimised GC). Using one would have hidden every interesting decision. The protocol
here follows the shape of Yjs's (state-vector sync, a separate awareness channel), so moving
to Yjs later would be a contained change.

**YATA / Fugue instead of RGA.** RGA was chosen because its placement rule is short and easy
to reason about. Its known weakness is **backward interleaving**: two users who type
concurrently at the same position by repeatedly moving the cursor left can have their
characters interleaved. Forward typing, the common case, never interleaves, because each
character's origin is the previous character. Fugue (Weidner & Kleppmann, 2023) gives
maximal non-interleaving and would be the next step.

**JSON vs binary envelope.** Control messages are JSON validated by zod, which is easy to
debug and evolve. Updates are binary inside the JSON, base64-encoded, which costs 33% on the
wire. A binary envelope would remove that overhead. The tradeoff was taken for simplicity.

**SQLite vs Postgres/S3.** One process owns the rooms, so an embedded database with
synchronous, single-statement writes is simpler and faster than a network round trip.
Section 7 discusses multi-node storage.

## 6. Garbage collection

Implemented:

1. **Log compaction**: the update log is folded into a snapshot periodically and when a room
   is unloaded.
2. **Tombstone content GC on the wire**: deleted text is never sent to new replicas or
   written into snapshots; only ids are kept.

Not implemented: **removing tombstone items** entirely. That is only safe once every replica
that could still reference them has seen the delete (causal stability). The set of replicas is
open-ended here (any browser tab might come back from offline), so this would need a
membership protocol or an epoch/rebase scheme in which stale clients must reload. See
`INTERVIEW_NOTES.md`.

## 7. Scaling sketch (not implemented)

- **Shard by room**: consistent hashing of room → node, with a routing layer (or sticky
  load-balancer key) so that all members of a room land on the same process. A room is the
  unit of consistency; nothing crosses rooms.
- **Cold storage**: snapshots in object storage (S3) keyed by room, with the update-log tail in
  a durable log (Postgres, DynamoDB or Kafka). A node that takes over a room loads snapshot +
  tail.
- **Memory**: unload idle rooms (already done when a room empties). Millions of documents are
  mostly cold blobs; only active rooms need a node.
- **Hot rooms**: fan-out is O(members) per update. Beyond a few hundred members, put a pub/sub
  tier behind the room owner, or relay ops peer-to-peer.
- **State-vector growth**: every editing session gets a new client id, so the vector grows
  without bound. Fix by reusing client ids per device (stored locally) and periodically
  rebasing documents into a fresh epoch.
