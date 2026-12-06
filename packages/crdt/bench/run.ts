/**
 * CRDT micro-benchmarks. Run with `npm run bench -w @weave/crdt`.
 * Each task performs a fixed amount of work per iteration (`ops`), so the
 * report shows both per-iteration latency and derived operations per second.
 */
import { Bench } from 'tinybench';
import { Doc } from '../src/index.js';

const SMALL = 10_000;
const LARGE = 100_000;
const EDITS = 1_000;

const typed = (length: number, clientId = 'a'): Doc => {
  const doc = new Doc({ clientId });
  for (let i = 0; i < length; i++) doc.insert(i, 'x');
  return doc;
};

/** Deterministic pseudo-random fractions so every run does identical work. */
const fractions = (count: number, seed: number): number[] => {
  let state = seed;
  return Array.from({ length: count }, () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  });
};

const insertAtFractions = (doc: Doc, at: readonly number[], text: string): void => {
  for (const f of at) doc.insert(Math.floor(f * (doc.length + 1)), text);
};

const smallDoc = typed(SMALL);
const smallState = smallDoc.encodeStateAsUpdate();
const largeDoc = typed(LARGE);
const largeState = largeDoc.encodeStateAsUpdate();
const randomAt = fractions(EDITS, 42);
const remote = Doc.fromUpdate(smallState, { clientId: 'b' });
insertAtFractions(remote, fractions(EDITS, 7), 'b');
const remoteDelta = remote.encodeStateAsUpdate(smallDoc.stateVector());

interface Task {
  readonly name: string;
  readonly ops: number;
  readonly fn: () => void;
  readonly beforeEach?: () => void;
}

let scratch = new Doc();
const fresh = (state: Uint8Array) => () => {
  scratch = Doc.fromUpdate(state, { clientId: 'local' });
};

const tasks: readonly Task[] = [
  { name: `append ${SMALL} chars (1 insert each)`, ops: SMALL, fn: () => void typed(SMALL) },
  {
    name: `${EDITS} random inserts, ${SMALL}-char doc`,
    ops: EDITS,
    beforeEach: fresh(smallState),
    fn: () => insertAtFractions(scratch, randomAt, 'z'),
  },
  {
    name: `${EDITS} random inserts, ${LARGE}-char doc`,
    ops: EDITS,
    beforeEach: fresh(largeState),
    fn: () => insertAtFractions(scratch, randomAt, 'z'),
  },
  {
    name: `merge ${EDITS} concurrent remote inserts, ${SMALL}-char doc`,
    ops: EDITS,
    beforeEach: fresh(smallState),
    fn: () => scratch.applyUpdate(remoteDelta),
  },
  {
    name: `load ${LARGE}-char doc from full-state update`,
    ops: LARGE,
    fn: () => void Doc.fromUpdate(largeState),
  },
  {
    name: `encode ${LARGE}-char doc as full-state update`,
    ops: LARGE,
    fn: () => void largeDoc.encodeStateAsUpdate(),
  },
];

// Each task runs for at least BENCH_TIME ms and BENCH_ITERATIONS iterations.
const bench = new Bench({
  time: Number(process.env.BENCH_TIME ?? 2_000),
  iterations: Number(process.env.BENCH_ITERATIONS ?? 20),
  warmupIterations: 5,
});
for (const task of tasks) {
  bench.add(task.name, task.fn, task.beforeEach ? { beforeEach: task.beforeEach } : {});
}
await bench.run();

const rows = bench.tasks.map((t, i) => {
  const result = t.result;
  const task = tasks[i] as Task;
  if (result.state !== 'completed') return { task: task.name, state: result.state };
  const meanMs = result.latency.mean;
  return {
    task: task.name,
    'mean ms': meanMs.toFixed(2),
    'p99 ms': (result.latency.p99 ?? 0).toFixed(2),
    'ops/s': Math.round((task.ops / meanMs) * 1000).toLocaleString('en-US'),
    samples: result.latency.samplesCount,
  };
});
console.table(rows);
console.info(
  `full-state update: ${SMALL} chars = ${smallState.length} bytes, ${LARGE} chars = ${largeState.length} bytes`,
);
console.info(`remote delta for ${EDITS} scattered inserts = ${remoteDelta.length} bytes`);
console.info(`node ${process.version} on ${process.platform}/${process.arch}`);
