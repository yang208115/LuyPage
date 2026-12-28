import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { directUpstreamRequest } from '../../apps/web/src/lib/direct-upstream';
import {
  generateBrowserEcdsaP256Csr,
  generateBrowserSshEd25519Keypair,
  validateLuycaDnsFence,
  validateLuycaIpFence,
} from '../../apps/web/src/lib/webcrypto-pki';

describe('Browser WebCrypto zero-disk-touch PKI & SSH generators', () => {
  it('generates a cryptographically valid RFC 2986 ECDSA P-256 PKCS#10 CSR verified by OpenSSL', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'luypage-csr-test-'));
    try {
      const bundle = await generateBrowserEcdsaP256Csr('page.int.lyuy.top');
      expect(bundle.csrPem).toContain('-----BEGIN CERTIFICATE REQUEST-----');
      expect(bundle.privateKeyPem).toContain('-----BEGIN PRIVATE KEY-----');

      const csrPath = path.join(tmpDir, 'test.csr');
      writeFileSync(csrPath, bundle.csrPem, { mode: 0o600 });

      const out = execFileSync('openssl', ['req', '-in', csrPath, '-noout', '-verify', '-subject'], {
        encoding: 'utf8',
      });
      expect(out).toContain('page.int.lyuy.top');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('generates valid OpenSSH Ed25519 keypair accepted by ssh-keygen', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'luypage-ssh-test-'));
    try {
      const kp = await generateBrowserSshEd25519Keypair('yang@arch');
      expect(kp.publicKeyAuthorized.startsWith('ssh-ed25519 ')).toBe(true);
      expect(kp.privateKeyOpenSshPem).toContain('-----BEGIN OPENSSH PRIVATE KEY-----');

      const privPath = path.join(tmpDir, 'id_ed25519');
      writeFileSync(privPath, kp.privateKeyOpenSshPem, { mode: 0o600 });

      const derivedPub = execFileSync('ssh-keygen', ['-y', '-f', privPath], {
        encoding: 'utf8',
      }).trim();
      // Derived public key material must match the generated public key prefix
      expect(kp.publicKeyAuthorized.startsWith(derivedPub)).toBe(true);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces LuyCA Name Constraints DNS and IP CIDR fences and sends clean direct-mTLS payloads without operationId', async () => {
    const fence = ['int.lyuy.top', 'gz.internal'];
    expect(validateLuycaDnsFence(['page.int.lyuy.top', '*.gz.internal'], fence)).toBeNull();
    expect(validateLuycaDnsFence(['page.int.lyuy.top', 'public.example.com'], fence)).toContain(
      'public.example.com',
    );

    const ipRanges = ['192.168.123.0/24', '100.64.0.0/10'];
    expect(validateLuycaIpFence(['192.168.123.10', '100.88.1.5'], ipRanges)).toBeNull();
    expect(validateLuycaIpFence(['8.8.8.8'], ipRanges)).toContain('8.8.8.8');

    let capturedInit: RequestInit | undefined;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      capturedInit = init;
      return new Response(JSON.stringify({ certAuthorized: 'ssh-ed25519-cert-v01@openssh.com OK' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const res = await directUpstreamRequest<{ certAuthorized: string }>(
        'https://ca.int.lyuy.top',
        '/api/v1/ssh/sign-user',
        {
          method: 'POST',
          headers: { 'X-LuyCA-Request': '1' },
          body: { publicKey: 'ssh-ed25519 AAAATEST', principals: ['yang'], ttlHours: 12 },
        },
      );
      expect(res.certAuthorized).toContain('OK');
      expect(capturedInit?.credentials).toBe('include');
      const sentBody = JSON.parse(String(capturedInit?.body ?? '{}')) as Record<string, unknown>;
      expect('operationId' in sentBody).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
