import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { disconnectPrisma } from './db/prisma.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const app = await buildApp({ config });

  const shutdown = async () => {
    await app.close();
    await disconnectPrisma();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: config.PORT, host: config.HOST });
}

main().catch((err) => {
  console.error('Failed to start CryptoFutures Sim server:', err);
  process.exit(1);
});
