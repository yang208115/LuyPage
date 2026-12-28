/**
 * Zero-disk-touch browser WebCrypto PKI utilities for LuyCA:
 * 1. Ephemeral Ed25519 SSH keypair generation (OpenSSH public key + openssh-key-v1 PEM private key)
 * 2. Ephemeral ECDSA P-256 keypair + RFC 2986 PKCS#10 CSR generation
 * 3. LuyCA Name Constraints preflight validation
 *
 * Private keys NEVER leave browser memory.
 */

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function wrapPem(label: string, derBytes: Uint8Array): string {
  const b64 = toBase64(derBytes);
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 64) {
    lines.push(b64.slice(i, i + 64));
  }
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

function writeUint32BE(val: number): Uint8Array {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, val, false);
  return buf;
}

function sshBytes(data: Uint8Array): Uint8Array {
  return concatBytes(writeUint32BE(data.length), data);
}

function sshString(str: string): Uint8Array {
  return sshBytes(new TextEncoder().encode(str));
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}

export interface BrowserSshKeypair {
  publicKeyAuthorized: string;
  privateKeyOpenSshPem: string;
}

export async function generateBrowserSshEd25519Keypair(
  comment = 'luypage-ephemeral',
): Promise<BrowserSshKeypair> {
  const kp = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;

  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey));
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey));

  // RFC 8410: SPKI ends with 32-byte raw public key; PKCS#8 v1 ends with 32-byte raw seed
  const rawPub = spki.slice(spki.length - 32);
  const rawSeed = pkcs8.slice(pkcs8.length - 32);

  const pubBlob = concatBytes(sshString('ssh-ed25519'), sshBytes(rawPub));
  const publicKeyAuthorized = `ssh-ed25519 ${toBase64(pubBlob)} ${comment}`;

  // Build unencrypted openssh-key-v1 private key format
  const checkInt = new Uint8Array(4);
  crypto.getRandomValues(checkInt);

  const secretKey64 = concatBytes(rawSeed, rawPub);
  const unpaddedPriv = concatBytes(
    checkInt,
    checkInt,
    sshString('ssh-ed25519'),
    sshBytes(rawPub),
    sshBytes(secretKey64),
    sshString(comment),
  );
  const padLen = (8 - (unpaddedPriv.length % 8)) % 8;
  const pad = new Uint8Array(padLen);
  for (let i = 0; i < padLen; i++) pad[i] = i + 1;
  const privSection = concatBytes(unpaddedPriv, pad);

  const magic = concatBytes(new TextEncoder().encode('openssh-key-v1'), new Uint8Array([0]));
  const opensshDer = concatBytes(
    magic,
    sshString('none'), // ciphername
    sshString('none'), // kdfname
    sshBytes(new Uint8Array(0)), // kdfoptions
    writeUint32BE(1), // number of keys
    sshBytes(pubBlob),
    sshBytes(privSection),
  );

  return {
    publicKeyAuthorized,
    privateKeyOpenSshPem: wrapPem('OPENSSH PRIVATE KEY', opensshDer),
  };
}

// Minimal ASN.1 DER helpers for RFC 2986 PKCS#10 ECDSA P-256 CSR
function derLength(len: number): Uint8Array {
  if (len < 128) return new Uint8Array([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Uint8Array): Uint8Array {
  return concatBytes(new Uint8Array([tag]), derLength(content.length), content);
}

function derSequence(...items: Uint8Array[]): Uint8Array {
  return derTag(0x30, concatBytes(...items));
}

function derSet(...items: Uint8Array[]): Uint8Array {
  return derTag(0x31, concatBytes(...items));
}

function derInteger(rawUnsigned: Uint8Array): Uint8Array {
  let start = 0;
  while (start < rawUnsigned.length - 1 && rawUnsigned[start] === 0) {
    start++;
  }
  const trimmed = rawUnsigned.slice(start);
  const needsZero = (trimmed[0] ?? 0) >= 0x80;
  const body = needsZero ? concatBytes(new Uint8Array([0]), trimmed) : trimmed;
  return derTag(0x02, body);
}

function derBitString(bytes: Uint8Array): Uint8Array {
  return derTag(0x03, concatBytes(new Uint8Array([0x00]), bytes));
}

function derUtf8String(str: string): Uint8Array {
  return derTag(0x0c, new TextEncoder().encode(str));
}

export interface BrowserCsrBundle {
  csrPem: string;
  privateKeyPem: string;
}

export async function generateBrowserEcdsaP256Csr(commonName: string): Promise<BrowserCsrBundle> {
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );

  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey));
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey));

  // OID 2.5.4.3 = commonName (55 04 03)
  const cnOid = new Uint8Array([0x06, 0x03, 0x55, 0x04, 0x03]);
  const subject = derSequence(derSet(derSequence(cnOid, derUtf8String(commonName.trim() || 'luypage-leaf'))));
  const emptyAttributes = new Uint8Array([0xa0, 0x00]); // [0] IMPLICIT Attributes (empty)
  const version0 = new Uint8Array([0x02, 0x01, 0x00]);

  const certReqInfo = derSequence(version0, subject, spki, emptyAttributes);

  // WebCrypto ECDSA P-256 signature is 64 bytes (r || s); convert to ASN.1 SEQUENCE { INTEGER r, INTEGER s }
  const rawSig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, certReqInfo as BufferSource),
  );
  const r = rawSig.slice(0, 32);
  const s = rawSig.slice(32, 64);
  const derSig = derSequence(derInteger(r), derInteger(s));

  // OID 1.2.840.10045.4.3.2 = ecdsa-with-SHA256
  const ecdsaSha256Alg = derSequence(
    new Uint8Array([0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]),
  );

  const csrDer = derSequence(certReqInfo, ecdsaSha256Alg, derBitString(derSig));

  return {
    csrPem: wrapPem('CERTIFICATE REQUEST', csrDer),
    privateKeyPem: wrapPem('PRIVATE KEY', pkcs8),
  };
}

function parseIpv4ForFence(ip: string): number | null {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return null;
  let acc = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    acc = ((acc << 8) | n) >>> 0;
  }
  return acc >>> 0;
}

function ipInIpv4Cidr(ipNum: number, cidr: string): boolean {
  const [netStr, prefixStr] = cidr.trim().split('/');
  if (!netStr || !prefixStr) return false;
  const netNum = parseIpv4ForFence(netStr);
  const prefix = Number(prefixStr);
  if (netNum === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  if (prefix === 0) return true;
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return (ipNum & mask) >>> 0 === (netNum & mask) >>> 0;
}

export function validateLuycaIpFence(
  ipAddresses: string[],
  permittedIpRanges: string[],
): string | null {
  for (const raw of ipAddresses) {
    const ip = raw.trim();
    if (!ip) continue;
    const v4 = parseIpv4ForFence(ip);
    if (v4 === null) {
      return `IP SAN "${raw}" 不是有效的 IPv4 地址`;
    }
    if (permittedIpRanges.length > 0) {
      const ipv4Cidrs = permittedIpRanges.filter(r => r.includes('.'));
      if (ipv4Cidrs.length > 0 && !ipv4Cidrs.some(cidr => ipInIpv4Cidr(v4, cidr))) {
        return `IP "${raw}" 超出 LuyCA Name Constraints 允许网段（仅允许 ${ipv4Cidrs.join(' / ')}）`;
      }
    }
  }
  return null;
}

export function validateLuycaDnsFence(
  dnsNames: string[],
  permittedDomains: string[],
): string | null {
  if (!permittedDomains.length) return null;
  for (const raw of dnsNames) {
    const host = raw.trim().toLowerCase().replace(/^\*\./, '');
    if (!host) continue;
    const ok = permittedDomains.some(domain => {
      const d = domain.toLowerCase().replace(/^\./, '');
      return host === d || host.endsWith(`.${d}`);
    });
    if (!ok) {
      return `域名 "${raw}" 超出 LuyCA Name Constraints 允许范围（仅允许 ${permittedDomains.join(' / ')}）`;
    }
  }
  return null;
}

export function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
