/** Limits shared by client and server so both sides agree on what is valid. */
export const PROTOCOL_VERSION = 1;
/** Max size of one WebSocket frame accepted by the server. */
export const MAX_MESSAGE_BYTES = 2 * 1024 * 1024;
/** Max base64 length of an update; leaves headroom for the JSON envelope. */
export const MAX_UPDATE_BASE64 = MAX_MESSAGE_BYTES - 1024;
export const MAX_STATE_VECTOR_ENTRIES = 10_000;
export const MAX_PEERS_PER_ROOM = 64;
