import type { ErrorCode } from '@weave/protocol';

/** An error that maps to a protocol error code sent back to the client. */
export class ProtocolError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ProtocolError';
  }
}
