# Interview notes

Talking points and likely questions about weave, with short answers. File references point
into the repo so each claim can be shown in code.

## 30-second pitch

"weave is a real-time collaborative text editor. I wrote the sequence CRDT from scratch: an
RGA with Lamport ordering, a causal delivery buffer, state-vector delta sync and a
run-length-encoded binary format. Property-based tests show that random concurrent edits
across up to five replicas, delivered in random orders with duplicates, always converge.
Around it is a production-shaped WebSocket server with persistence, validation, rate
limiting, backpressure and graceful shutdown, plus a React client with live cursors and an
offline toggle that demonstrates the merge."

## Subtleties worth raising unprompted

1. **Why the RGA skip loop is correct** (`packages/crdt/src/doc.ts`, `integrateInsert`).
   Everything between an origin and the new item's final position either outranks it or is a
   descendant of something that does. Descendants have strictly higher Lamport values than
   their origin, so one forward scan that stops at the first lower-priority item is enough.
   The proof depends on `lamport(insert) > lamport(origin)`, so the CRDT **rejects** remote
   inserts that break it. Otherwise a malicious client could make replicas diverge.

2. **Interleaving anomaly.** Two users who type concurrently at the same spot never interleave
   when typing forwards: each character's origin is the previous character, so a run stays
   one subtree. When they type _backwards_ (repeated Home + type), RGA can interleave
   characters. Fugue fixes this. I would cite Kleppmann et al., "Interleaving anomalies in
   collaborative text editors" (PaPoC 2019).

3. **Two clocks, two jobs.** `seq` counts per client with no gaps (every insert _and_ delete
   increments it), so a state vector exactly describes what a replica has seen and drives
   delta sync and deduplication. `lamport` only orders concurrent siblings. Mixing the two up
   is a common bug.

4. **Causal buffer keyed by the missing dependency** (`causal-buffer.ts`). The naive approach
   ("retry the whole buffer until nothing changes") is O(n²) on interleaved histories.
   Parking each operation under the first dependency it is missing and waking only those
   waiters keeps the work O(n).

5. **Tombstone growth.** Deletes never free memory in the CRDT. Mitigations here: deleted
   content is not sent on the wire or stored in snapshots (`TAG_INSERT_GC`), and the server
   log is compacted. Removing tombstones completely needs _causal stability_: every replica
   must have seen the delete, and no in-flight operation may reference the tombstone. With an
   open set of browser tabs that is not knowable, so the honest answer is an epoch scheme:
   rebase the document into a fresh epoch, and make clients that come back from an old epoch
   reload. Their offline edits get rebased as plain text diffs, which loses CRDT intent for
   those edits.

6. **Never drop CRDT updates silently** (`connection.ts`, `onRateLimited`). Dropping one
   update leaves a gap in that client's sequence, and the server would buffer all of its
   later operations forever. So rate-limited updates close the socket with 1013, and the
   reconnect handshake heals the gap. Presence is ephemeral and simply dropped.

7. **Backpressure without data loss.** A slow consumer first stops receiving presence, then
   gets disconnected. Because sync is state-based, a disconnect costs one handshake, never
   correctness.

8. **Authorship check.** The server only accepts operations whose `id.client` is the
   connection's client id. Otherwise one client could take over another client's sequence
   numbers and stall it permanently.

9. **Relative cursor positions.** Presence sends CRDT ids, not indices. An index goes stale
   as soon as a concurrent edit lands before it; an id stays attached to the character.
   `resolvePosition` returns `null` when presence arrives before the edit it refers to, so
   the UI hides that cursor instead of jumping it to position 0.

10. **Performance story with real numbers.** A naive flat array made loading a 100k-character
    document take about 10 s (O(n²)). Blocks of 512 items with cached visible counts
    brought it to about 0.22 s, roughly 47x faster. I measured before changing anything and
    kept the property tests green throughout, then added a multi-block test after checking
    with a deliberate mutation that the old tests could not catch a bug in block splitting.

## Likely questions

**Why a CRDT instead of OT?**
OT needs a central sequencer and transformation functions that are hard to prove correct, and
long offline periods are painful with it. A CRDT merges in any order with no coordination, so
offline editing and reconnecting are the same code path. The price is per-character metadata
and tombstones.

**Why not just use Yjs?**
In production I would. The point here was to own every decision. The protocol mirrors Yjs's
structure (state vectors, a separate awareness channel), so swapping it in would be contained.

**How do you know it converges?**
`packages/crdt/test/convergence.property.test.ts` uses fast-check to generate 2–5 replicas
and random inserts, deletes and partial out-of-order deliveries between them. It then
delivers everything to everyone in random order with roughly 30% duplicates and asserts the
text and state vectors are identical and nothing is left buffered. Other properties: gossip
delta sync converges, a full-state update round-trips, a single replica matches a plain
string, and remote change events replay to the same text. Breaking the tie-break
deliberately makes three properties fail with a two-operation counterexample, so the tests
have teeth.

**What is the complexity?**
Local insert or delete: O(n/B + B) to find the position plus O(B) to splice. Remote insert:
the same, plus the skip over concurrent siblings. Delta encoding: O(k log k) for the k
missing operations (sorted by Lamport so the receiver can apply them in one pass). Memory:
O(total characters ever inserted).

**What happens if the server crashes?**
Each accepted delta is appended to SQLite (WAL) before it is broadcast. On restart the room is
rebuilt from snapshot + log. Clients reconnect with jittered backoff and push any of their own
operations the server lacks.

**How would you scale to millions of documents?**
Rooms are independent, so shard by room with consistent hashing and sticky routing. Most
documents are cold, so keep them as snapshots in object storage and load on demand. Store the
update-log tail in a durable log. Unload idle rooms. For a single huge room, split fan-out
into a pub/sub tier. Watch state-vector growth by reusing per-device client ids.

**How would you add rich text?**
Formatting as marks anchored to CRDT ids (Peritext-style), or a tree CRDT for block
structure. The relative-position machinery already exists.

**What would you change first?**
(1) Fugue for non-interleaving. (2) A binary WebSocket envelope to drop base64's 33%
overhead. (3) Run-length items in memory, not just on the wire. (4) Auth with per-room
permissions. (5) Client-side persistence (IndexedDB) so offline edits survive a reload.

**Where are the concurrency bugs likely to be?**
In the editor binding rather than the CRDT: IME composition while remote edits arrive, and
the textarea losing selection on value assignment. Composition is guarded, but remote edits
during composition are applied immediately (see the limitations in the README).

**Why SQLite and synchronous writes?**
One process owns all rooms, and each write is a single indexed insert, typically
microseconds. An async network database would add a round trip to every keystroke batch for
no gain at this scale.
