/** Raised when an update or operation is structurally or semantically invalid. */
export class CrdtError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CrdtError';
  }
}
