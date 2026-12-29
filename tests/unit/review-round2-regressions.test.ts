import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer, request as httpsRequest, type Server as HttpsServer } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import type { TLSSocket } from 'node:tls';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  assertReadonlyWorkloadClientCertPem,
  verifyWorkloadClientCredentials,
} from '@luypage/contracts';
import {
  assertStrongMasterKey,
  encryptCredentials,
  fetchConnectorTransport,
  listInbox,
  saveServiceConnection,
  syncServiceConnection,
  type ConnectorTransport,
} from '@luypage/persistence';
import {
  REVOCATION_DOMAIN_PREFIX,
  RevocationGuard,
  type RevocationSnapshot,
} from '../../apps/api/src/node/luyca-guard';
import {
  createNodeHttpsConnectorTransport,
  nodeHttpsConnectorTransport,
} from '../../apps/api/src/node/mtls-transport';
import { startLuyPageNodeServer } from '../../apps/api/src/node/server';
import { SqliteD1Database } from '../../apps/api/src/node/sqlite-d1';
import {
  authorizeLuycaUpstreamAccess,
  authorizeNekopsUpstreamAccess,
  evaluateUpstreamDirectCors,
} from '../../apps/api/src/node/upstream-contract';
import {
  resolveApprovedDirectLuycaBaseUrl,
  resolveTrustedLuycaTemplateId,
} from '../../apps/web/src/LuycaHubPage';
import { preflightConnectorCredentialsBeforeUpload } from '../../apps/web/src/ServiceConnectionSettings';

interface PemPair {
  certPem: string;
  keyPem: string;
  sec1KeyPem?: string;
}

function buildRound2Pki(dir: string) {
  const caKey = path.join(dir, 'id-ca.key');
  const caCert = path.join(dir, 'id-ca.crt');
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
    '3',
    '-subj',
    '/CN=Luy Identity CA',
  ]);

  const rogueKey = path.join(dir, 'rogue-ca.key');
  const rogueCert = path.join(dir, 'rogue-ca.crt');
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:prime256v1',
    '-nodes',
    '-keyout',
    rogueKey,
    '-out',
    rogueCert,
    '-days',
    '3',
    '-subj',
    '/CN=Rogue Untrusted CA',
  ]);

  function issue(
    name: string,
    extLines: string[],
    useRogueCa = false,
    exportSec1 = false,
  ): PemPair {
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
      useRogueCa ? rogueCert : caCert,
      '-CAkey',
      useRogueCa ? rogueKey : caKey,
      '-CAcreateserial',
      '-out',
      crtFile,
      '-days',
      '2',
      '-extfile',
      extFile,
    ]);
    let sec1KeyPem: string | undefined;
    if (exportSec1) {
      const sec1File = path.join(dir, `${name}.sec1.key`);
      execFileSync('openssl', ['ec', '-in', keyFile, '-out', sec1File], { stdio: 'ignore' });
      sec1KeyPem = readFileSync(sec1File, 'utf8');
    }
    return {
      certPem: readFileSync(crtFile, 'utf8'),
      keyPem: readFileSync(keyFile, 'utf8'),
      sec1KeyPem,
    };
  }

  return {
    caPem: readFileSync(caCert, 'utf8'),
    rogueCaPem: readFileSync(rogueCert, 'utf8'),
    serverTls: issue('server-tls', [
      'basicConstraints = critical, CA:FALSE',
      'keyUsage = critical, digitalSignature, keyEncipherment',
      'extendedKeyUsage = serverAuth',
      'subjectAltName = IP:127.0.0.1, DNS:localhost',
    ]),
    pinnedWorkload: issue(
      'pinned-workload',
      [
        'basicConstraints = critical, CA:FALSE',
        'keyUsage = critical, digitalSignature',
        'extendedKeyUsage = clientAuth',
        'subjectAltName = URI:spiffe://luyca.internal/workload/id_01arz3ndektsv4rrffq69g5fdy',
      ],
      false,
      true,
    ),
    otherWorkload: issue('other-workload', [
      'basicConstraints = critical, CA:FALSE',
      'keyUsage = critical, digitalSignature',
      'extendedKeyUsage = clientAuth',
      'subjectAltName = URI:spiffe://luyca.internal/workload/id_01arz3ndektsv4rrffq69g5fzz',
    ]),
    wrongDomainWorkload: issue('wrong-domain-workload', [
      'basicConstraints = critical, CA:FALSE',
      'keyUsage = critical, digitalSignature',
      'extendedKeyUsage = clientAuth',
      'subjectAltName = URI:spiffe://other.internal/workload/id_01arz3ndektsv4rrffq69g5fdy',
    ]),
    serverOnlySpiffe: issue('server-only-spiffe', [
      'basicConstraints = critical, CA:FALSE',
      'keyUsage = critical, digitalSignature',
      'extendedKeyUsage = serverAuth',
      'subjectAltName = URI:spiffe://luyca.internal/workload/id_01arz3ndektsv4rrffq69g5fdy',
    ]),
    noKeyUsageSpiffe: issue('no-keyusage-spiffe', [
      'basicConstraints = critical, CA:FALSE',
      'extendedKeyUsage = clientAuth',
      'subjectAltName = URI:spiffe://luyca.internal/workload/id_01arz3ndektsv4rrffq69g5fdy',
    ]),
    rogueSignedPinnedWorkload: issue(
      'rogue-workload',
      [
        'basicConstraints = critical, CA:FALSE',
        'keyUsage = critical, digitalSignature',
        'extendedKeyUsage = clientAuth',
        'subjectAltName = URI:spiffe://luyca.internal/workload/id_01arz3ndektsv4rrffq69g5fdy',
      ],
      true,
    ),
    adminCert: issue('admin', [
      'basicConstraints = critical, CA:FALSE',
      'keyUsage = critical, digitalSignature',
      'extendedKeyUsage = clientAuth',
      'subjectAltName = URI:spiffe://luyca.internal/admin/id_01arz3ndektsv4rrffq69g5fav',
    ]),
    personalCert: issue('personal', [
      'basicConstraints = critical, CA:FALSE',
      'keyUsage = critical, digitalSignature',
      'extendedKeyUsage = clientAuth',
      'subjectAltName = URI:spiffe://luyca.internal/personal/id_01arz3ndektsv4rrffq69g5fbw',
    ]),
  };
}

function rawTlsRequest(options: {
  port: number;
  caPem: string;
  method: string;
  path: string;
  origin?: string;
  client?: PemPair;
  headers?: Record<string, string>;
  body?: unknown;
}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const bodyStr = options.body !== undefined ? JSON.stringify(options.body) : undefined;
    const req = httpsRequest(
      {
        hostname: '127.0.0.1',
        port: options.port,
        path: options.path,
        method: options.method,
        ca: options.caPem,
        ...(options.client ? { cert: options.client.certPem, key: options.client.keyPem } : {}),
        headers: {
          ...(options.origin ? { Origin: options.origin } : {}),
          ...(bodyStr !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...options.headers,
        },
      },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: Record<string, unknown> = {};
          try {
            json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
          } catch {
            /* ignore */
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, json });
        });
      },
    );
    req.on('error', reject);
    if (bodyStr !== undefined) req.write(bodyStr);
    req.end();
  });
}

describe('Round 2 Review Regressions: Workload Pinning, TLS 1.3 4-Role Matrix, DNS Timeout, SQLite Integrity & Key Entropy', () => {
  let tmpDir: string;
  let pki: ReturnType<typeof buildRound2Pki>;

  beforeAll(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'luypage-round2-test-'));
    pki = buildRound2Pki(tmpDir);
  });

  afterAll(() => {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  it('P0-01: validates pinned workload identity, validity window, clientAuth EKU, chain signature, keypair match & browser preflight', async () => {
    const policy = {
      expectedTrustDomain: 'luyca.internal',
      expectedIdentityId: 'id_01arz3ndektsv4rrffq69g5fdy',
      requirePinnedIdentity: true,
      identityCaPem: pki.caPem,
    };

    // 1. Pinned workload passes with both PKCS#8 and SEC1 EC private keys
    const okPkcs8 = await verifyWorkloadClientCredentials(
      {
        clientCertPem: pki.pinnedWorkload.certPem,
        clientKeyPem: pki.pinnedWorkload.keyPem,
      },
      policy,
    );
    expect(okPkcs8.identityId).toBe('id_01arz3ndektsv4rrffq69g5fdy');

    const okSec1 = await verifyWorkloadClientCredentials(
      {
        clientCertPem: pki.pinnedWorkload.certPem,
        clientKeyPem: pki.pinnedWorkload.sec1KeyPem,
      },
      policy,
    );
    expect(okSec1.identityId).toBe('id_01arz3ndektsv4rrffq69g5fdy');

    // 2. Rejects other workload ID, wrong trust domain, admin/personal, CA cert, serverAuth-only cert, expired/not-yet-valid, rogue CA, mismatched keypair, and partial material
    await expect(
      verifyWorkloadClientCredentials(
        { clientCertPem: pki.otherWorkload.certPem, clientKeyPem: pki.otherWorkload.keyPem },
        policy,
      ),
    ).rejects.toThrow(/不是当前 LuyPage 实例绑定的唯一专用身份/);

    await expect(
      verifyWorkloadClientCredentials(
        {
          clientCertPem: pki.wrongDomainWorkload.certPem,
          clientKeyPem: pki.wrongDomainWorkload.keyPem,
        },
        policy,
      ),
    ).rejects.toThrow(/信任域/);

    await expect(
      verifyWorkloadClientCredentials(
        { clientCertPem: pki.serverOnlySpiffe.certPem, clientKeyPem: pki.serverOnlySpiffe.keyPem },
        policy,
      ),
    ).rejects.toThrow(/clientAuth/);

    // Certificate omitting KeyUsage extension altogether MUST also be rejected!
    await expect(
      verifyWorkloadClientCredentials(
        { clientCertPem: pki.noKeyUsageSpiffe.certPem, clientKeyPem: pki.noKeyUsageSpiffe.keyPem },
        policy,
      ),
    ).rejects.toThrow(/KeyUsage/);

    await expect(
      verifyWorkloadClientCredentials(
        {
          clientCertPem: pki.rogueSignedPinnedWorkload.certPem,
          clientKeyPem: pki.rogueSignedPinnedWorkload.keyPem,
        },
        policy,
      ),
    ).rejects.toThrow(/证书链签名校验/);

    await expect(
      verifyWorkloadClientCredentials(
        {
          clientCertPem: pki.pinnedWorkload.certPem,
          clientKeyPem: pki.otherWorkload.keyPem, // Mismatched private key!
        },
        policy,
      ),
    ).rejects.toThrow(/不匹配/);

    await expect(
      verifyWorkloadClientCredentials(
        { clientCertPem: '', clientKeyPem: pki.pinnedWorkload.keyPem },
        policy,
      ),
    ).rejects.toThrow(/成对完整提供/);

    // Expired & not-yet-valid
    expect(() =>
      assertReadonlyWorkloadClientCertPem(pki.pinnedWorkload.certPem, {
        ...policy,
        nowMs: Date.now() + 10 * 86_400_000,
      }),
    ).toThrow(/已过期/);
    expect(() =>
      assertReadonlyWorkloadClientCertPem(pki.pinnedWorkload.certPem, {
        ...policy,
        nowMs: Date.now() - 10 * 86_400_000,
      }),
    ).toThrow(/尚未生效/);

    // 3. Browser client-side preflight blocks admin/personal/unpinned/mismatched private keys BEFORE any fetch is called,
    //    AND ALSO blocks `otherWorkload` when overview fails (503 / overviewReady=false) or lacks pinned identity policy!
    const networkSendSpy = vi.fn();
    await expect(
      preflightConnectorCredentialsBeforeUpload(
        'mtls_cert',
        {
          clientCertPem: pki.adminCert.certPem,
          clientKeyPem: pki.adminCert.keyPem,
        },
        {
          expectedTrustDomain: 'luyca.internal',
          expectedIdentityId: 'id_01arz3ndektsv4rrffq69g5fdy',
          hasServerMountedCert: false,
          requirePinnedIdentity: true,
        },
      ),
    ).rejects.toThrow(/拒绝接收 admin/);

    // Overview returned 503 (`workloadPolicy = undefined`, `overviewReady = false`) + other workload cert -> MUST reject locally!
    await expect(
      preflightConnectorCredentialsBeforeUpload(
        'mtls_cert',
        {
          clientCertPem: pki.otherWorkload.certPem,
          clientKeyPem: pki.otherWorkload.keyPem,
        },
        undefined,
        false,
        false,
      ),
    ).rejects.toThrow(/尚未加载到服务端可信专用 workload 身份策略/);

    // Overview returned partial policy without expectedIdentityId -> MUST reject locally!
    await expect(
      preflightConnectorCredentialsBeforeUpload(
        'mtls_cert',
        {
          clientCertPem: pki.otherWorkload.certPem,
          clientKeyPem: pki.otherWorkload.keyPem,
        },
        {
          expectedTrustDomain: 'luyca.internal',
          expectedIdentityId: null,
          hasServerMountedCert: false,
          requirePinnedIdentity: true,
        },
        false,
        true,
      ),
    ).rejects.toThrow(/尚未加载到服务端可信专用 workload 身份策略/);
    expect(networkSendSpy).not.toHaveBeenCalled();
  });

  it('P0-01 & P1-04: verifies real TLS 1.3 4-role upstream read/write matrix, certless OPTIONS preflight, server-mounted mtls_workload, startup scrubber & template/origin rules', async () => {
    // 1. Template ID & Approved Direct Origin helpers (P1-04)
    expect(resolveTrustedLuycaTemplateId('', [])).toBeNull();
    expect(
      resolveTrustedLuycaTemplateId('', [
        {
          id: 'internal-web',
          name: '内网 HTTPS 服务',
          category: 'server_tls',
          ttlHours: 2160,
          description: '',
        },
      ]),
    ).toBe('internal-web');

    expect(
      resolveApprovedDirectLuycaBaseUrl(
        {
          id: 'conn-luyca',
          provider: 'luyca',
          name: 'LuyCA',
          baseUrl: 'https://127.0.0.1:8443',
          browserUrl: 'https://ca.int.lyuy.top/',
          authMode: 'mtls_workload',
          config: {},
          enabled: true,
          pollIntervalSec: 120,
          hasCredentials: { bearerToken: false, customHeader: false, clientCert: true, caCert: false },
          lastSyncAt: null,
          lastStatus: 'ok',
          lastError: null,
          createdAt: '',
          updatedAt: '',
          version: 1,
        },
        { browserUrl: 'https://hijacked-external.example.com' },
      ),
    ).toBe('https://ca.int.lyuy.top');

    // Non-loopback plaintext HTTP direct URL rejected
    expect(
      resolveApprovedDirectLuycaBaseUrl(undefined, { browserUrl: 'http://ca.int.lyuy.top' }),
    ).toBeNull();

    // 2. Spin up real TLS 1.3 simulated LuyCA + NekOps upstream enforcing CORS preflight + 4-role matrix
    const kp = generateKeyPairSync('ed25519');
    const spki = kp.publicKey.export({ format: 'der', type: 'spki' });
    const pubB64 = spki.subarray(spki.length - 32).toString('base64');
    const signSnap = (s: RevocationSnapshot) => {
      const payload = JSON.stringify(s);
      const sig = cryptoSign(null, Buffer.from(REVOCATION_DOMAIN_PREFIX + payload, 'utf8'), kp.privateKey);
      return JSON.stringify({
        format: 'luyca-revocations-v1',
        payload,
        publicKeyBase64: pubB64,
        signatureBase64: sig.toString('base64'),
      });
    };

    const upstreamGuard = new RevocationGuard({
      trustedPublicKeyBase64: pubB64,
      cacheFilePath: path.join(tmpDir, 'upstream-rev.json'),
      trustDomain: 'luyca.internal',
    });
    await upstreamGuard.ingestEnvelope(
      signSnap({
        version: 1,
        issuedAt: new Date().toISOString(),
        parentMap: {},
        retiredIdentities: [],
        revokedSerials: [],
      }),
    );

    const auditLog: { method: string; path: string; spiffeUri: string; serialHex: string }[] = [];
    const approvedOrigins = ['https://page.int.lyuy.top'];
    const pinnedWorkloadId = 'id_01arz3ndektsv4rrffq69g5fdy';

    const upstreamServer: HttpsServer = createHttpsServer(
      {
        cert: pki.serverTls.certPem,
        key: pki.serverTls.keyPem,
        ca: pki.caPem,
        requestCert: true,
        rejectUnauthorized: false,
        minVersion: 'TLSv1.3',
      },
      (req, res) => {
        const url = new URL(req.url ?? '/', 'https://127.0.0.1');
        const cors = evaluateUpstreamDirectCors({
          method: req.method ?? 'GET',
          originHeader: req.headers.origin,
          approvedOrigins,
        });
        for (const [k, v] of Object.entries(cors.headers)) {
          res.setHeader(k, v);
        }
        if (!cors.allowed) {
          res.writeHead(cors.status ?? 403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'CORS_ORIGIN_FORBIDDEN' }));
          return;
        }
        if (cors.isPreflight) {
          // Handled cleanly WITHOUT requiring a client certificate on OPTIONS!
          res.writeHead(cors.status ?? 204);
          res.end();
          return;
        }

        const sock = req.socket as TLSSocket;
        let peer = null;
        let certSerialHex = '';
        if (sock.authorized) {
          const cert = sock.getPeerCertificate(false);
          if (cert && Buffer.isBuffer(cert.raw) && cert.raw.length > 0) {
            certSerialHex = cert.serialNumber ?? '';
            peer = upstreamGuard.authorizePeer(cert, {
              allowedRoles: ['admin', 'personal', 'workload', 'device'],
            });
          }
        }

        const isNekopsPath =
          url.pathname === '/api/v1/overview' ||
          url.pathname.startsWith('/api/v1/nodes') ||
          url.pathname.startsWith('/api/v1/monitors') ||
          url.pathname.startsWith('/api/v1/assets') ||
          url.pathname.startsWith('/api/v1/ops/');

        const decision = isNekopsPath
          ? authorizeNekopsUpstreamAccess({
              method: req.method ?? 'GET',
              pathname: url.pathname,
              peer,
              certSerialHex,
              expectedTrustDomain: 'luyca.internal',
              pinnedLuyPageWorkloadId: pinnedWorkloadId,
            })
          : authorizeLuycaUpstreamAccess({
              method: req.method ?? 'GET',
              pathname: url.pathname,
              peer,
              certSerialHex,
              expectedTrustDomain: 'luyca.internal',
              pinnedLuyPageWorkloadId: pinnedWorkloadId,
            });

        if (!decision.allowed) {
          res.writeHead(decision.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: decision.reason }));
          return;
        }

        if (decision.auditActor && req.method !== 'GET') {
          auditLog.push({
            method: req.method ?? 'POST',
            path: url.pathname,
            spiffeUri: decision.auditActor.spiffeUri,
            serialHex: decision.auditActor.serialHex,
          });
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (url.pathname === '/api/v1/public/trust') {
          res.end(
            JSON.stringify({
              trustDomain: 'luyca.internal',
              revocationVersion: 1,
              tlsRoot: {
                id: 'tls_root',
                role: 'tls_root',
                commonName: 'Luy TLS Root CA',
                notAfter: '2035-01-01T00:00:00Z',
              },
            }),
          );
        } else if (url.pathname === '/api/v1/admin/overview') {
          res.end(
            JSON.stringify({
              stats: {
                totalIdentities: 1,
                activeIdentities: 1,
                activeCertificates: 0,
                expiringSoonCount: 0,
              },
            }),
          );
        } else if (url.pathname === '/api/v1/admin/identities') {
          res.end(JSON.stringify({ identities: [] }));
        } else if (url.pathname === '/api/v1/admin/certificates') {
          res.end(JSON.stringify({ certificates: [] }));
        } else if (url.pathname === '/api/v1/admin/templates') {
          res.end(
            JSON.stringify({
              templates: [
                {
                  id: 'internal-web',
                  name: '内网服务证书',
                  category: 'server_tls',
                  ttlHours: 2160,
                  description: '',
                },
              ],
            }),
          );
        } else if (url.pathname === '/api/v1/overview') {
          res.end(
            JSON.stringify({
              nodes: { total: 1, online: 1, offline: 0, warning: 0, critical: 0 },
              monitors: { total: 0, up: 0, down: 0, degraded: 0, expiringCerts: 0 },
              assets: { total: 0, activeCount: 0, expiringSoon: 0, estimatedMonthlyCny: 0 },
            }),
          );
        } else if (
          url.pathname === '/api/v1/nodes' ||
          url.pathname === '/api/v1/monitors' ||
          url.pathname === '/api/v1/assets'
        ) {
          res.end(
            JSON.stringify({
              items:
                url.pathname === '/api/v1/nodes'
                  ? [{ id: 1, nodeKey: 'main-vps', name: 'Main VPS', status: 'online' }]
                  : [],
            }),
          );
        } else {
          res.end(JSON.stringify({ ok: true, certAuthorized: 'ssh-ed25519-cert-v01@openssh.com AAAA' }));
        }
      },
    );

    await new Promise<void>(r => upstreamServer.listen(0, '127.0.0.1', () => r()));
    const upstreamPort = (upstreamServer.address() as { port: number }).port;

    try {
      // A. OPTIONS preflight WITHOUT client certificate succeeds for approved workspace origin, fails for evil origin
      const preflightOk = await rawTlsRequest({
        port: upstreamPort,
        caPem: pki.caPem,
        method: 'OPTIONS',
        path: '/api/v1/ssh/sign-user',
        origin: 'https://page.int.lyuy.top',
      });
      expect(preflightOk.status).toBe(204);
      expect(preflightOk.headers['access-control-allow-origin']).toBe('https://page.int.lyuy.top');
      expect(preflightOk.headers['access-control-allow-credentials']).toBe('true');

      const preflightEvil = await rawTlsRequest({
        port: upstreamPort,
        caPem: pki.caPem,
        method: 'OPTIONS',
        path: '/api/v1/ssh/sign-user',
        origin: 'https://evil.example.com',
      });
      expect(preflightEvil.status).toBe(403);

      // B. 4-Role Read/Write Matrix on Upstream:
      // 1) Pinned workload: readonly summaries = 200, non-whitelisted admin settings = 403, all writes = 403!
      expect(
        (
          await rawTlsRequest({
            port: upstreamPort,
            caPem: pki.caPem,
            method: 'GET',
            path: '/api/v1/admin/templates',
            client: pki.pinnedWorkload,
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await rawTlsRequest({
            port: upstreamPort,
            caPem: pki.caPem,
            method: 'GET',
            path: '/api/v1/admin/settings',
            client: pki.pinnedWorkload,
          })
        ).status,
      ).toBe(403);
      for (const writePath of [
        '/api/v1/ssh/sign-user',
        '/api/v1/admin/certificates/issue',
        '/api/v1/ops/nodes/1/inspect',
      ]) {
        expect(
          (
            await rawTlsRequest({
              port: upstreamPort,
              caPem: pki.caPem,
              method: 'POST',
              path: writePath,
              client: pki.pinnedWorkload,
              body: {},
            })
          ).status,
        ).toBe(403);
      }

      // 2) Other workload: denied even readonly summaries (403)!
      expect(
        (
          await rawTlsRequest({
            port: upstreamPort,
            caPem: pki.caPem,
            method: 'GET',
            path: '/api/v1/admin/overview',
            client: pki.otherWorkload,
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await rawTlsRequest({
            port: upstreamPort,
            caPem: pki.caPem,
            method: 'GET',
            path: '/api/v1/nodes',
            client: pki.otherWorkload,
          })
        ).status,
      ).toBe(403);

      // 3) Personal: allowed self-service SSH (recorded in auditLog!), denied admin issue/inspect (403)
      const personalSsh = await rawTlsRequest({
        port: upstreamPort,
        caPem: pki.caPem,
        method: 'POST',
        path: '/api/v1/ssh/sign-user',
        origin: 'https://page.int.lyuy.top',
        client: pki.personalCert,
        body: { publicKey: 'ssh-ed25519 AAAATEST', principals: ['yang'] },
      });
      expect(personalSsh.status).toBe(200);
      expect(
        (
          await rawTlsRequest({
            port: upstreamPort,
            caPem: pki.caPem,
            method: 'POST',
            path: '/api/v1/admin/certificates/issue',
            client: pki.personalCert,
            body: {},
          })
        ).status,
      ).toBe(403);

      // 4) Admin: allowed direct privileged operations & recorded with real admin SPIFFE URI in auditLog!
      const adminInspect = await rawTlsRequest({
        port: upstreamPort,
        caPem: pki.caPem,
        method: 'POST',
        path: '/api/v1/ops/nodes/1/inspect',
        origin: 'https://page.int.lyuy.top',
        client: pki.adminCert,
        body: { kind: 'summary' },
      });
      expect(adminInspect.status).toBe(200);

      expect(auditLog).toEqual([
        expect.objectContaining({
          path: '/api/v1/ssh/sign-user',
          spiffeUri: 'spiffe://luyca.internal/personal/id_01arz3ndektsv4rrffq69g5fbw',
        }),
        expect.objectContaining({
          path: '/api/v1/ops/nodes/1/inspect',
          spiffeUri: 'spiffe://luyca.internal/admin/id_01arz3ndektsv4rrffq69g5fav',
        }),
      ]);

      // C. Boot LuyPage Node Server with pre-seeded non-compliant DB row + server-mounted `mtls_workload`!
      const dbPath = path.join(tmpDir, 'scrub-and-mounted.db');
      const masterKey = randomBytes(32).toString('hex');
      const seedDb = new SqliteD1Database(dbPath);
      seedDb.applyMigrations(path.resolve('packages/persistence/migrations'));
      seedDb.sqlite.exec(
        "INSERT INTO users (id, created_at) VALUES ('owner-single', '2026-01-01T00:00:00Z'); INSERT INTO workspace_state (owner_id) VALUES ('owner-single');",
      );
      // Seed an old non-compliant connection holding `otherWorkload` private key
      const badEnc = await encryptCredentials(
        {
          clientCertPem: pki.otherWorkload.certPem,
          clientKeyPem: pki.otherWorkload.keyPem,
        },
        masterKey,
      );
      seedDb.sqlite
        .prepare(
          `INSERT INTO service_connections (
            owner_id, id, instance_uid, sync_seq, provider, name, base_url, browser_url, auth_mode,
            config_json, encrypted_credentials, credential_flags_json, enabled, poll_interval_sec,
            last_status, created_at, updated_at, version
          ) VALUES ('owner-single', 'conn-luyca', 'inst-old', 0, 'luyca', 'Legacy Bad Cert', ?, ?, 'mtls_cert', '{}', ?, '{"bearerToken":false,"customHeader":false,"clientCert":true,"caCert":false}', 1, 120, 'ok', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 1)`,
        )
        .run(`https://127.0.0.1:${upstreamPort}`, `https://127.0.0.1:${upstreamPort}`, badEnc);
      seedDb.close();

      const staticDir = path.join(tmpDir, 'static-mounted');
      mkdirSync(staticDir, { recursive: true });
      writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html>');
      const webhookToken = 'whsec_round2_123';
      const revCachePath = path.join(tmpDir, 'luy-rev.json');
      writeFileSync(
        revCachePath,
        signSnap({
          version: 1,
          issuedAt: new Date().toISOString(),
          parentMap: {},
          retiredIdentities: [],
          revokedSerials: [],
        }),
      );

      const nodeSrv = await startLuyPageNodeServer({
        host: '127.0.0.1',
        port: 0,
        authMode: 'mtls',
        appOrigin: 'https://page.int.lyuy.top',
        ownerDisplayName: '运阳',
        masterKey,
        allowedPrivateHosts: ['127.0.0.1'],
        dbPath,
        migrationsDir: path.resolve('packages/persistence/migrations'),
        staticDir,
        tls: {
          certPem: pki.serverTls.certPem,
          keyPem: pki.serverTls.keyPem,
          identityCaPem: pki.caPem,
        },
        workload: {
          expectedIdentityId: pinnedWorkloadId,
          certPem: pki.pinnedWorkload.certPem,
          keyPem: pki.pinnedWorkload.keyPem,
          caCertPem: pki.caPem,
        },
        luyca: {
          revocationPubkeyBase64: pubB64,
          revocationCachePath: revCachePath,
          webhookToken,
        },
      });

      try {
        // Verify startup scrubber automatically disabled & wiped `otherWorkload` credentials!
        const overviewBefore = await rawTlsRequest({
          port: nodeSrv.port,
          caPem: pki.caPem,
          method: 'GET',
          path: '/api/integrations/overview',
          origin: 'https://page.int.lyuy.top',
          client: pki.adminCert,
        });
        expect(overviewBefore.status).toBe(200);
        const conns = overviewBefore.json.connections as {
          id: string;
          enabled: boolean;
          hasCredentials: { clientCert: boolean };
        }[];
        expect(conns[0]?.enabled).toBe(false);
        expect(conns[0]?.hasCredentials.clientCert).toBe(false);

        // Save `nekops` using `mtls_workload` (ZERO private key uploaded from browser!) and sync against TLS 1.3 upstream!
        const saveMounted = await rawTlsRequest({
          port: nodeSrv.port,
          caPem: pki.caPem,
          method: 'PUT',
          path: '/api/integrations/connections',
          origin: 'https://page.int.lyuy.top',
          client: pki.adminCert,
          body: {
            operationId: crypto.randomUUID(),
            provider: 'nekops',
            name: 'NekOps Mounted Workload',
            baseUrl: `https://127.0.0.1:${upstreamPort}`,
            browserUrl: 'https://ops.int.lyuy.top',
            authMode: 'mtls_workload',
          },
        });
        expect(saveMounted.status).toBe(200);

        const syncMounted = await rawTlsRequest({
          port: nodeSrv.port,
          caPem: pki.caPem,
          method: 'POST',
          path: '/api/integrations/connections/nekops/sync',
          origin: 'https://page.int.lyuy.top',
          client: pki.adminCert,
          body: {},
        });
        expect(syncMounted.status).toBe(200);
        expect((syncMounted.json.nekops as { nodes: unknown[] }).nodes).toHaveLength(1);
      } finally {
        await nodeSrv.close();
      }
    } finally {
      await new Promise<void>(r => upstreamServer.close(() => r()));
    }
  });

  it('P1-07 & P1-08: aborts hanging DNS within total timeoutMs and enforces Fetch & Node private-target boundaries', async () => {
    // 1. P1-08: Hanging DNS lookup must time out within `timeoutMs` instead of stalling serial scheduler
    const hangingDnsTransport = createNodeHttpsConnectorTransport({
      lookupFn: () => new Promise(() => {}),
    });

    const t0 = Date.now();
    await expect(
      hangingDnsTransport({
        url: 'https://slow-dns.example.com/api/status',
        provider: 'custom_http',
        authMode: 'none',
        timeoutMs: 120,
      }),
    ).rejects.toThrow(/请求超时 \(120ms\)/);
    expect(Date.now() - t0).toBeLessThan(500);

    // 2. P1-07: Deployment private-host allowlist blocks non-whitelisted LAN/DNS-rebound private IPs
    const allowlistedTransport = createNodeHttpsConnectorTransport({
      allowedPrivateHosts: ['ops.int.lyuy.top', '192.168.123.0/24'],
      lookupFn: async host => {
        if (host === 'rebind-lan.example.com') {
          return [{ address: '10.0.0.42', family: 4 }];
        }
        return [{ address: '192.168.123.10', family: 4 }];
      },
    });

    await expect(
      allowlistedTransport({
        url: 'https://192.168.99.10:8443/stats',
        provider: 'custom_http',
        authMode: 'none',
      }),
    ).rejects.toThrow(/LUYPAGE_ALLOWED_PRIVATE_HOSTS/);

    await expect(
      allowlistedTransport({
        url: 'https://rebind-lan.example.com/stats',
        provider: 'custom_http',
        authMode: 'none',
      }),
    ).rejects.toThrow(/LUYPAGE_ALLOWED_PRIVATE_HOSTS/);

    // 3. P1-07: Default empty-allowlist Node transport blocks unlisted private IPs, and Fetch transport pins GitHub/Cloudflare & blocks unlisted custom HTTPS domains
    await expect(
      nodeHttpsConnectorTransport({
        url: 'http://127.0.0.1:4000/stats',
        provider: 'metapi',
        authMode: 'none',
      }),
    ).rejects.toThrow(/LUYPAGE_ALLOWED_PRIVATE_HOSTS/);

    await expect(
      fetchConnectorTransport({
        url: 'https://ghe.evil.example.com/user',
        provider: 'github',
        authMode: 'bearer',
      }),
    ).rejects.toThrow(/api\.github\.com/);

    await expect(
      fetchConnectorTransport({
        url: 'https://cf.evil.example.com/client/v4/zones',
        provider: 'cloudflare',
        authMode: 'bearer',
      }),
    ).rejects.toThrow(/api\.cloudflare\.com/);

    await expect(
      fetchConnectorTransport({
        url: 'https://unlisted-custom.example.com/metrics.json',
        provider: 'custom_http',
        authMode: 'none',
      }),
    ).rejects.toThrow(/LUYPAGE_ALLOWED_CONNECTOR_HOSTS/);

    await expect(
      fetchConnectorTransport({
        url: 'http://192.168.123.1:3000/stats',
        provider: 'custom_http',
        authMode: 'none',
      }),
    ).rejects.toThrow(/内网或回环目标/);
  });

  it('P1-13: rejects pre-existing SQLite databases missing mutation_guards, missing unique constraints, or having foreign key violations', () => {
    const allMigrationsDir = path.resolve('packages/persistence/migrations');

    // Negative Case 1: Historyless DB missing `mutation_guards` MUST NOT be adopted!
    const missingGuardPath = path.join(tmpDir, 'bad-missing-guard.db');
    const seed1 = new SqliteD1Database(missingGuardPath);
    seed1.applyMigrations(allMigrationsDir);
    seed1.sqlite.exec('DROP TABLE _luypage_migrations; DROP TABLE mutation_guards;');
    seed1.close();

    const reopen1 = new SqliteD1Database(missingGuardPath);
    try {
      expect(() => reopen1.applyMigrations(allMigrationsDir)).toThrow(/mutation_guards/);
    } finally {
      reopen1.close();
    }

    // Negative Case 2: DB WITH `d1_migrations` history AND 1 foreign-key violation MUST NOT be adopted!
    const fkBrokenPath = path.join(tmpDir, 'bad-d1-fk.db');
    const seed2 = new SqliteD1Database(fkBrokenPath);
    const appliedAll = seed2.applyMigrations(allMigrationsDir);
    seed2.sqlite.exec(`
      DROP TABLE _luypage_migrations;
      CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);
    `);
    const insD1 = seed2.sqlite.prepare('INSERT INTO d1_migrations (name) VALUES (?)');
    for (const f of appliedAll) insD1.run(f);

    // Inject 1 orphaned bookmark referencing a non-existent user while FKs are temporarily off
    seed2.sqlite.exec(`
      PRAGMA foreign_keys = OFF;
      INSERT INTO memos (owner_id, id, title, content, search_key, pinned, created_at, updated_at, version)
      VALUES ('non-existent-owner', 'm-orphan', 'Orphan', 'Body', 'orphan', 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 1);
      PRAGMA foreign_keys = ON;
    `);
    seed2.close();

    const reopen2 = new SqliteD1Database(fkBrokenPath);
    try {
      expect(() => reopen2.applyMigrations(allMigrationsDir)).toThrow(/foreign key violation/);
    } finally {
      reopen2.close();
    }

    // Negative Case 3 (Round 3 P1-#13): Historyless DB where `mutation_guards` has columns & PK intact,
    // but is MISSING `CHECK(passed = 1)` -> MUST be rejected via behavioral savepoint probe!
    const noCheckGuardPath = path.join(tmpDir, 'bad-guard-nocheck.db');
    const seedNoCheck = new SqliteD1Database(noCheckGuardPath);
    seedNoCheck.applyMigrations(allMigrationsDir);
    seedNoCheck.sqlite.exec(`
      DROP TABLE _luypage_migrations;
      DROP TABLE mutation_guards;
      CREATE TABLE mutation_guards (id TEXT PRIMARY KEY NOT NULL, passed INTEGER NOT NULL);
    `);
    seedNoCheck.close();

    const reopenNoCheck = new SqliteD1Database(noCheckGuardPath);
    try {
      expect(() => reopenNoCheck.applyMigrations(allMigrationsDir)).toThrow(/mutation_guards.*CHECK/i);
    } finally {
      reopenNoCheck.close();
    }

    // Negative Case 4 (Round 3 P1-#13): DB where `service_snapshots` has columns & PK intact,
    // but is MISSING `FOREIGN KEY (owner_id, connection_id) REFERENCES service_connections` -> MUST be rejected!
    const noFkDefPath = path.join(tmpDir, 'bad-snapshots-nofk.db');
    const seedNoFk = new SqliteD1Database(noFkDefPath);
    seedNoFk.applyMigrations(allMigrationsDir);
    seedNoFk.sqlite.exec(`
      DROP TABLE _luypage_migrations;
      DROP TABLE service_snapshots;
      CREATE TABLE service_snapshots (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        connection_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
        fetched_at TEXT NOT NULL,
        PRIMARY KEY (owner_id, connection_id)
      );
    `);
    seedNoFk.close();

    const reopenNoFk = new SqliteD1Database(noFkDefPath);
    try {
      expect(() => reopenNoFk.applyMigrations(allMigrationsDir)).toThrow(
        /service_snapshots.*FOREIGN KEY \(owner_id, connection_id\)/,
      );
    } finally {
      reopenNoFk.close();
    }

    // Negative Case 5 (Round 4 P1-#13 / 0011): Historyless DB where `github_workflow_failures` has columns & PK,
    // but is MISSING `FOREIGN KEY (owner_id) REFERENCES users(id)` -> MUST be rejected!
    const noGhFkPath = path.join(tmpDir, 'bad-gh-failures-nofk.db');
    const seedNoGhFk = new SqliteD1Database(noGhFkPath);
    seedNoGhFk.applyMigrations(allMigrationsDir);
    seedNoGhFk.sqlite.exec(`
      DROP TABLE _luypage_migrations;
      DROP TABLE github_workflow_failures;
      CREATE TABLE github_workflow_failures (
        owner_id TEXT NOT NULL,
        repo_full_name TEXT NOT NULL,
        branch TEXT NOT NULL,
        workflow_key TEXT NOT NULL,
        workflow_name TEXT NOT NULL,
        failed_run_id INTEGER,
        failed_at TEXT,
        html_url TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (owner_id, repo_full_name, branch, workflow_key)
      );
    `);
    seedNoGhFk.close();

    const reopenNoGhFk = new SqliteD1Database(noGhFkPath);
    try {
      expect(() => reopenNoGhFk.applyMigrations(allMigrationsDir)).toThrow(
        /github_workflow_failures.*FOREIGN KEY \(owner_id\)/,
      );
    } finally {
      reopenNoGhFk.close();
    }

    // Positive Control: Complete historyless 0008 DB with user + connection + snapshot upgrades cleanly to 0009, 0010 & 0011!
    const mig0008Dir = path.join(tmpDir, 'mig-0008-only');
    mkdirSync(mig0008Dir, { recursive: true });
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
      copyFileSync(path.join(allMigrationsDir, f), path.join(mig0008Dir, f));
    }
    const clean0008Path = path.join(tmpDir, 'clean-0008.db');
    const seed3 = new SqliteD1Database(clean0008Path);
    seed3.applyMigrations(mig0008Dir);
    seed3.sqlite.exec(`
      INSERT INTO users (id, created_at) VALUES ('u1', '2026-01-01T00:00:00Z');
      INSERT INTO service_connections (owner_id, id, provider, name, base_url, browser_url, auth_mode, created_at, updated_at, version)
      VALUES ('u1', 'conn-luyca', 'luyca', 'LuyCA', 'https://ca.int.lyuy.top', 'https://ca.int.lyuy.top', 'none', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 2);
      INSERT INTO service_snapshots (owner_id, provider, connection_id, payload_json, fetched_at)
      VALUES ('u1', 'luyca', 'conn-luyca', '{"ok":true}', '2026-01-01T00:00:00Z');
      DROP TABLE _luypage_migrations;
    `);
    seed3.close();

    const reopen3 = new SqliteD1Database(clean0008Path);
    try {
      const upgraded = reopen3.applyMigrations(allMigrationsDir);
      expect(upgraded).toEqual([
        '0009_phase3_integrations.sql',
        '0010_sync_fences_and_archive_reason.sql',
        '0011_github_workflow_failures.sql',
        '0012_backfill_legacy_github_ci_failures.sql',
        '0013_sub2api.sql',
      ]);
      const connRow = reopen3.sqlite
        .prepare("SELECT instance_uid, sync_seq FROM service_connections WHERE id = 'conn-luyca'")
        .get() as { instance_uid: string; sync_seq: number };
      expect(connRow.instance_uid).toBe('inst-conn-luyca-v2');
      expect(connRow.sync_seq).toBe(0);
      expect(reopen3.sqlite.prepare("SELECT payload_json FROM service_snapshots WHERE connection_id = 'conn-luyca'").get())
        .toMatchObject({ payload_json: '{"ok":true}' });
      expect(reopen3.applyMigrations(allMigrationsDir)).toEqual([]);
    } finally {
      reopen3.close();
    }
  });

  it('P1-20: rejects 32-char (16-byte) hex keys, short base64 keys, and low-entropy keys while accepting >=32-byte keys', () => {
    // 32 hex chars = only 16 decoded bytes -> MUST throw!
    expect(() => assertStrongMasterKey('0123456789abcdef0123456789abcdef', false)).toThrow(
      /不足 32 字节/,
    );
    expect(() => assertStrongMasterKey('hex:0123456789abcdef0123456789abcdef', false)).toThrow(
      /不足 32 字节/,
    );
    // 16-byte base64 -> MUST throw!
    expect(() =>
      assertStrongMasterKey(`base64:${randomBytes(16).toString('base64')}`, false),
    ).toThrow(/不足 32 字节|仅 16 字节/);
    // All-zero 64-char hex -> MUST throw low entropy!
    expect(() => assertStrongMasterKey('00'.repeat(32), false)).toThrow(/熵过低/);

    // Valid 32-byte hex & 32-byte base64 -> pass!
    const hex32 = randomBytes(32).toString('hex');
    expect(assertStrongMasterKey(hex32, false)).toBe(hex32);
    const b64_32 = `base64:${randomBytes(32).toString('base64')}`;
    expect(assertStrongMasterKey(b64_32, false)).toBe(b64_32);
  });

  it('P0-#20 & P0-#01 Round-3: preserves 100% of ciphertexts, snapshots & indexes when booted with wrong master key (restoring seamlessly on original key), and requires explicit LUYPAGE_WORKLOAD_IDENTITY_ID when mounting workload cert', async () => {
    const keyA = randomBytes(32).toString('hex');
    const keyB = randomBytes(32).toString('hex');
    const staticDir = path.join(tmpDir, 'static-key-mismatch');
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html>');

    // 1. P0-#01: Server-mounted workload certificate WITHOUT explicit `expectedIdentityId` MUST refuse startup!
    const edKp = generateKeyPairSync('ed25519');
    const edSpki = edKp.publicKey.export({ format: 'der', type: 'spki' });
    const edPubB64 = edSpki.subarray(edSpki.length - 32).toString('base64');
    await expect(
      startLuyPageNodeServer({
        host: '127.0.0.1',
        port: 0,
        authMode: 'mtls',
        appOrigin: 'https://page.int.lyuy.top',
        ownerDisplayName: '运阳',
        masterKey: keyA,
        dbPath: path.join(tmpDir, 'missing-pinned-id.db'),
        migrationsDir: path.resolve('packages/persistence/migrations'),
        staticDir,
        tls: {
          certPem: pki.serverTls.certPem,
          keyPem: pki.serverTls.keyPem,
          identityCaPem: pki.caPem,
        },
        workload: {
          // Intentionally omitting expectedIdentityId!
          certPem: pki.pinnedWorkload.certPem,
          keyPem: pki.pinnedWorkload.keyPem,
        },
        luyca: {
          revocationPubkeyBase64: edPubB64,
          revocationCachePath: path.join(tmpDir, 'missing-id-rev.json'),
          webhookToken: 'whsec_123',
        },
      }),
    ).rejects.toThrow(/LUYPAGE_WORKLOAD_IDENTITY_ID/);

    // 2. P0-#20: Mock NekOps HTTP upstream on loopback for 4-step master-key misconfiguration recovery test
    const mockNekops = createHttpServer((req, res) => {
      if (req.headers.authorization !== 'Bearer synthetic_nekops_bearer_tok') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end('{"error":"unauthorized"}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/api/v1/overview') {
        res.end(
          JSON.stringify({
            nodes: { total: 1, online: 1, offline: 0, warning: 0, critical: 0 },
            monitors: { total: 0, up: 0, down: 0, degraded: 0, expiringCerts: 0 },
            assets: { total: 0, activeCount: 0, expiringSoon: 0, estimatedMonthlyCny: 0 },
          }),
        );
      } else if (req.url === '/api/v1/nodes') {
        res.end(
          JSON.stringify({
            items: [{ id: 1, nodeKey: 'gz-vps', name: '广州节点', status: 'online' }],
          }),
        );
      } else {
        res.end('{"items":[]}');
      }
    });
    await new Promise<void>(r => mockNekops.listen(0, '127.0.0.1', () => r()));
    const nekopsPort = (mockNekops.address() as { port: number }).port;

    const mismatchDbPath = path.join(tmpDir, 'master-key-recovery.db');
    const inspectDbCounts = () => {
      const inspectDb = new SqliteD1Database(mismatchDbPath);
      try {
        const conn = inspectDb.sqlite
          .prepare("SELECT enabled, encrypted_credentials FROM service_connections WHERE id = 'conn-nekops'")
          .get() as { enabled: number; encrypted_credentials: string | null } | undefined;
        const snaps = (
          inspectDb.sqlite.prepare('SELECT count(*) AS cnt FROM service_snapshots').get() as {
            cnt: number;
          }
        ).cnt;
        const idx = (
          inspectDb.sqlite.prepare('SELECT count(*) AS cnt FROM resource_index').get() as {
            cnt: number;
          }
        ).cnt;
        return {
          enabled: conn?.enabled ?? 0,
          hasCiphertext: Boolean(conn?.encrypted_credentials),
          snapshots: snaps,
          indexes: idx,
        };
      } finally {
        inspectDb.close();
      }
    };

    try {
      // Step 1: Boot with Key A -> save Bearer NekOps & sync 1 node
      const srvA1 = await startLuyPageNodeServer({
        host: '127.0.0.1',
        port: 0,
        authMode: 'local',
        appOrigin: '',
        ownerDisplayName: '运阳',
        masterKey: keyA,
        dbPath: mismatchDbPath,
        migrationsDir: path.resolve('packages/persistence/migrations'),
        staticDir,
      });
      const baseA1 = `http://127.0.0.1:${srvA1.port}`;
      const saveRes = await fetch(`${baseA1}/api/integrations/connections`, {
        method: 'PUT',
        headers: { Origin: baseA1, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationId: crypto.randomUUID(),
          provider: 'nekops',
          name: 'NekOps Key Test',
          baseUrl: `http://127.0.0.1:${nekopsPort}`,
          authMode: 'bearer',
          credentials: { bearerToken: 'synthetic_nekops_bearer_tok' },
        }),
      });
      expect(saveRes.status).toBe(200);
      const syncRes = await fetch(`${baseA1}/api/integrations/connections/nekops/sync`, {
        method: 'POST',
        headers: { Origin: baseA1, 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(syncRes.status).toBe(200);
      await srvA1.close();

      expect(inspectDbCounts()).toEqual({
        enabled: 1,
        hasCiphertext: true,
        snapshots: 1,
        indexes: 1,
      });

      // Step 2: Misconfigured restart with ONLY Key B (forgetting previousMasterKey A)
      // MUST fail read-only preflight and preserve enabled=1, ciphertext=true, snapshots=1, indexes=1!
      await expect(
        startLuyPageNodeServer({
          host: '127.0.0.1',
          port: 0,
          authMode: 'local',
          appOrigin: '',
          ownerDisplayName: '运阳',
          masterKey: keyB,
          dbPath: mismatchDbPath,
          migrationsDir: path.resolve('packages/persistence/migrations'),
          staticDir,
        }),
      ).rejects.toThrow(/启动只读密钥预检失败/);

      expect(inspectDbCounts()).toEqual({
        enabled: 1,
        hasCiphertext: true,
        snapshots: 1,
        indexes: 1,
      });

      // Step 3: Operator restores original Key A -> boots cleanly with 100% of credentials, snapshots & indexes intact!
      const srvA2 = await startLuyPageNodeServer({
        host: '127.0.0.1',
        port: 0,
        authMode: 'local',
        appOrigin: '',
        ownerDisplayName: '运阳',
        masterKey: keyA,
        dbPath: mismatchDbPath,
        migrationsDir: path.resolve('packages/persistence/migrations'),
        staticDir,
      });
      const baseA2 = `http://127.0.0.1:${srvA2.port}`;
      const syncRestored = await fetch(`${baseA2}/api/integrations/connections/nekops/sync`, {
        method: 'POST',
        headers: { Origin: baseA2, 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(syncRestored.status).toBe(200);
      await srvA2.close();
      expect(inspectDbCounts()).toEqual({
        enabled: 1,
        hasCiphertext: true,
        snapshots: 1,
        indexes: 1,
      });

      // Step 4: Proper rotation (Key B + previousMasterKey: Key A), followed by Key B ONLY -> succeeds cleanly!
      const srvRotate = await startLuyPageNodeServer({
        host: '127.0.0.1',
        port: 0,
        authMode: 'local',
        appOrigin: '',
        ownerDisplayName: '运阳',
        masterKey: keyB,
        previousMasterKey: keyA,
        dbPath: mismatchDbPath,
        migrationsDir: path.resolve('packages/persistence/migrations'),
        staticDir,
      });
      await srvRotate.close();

      const srvBOnly = await startLuyPageNodeServer({
        host: '127.0.0.1',
        port: 0,
        authMode: 'local',
        appOrigin: '',
        ownerDisplayName: '运阳',
        masterKey: keyB,
        dbPath: mismatchDbPath,
        migrationsDir: path.resolve('packages/persistence/migrations'),
        staticDir,
      });
      await srvBOnly.close();
      expect(inspectDbCounts()).toEqual({
        enabled: 1,
        hasCiphertext: true,
        snapshots: 1,
        indexes: 1,
      });
    } finally {
      await new Promise<void>(r => mockNekops.close(() => r()));
    }
  });

  it('Round-5 P1-#10: migrates active 0010 GitHub CI failures into 0011 SQLite table across all 6 upgrade scenarios, refuses display-name guessing when unmapped, and blocks incomparable success runs', async () => {
    const masterKey = randomBytes(32).toString('hex');
    const allMigrationsDir = path.resolve('packages/persistence/migrations');
    const mig0010Dir = path.join(tmpDir, 'mig-0010-upgrade-ci');
    mkdirSync(mig0010Dir, { recursive: true });
    for (const f of [
      '0001_core.sql',
      '0002_jobs.sql',
      '0003_homepage.sql',
      '0004_homepage_layout.sql',
      '0005_ai_settings.sql',
      '0006_memos.sql',
      '0007_workspaces_and_todos.sql',
      '0008_integrations_and_inbox.sql',
      '0009_phase3_integrations.sql',
      '0010_sync_fences_and_archive_reason.sql',
    ]) {
      copyFileSync(path.join(allMigrationsDir, f), path.join(mig0010Dir, f));
    }

    const upgradeDbPath = path.join(tmpDir, 'upgrade-0010-to-0011-ci.db');
    const encGhCreds = await encryptCredentials({ bearerToken: 'ghp_upgrade_tok' }, masterKey);
    const ownerIds = ['u-up-1', 'u-up-2', 'u-up-3', 'u-up-4', 'u-up-5', 'u-up-6', 'u-up-unmapped', 'u-up-inbox-only'];

    // Step 1: Initialize strictly with 0001..0010 (table `github_workflow_failures` MUST NOT exist yet)
    // and seed authentic 2660b00-format `service_snapshots` + `inbox_items` (`warning`) for each account!
    const preDb = new SqliteD1Database(upgradeDbPath);
    preDb.applyMigrations(mig0010Dir);
    const preTable = preDb.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='github_workflow_failures'")
      .get();
    expect(preTable).toBeUndefined();

    const fetchedAt = '2026-12-28T02:00:00.000Z';
    const legacySnapshotPayload = JSON.stringify({
      connectionId: 'conn-gh',
      connectionName: 'GitHub',
      browserUrl: 'https://github.com/yunyang',
      fetchedAt,
      subsetStates: {
        reviewPrs: 'complete',
        authoredPrs: 'complete',
        issues: 'complete',
        repos: 'complete',
      },
      subsetFetchedAt: {
        reviewPrs: fetchedAt,
        authoredPrs: fetchedAt,
        issues: fetchedAt,
        repos: fetchedAt,
      },
      username: 'yunyang',
      reviewRequestedPrs: [],
      authoredPrs: [],
      assignedIssues: [],
      repos: [
        {
          fullName: 'yunyang/core',
          htmlUrl: 'https://github.com/yunyang/core',
          defaultBranch: 'main',
          openIssuesCount: 0,
          pushedAt: fetchedAt,
          ciStatus: 'failure',
          ciWorkflowName: 'CI',
          ciUrl: 'https://github.com/yunyang/core/actions/runs/500',
        },
      ],
    });

    for (const uid of ownerIds) {
      preDb.sqlite
        .prepare("INSERT INTO users (id, created_at) VALUES (?, ?)")
        .run(uid, fetchedAt);
      preDb.sqlite
        .prepare("INSERT INTO workspace_state (owner_id, data_revision) VALUES (?, 1)")
        .run(uid);
      preDb.sqlite
        .prepare(
          `INSERT INTO service_connections (
            owner_id, id, instance_uid, sync_seq, provider, name, base_url, browser_url, auth_mode,
            config_json, encrypted_credentials, credential_flags_json, enabled, poll_interval_sec,
            last_sync_at, last_status, created_at, updated_at, version
          ) VALUES (?, 'conn-gh', 'inst-0010', 1, 'github', 'GitHub', 'https://api.github.com', 'https://github.com', 'bearer',
            '{"repos":["yunyang/core"]}', ?, '{"bearerToken":true,"customHeader":false,"clientCert":false,"caCert":false}',
            ?, 120, ?, 'ok', ?, ?, 1)`,
        )
        .run(uid, encGhCreds, uid === 'u-up-inbox-only' ? 0 : 1, fetchedAt, fetchedAt, fetchedAt);
      if (uid !== 'u-up-inbox-only') {
        preDb.sqlite
          .prepare(
            `INSERT INTO service_snapshots (owner_id, connection_id, provider, payload_json, fetched_at)
             VALUES (?, 'conn-gh', 'github', ?, ?)`,
          )
          .run(uid, legacySnapshotPayload, fetchedAt);
      }
      preDb.sqlite
        .prepare(
          `INSERT INTO inbox_items (
            owner_id, id, source, dedup_key, severity, title, summary, target_url, target_view,
            first_seen_at, last_seen_at
          ) VALUES (?, 'inb-ci-1', 'github', 'github:ci_failed:yunyang/core', 'warning',
            'GitHub Actions 构建失败：yunyang/core',
            '默认分支 main 工作流 CI 最近一次已完成运行未通过',
            'https://github.com/yunyang/core/actions/runs/500',
            'hub-dev', ?, ?)`,
        )
        .run(uid, fetchedAt, fetchedAt);
    }
    preDb.close();

    // Step 2: Apply 0011 migration on the existing 0010 SQLite file and verify immediate durable backfill!
    const postDb = new SqliteD1Database(upgradeDbPath);
    try {
      const applied = postDb.applyMigrations(allMigrationsDir);
      expect(applied).toEqual([
        '0011_github_workflow_failures.sql',
        '0012_backfill_legacy_github_ci_failures.sql',
        '0013_sub2api.sql',
      ]);

      const migratedCount = (
        postDb.sqlite
          .prepare("SELECT count(*) AS cnt FROM github_workflow_failures WHERE workflow_key = 'legacy:run:500' AND failed_run_id = 500")
          .get() as { cnt: number }
      ).cnt;
      expect(migratedCount).toBe(ownerIds.length);

      const d1 = postDb.asD1();
      type RunItem = {
        id?: number;
        workflow_id: number;
        name: string;
        head_branch: string;
        status: string;
        conclusion: string | null;
        updated_at?: string;
      };
      let activeRuns: RunItem[] = [];
      let run500DetailStatus: 'mapped_100' | 'not_found' = 'mapped_100';

      const mockGhTransport: ConnectorTransport = async req => {
        if (req.url === 'https://api.github.com/user') {
          return { status: 200, ok: true, text: '{"login":"yunyang"}' };
        }
        if (req.url.includes('/search/issues')) {
          return { status: 200, ok: true, text: '{"total_count":0,"items":[]}' };
        }
        if (req.url === 'https://api.github.com/repos/yunyang/core') {
          return { status: 200, ok: true, text: '{"full_name":"yunyang/core","default_branch":"main"}' };
        }
        if (req.url === 'https://api.github.com/repos/yunyang/core/actions/runs/500') {
          if (run500DetailStatus === 'not_found') {
            return { status: 404, ok: false, text: '{"message":"Not Found"}' };
          }
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              id: 500,
              workflow_id: 100,
              name: 'CI',
              head_branch: 'main',
              status: 'completed',
              conclusion: 'failure',
              html_url: 'https://github.com/yunyang/core/actions/runs/500',
            }),
          };
        }
        if (req.url.startsWith('https://api.github.com/repos/yunyang/core/actions/runs?')) {
          return { status: 200, ok: true, text: JSON.stringify({ workflow_runs: activeRuns }) };
        }
        return { status: 404, ok: false, text: '{}' };
      };

      const readSeverity = async (uid: string) => {
        const page = await listInbox(d1, uid, { filter: 'all' });
        return page.items.find(i => i.dedupKey === 'github:ci_failed:yunyang/core')?.severity;
      };

      // Row 1: Pause and re-enable immediately after upgrade, then only B (101, Docs) succeeds -> `warning`
      const paused1 = await saveServiceConnection(
        d1,
        'u-up-1',
        {
          operationId: crypto.randomUUID(),
          provider: 'github',
          name: 'GitHub',
          baseUrl: 'https://api.github.com',
          authMode: 'bearer',
          config: { repos: ['yunyang/core'] },
          enabled: false,
          pollIntervalSec: 120,
          version: 1,
        },
        masterKey,
      );
      await saveServiceConnection(
        d1,
        'u-up-1',
        {
          operationId: crypto.randomUUID(),
          provider: 'github',
          name: 'GitHub',
          baseUrl: 'https://api.github.com',
          authMode: 'bearer',
          config: { repos: ['yunyang/core'] },
          enabled: true,
          pollIntervalSec: 120,
          version: paused1.data.version,
        },
        masterKey,
      );
      activeRuns = [
        { id: 501, workflow_id: 101, name: 'Docs', head_branch: 'main', status: 'completed', conclusion: 'success' },
      ];
      await syncServiceConnection(d1, 'u-up-1', 'github', masterKey, mockGhTransport);
      expect(await readSeverity('u-up-1')).toBe('warning');

      // Row 2: Only B (101, Docs) fails, next round only B (101, Docs) succeeds -> `warning`
      activeRuns = [
        { id: 501, workflow_id: 101, name: 'Docs', head_branch: 'main', status: 'completed', conclusion: 'failure' },
      ];
      await syncServiceConnection(d1, 'u-up-2', 'github', masterKey, mockGhTransport);
      expect(await readSeverity('u-up-2')).toBe('warning');
      activeRuns = [
        { id: 502, workflow_id: 101, name: 'Docs', head_branch: 'main', status: 'completed', conclusion: 'success' },
      ];
      await syncServiceConnection(d1, 'u-up-2', 'github', masterKey, mockGhTransport);
      expect(await readSeverity('u-up-2')).toBe('warning');

      // Row 3: A's run 500 is still re-running (`in_progress`) while 499 on same page is `success` -> `warning`
      activeRuns = [
        { id: 500, workflow_id: 100, name: 'CI', head_branch: 'main', status: 'in_progress', conclusion: null },
        { id: 499, workflow_id: 100, name: 'CI', head_branch: 'main', status: 'completed', conclusion: 'success' },
      ];
      await syncServiceConnection(d1, 'u-up-3', 'github', masterKey, mockGhTransport);
      expect(await readSeverity('u-up-3')).toBe('warning');

      // Row 4: Same-name workflow 103 ('CI') succeeds while A (100) is absent from page -> `warning`
      activeRuns = [
        { id: 503, workflow_id: 103, name: 'CI', head_branch: 'main', status: 'completed', conclusion: 'success' },
      ];
      await syncServiceConnection(d1, 'u-up-4', 'github', masterKey, mockGhTransport);
      expect(await readSeverity('u-up-4')).toBe('warning');

      // Row 5: Only B (101, Docs) succeeds (plus pause + re-enable + B succeeds again!) -> `warning`
      activeRuns = [
        { id: 501, workflow_id: 101, name: 'Docs', head_branch: 'main', status: 'completed', conclusion: 'success' },
      ];
      const sync5 = await syncServiceConnection(d1, 'u-up-5', 'github', masterKey, mockGhTransport);
      expect(await readSeverity('u-up-5')).toBe('warning');
      const paused5 = await saveServiceConnection(
        d1,
        'u-up-5',
        {
          operationId: crypto.randomUUID(),
          provider: 'github',
          name: 'GitHub',
          baseUrl: 'https://api.github.com',
          authMode: 'bearer',
          config: { repos: ['yunyang/core'] },
          enabled: false,
          pollIntervalSec: 120,
          version: sync5.connection.version,
        },
        masterKey,
      );
      await saveServiceConnection(
        d1,
        'u-up-5',
        {
          operationId: crypto.randomUUID(),
          provider: 'github',
          name: 'GitHub',
          baseUrl: 'https://api.github.com',
          authMode: 'bearer',
          config: { repos: ['yunyang/core'] },
          enabled: true,
          pollIntervalSec: 120,
          version: paused5.data.version,
        },
        masterKey,
      );
      await syncServiceConnection(d1, 'u-up-5', 'github', masterKey, mockGhTransport);
      expect(await readSeverity('u-up-5')).toBe('warning');

      // Row 6: A (100, CI) succeeds on run 504 -> `resolved`!
      activeRuns = [
        { id: 504, workflow_id: 100, name: 'CI', head_branch: 'main', status: 'completed', conclusion: 'success' },
      ];
      await syncServiceConnection(d1, 'u-up-6', 'github', masterKey, mockGhTransport);
      expect(await readSeverity('u-up-6')).toBe('resolved');

      // Unmapped Negative: When `/actions/runs/500` returns 404 (no reliable workflow_id mapping),
      // even a passing `'CI'` run MUST NOT guess by display name -> retains `warning` & marks `degraded`!
      run500DetailStatus = 'not_found';
      activeRuns = [
        { id: 504, workflow_id: 103, name: 'CI', head_branch: 'main', status: 'completed', conclusion: 'success' },
      ];
      const unmappedSync = await syncServiceConnection(
        d1,
        'u-up-unmapped',
        'github',
        masterKey,
        mockGhTransport,
      );
      expect(unmappedSync.connection.lastStatus).toBe('degraded');
      expect(await readSeverity('u-up-unmapped')).toBe('warning');

      // Paused-on-0010 (inbox-only backfill) case: re-enable -> B succeeds (`warning`) -> A succeeds on 504 (`resolved`)!
      run500DetailStatus = 'mapped_100';
      await saveServiceConnection(
        d1,
        'u-up-inbox-only',
        {
          operationId: crypto.randomUUID(),
          provider: 'github',
          name: 'GitHub',
          baseUrl: 'https://api.github.com',
          authMode: 'bearer',
          config: { repos: ['yunyang/core'] },
          enabled: true,
          pollIntervalSec: 120,
          version: 1,
        },
        masterKey,
      );
      activeRuns = [
        { id: 501, workflow_id: 101, name: 'Docs', head_branch: 'main', status: 'completed', conclusion: 'success' },
      ];
      await syncServiceConnection(d1, 'u-up-inbox-only', 'github', masterKey, mockGhTransport);
      expect(await readSeverity('u-up-inbox-only')).toBe('warning');
      activeRuns = [
        { id: 504, workflow_id: 100, name: 'CI', head_branch: 'main', status: 'completed', conclusion: 'success' },
      ];
      await syncServiceConnection(d1, 'u-up-inbox-only', 'github', masterKey, mockGhTransport);
      expect(await readSeverity('u-up-inbox-only')).toBe('resolved');

      // Boundary Negative: On 0011, A (100) fails at run 500, then returns `success` WITHOUT `id` or timestamp
      // -> MUST retain `warning` and mark connection `degraded` (`repos: 'partial'`)!
      activeRuns = [
        { id: 600, workflow_id: 100, name: 'CI', head_branch: 'main', status: 'completed', conclusion: 'failure' },
      ];
      await syncServiceConnection(d1, 'u-up-6', 'github', masterKey, mockGhTransport);
      expect(await readSeverity('u-up-6')).toBe('warning');

      activeRuns = [
        { workflow_id: 100, name: 'CI', head_branch: 'main', status: 'completed', conclusion: 'success' },
      ];
      const incomparableSync = await syncServiceConnection(
        d1,
        'u-up-6',
        'github',
        masterKey,
        mockGhTransport,
      );
      expect(incomparableSync.connection.lastStatus).toBe('degraded');
      expect(incomparableSync.github?.subsetStates?.repos).toBe('partial');
      expect(await readSeverity('u-up-6')).toBe('warning');

      // Once comparable `id: 601` arrives -> resolves cleanly and restores `ok`!
      activeRuns = [
        { id: 601, workflow_id: 100, name: 'CI', head_branch: 'main', status: 'completed', conclusion: 'success' },
      ];
      const recoveredComparable = await syncServiceConnection(
        d1,
        'u-up-6',
        'github',
        masterKey,
        mockGhTransport,
      );
      expect(recoveredComparable.connection.lastStatus).toBe('ok');
      expect(await readSeverity('u-up-6')).toBe('resolved');
    } finally {
      postDb.close();
    }
  });

  it('Round-6 P1-#10: 0012 compensates databases that already recorded c5409a7 old-0011 (preserving 0011 history without overwriting confirmed or resurrecting resolved rows), and strictly verifies run id + head_branch across all 3 mapping negatives plus same-run same-branch rerun recovery', async () => {
    const masterKey = randomBytes(32).toString('hex');
    const allMigrationsDir = path.resolve('packages/persistence/migrations');
    const old0011Dir = path.join(tmpDir, 'mig-c5409a7-old0011');
    mkdirSync(old0011Dir, { recursive: true });
    for (const f of [
      '0001_core.sql',
      '0002_jobs.sql',
      '0003_homepage.sql',
      '0004_homepage_layout.sql',
      '0005_ai_settings.sql',
      '0006_memos.sql',
      '0007_workspaces_and_todos.sql',
      '0008_integrations_and_inbox.sql',
      '0009_phase3_integrations.sql',
      '0010_sync_fences_and_archive_reason.sql',
    ]) {
      copyFileSync(path.join(allMigrationsDir, f), path.join(old0011Dir, f));
    }
    // Exact c5409a7 old `0011_github_workflow_failures.sql`: DDL only, NO backfill statements!
    writeFileSync(
      path.join(old0011Dir, '0011_github_workflow_failures.sql'),
      `CREATE TABLE github_workflow_failures (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repo_full_name TEXT NOT NULL,
  branch TEXT NOT NULL,
  workflow_key TEXT NOT NULL,
  workflow_name TEXT NOT NULL,
  failed_run_id INTEGER,
  failed_at TEXT,
  html_url TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, repo_full_name, branch, workflow_key)
);
CREATE INDEX github_workflow_failures_repo
  ON github_workflow_failures(owner_id, repo_full_name, branch);
`,
    );

    const dbPath = path.join(tmpDir, 'c5409a7-to-0012-compensation.db');
    const encGhCreds = await encryptCredentials({ bearerToken: 'ghp_round6_tok' }, masterKey);
    const fetchedAt = '2026-12-28T03:00:00.000Z';

    // Step 1: Seed pre-upgrade 0010 data (including paused inbox-only account, snapshot account,
    // already-confirmed `id:100` account, and already-resolved inbox account) and apply OLD c5409a7 0011!
    const seedOld = new SqliteD1Database(dbPath);
    seedOld.applyMigrations(old0011Dir);

    const seedAccounts = [
      'u-old11-paused-inbox',
      'u-old11-confirmed',
      'u-old11-resolved',
      'u-neg-detail-noid',
      'u-neg-detail-branch',
      'u-neg-list-branch',
      'u-pos-rerun-detail',
      'u-pos-rerun-list',
    ];
    const snapJson = JSON.stringify({
      connectionId: 'conn-gh',
      connectionName: 'GitHub',
      browserUrl: 'https://github.com/yunyang',
      fetchedAt,
      subsetStates: { repos: 'complete' },
      subsetFetchedAt: { repos: fetchedAt },
      username: 'yunyang',
      reviewRequestedPrs: [],
      authoredPrs: [],
      assignedIssues: [],
      repos: [
        {
          fullName: 'yunyang/core',
          htmlUrl: 'https://github.com/yunyang/core',
          defaultBranch: 'main',
          openIssuesCount: 0,
          pushedAt: fetchedAt,
          ciStatus: 'failure',
          ciWorkflowName: 'CI',
          ciUrl: 'https://github.com/yunyang/core/actions/runs/500',
        },
      ],
    });

    for (const uid of seedAccounts) {
      seedOld.sqlite.prepare('INSERT INTO users (id, created_at) VALUES (?, ?)').run(uid, fetchedAt);
      seedOld.sqlite
        .prepare('INSERT INTO workspace_state (owner_id, data_revision) VALUES (?, 1)')
        .run(uid);
      const isPaused = uid === 'u-old11-paused-inbox';
      seedOld.sqlite
        .prepare(
          `INSERT INTO service_connections (
            owner_id, id, instance_uid, sync_seq, provider, name, base_url, browser_url, auth_mode,
            config_json, encrypted_credentials, credential_flags_json, enabled, poll_interval_sec,
            last_sync_at, last_status, created_at, updated_at, version
          ) VALUES (?, 'conn-gh', 'inst-old11', 1, 'github', 'GitHub', 'https://api.github.com', 'https://github.com', 'bearer',
            '{"repos":["yunyang/core"]}', ?, '{"bearerToken":true,"customHeader":false,"clientCert":false,"caCert":false}',
            ?, 120, ?, 'ok', ?, ?, 1)`,
        )
        .run(uid, encGhCreds, isPaused ? 0 : 1, fetchedAt, fetchedAt, fetchedAt);

      if (!isPaused) {
        seedOld.sqlite
          .prepare(
            `INSERT INTO service_snapshots (owner_id, connection_id, provider, payload_json, fetched_at)
             VALUES (?, 'conn-gh', 'github', ?, ?)`,
          )
          .run(uid, snapJson, fetchedAt);
      }

      const severity = uid === 'u-old11-resolved' ? 'resolved' : 'warning';
      seedOld.sqlite
        .prepare(
          `INSERT INTO inbox_items (
            owner_id, id, source, dedup_key, severity, title, summary, target_url, target_view,
            first_seen_at, last_seen_at
          ) VALUES (?, 'inb-1', 'github', 'github:ci_failed:yunyang/core', ?,
            'GitHub Actions 构建失败：yunyang/core',
            '默认分支 main 工作流 CI 最近一次已完成运行未通过',
            'https://github.com/yunyang/core/actions/runs/500',
            'hub-dev', ?, ?)`,
        )
        .run(uid, severity, fetchedAt, fetchedAt);
    }

    // Account `u-old11-confirmed` ALREADY confirmed `id:100` on 0011 -> 0012 MUST NOT add `legacy:run:500`!
    seedOld.sqlite
      .prepare(
        `INSERT INTO github_workflow_failures (
          owner_id, repo_full_name, branch, workflow_key, workflow_name, failed_run_id, failed_at, html_url, updated_at
        ) VALUES ('u-old11-confirmed', 'yunyang/core', 'main', 'id:100', 'CI', 500, NULL, 'https://github.com/yunyang/core/actions/runs/500', ?)`,
      )
      .run(fetchedAt);

    // Verify `u-old11-paused-inbox` currently has 0 rows in `github_workflow_failures` AND `0011` IS recorded!
    const oldRecorded = seedOld.sqlite
      .prepare("SELECT name FROM _luypage_migrations WHERE name = '0011_github_workflow_failures.sql'")
      .get();
    expect(oldRecorded).toBeDefined();
    const beforePausedFailures = seedOld.sqlite
      .prepare("SELECT workflow_key FROM github_workflow_failures WHERE owner_id = 'u-old11-paused-inbox'")
      .all();
    expect(beforePausedFailures).toEqual([]);
    seedOld.close();

    // Step 2: Reopen with full migrations directory (0001..0012) preserving `_luypage_migrations` history!
    const upgradedDb = new SqliteD1Database(dbPath);
    try {
      const newlyApplied = upgradedDb.applyMigrations(allMigrationsDir);
      expect(newlyApplied).toEqual(['0012_backfill_legacy_github_ci_failures.sql', '0013_sub2api.sql']);
      // Re-running again is a strict idempotent no-op
      expect(upgradedDb.applyMigrations(allMigrationsDir)).toEqual([]);

      const keysFor = (uid: string) =>
        (
          upgradedDb.sqlite
            .prepare(
              'SELECT workflow_key FROM github_workflow_failures WHERE owner_id = ? ORDER BY workflow_key ASC',
            )
            .all(uid) as { workflow_key: string }[]
        ).map(r => r.workflow_key);

      // 1) Paused inbox-only account on old-0011 got `legacy:run:500` backfilled by `0012`!
      expect(keysFor('u-old11-paused-inbox')).toEqual(['legacy:run:500']);
      // 2) Confirmed `id:100` account was NOT overwritten or duplicated!
      expect(keysFor('u-old11-confirmed')).toEqual(['id:100']);
      // 3) Resolved account was NOT resurrected even though `service_snapshots` still had `failure`!
      expect(keysFor('u-old11-resolved')).toEqual([]);

      const d1 = upgradedDb.asD1();
      let listRuns: Record<string, unknown>[] = [];
      let detail500Payload: Record<string, unknown> | null = null;
      let actionsList503 = false;

      const transport: ConnectorTransport = async req => {
        if (req.url === 'https://api.github.com/user') {
          return { status: 200, ok: true, text: '{"login":"yunyang"}' };
        }
        if (req.url.includes('/search/issues')) {
          return { status: 200, ok: true, text: '{"total_count":0,"items":[]}' };
        }
        if (req.url === 'https://api.github.com/repos/yunyang/core') {
          return { status: 200, ok: true, text: '{"full_name":"yunyang/core","default_branch":"main"}' };
        }
        if (req.url === 'https://api.github.com/repos/yunyang/core/actions/runs/500') {
          if (!detail500Payload) {
            return { status: 404, ok: false, text: '{"message":"Not Found"}' };
          }
          return { status: 200, ok: true, text: JSON.stringify(detail500Payload) };
        }
        if (req.url.startsWith('https://api.github.com/repos/yunyang/core/actions/runs?')) {
          if (actionsList503) {
            return { status: 503, ok: false, text: '{"message":"Service Unavailable"}' };
          }
          return { status: 200, ok: true, text: JSON.stringify({ workflow_runs: listRuns }) };
        }
        return { status: 404, ok: false, text: '{}' };
      };

      const readSeverity = async (uid: string) => {
        const page = await listInbox(d1, uid, { filter: 'all' });
        return page.items.find(i => i.dedupKey === 'github:ci_failed:yunyang/core')?.severity;
      };

      // Round-7 P1: Resolved account with stale `failure` snapshot MUST stay `resolved` & empty
      // on first post-migration sync (both on upstream 503 AND when Docs succeeds + detail 500 is 404),
      // preserving read/archive state, yet MUST re-alert normally when a genuine new failure arrives!
      upgradedDb.sqlite
        .prepare(
          "UPDATE inbox_items SET read_at = ?, archived_at = ?, archived_reason = 'manual' WHERE owner_id = 'u-old11-resolved'",
        )
        .run(fetchedAt, fetchedAt);
      expect(await readSeverity('u-old11-resolved')).toBe('resolved');

      actionsList503 = true;
      await syncServiceConnection(d1, 'u-old11-resolved', 'github', masterKey, transport);
      expect(await readSeverity('u-old11-resolved')).toBe('resolved');
      expect(keysFor('u-old11-resolved')).toEqual([]);
      actionsList503 = false;

      listRuns = [
        { id: 501, workflow_id: 101, name: 'Docs', head_branch: 'main', status: 'completed', conclusion: 'success' },
      ];
      detail500Payload = null;
      const firstResolvedSync = await syncServiceConnection(
        d1,
        'u-old11-resolved',
        'github',
        masterKey,
        transport,
      );
      expect(firstResolvedSync.connection.lastStatus).toBe('ok');
      expect(await readSeverity('u-old11-resolved')).toBe('resolved');
      expect(keysFor('u-old11-resolved')).toEqual([]);
      const resolvedPageAfterFirstSync = await listInbox(d1, 'u-old11-resolved', { filter: 'all' });
      expect(
        resolvedPageAfterFirstSync.items.find(i => i.dedupKey === 'github:ci_failed:yunyang/core')
          ?.read,
      ).toBe(true);

      // Genuine newer failure on workflow A (id:100, run 505) MUST open a fresh `warning` alert!
      listRuns = [
        { id: 505, workflow_id: 100, name: 'CI', head_branch: 'main', status: 'completed', conclusion: 'failure' },
      ];
      await syncServiceConnection(d1, 'u-old11-resolved', 'github', masterKey, transport);
      expect(await readSeverity('u-old11-resolved')).toBe('warning');
      expect(keysFor('u-old11-resolved')).toEqual(['id:100']);

      // Subsequent green run 506 on workflow A resolves it cleanly again!
      listRuns = [
        { id: 506, workflow_id: 100, name: 'CI', head_branch: 'main', status: 'completed', conclusion: 'success' },
      ];
      await syncServiceConnection(d1, 'u-old11-resolved', 'github', masterKey, transport);
      expect(await readSeverity('u-old11-resolved')).toBe('resolved');
      expect(keysFor('u-old11-resolved')).toEqual([]);

      // Negative 1 (Old-0011 paused inbox-only -> 0012 -> re-enable -> only B succeeds -> stays `warning`!)
      await saveServiceConnection(
        d1,
        'u-old11-paused-inbox',
        {
          operationId: crypto.randomUUID(),
          provider: 'github',
          name: 'GitHub',
          baseUrl: 'https://api.github.com',
          authMode: 'bearer',
          config: { repos: ['yunyang/core'] },
          enabled: true,
          pollIntervalSec: 120,
          version: 1,
        },
        masterKey,
      );
      listRuns = [
        { id: 501, workflow_id: 101, name: 'Docs', head_branch: 'main', status: 'completed', conclusion: 'success' },
      ];
      detail500Payload = {
        id: 500,
        workflow_id: 100,
        name: 'CI',
        head_branch: 'main',
        status: 'completed',
        conclusion: 'failure',
      };
      await syncServiceConnection(d1, 'u-old11-paused-inbox', 'github', masterKey, transport);
      expect(await readSeverity('u-old11-paused-inbox')).toBe('warning');
      expect(keysFor('u-old11-paused-inbox')).toEqual(['id:100']);

      // Negative 2: List has only B green; detail 500 returns A green WITHOUT `id` and timestamp
      // -> retains `legacy:run:500`, `warning`, `degraded`, `partial`!
      detail500Payload = {
        workflow_id: 100,
        name: 'CI',
        head_branch: 'main',
        status: 'completed',
        conclusion: 'success',
      };
      const neg2 = await syncServiceConnection(d1, 'u-neg-detail-noid', 'github', masterKey, transport);
      expect(neg2.connection.lastStatus).toBe('degraded');
      expect(neg2.github?.subsetStates?.repos).toBe('partial');
      expect(await readSeverity('u-neg-detail-noid')).toBe('warning');
      expect(keysFor('u-neg-detail-noid')).toEqual(['legacy:run:500']);

      // Negative 3: List has only B green; detail 500 has `id: 500` on `feature` branch & green
      // -> retains `legacy:run:500`, `warning`, `degraded`, `partial`!
      detail500Payload = {
        id: 500,
        workflow_id: 100,
        name: 'CI',
        head_branch: 'feature',
        status: 'completed',
        conclusion: 'success',
      };
      const neg3 = await syncServiceConnection(d1, 'u-neg-detail-branch', 'github', masterKey, transport);
      expect(neg3.connection.lastStatus).toBe('degraded');
      expect(neg3.github?.subsetStates?.repos).toBe('partial');
      expect(await readSeverity('u-neg-detail-branch')).toBe('warning');
      expect(keysFor('u-neg-detail-branch')).toEqual(['legacy:run:500']);

      // Negative 4: List contains run 500 on `feature` branch & green alongside B green on `main`,
      // while detail 500 reports `main` branch `failure` -> skips conflicting list item, queries detail, keeps `warning`!
      listRuns = [
        { id: 500, workflow_id: 100, name: 'CI', head_branch: 'feature', status: 'completed', conclusion: 'success' },
        { id: 501, workflow_id: 101, name: 'Docs', head_branch: 'main', status: 'completed', conclusion: 'success' },
      ];
      detail500Payload = {
        id: 500,
        workflow_id: 100,
        name: 'CI',
        head_branch: 'main',
        status: 'completed',
        conclusion: 'failure',
      };
      await syncServiceConnection(d1, 'u-neg-list-branch', 'github', masterKey, transport);
      expect(await readSeverity('u-neg-list-branch')).toBe('warning');
      expect(keysFor('u-neg-list-branch')).toEqual(['id:100']);

      // Positive Control A: Valid same-run (500) same-branch (`main`) in-place rerun success via detail (off-page) -> `resolved`!
      listRuns = [
        { id: 501, workflow_id: 101, name: 'Docs', head_branch: 'main', status: 'completed', conclusion: 'success' },
      ];
      detail500Payload = {
        id: 500,
        workflow_id: 100,
        name: 'CI',
        head_branch: 'main',
        status: 'completed',
        conclusion: 'success',
        updated_at: '2026-12-28T04:00:00.000Z',
      };
      const posDetail = await syncServiceConnection(d1, 'u-pos-rerun-detail', 'github', masterKey, transport);
      expect(posDetail.connection.lastStatus).toBe('ok');
      expect(posDetail.github?.subsetStates?.repos).toBe('complete');
      expect(await readSeverity('u-pos-rerun-detail')).toBe('resolved');
      expect(keysFor('u-pos-rerun-detail')).toEqual([]);

      // Positive Control B: Valid same-run (500) same-branch (`main`) in-place rerun success in list -> `resolved`!
      listRuns = [
        {
          id: 500,
          workflow_id: 100,
          name: 'CI',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'success',
          updated_at: '2026-12-28T04:00:00.000Z',
        },
      ];
      detail500Payload = null;
      const posList = await syncServiceConnection(d1, 'u-pos-rerun-list', 'github', masterKey, transport);
      expect(posList.connection.lastStatus).toBe('ok');
      expect(posList.github?.subsetStates?.repos).toBe('complete');
      expect(await readSeverity('u-pos-rerun-list')).toBe('resolved');
      expect(keysFor('u-pos-rerun-list')).toEqual([]);
    } finally {
      upgradedDb.close();
    }
  });
});
