import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  REVOCATION_DOMAIN_PREFIX,
  RevocationGuard,
  type RevocationSnapshot,
} from '../../apps/api/src/node/luyca-guard';
import {
  createNodeHttpsConnectorTransport,
  nodeHttpsConnectorTransport,
} from '../../apps/api/src/node/mtls-transport';
import { startLuyPageNodeServer, type RunningLuyPageNodeServer } from '../../apps/api/src/node/server';
import { SqliteD1Database } from '../../apps/api/src/node/sqlite-d1';

interface CertBundle {
  certPem: string;
  keyPem: string;
}

function generateTestPki(dir: string) {
  const caKey = path.join(dir, 'ca.key');
  const caCert = path.join(dir, 'ca.crt');
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:prime256v1',
    '-nodes',
    '-keyout',
    caKey,
    '-out',
    caCert,
    '-days',
    '2',
    '-subj',
    '/CN=Luy Test Identity CA',
  ]);

  function issueCert(name: string, extLines: string[]): CertBundle {
    const keyFile = path.join(dir, `${name}.key`);
    const csrFile = path.join(dir, `${name}.csr`);
    const crtFile = path.join(dir, `${name}.crt`);
    const extFile = path.join(dir, `${name}.ext`);
    writeFileSync(extFile, extLines.join('\n'));
    execFileSync('openssl', [
      'req',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      keyFile,
      '-out',
      csrFile,
      '-subj',
      `/CN=${name}`,
    ]);
    execFileSync('openssl', [
      'x509',
      '-req',
      '-in',
      csrFile,
      '-CA',
      caCert,
      '-CAkey',
      caKey,
      '-CAcreateserial',
      '-out',
      crtFile,
      '-days',
      '2',
      '-extfile',
      extFile,
    ]);
    return {
      certPem: readFileSync(crtFile, 'utf8'),
      keyPem: readFileSync(keyFile, 'utf8'),
    };
  }

  const server = issueCert('server', [
    'basicConstraints = critical, CA:FALSE',
    'keyUsage = critical, digitalSignature, keyEncipherment',
    'extendedKeyUsage = serverAuth',
    'subjectAltName = IP:127.0.0.1, DNS:localhost',
  ]);

  const adminClient = issueCert('admin-client', [
    'basicConstraints = critical, CA:FALSE',
    'keyUsage = critical, digitalSignature',
    'extendedKeyUsage = clientAuth',
    'subjectAltName = URI:spiffe://luyca.internal/admin/id_01arz3ndektsv4rrffq69g5fav',
  ]);

  const personalPhone = issueCert('personal-phone', [
    'basicConstraints = critical, CA:FALSE',
    'keyUsage = critical, digitalSignature',
    'extendedKeyUsage = clientAuth',
    'subjectAltName = URI:spiffe://luyca.internal/personal/id_01arz3ndektsv4rrffq69g5fbw',
  ]);

  const deviceNode = issueCert('device-node', [
    'basicConstraints = critical, CA:FALSE',
    'keyUsage = critical, digitalSignature',
    'extendedKeyUsage = clientAuth',
    'subjectAltName = URI:spiffe://luyca.internal/device/id_01arz3ndektsv4rrffq69g5fcx',
  ]);

  const readonlyWorkload = issueCert('readonly-workload', [
    'basicConstraints = critical, CA:FALSE',
    'keyUsage = critical, digitalSignature',
    'extendedKeyUsage = clientAuth',
    'subjectAltName = URI:spiffe://luyca.internal/workload/id_01arz3ndektsv4rrffq69g5fdy',
  ]);

  const unpinnedOtherWorkload = issueCert('other-workload', [
    'basicConstraints = critical, CA:FALSE',
    'keyUsage = critical, digitalSignature',
    'extendedKeyUsage = clientAuth',
    'subjectAltName = URI:spiffe://luyca.internal/workload/id_01arz3ndektsv4rrffq69g5fzz',
  ]);

  return {
    caPem: readFileSync(caCert, 'utf8'),
    server,
    adminClient,
    personalPhone,
    deviceNode,
    readonlyWorkload,
    unpinnedOtherWorkload,
  };
}

function mtlsFetch(
  port: number,
  caPem: string,
  origin: string,
  options: {
    method?: string;
    path: string;
    client?: CertBundle;
    headers?: Record<string, string>;
    body?: unknown;
  },
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; json: Record<string, unknown>; text: string }> {
  return new Promise((resolve, reject) => {
    const rawBody =
      options.body === undefined
        ? undefined
        : typeof options.body === 'string'
          ? options.body
          : JSON.stringify(options.body);
    const req = httpsRequest(
      {
        hostname: '127.0.0.1',
        port,
        path: options.path,
        method: options.method ?? 'GET',
        ca: caPem,
        ...(options.client ? { cert: options.client.certPem, key: options.client.keyPem } : {}),
        headers: {
          Origin: origin,
          ...(rawBody !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...options.headers,
        },
      },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: Record<string, unknown> = {};
          try {
            json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
          } catch {
            /* HTML response */
          }
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            json,
            text,
          });
        });
      },
    );
    req.on('error', reject);
    if (rawBody !== undefined) req.write(rawBody);
    req.end();
  });
}

describe('VPS Node.js native LuyCA SPIFFE mTLS + local SQLite WAL host', () => {
  let tmpDir: string;
  let running: RunningLuyPageNodeServer;
  let pki: ReturnType<typeof generateTestPki>;
  let ed25519Private: ReturnType<typeof generateKeyPairSync>['privateKey'];
  let ed25519PubBase64: string;
  let origin: string;
  const webhookSecret = 'whsec_test_luyca_12345';
  const strongMasterKey = randomBytes(32).toString('hex');

  beforeAll(async () => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'luypage-mtls-test-'));
    pki = generateTestPki(tmpDir);

    const kp = generateKeyPairSync('ed25519');
    ed25519Private = kp.privateKey;
    const spkiDer = kp.publicKey.export({ format: 'der', type: 'spki' });
    ed25519PubBase64 = spkiDer.subarray(spkiDer.length - 32).toString('base64');

    const staticDir = path.join(tmpDir, 'static');
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>LuyPage</title>');

    running = await startLuyPageNodeServer({
      host: '127.0.0.1',
      port: 0,
      authMode: 'mtls',
      appOrigin: '',
      ownerDisplayName: '运阳',
      masterKey: strongMasterKey,
      directConnectOrigins: ['https://ca.int.lyuy.top', 'https://ops.int.lyuy.top'],
      dbPath: path.join(tmpDir, 'luypage.db'),
      migrationsDir: path.resolve('packages/persistence/migrations'),
      staticDir,
      tls: {
        certPem: pki.server.certPem,
        keyPem: pki.server.keyPem,
        identityCaPem: pki.caPem,
      },
      workload: {
        expectedIdentityId: 'id_01arz3ndektsv4rrffq69g5fdy',
      },
      luyca: {
        revocationPubkeyBase64: ed25519PubBase64,
        revocationCachePath: path.join(tmpDir, 'revocations.json'),
        webhookToken: webhookSecret,
      },
    });
    origin = `https://127.0.0.1:${running.port}`;
  });

  afterAll(async () => {
    if (running) await running.close();
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  function signSnapshot(snapshot: RevocationSnapshot): string {
    const payload = JSON.stringify(snapshot);
    const sig = cryptoSign(null, Buffer.from(REVOCATION_DOMAIN_PREFIX + payload, 'utf8'), ed25519Private);
    return JSON.stringify({
      format: 'luyca-revocations-v1',
      payload,
      publicKeyBase64: ed25519PubBase64,
      signatureBase64: sig.toString('base64'),
    });
  }

  it('fails closed (503) before first signed revocation snapshot, enforces CSP & webhook size cap, and blocks non-human/high-privilege misuse', async () => {
    // 1. P0-02: Before any verified snapshot is ingested, /api/health reports revocationReady=false and /api/session fails closed with 503!
    const healthBefore = await mtlsFetch(running.port, pki.caPem, origin, { path: '/api/health' });
    expect(healthBefore.status).toBe(200);
    expect(healthBefore.json.revocationReady).toBe(false);

    const sessionBeforeSnap = await mtlsFetch(running.port, pki.caPem, origin, {
      path: '/api/session',
      client: pki.adminClient,
    });
    expect(sessionBeforeSnap.status).toBe(503);
    expect((sessionBeforeSnap.json.error as { code: string }).code).toBe('REVOCATION_UNINITIALIZED');

    // 2. P2-19: HTML SPA response serves strict Content-Security-Policy with approved direct connect-src origins
    const htmlRes = await mtlsFetch(running.port, pki.caPem, origin, { path: '/hub/ca' });
    expect(htmlRes.status).toBe(200);
    const csp = String(htmlRes.headers['content-security-policy'] ?? '');
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self' https://ca.int.lyuy.top https://ops.int.lyuy.top");
    expect(htmlRes.headers['cross-origin-opener-policy']).toBe('same-origin');
    const bookmarklet = await mtlsFetch(running.port, pki.caPem, origin, { path: '/bookmarks/add' });
    expect(bookmarklet.headers['cross-origin-opener-policy']).toBe('unsafe-none');
    expect(bookmarklet.headers['content-security-policy']).toBe(csp);
    expect(bookmarklet.headers['referrer-policy']).toBe('no-referrer');

    // 3. P1-09: Oversized (>512 KiB) webhook payload is rejected with 413 during streaming read
    const oversizedWh = await mtlsFetch(running.port, pki.caPem, origin, {
      method: 'POST',
      path: '/api/luyca/revocations',
      headers: { Authorization: `Bearer ${webhookSecret}` },
      body: 'x'.repeat(530 * 1024),
    });
    expect(oversizedWh.status).toBe(413);

    // 4. Ingest initial verified revocation snapshot v1
    const initWh = await mtlsFetch(running.port, pki.caPem, origin, {
      method: 'POST',
      path: '/api/luyca/revocations',
      headers: { Authorization: `Bearer ${webhookSecret}` },
      body: signSnapshot({
        version: 1,
        issuedAt: new Date().toISOString(),
        parentMap: {},
        retiredIdentities: [],
        revokedSerials: [],
      }),
    });
    expect(initWh.status).toBe(200);

    // Unauthenticated & device role still rejected with 403
    const anon = await mtlsFetch(running.port, pki.caPem, origin, { path: '/api/session' });
    expect(anon.status).toBe(403);
    const deviceRes = await mtlsFetch(running.port, pki.caPem, origin, {
      path: '/api/session',
      client: pki.deviceNode,
    });
    expect(deviceRes.status).toBe(403);
    expect((deviceRes.json.error as { code: string }).code).toBe('ROLE_FORBIDDEN');
  });

  it('requires a human client certificate and the configured origin for quick-add on SQLite', async () => {
    const request = {
      method: 'POST', path: '/api/bookmarks/quick-add',
      body: { url: 'https://example.test/quick#note', title: '快速收藏' },
    };
    expect((await mtlsFetch(running.port, pki.caPem, origin, request)).status).toBe(403);
    const authenticated = { ...request, client: pki.personalPhone };
    expect((await mtlsFetch(running.port, pki.caPem, 'https://other.test', authenticated)).status).toBe(403);
    const result = await mtlsFetch(running.port, pki.caPem, origin, authenticated);
    expect(result.status).toBe(201);
    expect(result.json).toMatchObject({ data: request.body });
    expect((await mtlsFetch(running.port, pki.caPem, origin, authenticated)).json)
      .toMatchObject({ error: { code: 'DUPLICATE_URL' } });
  });

  it('enforces workload-only connector certificates, blocks personal-role admin escalation, and enforces cascading revocations', async () => {
    const adminSession = await mtlsFetch(running.port, pki.caPem, origin, {
      path: '/api/session',
      client: pki.adminClient,
    });
    expect(adminSession.status).toBe(200);
    expect(adminSession.json).toMatchObject({
      role: 'admin',
      spiffeId: 'spiffe://luyca.internal/admin/id_01arz3ndektsv4rrffq69g5fav',
      certificateName: 'admin-client',
    });
    const phoneSession = await mtlsFetch(running.port, pki.caPem, origin, {
      path: '/api/session',
      client: pki.personalPhone,
    });
    expect(phoneSession.json).toMatchObject({
      user: adminSession.json.user,
      role: 'personal',
      spiffeId: 'spiffe://luyca.internal/personal/id_01arz3ndektsv4rrffq69g5fbw',
      certificateName: 'personal-phone',
    });

    // P0-01: Uploading an admin or personal mTLS certificate into server-side service_connections MUST be rejected (422)!
    const rejectAdminPem = await mtlsFetch(running.port, pki.caPem, origin, {
      method: 'PUT',
      path: '/api/integrations/connections',
      client: pki.adminClient,
      body: {
        operationId: crypto.randomUUID(),
        provider: 'luyca',
        name: 'LuyCA',
        baseUrl: 'https://ca.int.lyuy.top',
        authMode: 'mtls_cert',
        credentials: {
          clientCertPem: pki.adminClient.certPem,
          clientKeyPem: pki.adminClient.keyPem,
        },
      },
    });
    expect(rejectAdminPem.status).toBe(422);

    // P0-01: Uploading a DIFFERENT (unpinned) workload certificate MUST also be rejected (422)!
    const rejectOtherWorkload = await mtlsFetch(running.port, pki.caPem, origin, {
      method: 'PUT',
      path: '/api/integrations/connections',
      client: pki.adminClient,
      body: {
        operationId: crypto.randomUUID(),
        provider: 'luyca',
        name: 'Unpinned Other Workload',
        baseUrl: 'https://ca.int.lyuy.top',
        authMode: 'mtls_cert',
        credentials: {
          clientCertPem: pki.unpinnedOtherWorkload.certPem,
          clientKeyPem: pki.unpinnedOtherWorkload.keyPem,
        },
      },
    });
    expect(rejectOtherWorkload.status).toBe(422);

    // Uploading the single pinned read-only workload certificate succeeds!
    const acceptWorkloadPem = await mtlsFetch(running.port, pki.caPem, origin, {
      method: 'PUT',
      path: '/api/integrations/connections',
      client: pki.adminClient,
      body: {
        operationId: crypto.randomUUID(),
        provider: 'luyca',
        name: 'LuyCA Workload Readonly',
        baseUrl: 'https://ca.int.lyuy.top',
        authMode: 'mtls_cert',
        credentials: {
          clientCertPem: pki.readonlyWorkload.certPem,
          clientKeyPem: pki.readonlyWorkload.keyPem,
        },
      },
    });
    expect(acceptWorkloadPem.status).toBe(200);

    // P0-01: Personal phone session can read todos/workspaces, CANNOT modify connectors or call privileged BFF proxy routes!
    const phoneAttemptSaveConn = await mtlsFetch(running.port, pki.caPem, origin, {
      method: 'PUT',
      path: '/api/integrations/connections',
      client: pki.personalPhone,
      body: {
        operationId: crypto.randomUUID(),
        provider: 'metapi',
        name: 'Metapi',
        baseUrl: 'http://127.0.0.1:4000',
        authMode: 'none',
      },
    });
    expect(phoneAttemptSaveConn.status).toBe(403);
    expect((phoneAttemptSaveConn.json.error as { code: string }).code).toBe('ADMIN_ROLE_REQUIRED');

    const directOnlyRoute = await mtlsFetch(running.port, pki.caPem, origin, {
      method: 'POST',
      path: '/api/integrations/luyca/ssh/sign-user',
      client: pki.adminClient,
      body: { publicKey: 'ssh-ed25519 AAAATEST', principals: ['yang'], ttlHours: 12 },
    });
    expect(directOnlyRoute.status).toBe(403);
    expect((directOnlyRoute.json.error as { code: string }).code).toBe('DIRECT_BROWSER_MTLS_REQUIRED');

    // Single-owner data sharing + cascading revocation v2
    const createdTodo = await mtlsFetch(running.port, pki.caPem, origin, {
      method: 'POST',
      path: '/api/todos',
      client: pki.adminClient,
      body: {
        operationId: crypto.randomUUID(),
        title: '检查家庭 PVE 备份快照',
        priority: 'high',
        dueDate: '2026-12-27',
      },
    });
    expect(createdTodo.status).toBe(201);

    const phoneTodos = await mtlsFetch(running.port, pki.caPem, origin, {
      path: '/api/todos',
      client: pki.personalPhone,
    });
    expect(phoneTodos.status).toBe(200);

    const parentHostUri = 'spiffe://luyca.internal/device/id_01arz3ndektsv4rrffq69g5fzz';
    const phoneUri = 'spiffe://luyca.internal/personal/id_01arz3ndektsv4rrffq69g5fbw';
    const envV2 = signSnapshot({
      version: 2,
      issuedAt: new Date().toISOString(),
      parentMap: { [phoneUri]: parentHostUri },
      retiredIdentities: [parentHostUri],
      revokedSerials: [],
    });

    const okWh = await mtlsFetch(running.port, pki.caPem, origin, {
      method: 'POST',
      path: '/api/luyca/revocations',
      headers: { Authorization: `Bearer ${webhookSecret}` },
      body: envV2,
    });
    expect(okWh.status).toBe(200);

    const revokedPhone = await mtlsFetch(running.port, pki.caPem, origin, {
      path: '/api/todos',
      client: pki.personalPhone,
    });
    expect(revokedPhone.status).toBe(403);
    expect((revokedPhone.json.error as { code: string }).code).toBe('IDENTITY_RETIRED');

    // Rollback v1 rejected with 409
    const rollbackWh = await mtlsFetch(running.port, pki.caPem, origin, {
      method: 'POST',
      path: '/api/luyca/revocations',
      headers: { Authorization: `Bearer ${webhookSecret}` },
      body: signSnapshot({
        version: 1,
        issuedAt: new Date().toISOString(),
        parentMap: {},
        retiredIdentities: [],
        revokedSerials: [],
      }),
    });
    expect(rollbackWh.status).toBe(409);
  });

  it('recovers RevocationGuard disk persistence on retry after initial write failure (P1-05) and rejects bad public keys', async () => {
    expect(
      () =>
        new RevocationGuard({
          trustedPublicKeyBase64: 'replace_with_32_byte_base64_ed25519_pubkey',
          cacheFilePath: path.join(tmpDir, 'bad.json'),
        }),
    ).toThrow();

    const lockedParent = path.join(tmpDir, 'locked-cache-dir');
    mkdirSync(lockedParent, { recursive: true });
    const cacheFile = path.join(lockedParent, 'revocations.json');
    const guard = new RevocationGuard({
      trustedPublicKeyBase64: ed25519PubBase64,
      cacheFilePath: cacheFile,
    });

    const retiredUri = 'spiffe://luyca.internal/personal/id_01arz3ndektsv4rrffq69g5fbw';
    const envV3 = signSnapshot({
      version: 3,
      issuedAt: new Date().toISOString(),
      parentMap: {},
      retiredIdentities: [retiredUri],
      revokedSerials: [],
    });

    // Block file creation by making directory read-only (0o500)
    chmodSync(lockedParent, 0o500);
    try {
      await expect(guard.ingestEnvelope(envV3)).rejects.toThrow();
      // Memory MUST already enforce v3 revocations even though disk write failed!
      expect(guard.getSnapshot()?.version).toBe(3);
      expect(guard.getPersistedVersion()).toBeNull();
      expect(guard.isIdentityRevoked(retiredUri)).toBe(true);
      expect(existsSync(cacheFile)).toBe(false);
    } finally {
      chmodSync(lockedParent, 0o700);
    }

    // Retry the exact same v3 envelope -> MUST write to disk instead of skipping!
    await guard.ingestEnvelope(envV3);
    expect(guard.getPersistedVersion()).toBe(3);
    expect(existsSync(cacheFile)).toBe(true);

    // Simulated process restart loads v3 from disk and rejects v2 rollback
    const restartedGuard = new RevocationGuard({
      trustedPublicKeyBase64: ed25519PubBase64,
      cacheFilePath: cacheFile,
    });
    const loaded = await restartedGuard.loadFromDisk();
    expect(loaded?.version).toBe(3);
  });

  it('rejects mid-stream disconnects promptly in nodeHttpsConnectorTransport without hanging (P1-08) and blocks full SSRF ranges (P1-07)', async () => {
    // 1. Mid-stream abrupt socket close test
    const brokenServer = createHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '1024' });
      res.write('{"partial":');
      setTimeout(() => {
        res.socket?.destroy();
      }, 20);
    });
    await new Promise<void>(r => brokenServer.listen(0, '127.0.0.1', () => r()));
    const brokenPort = (brokenServer.address() as { port: number }).port;

    const loopbackAllowedTransport = createNodeHttpsConnectorTransport({
      allowedPrivateHosts: ['127.0.0.1'],
    });
    const startedAt = Date.now();
    await expect(
      loopbackAllowedTransport({
        url: `http://127.0.0.1:${brokenPort}/stats`,
        provider: 'custom_http',
        authMode: 'none',
        timeoutMs: 300,
      }),
    ).rejects.toThrow(/意外断开|中断|不完整/);
    expect(Date.now() - startedAt).toBeLessThan(400);
    await new Promise<void>(r => brokenServer.close(() => r()));

    // 2. Full IPv6 link-local fe80::/10 (e.g. fe90::1, febf::1), NAT64 IMDS, and public-only provider targeting loopback
    for (const blockedReq of [
      { url: 'http://[fe90::1]:8080/test', provider: 'custom_http' as const },
      { url: 'http://[febf::1234]:8080/test', provider: 'custom_http' as const },
      { url: 'http://[64:ff9b::169.254.169.254]/latest', provider: 'custom_http' as const },
      { url: 'https://127.0.0.1:8443/user', provider: 'github' as const },
      { url: 'https://192.168.1.10/zones', provider: 'cloudflare' as const },
    ]) {
      await expect(
        nodeHttpsConnectorTransport({
          url: blockedReq.url,
          provider: blockedReq.provider,
          authMode: 'none',
        }),
      ).rejects.toThrow();
    }
  });

  it('adopts an existing D1/SQLite database lacking _luypage_migrations history without table-exists errors (P1-13) and caches weather on Node 22 (P2-18)', async () => {
    // 1. P1-13: Create a database with 0001..0008 applied, insert user data, strip _luypage_migrations, then run full 0001..0009 migrations!
    const adoptDbPath = path.join(tmpDir, 'adopted-d1.db');
    const partialMigrationsDir = path.join(tmpDir, 'migrations-0008');
    mkdirSync(partialMigrationsDir, { recursive: true });
    const allMigrationsDir = path.resolve('packages/persistence/migrations');
    for (const f of [
      '0001_core.sql',
      '0002_jobs.sql',
      '0003_homepage.sql',
      '0004_homepage_layout.sql',
      '0005_ai_settings.sql',
      '0006_memos.sql',
      '0007_workspaces_and_todos.sql',
      '0008_integrations_and_inbox.sql',
    ]) {
      copyFileSync(path.join(allMigrationsDir, f), path.join(partialMigrationsDir, f));
    }

    const seedDb = new SqliteD1Database(adoptDbPath);
    seedDb.applyMigrations(partialMigrationsDir);
    seedDb.sqlite.exec(
      "INSERT INTO users (id, created_at) VALUES ('u-legacy', '2026-01-01T00:00:00Z'); DROP TABLE _luypage_migrations;",
    );
    seedDb.close();

    // Reopen with full 0001..0011 migrations directory -> must detect 0001..0008 baseline and apply 0009..0011!
    const adoptedDb = new SqliteD1Database(adoptDbPath);
    const newlyApplied = adoptedDb.applyMigrations(allMigrationsDir);
    expect(newlyApplied).toEqual([
      '0009_phase3_integrations.sql',
      '0010_sync_fences_and_archive_reason.sql',
      '0011_github_workflow_failures.sql',
      '0012_backfill_legacy_github_ci_failures.sql',
      '0013_sub2api.sql',
    ]);
    const userRow = await adoptedDb
      .asD1()
      .prepare("SELECT id FROM users WHERE id = 'u-legacy'")
      .first<{ id: string }>();
    expect(userRow?.id).toBe('u-legacy');
    adoptedDb.close();

    // 2. P2-18: Node 22 weather service works without Workers global `caches`
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const urlStr = String(input);
      if (urlStr.includes('api.open-meteo.com/v1/forecast')) {
        return new Response(
          JSON.stringify({
            current: {
              time: 1_766_880_000,
              temperature_2m: 21.5,
              apparent_temperature: 22.0,
              relative_humidity_2m: 65,
              wind_speed_10m: 8.4,
              weather_code: 1,
              is_day: 1,
            },
            daily: {
              temperature_2m_min: [16.2],
              temperature_2m_max: [24.8],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch URL: ${urlStr}`);
    });

    try {
      const w1 = await mtlsFetch(running.port, pki.caPem, origin, {
        path: '/api/weather?latitude=23.13&longitude=113.26',
        client: pki.adminClient,
      });
      expect(w1.status).toBe(200);
      expect(w1.json.temperature).toBe(21.5);

      // Second call hits Node in-memory TTL cache without re-invoking fetch
      const w2 = await mtlsFetch(running.port, pki.caPem, origin, {
        path: '/api/weather?latitude=23.13&longitude=113.26',
        client: pki.adminClient,
      });
      expect(w2.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('boots standalone production SSR bundle in an isolated directory with zero node_modules (P0-03)', async () => {
    // Build fresh dist/server/index.mjs and run it inside /tmp outside any node_modules tree
    execFileSync('pnpm', ['build:node'], { cwd: path.resolve('.'), stdio: 'pipe' });

    const isolatedRoot = mkdtempSync(path.join(os.tmpdir(), 'luypage-runner-isolated-'));
    try {
      mkdirSync(path.join(isolatedRoot, 'dist/server'), { recursive: true });
      mkdirSync(path.join(isolatedRoot, 'apps/web/dist'), { recursive: true });
      copyFileSync(
        path.resolve('dist/server/index.mjs'),
        path.join(isolatedRoot, 'dist/server/index.mjs'),
      );
      writeFileSync(
        path.join(isolatedRoot, 'apps/web/dist/index.html'),
        '<!doctype html><title>Isolated</title>',
      );
      cpSync(
        path.resolve('packages/persistence/migrations'),
        path.join(isolatedRoot, 'packages/persistence/migrations'),
        { recursive: true },
      );

      const child = spawn(process.execPath, ['dist/server/index.mjs'], {
        cwd: isolatedRoot,
        env: {
          ...process.env,
          LUYPAGE_AUTH_MODE: 'local',
          LUYPAGE_HOST: '127.0.0.1',
          LUYPAGE_PORT: '0',
          LUYPAGE_DATA_DIR: path.join(isolatedRoot, 'data'),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const startedLine = await new Promise<string>((resolve, reject) => {
        let stderr = '';
        let stdout = '';
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error(`Isolated runner timed out. stderr=${stderr}`));
        }, 8_000);
        child.stderr.on('data', d => {
          stderr += String(d);
        });
        child.stdout.on('data', d => {
          stdout += String(d);
          const line = stdout.split('\n').find(l => l.includes('luypage_server_started'));
          if (line) {
            clearTimeout(timer);
            resolve(line);
          }
        });
        child.once('exit', code => {
          clearTimeout(timer);
          reject(new Error(`Isolated runner exited early (${code}): ${stderr}`));
        });
      });

      try {
        const info = JSON.parse(startedLine) as { url: string };
        const healthRes = await fetch(`${info.url}/api/health`);
        expect(healthRes.status).toBe(200);
        const healthJson = (await healthRes.json()) as { ok: boolean };
        expect(healthJson.ok).toBe(true);
      } finally {
        child.kill('SIGTERM');
      }
    } finally {
      rmSync(isolatedRoot, { recursive: true, force: true });
    }
  }, 20_000);
});
