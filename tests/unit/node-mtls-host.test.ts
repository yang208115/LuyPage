import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REVOCATION_DOMAIN_PREFIX, type RevocationSnapshot } from '../../apps/api/src/node/luyca-guard';
import { startLuyPageNodeServer, type RunningLuyPageNodeServer } from '../../apps/api/src/node/server';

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

  return {
    caPem: readFileSync(caCert, 'utf8'),
    server,
    adminClient,
    personalPhone,
    deviceNode,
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
): Promise<{ status: number; json: Record<string, unknown> }> {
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
          resolve({
            status: res.statusCode ?? 0,
            json: text ? (JSON.parse(text) as Record<string, unknown>) : {},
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

  beforeAll(async () => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'luypage-mtls-test-'));
    pki = generateTestPki(tmpDir);

    const kp = generateKeyPairSync('ed25519');
    ed25519Private = kp.privateKey;
    const spkiDer = kp.publicKey.export({ format: 'der', type: 'spki' });
    ed25519PubBase64 = spkiDer.subarray(spkiDer.length - 32).toString('base64');

    running = await startLuyPageNodeServer({
      host: '127.0.0.1',
      port: 0,
      authMode: 'mtls',
      appOrigin: '',
      ownerDisplayName: '运阳',
      dbPath: path.join(tmpDir, 'luypage.db'),
      migrationsDir: path.resolve('packages/persistence/migrations'),
      staticDir: path.join(tmpDir, 'nonexistent-static'),
      tls: {
        certPem: pki.server.certPem,
        keyPem: pki.server.keyPem,
        identityCaPem: pki.caPem,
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

  it('rejects unauthenticated and non-human SPIFFE roles while serving health check', async () => {
    const health = await mtlsFetch(running.port, pki.caPem, origin, { path: '/api/health' });
    expect(health.status).toBe(200);
    expect(health.json.ok).toBe(true);

    const anon = await mtlsFetch(running.port, pki.caPem, origin, { path: '/api/session' });
    expect(anon.status).toBe(403);
    expect((anon.json.error as { code: string }).code).toBe('CLIENT_CERT_REQUIRED');

    const deviceRes = await mtlsFetch(running.port, pki.caPem, origin, {
      path: '/api/session',
      client: pki.deviceNode,
    });
    expect(deviceRes.status).toBe(403);
    expect((deviceRes.json.error as { code: string }).code).toBe('ROLE_FORBIDDEN');
  });

  it('unifies single-owner data across admin PC and personal phone certs, and enforces signed cascading revocations', async () => {
    const adminSession = await mtlsFetch(running.port, pki.caPem, origin, {
      path: '/api/session',
      client: pki.adminClient,
    });
    expect(adminSession.status).toBe(200);
    expect(adminSession.json.authMode).toBe('mtls');
    expect(adminSession.json.role).toBe('admin');

    // Create a workspace and todo from Admin workstation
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

    // Read from Personal Phone mTLS certificate -> sees the exact same single-owner todo & workspace!
    const phoneTodos = await mtlsFetch(running.port, pki.caPem, origin, {
      path: '/api/todos',
      client: pki.personalPhone,
    });
    expect(phoneTodos.status).toBe(200);
    expect((phoneTodos.json.items as { title: string }[]).map(t => t.title)).toEqual([
      '检查家庭 PVE 备份快照',
    ]);

    // Push Ed25519-signed revocation snapshot v2 retiring a parent host of personalPhone (cascade check!)
    const parentHostUri = 'spiffe://luyca.internal/device/id_01arz3ndektsv4rrffq69g5fzz';
    const phoneUri = 'spiffe://luyca.internal/personal/id_01arz3ndektsv4rrffq69g5fbw';
    const envV2 = signSnapshot({
      version: 2,
      issuedAt: new Date().toISOString(),
      parentMap: { [phoneUri]: parentHostUri },
      retiredIdentities: [parentHostUri],
      revokedSerials: [],
    });

    // Missing webhook token -> 401
    const unauthWh = await mtlsFetch(running.port, pki.caPem, origin, {
      method: 'POST',
      path: '/api/luyca/revocations',
      body: envV2,
    });
    expect(unauthWh.status).toBe(401);

    // Valid webhook push -> 200
    const okWh = await mtlsFetch(running.port, pki.caPem, origin, {
      method: 'POST',
      path: '/api/luyca/revocations',
      headers: { Authorization: `Bearer ${webhookSecret}` },
      body: envV2,
    });
    expect(okWh.status).toBe(200);
    expect(okWh.json.version).toBe(2);

    // Personal phone cert is now immediately blocked by cascade retirement, while admin PC still works!
    const revokedPhone = await mtlsFetch(running.port, pki.caPem, origin, {
      path: '/api/todos',
      client: pki.personalPhone,
    });
    expect(revokedPhone.status).toBe(403);
    expect((revokedPhone.json.error as { code: string }).code).toBe('IDENTITY_RETIRED');

    const adminStillOk = await mtlsFetch(running.port, pki.caPem, origin, {
      path: '/api/workspaces/bootstrap',
      client: pki.adminClient,
    });
    expect(adminStillOk.status).toBe(200);

    // Anti-rollback check: pushing older snapshot v1 is rejected with 409 ROLLBACK_DETECTED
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
});
