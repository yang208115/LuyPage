import { loadConfigFromEnv, startLuyPageNodeServer } from './server';

export function assertSupportedNodeVersion(version = process.versions.node): void {
  const [majStr = '0', minStr = '0'] = version.split('.');
  const major = Number(majStr);
  const minor = Number(minStr);
  if (major < 22 || (major === 22 && minor < 16)) {
    throw new Error(
      `LuyPage VPS Node host requires Node.js >= 22.16.0 (for node:sqlite statement.columns()), found v${version}`,
    );
  }
}

async function main() {
  assertSupportedNodeVersion();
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
