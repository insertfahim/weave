export interface BackoffOptions {
  readonly minDelayMs: number;
  readonly maxDelayMs: number;
}

/**
 * Exponential backoff with full jitter: a random delay in [0, min(max, base * 2^n)].
 * Jitter keeps many clients from reconnecting in lockstep after a server restart.
 */
export const backoffDelay = (
  attempt: number,
  { minDelayMs, maxDelayMs }: BackoffOptions,
  random: () => number = Math.random,
): number => {
  const ceiling = Math.min(maxDelayMs, minDelayMs * 2 ** attempt);
  return Math.max(minDelayMs, Math.round(random() * ceiling));
};
