import type { Config } from './config.js';

type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level | 'silent', number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 99,
};

export type Logger = Record<Level, (message: string, fields?: Record<string, unknown>) => void>;

/** Minimal structured logger writing one JSON object per line. */
export const createLogger = (level: Config['LOG_LEVEL']): Logger => {
  const write =
    (at: Level) =>
    (message: string, fields: Record<string, unknown> = {}): void => {
      if (ORDER[at] < ORDER[level]) return;
      const line = JSON.stringify({
        time: new Date().toISOString(),
        level: at,
        message,
        ...fields,
      });
      (at === 'error' || at === 'warn' ? process.stderr : process.stdout).write(`${line}\n`);
    };
  return { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error') };
};
