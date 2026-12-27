import { loadConfigFromEnv, startLuyPageNodeServer } from './server';

async function main() {
  const config = loadConfigFromEnv();
  const running = await startLuyPageNodeServer(config);
  const proto = config.authMode === 'mtls' ? 'https' : 'http';
  console.log(
    JSON.stringify({
      event: 'luypage_server_started',
      url: `${proto}://${config.host}:${running.port}`,
      authMode: config.authMode,
      dbPath: config.dbPath,
    }),
  );

  const shutdown = (signal: string) => {
    console.log(JSON.stringify({ event: 'luypage_server_stopping', signal }));
    void running.close().then(() => process.exit(0));
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

void main().catch(err => {
  console.error(
    JSON.stringify({
      event: 'luypage_server_fatal',
      message: err instanceof Error ? err.message : String(err),
    }),
  );
  process.exit(1);
});
