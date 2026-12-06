import { z } from 'zod';

const int = (fallback: number) => z.coerce.number().int().positive().default(fallback);

const configSchema = z.object({
  PORT: z.coerce.number().int().min(0).max(65535).default(8787),
  HOST: z.string().default('0.0.0.0'),
  /** SQLite file path, or ":memory:" for an ephemeral store. */
  DB_PATH: z.string().default('./data/weave.db'),
  /** Directory of the built web client to serve; empty disables static hosting. */
  STATIC_DIR: z.string().default(''),
  /** Fold the update log into a snapshot after this many updates. */
  SNAPSHOT_EVERY: int(200),
  /** Token bucket: sustained messages per second and burst size, per connection. */
  RATE_MESSAGES_PER_SEC: int(100),
  RATE_BURST: int(300),
  /** Send buffer thresholds (bytes) for backpressure. */
  BACKPRESSURE_SOFT_BYTES: int(512 * 1024),
  BACKPRESSURE_HARD_BYTES: int(8 * 1024 * 1024),
  SHUTDOWN_TIMEOUT_MS: int(5_000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
});

export type Config = z.infer<typeof configSchema>;

/** Parses configuration from environment variables, failing fast with a readable message. */
export const loadConfig = (env: Record<string, string | undefined> = process.env): Config => {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`invalid configuration: ${issues}`);
  }
  return result.data;
};

/** Defaults with overrides, for tests and embedding. */
export const configWith = (overrides: Partial<Config>): Config => ({
  ...loadConfig({}),
  ...overrides,
});
