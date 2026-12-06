/**
 * Token bucket: holds up to `burst` tokens and refills `ratePerSec` tokens per
 * second. Each accepted message spends one token. `now` is injectable so
 * tests do not depend on wall-clock time.
 */
export class TokenBucket {
  private tokens: number;
  private updatedAt: number;

  constructor(
    private readonly ratePerSec: number,
    private readonly burst: number,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.tokens = burst;
    this.updatedAt = now();
  }

  tryTake(cost = 1): boolean {
    this.refill();
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }

  private refill(): void {
    const now = this.now();
    const elapsedSec = (now - this.updatedAt) / 1000;
    this.tokens = Math.min(this.burst, this.tokens + elapsedSec * this.ratePerSec);
    this.updatedAt = now;
  }
}
