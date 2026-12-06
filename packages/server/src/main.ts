import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { createWeaveServer } from './server.js';

const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL);
const server = createWeaveServer({ config, logger });

const shutdown = (signal: string): void => {
  logger.info('received signal', { signal });
  server.stop().then(
    () => process.exit(0),
    (error: unknown) => {
      logger.error('shutdown failed', { error: String(error) });
      process.exit(1);
    },
  );
};

process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));

server.start().catch((error: unknown) => {
  logger.error('failed to start', { error: String(error) });
  process.exit(1);
});
