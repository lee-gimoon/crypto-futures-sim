import { buildApp } from './app.js';
import { describeProxyMisconfiguration, loadConfig } from './config.js';
import { disconnectPrisma } from './db/prisma.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const proxyWarning = describeProxyMisconfiguration(config);
  if (proxyWarning) console.warn(`[config] ${proxyWarning}`);
  const app = await buildApp({ config });

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    await app.close();
    await disconnectPrisma();
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });

  await app.listen({ port: config.PORT, host: config.HOST });
}

main().catch((err) => {
  console.error('Failed to start CryptoFutures Sim server:', err);
  process.exit(1);
});
