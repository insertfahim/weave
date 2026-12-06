import { z } from 'zod';
import { MAX_STATE_VECTOR_ENTRIES, MAX_UPDATE_BASE64, PROTOCOL_VERSION } from './limits.js';

const token = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'must be 1-64 URL-safe characters');

export const roomNameSchema = token;
export const clientIdSchema = token;

const seqSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const stateVectorSchema = z
  .record(clientIdSchema, seqSchema)
  .refine((sv) => Object.keys(sv).length <= MAX_STATE_VECTOR_ENTRIES, 'state vector too large');

export const base64UpdateSchema = z
  .string()
  .min(4)
  .max(MAX_UPDATE_BASE64)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'must be base64');

export const userSchema = z.object({
  name: z.string().trim().min(1).max(32),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #rrggbb color'),
});

const idSchema = z.object({ client: clientIdSchema, seq: seqSchema.min(1) });

/** A cursor endpoint anchored to a CRDT element (see Doc.relativePosition). */
export const relativePositionSchema = z.object({ after: idSchema.nullable() });

export const selectionSchema = z.object({
  anchor: relativePositionSchema,
  head: relativePositionSchema,
});

export const awarenessStateSchema = z.object({
  user: userSchema,
  selection: selectionSchema.nullable(),
});

export const helloMessageSchema = z.object({
  type: z.literal('hello'),
  version: z.literal(PROTOCOL_VERSION),
  room: roomNameSchema,
  clientId: clientIdSchema,
  stateVector: stateVectorSchema,
  awareness: awarenessStateSchema,
});

export const updateMessageSchema = z.object({
  type: z.literal('update'),
  update: base64UpdateSchema,
});

export const clientAwarenessMessageSchema = z.object({
  type: z.literal('awareness'),
  state: awarenessStateSchema,
});

/** Every message a client may send. The server validates against this. */
export const clientMessageSchema = z.discriminatedUnion('type', [
  helloMessageSchema,
  updateMessageSchema,
  clientAwarenessMessageSchema,
]);

export const peerSchema = z.object({ clientId: clientIdSchema, state: awarenessStateSchema });

export const errorCodeSchema = z.enum([
  'bad_request',
  'not_joined',
  'already_joined',
  'invalid_update',
  'forbidden',
  'rate_limited',
  'room_full',
]);

/** Every message the server may send. Clients validate against this. */
export const serverMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('welcome'),
    update: base64UpdateSchema.nullable(),
    stateVector: stateVectorSchema,
    peers: z.array(peerSchema),
  }),
  z.object({ type: z.literal('update'), update: base64UpdateSchema }),
  z.object({
    type: z.literal('awareness'),
    clientId: clientIdSchema,
    state: awarenessStateSchema.nullable(),
  }),
  z.object({ type: z.literal('error'), code: errorCodeSchema, message: z.string() }),
]);

export type User = z.infer<typeof userSchema>;
export type Selection = z.infer<typeof selectionSchema>;
export type AwarenessState = z.infer<typeof awarenessStateSchema>;
export type Peer = z.infer<typeof peerSchema>;
export type ErrorCode = z.infer<typeof errorCodeSchema>;
export type ClientMessage = z.infer<typeof clientMessageSchema>;
export type ServerMessage = z.infer<typeof serverMessageSchema>;
export type HelloMessage = z.infer<typeof helloMessageSchema>;
